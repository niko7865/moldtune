import { RESIN_PRESETS } from '../data/presets';
import {
  CollinearPair,
  DataHealthReport,
  DiagnosticFinding,
  DiagnosticSeverity,
  MoldingJob,
  OptimizationRecommendation,
  ProcessParameter,
  TrialFlagSummary,
  TrialRun,
  UnitQuantity,
  UnitSystem,
} from '../types/molding';
import { ColumnTarget, detectUnsupportedUnitsInHeaders } from '../utils/csv';
import { formatDelta, formatValue, fromDisplayValue, getUnitLabel } from '../utils/units';
import { invertMatrix } from './linalg';
import { fitJobModels } from './optimizer';
import { PHYSICS_EFFECTS } from './physics';
import { computePureError, normalizeParamValue, settingsKey } from './regression';

const SEVERITY_RANK: Record<DiagnosticSeverity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function pearsonCorrelation(xs: number[], ys: number[]): number {
  const n = xs.length;
  if (n < 2) return 0;
  const meanX = xs.reduce((s, v) => s + v, 0) / n;
  const meanY = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const denom = Math.sqrt(denX * denY);
  if (denom <= 1e-12) return 0;
  return Math.max(-1, Math.min(1, num / denom));
}

function averageRanks(values: number[]): number[] {
  const indexed = values.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
  const ranks = new Array<number>(values.length);
  let i = 0;
  while (i < indexed.length) {
    let j = i + 1;
    while (j < indexed.length && Math.abs(indexed[j].v - indexed[i].v) <= 1e-12) {
      j++;
    }
    // 1-based average rank for ties [i .. j-1]
    const avgRank = (i + 1 + j) / 2;
    for (let k = i; k < j; k++) {
      ranks[indexed[k].i] = avgRank;
    }
    i = j;
  }
  return ranks;
}

function spearmanCorrelation(xs: number[], ys: number[]): number {
  if (xs.length !== ys.length || xs.length < 3) return 0;
  return pearsonCorrelation(averageRanks(xs), averageRanks(ys));
}

function formatWithUnit(
  siVal: number,
  quantity: UnitQuantity,
  unitSystem: UnitSystem,
  customUnit?: string
): string {
  return `${formatValue(siVal, quantity, unitSystem)} ${getUnitLabel(quantity, unitSystem, customUnit)}`;
}

/**
 * Checks whether a candidate setpoint extrapolates noticeably beyond the observed
 * parameter ranges of active (non-excluded) trials.
 */
export function checkExtrapolation(
  job: MoldingJob,
  candidateParams: Record<string, number>,
  unitSystem: UnitSystem = 'SI',
  contextLabel = 'Candidate settings'
): DiagnosticFinding[] {
  const activeTrials = job.trials.filter((t) => !t.excluded);
  if (activeTrials.length < 2) return [];

  const activeParams = job.parameters.filter((p) => p.active);
  const extrapolated: Array<{
    param: ProcessParameter;
    candVal: number;
    obsMin: number;
    obsMax: number;
    excursionFrac: number;
  }> = [];

  for (const param of activeParams) {
    const span = param.max - param.min;
    if (span <= 1e-12) continue;
    const candVal = candidateParams[param.id];
    if (!Number.isFinite(candVal)) continue;

    const observedVals = activeTrials
      .map((t) => t.params[param.id])
      .filter((v): v is number => Number.isFinite(v));
    if (observedVals.length < 2) continue;

    const obsMin = Math.min(...observedVals);
    const obsMax = Math.max(...observedVals);
    if (obsMax - obsMin <= 1e-6) continue;

    const below = obsMin - candVal;
    const above = candVal - obsMax;
    const excursion = Math.max(below, above);
    const excursionFrac = excursion / span;

    if (excursionFrac > 0.05) {
      extrapolated.push({
        param,
        candVal,
        obsMin,
        obsMax,
        excursionFrac,
      });
    }
  }

  if (extrapolated.length === 0) return [];

  const maxExcursion = Math.max(...extrapolated.map((e) => e.excursionFrac));
  const severity: DiagnosticSeverity = maxExcursion > 0.15 ? 'warning' : 'info';
  const details = extrapolated
    .map((e) => {
      const unit = getUnitLabel(e.param.quantity, unitSystem, e.param.customUnit);
      return `${e.param.shortName} = ${formatValue(e.candVal, e.param.quantity, unitSystem)} ${unit} (observed ${formatValue(e.obsMin, e.param.quantity, unitSystem)}–${formatValue(e.obsMax, e.param.quantity, unitSystem)} ${unit})`;
    })
    .join('; ');

  return [
    {
      id: `extrapolation-${contextLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      severity,
      category: 'extrapolation',
      title: `${contextLabel} extrapolates beyond logged trials`,
      detail: `Predictions outside observed data are uncertain: ${details}.`,
      suggestion:
        'Keep step size conservative, verify physically at the press, or log a boundary trial before trusting curved predictions.',
      paramIds: extrapolated.map((e) => e.param.id),
      metricLabel: `${Math.round(maxExcursion * 100)}% outside range`,
    },
  ];
}

/**
 * Deterministic offline statistical and molding-physics audit of a MoldingJob.
 */
const COLLAPSIBLE_PREFIXES = ['bounds-severe-', 'bounds-mild-', 'resin-window-', 'resin-degrade-'];

/**
 * Merges per-trial findings of the same kind on the same parameter (e.g. 49 trials with
 * Mold Temp outside the resin window) into one finding listing the trials.
 */
function collapseRepeatedFindings(findings: DiagnosticFinding[], trials: TrialRun[]): void {
  const numberById = new Map(trials.map((t) => [t.id, t.trialNumber]));
  const groups = new Map<string, number[]>();
  findings.forEach((f, idx) => {
    const prefix = COLLAPSIBLE_PREFIXES.find((p) => f.id.startsWith(p));
    if (!prefix || f.trialIds?.length !== 1 || f.paramIds?.length !== 1) return;
    const key = `${prefix}${f.paramIds[0]}`;
    const arr = groups.get(key);
    if (arr) arr.push(idx);
    else groups.set(key, [idx]);
  });

  const remove = new Set<number>();
  for (const [key, idxs] of groups) {
    if (idxs.length < 3) continue;
    const first = findings[idxs[0]];
    const trialIds = idxs.flatMap((i) => findings[i].trialIds ?? []);
    const nums = trialIds
      .map((id) => numberById.get(id))
      .filter((v): v is number => v !== undefined)
      .sort((a, b) => a - b);
    const listed = nums.slice(0, 12).map((v) => `T${v}`).join(', ') + (nums.length > 12 ? `, +${nums.length - 12} more` : '');
    findings[idxs[0]] = {
      ...first,
      id: `${key}-group`,
      title: first.title.replace(/^T\d+ /, `${idxs.length} trials: `),
      detail: `${first.detail.replace(/^Logged /, 'For example, ')} Affected: ${listed}.`,
      trialIds,
      metricLabel: `${idxs.length} trials`,
    };
    idxs.slice(1).forEach((i) => remove.add(i));
  }
  if (remove.size === 0) return;
  const kept = findings.filter((_, i) => !remove.has(i));
  findings.length = 0;
  findings.push(...kept);
}

export function runDataHealthAudit(
  job: MoldingJob,
  recommendation?: OptimizationRecommendation,
  unitSystem: UnitSystem = 'SI'
): DataHealthReport {
  const findings: DiagnosticFinding[] = [];
  const { activeParams, activeTrials, models } = fitJobModels(job);
  const n = activeTrials.length;

  const grossTypoKeys = new Set<string>(); // `${trialId}:${outputId}`

  // 1. Bounds, Unit-Scale & Resin-Window Sanity Checks (n >= 1)
  if (n >= 1) {
    const resin = RESIN_PRESETS.find((r) => r.id === job.resinId);

    for (const trial of activeTrials) {
      for (const param of activeParams) {
        const val = trial.params[param.id];
        if (!Number.isFinite(val)) continue;
        const span = Math.max(param.max - param.min, 1e-6);

        const extremeTempOrPressure =
          (param.quantity === 'temp' && val > 340) ||
          (param.quantity === 'pressure' && val > 2500);
        const severeBounds =
          val < param.min - 0.5 * span ||
          val > param.max + 0.5 * span ||
          extremeTempOrPressure;
        const mildBounds =
          val < param.min - 0.005 * span || val > param.max + 0.005 * span;

        let flaggedSevereBounds = false;

        if (severeBounds) {
          flaggedSevereBounds = true;
          const unit = getUnitLabel(param.quantity, unitSystem, param.customUnit);
          findings.push({
            id: `bounds-severe-${trial.id}-${param.id}`,
            severity: 'error',
            category: 'bounds',
            title: `T${trial.trialNumber} ${param.shortName} is far outside bounds (possible unit mismatch)`,
            detail: `Logged ${param.name} is ${formatValue(val, param.quantity, unitSystem)} ${unit} vs. configured window ${formatValue(param.min, param.quantity, unitSystem)}–${formatValue(param.max, param.quantity, unitSystem)} ${unit}.${extremeTempOrPressure ? ' Value looks like °F or psi entered while Metric (SI) was active.' : ''}`,
            suggestion:
              'Check whether US Customary values were pasted/typed in Metric mode, or fix the typo in Trial Log.',
            trialIds: [trial.id],
            paramIds: [param.id],
            metricLabel: `${formatValue(val, param.quantity, unitSystem)} ${unit}`,
          });
        } else if (mildBounds) {
          const unit = getUnitLabel(param.quantity, unitSystem, param.customUnit);
          findings.push({
            id: `bounds-mild-${trial.id}-${param.id}`,
            severity: 'warning',
            category: 'bounds',
            title: `T${trial.trialNumber} ${param.shortName} exceeds configured bounds`,
            detail: `Logged ${param.name} (${formatValue(val, param.quantity, unitSystem)} ${unit}) falls outside [${formatValue(param.min, param.quantity, unitSystem)}, ${formatValue(param.max, param.quantity, unitSystem)}] ${unit}.`,
            suggestion:
              'Verify the reading or widen parameter bounds in Job Setup if the machine actually ran there.',
            trialIds: [trial.id],
            paramIds: [param.id],
            metricLabel: `${formatValue(val, param.quantity, unitSystem)} ${unit}`,
          });
        }

        // Resin window check
        if (resin && !flaggedSevereBounds) {
          let rMin: number | null = null;
          let rMax: number | null = null;
          if (param.id === 'melt_temp') {
            rMin = resin.meltMin;
            rMax = resin.meltMax;
          } else if (param.id === 'mold_temp') {
            rMin = resin.moldMin;
            rMax = resin.moldMax;
          } else if (param.id === 'hold_pressure') {
            rMin = resin.holdPressureMin;
            rMax = resin.holdPressureMax;
          }

          if (rMin !== null && rMax !== null) {
            const rSpan = Math.max(rMax - rMin, 1);
            if (param.id === 'melt_temp' && val > rMax + 25) {
              findings.push({
                id: `resin-degrade-${trial.id}-${param.id}`,
                severity: 'warning',
                category: 'bounds',
                title: `T${trial.trialNumber} Melt Temp exceeds ${resin.name} window (+${Math.round(val - rMax)} °C)`,
                detail: `Melt Temp ${formatWithUnit(val, param.quantity, unitSystem)} is well above ${resin.name}'s typical ${formatValue(rMin, param.quantity, unitSystem)}–${formatValue(rMax, param.quantity, unitSystem)} ${getUnitLabel(param.quantity, unitSystem)} window — risk of polymer thermal degradation.`,
                suggestion:
                  'Confirm thermocouple/pyrometer reading or reduce barrel temperatures to prevent splay and loss of mechanical properties.',
                trialIds: [trial.id],
                paramIds: [param.id],
              });
            } else if (val < rMin - 0.15 * rSpan || val > rMax + 0.15 * rSpan) {
              findings.push({
                id: `resin-window-${trial.id}-${param.id}`,
                severity: 'info',
                category: 'bounds',
                title: `T${trial.trialNumber} ${param.shortName} outside typical ${resin.name} window`,
                detail: `Logged ${formatWithUnit(val, param.quantity, unitSystem)} vs. typical ${resin.name} range ${formatValue(rMin, param.quantity, unitSystem)}–${formatValue(rMax, param.quantity, unitSystem)} ${getUnitLabel(param.quantity, unitSystem)}.`,
                suggestion:
                  'Confirm this setpoint was intentional for your specific grade or wall thickness.',
                trialIds: [trial.id],
                paramIds: [param.id],
              });
            }
          }
        }
      }
    }

    // Gross output typo check (n >= 4)
    if (n >= 4) {
      for (const output of job.outputs) {
        const posVals = activeTrials
          .map((t) => t.outputs[output.id])
          .filter((v): v is number => Number.isFinite(v) && v > 0);
        if (posVals.length < 4) continue;
        const med = median(posVals);
        if (med <= 1e-9) continue;

        for (const trial of activeTrials) {
          const v = trial.outputs[output.id];
          if (!Number.isFinite(v)) continue;
          if (v > 5 * med || (v > 0 && v < 0.2 * med)) {
            grossTypoKeys.add(`${trial.id}:${output.id}`);
            findings.push({
              id: `typo-output-${trial.id}-${output.id}`,
              severity: 'error',
              category: 'bounds',
              title: `T${trial.trialNumber} ${output.shortName} looks like a decimal/unit typo`,
              detail: `Measured ${output.name} is ${formatWithUnit(v, output.quantity, unitSystem, output.customUnit)}, which differs >5× from the batch median (${formatWithUnit(med, output.quantity, unitSystem, output.customUnit)}).`,
              suggestion:
                'Correct the typo or uncheck "Use" for this trial in Trial Log before relying on model fits.',
              trialIds: [trial.id],
              outputIds: [output.id],
              metricLabel: `${formatValue(v, output.quantity, unitSystem)} vs med ${formatValue(med, output.quantity, unitSystem)}`,
            });
          }
        }
      }
    }
  }

  // 2. Outliers & High Leverage per output
  for (const output of job.outputs) {
    const model = models[output.id];
    if (!model || model.modelType === 'constant') continue;
    if (model.sampleCount < Math.max(5, model.variedParamIds.length + 3)) continue;

    const k =
      model.modelType === 'quadratic'
        ? 1 + model.variedParamIds.length + model.curvatureParamIds.length
        : 1 + model.variedParamIds.length;
    const highLevThreshold = Math.min(0.92, Math.max(0.75, (2.5 * k) / model.sampleCount));

    for (const tr of model.trialResiduals) {
      if (grossTypoKeys.has(`${tr.trialId}:${output.id}`)) continue;

      const absStud = Math.abs(tr.studentizedResidual);
      const absLoo = Math.abs(tr.looResidual);
      const tol = Math.max(output.tolerance, 1e-9);
      const unit = getUnitLabel(output.quantity, unitSystem, output.customUnit);

      // A run that is alone at the edge of the explored region (high leverage) is the only
      // evidence for that corner; it is far more often real curvature than a typo, so it is
      // reported as a warning that asks for a repeat instead of an error.
      const loneEdgeRun =
        tr.leverage >= Math.min(0.85, Math.max(0.5, (1.5 * k) / model.sampleCount));
      if (absStud >= 3.5 && absLoo >= 0.75 * tol && !loneEdgeRun) {
        findings.push({
          id: `outlier-err-${output.id}-${tr.trialId}`,
          severity: 'error',
          category: 'outlier',
          title: `T${tr.trialNumber} is a strong outlier on ${output.shortName}`,
          detail: `Observed ${formatValue(tr.observed, output.quantity, unitSystem)} ${unit} vs. predicted ${formatValue(tr.predicted, output.quantity, unitSystem)} ${unit} (LOO error ${formatDelta(tr.looResidual, output.quantity, unitSystem)} ${unit}, ${absStud.toFixed(1)}σ).`,
          suggestion:
            'Inspect this trial for a measurement typo, part defect, or unlogged press event — or exclude it from modeling.',
          trialIds: [tr.trialId],
          outputIds: [output.id],
          metricLabel: `${absStud.toFixed(1)}σ`,
        });
      } else if (absStud >= 3.5 && absLoo >= 0.75 * tol && loneEdgeRun) {
        const looPred = tr.observed - tr.looResidual;
        findings.push({
          id: `outlier-edge-${output.id}-${tr.trialId}`,
          severity: 'warning',
          category: 'outlier',
          title: `T${tr.trialNumber} doesn't fit the trend, and it's the only run near its settings`,
          detail: `Observed ${formatValue(tr.observed, output.quantity, unitSystem)} ${unit} vs. ${formatValue(looPred, output.quantity, unitSystem)} ${unit} predicted from the other runs. With no nearby runs, the model can't tell a bad reading from a real effect at these settings.`,
          suggestion: `Repeat T${tr.trialNumber}'s settings (or run one step inside them) to confirm before trusting or excluding it.`,
          trialIds: [tr.trialId],
          outputIds: [output.id],
          metricLabel: `${absStud.toFixed(1)}σ`,
        });
      } else if (
        (absStud >= 2.75 && absLoo >= 0.5 * tol) ||
        (tr.cooksDistance >= Math.max(1.0, 4 / model.sampleCount) && absLoo >= 0.5 * tol)
      ) {
        findings.push({
          id: `outlier-warn-${output.id}-${tr.trialId}`,
          severity: 'warning',
          category: 'outlier',
          title: `T${tr.trialNumber} deviates noticeably on ${output.shortName}`,
          detail: `Observed ${formatValue(tr.observed, output.quantity, unitSystem)} ${unit} vs. predicted ${formatValue(tr.predicted, output.quantity, unitSystem)} ${unit} (LOO error ${formatDelta(tr.looResidual, output.quantity, unitSystem)} ${unit}, Cook's D = ${tr.cooksDistance.toFixed(2)}).`,
          suggestion:
            'Verify the measurement and notes for this run; exclude it if a non-standard condition occurred.',
          trialIds: [tr.trialId],
          outputIds: [output.id],
          metricLabel:
            absStud >= 2.75 ? `${absStud.toFixed(1)}σ` : `Cook's D ${tr.cooksDistance.toFixed(2)}`,
        });
      } else if (
        model.sampleCount >= Math.max(6, k + 2) &&
        tr.leverage > highLevThreshold
      ) {
        findings.push({
          id: `leverage-${output.id}-${tr.trialId}`,
          severity: 'info',
          category: 'leverage',
          title: `T${tr.trialNumber} has high leverage on ${output.shortName}`,
          detail: `Hat-matrix leverage h = ${tr.leverage.toFixed(2)} exceeds ${highLevThreshold.toFixed(2)} — this extreme corner run strongly pulls the fitted slope.`,
          suggestion:
            'Confirm T' + tr.trialNumber + ' settings and results are accurate, or run a nearby confirmation trial.',
          trialIds: [tr.trialId],
          outputIds: [output.id],
          metricLabel: `h = ${tr.leverage.toFixed(2)}`,
        });
      }
    }
  }

  // 3. Collinearity / Confounded Parameters (n >= 4)
  const collinearPairs: CollinearPair[] = [];
  const vifs: Record<string, number> = {};
  const strongCollinearParamIds = new Set<string>();

  if (n >= 4) {
    const variedParams = activeParams.filter((p) => {
      const vals = activeTrials
        .map((t) => t.params[p.id])
        .filter((v): v is number => Number.isFinite(v));
      if (vals.length < 2) return false;
      return Math.max(...vals) - Math.min(...vals) > 1e-6;
    });

    if (variedParams.length >= 2) {
      const vectors = variedParams.map((p) =>
        activeTrials.map((t) => {
          const raw = t.params[p.id];
          return Number.isFinite(raw) ? raw : (p.min + p.max) / 2;
        })
      );

      const corrMatrix: number[][] = Array.from({ length: variedParams.length }, (_, i) =>
        Array.from({ length: variedParams.length }, (__, j) => (i === j ? 1 : 0))
      );

      for (let i = 0; i < variedParams.length; i++) {
        for (let j = i + 1; j < variedParams.length; j++) {
          const r = pearsonCorrelation(vectors[i], vectors[j]);
          corrMatrix[i][j] = r;
          corrMatrix[j][i] = r;
          const absR = Math.abs(r);

          if (absR >= 0.85) {
            const pA = variedParams[i];
            const pB = variedParams[j];
            collinearPairs.push({
              paramAId: pA.id,
              paramAName: pA.name,
              paramBId: pB.id,
              paramBName: pB.name,
              correlation: r,
            });
            strongCollinearParamIds.add(pA.id);
            strongCollinearParamIds.add(pB.id);
            findings.push({
              id: `collinear-strong-${pA.id}-${pB.id}`,
              severity: 'warning',
              category: 'collinearity',
              title: `${pA.shortName} & ${pB.shortName} are strongly confounded`,
              detail: `${pA.name} and ${pB.name} moved together across logged trials (r = ${r >= 0 ? '+' : ''}${r.toFixed(2)}), so Ridge regression cannot cleanly separate their individual sensitivities.`,
              suggestion: `Log 1–2 trials changing ${pA.shortName} while holding ${pB.shortName} constant to break the correlation.`,
              paramIds: [pA.id, pB.id],
              metricLabel: `r = ${r >= 0 ? '+' : ''}${r.toFixed(2)}`,
            });
          } else if (absR >= 0.75) {
            const pA = variedParams[i];
            const pB = variedParams[j];
            collinearPairs.push({
              paramAId: pA.id,
              paramAName: pA.name,
              paramBId: pB.id,
              paramBName: pB.name,
              correlation: r,
            });
            findings.push({
              id: `collinear-mod-${pA.id}-${pB.id}`,
              severity: 'info',
              category: 'collinearity',
              title: `Moderate correlation between ${pA.shortName} & ${pB.shortName}`,
              detail: `${pA.name} and ${pB.name} are partially correlated (r = ${r >= 0 ? '+' : ''}${r.toFixed(2)}), which can slightly blur their sensitivity split.`,
              suggestion: `Vary ${pA.shortName} independently in an upcoming trial for sharper sensitivity attribution.`,
              paramIds: [pA.id, pB.id],
              metricLabel: `r = ${r >= 0 ? '+' : ''}${r.toFixed(2)}`,
            });
          }
        }
      }

      // Compute VIFs when at least 3 varied parameters and sufficient degrees of freedom
      if (variedParams.length >= 3 && n >= variedParams.length + 3) {
        const invR = invertMatrix(corrMatrix);
        if (invR) {
          variedParams.forEach((p, idx) => {
            const diag = invR[idx][idx];
            if (Number.isFinite(diag) && diag >= 1) {
              vifs[p.id] = diag;
              if (diag >= 10 && !strongCollinearParamIds.has(p.id)) {
                findings.push({
                  id: `vif-${p.id}`,
                  severity: 'warning',
                  category: 'collinearity',
                  title: `${p.shortName} shows multi-variable collinearity`,
                  detail: `Variance Inflation Factor (VIF = ${diag.toFixed(1)}) indicates ${p.name} is largely predictable from combinations of other active parameters.`,
                  suggestion: `Adjust ${p.shortName} independently while holding the other parameters fixed in the next trial.`,
                  paramIds: [p.id],
                  metricLabel: `VIF = ${diag.toFixed(1)}`,
                });
              }
            }
          });
        }
      }
    }
  }

  // 4. Physics Sign Contradictions
  for (const output of job.outputs) {
    const model = models[output.id];
    if (!model || model.modelType === 'constant') continue;
    if (model.sampleCount < Math.max(5, model.variedParamIds.length + 2)) continue;
    if (model.r2 < 0.4) continue;

    const physicsMap = PHYSICS_EFFECTS[output.category];
    if (!physicsMap) continue;

    for (const sens of model.sensitivities) {
      const expected = physicsMap[sens.paramId] ?? 0;
      if (Math.abs(expected) < 0.45) continue;
      if (sens.importancePercent < 18 || Math.abs(sens.signedImpact) < 0.35) continue;
      if (Math.sign(sens.signedImpact) === Math.sign(expected)) continue;

      const observedDir = sens.signedImpact > 0 ? 'increases' : 'decreases';
      const expectedDir = expected > 0 ? 'increase' : 'decrease';
      findings.push({
        id: `physics-${output.id}-${sens.paramId}`,
        severity: 'warning',
        category: 'physics',
        title: `${sens.shortName} vs. ${output.shortName} contradicts molding physics`,
        detail: `Fitted data shows higher ${sens.paramName} ${observedDir} ${output.name} (${Math.round(sens.importancePercent)}% sensitivity share), whereas injection molding physics expects it to ${expectedDir} ${output.name}.`,
        suggestion:
          'Check for parameter confounding, flash/short-shot material loss, early gate freeze-off, or a data entry error.',
        paramIds: [sens.paramId],
        outputIds: [output.id],
        metricLabel: `${Math.round(sens.importancePercent)}% share`,
      });
    }
  }

  // 5. Time-Order / Sequence Drift
  for (const output of job.outputs) {
    const model = models[output.id];
    if (!model || model.modelType === 'constant') continue;
    if (model.sampleCount < 6) continue;
    if (model.rmse < output.tolerance * 0.25) continue;

    const ordered = [...model.trialResiduals].sort((a, b) => a.trialNumber - b.trialNumber);
    const seq = ordered.map((_, idx) => idx + 1);
    const resids = ordered.map((r) => r.residual);
    const rho = spearmanCorrelation(seq, resids);
    const absRho = Math.abs(rho);
    const m = ordered.length;
    const tStat = absRho >= 0.9999 ? 99 : absRho * Math.sqrt((m - 2) / (1 - rho * rho));

    const flagged = (m <= 8 && absRho >= 0.78) || (m >= 9 && absRho >= 0.65 && tStat >= 2.6);
    if (flagged) {
      const dir = rho > 0 ? 'upward' : 'downward';
      findings.push({
        id: `drift-${output.id}`,
        severity: 'warning',
        category: 'drift',
        title: `Time-order drift detected in ${output.shortName} residuals`,
        detail: `Residuals drift ${dir} across trial sequence (Spearman ρ = ${rho >= 0 ? '+' : ''}${rho.toFixed(2)}) even after accounting for logged machine settings.`,
        suggestion:
          'Check for barrel heat-soak, mold warm-up, material lot/moisture drift, or an unlogged setting that changed mid-run.',
        outputIds: [output.id],
        metricLabel: `ρ = ${rho >= 0 ? '+' : ''}${rho.toFixed(2)}`,
      });
    }
  }

  // 6. Repeatability / Pure-Error Noise
  if (n >= 2 && activeParams.length > 0) {
    for (const output of job.outputs) {
      const threshold = Math.max(output.tolerance * 1.25, 1e-6);
      const pe = computePureError(activeTrials, activeParams, output.id);
      const emittedPooledNoise = pe.sd !== null && pe.df >= 2;
      if (emittedPooledNoise && pe.sd !== null) {
        const unit = getUnitLabel(output.quantity, unitSystem, output.customUnit);
        const sdDisp = formatDelta(pe.sd, output.quantity, unitSystem).replace(/^\+/, '');
        const tolDisp = formatDelta(output.tolerance, output.quantity, unitSystem).replace(/^\+/, '');
        const share = (2 * pe.sd) / Math.max(output.tolerance, 1e-12);
        findings.push({
          id: `noise-${output.id}`,
          severity: share >= 1 ? 'warning' : 'info',
          category: 'repeatability',
          title: `Run-to-run noise on ${output.shortName}: ±${sdDisp} ${unit} (1σ)`,
          detail: `${pe.groupCount} ${pe.groupCount === 1 ? 'set' : 'sets'} of repeated runs (${pe.df + pe.groupCount} runs) show a standard deviation of ${sdDisp} ${unit} at identical settings. ±2σ is ${Math.round(share * 100)}% of the ±${tolDisp} ${unit} tolerance.`,
          suggestion:
            share >= 1
              ? 'Process or gauge noise alone can push parts out of tolerance. Check gauge repeatability, cushion stability, and material condition, and judge setting changes by the average of 3+ shots.'
              : 'Judge setting changes by the average of several shots; single-shot differences smaller than about 2σ are likely noise.',
          outputIds: [output.id],
          metricLabel: `σ ${sdDisp} ${unit}`,
        });
      }
      const noisyPairs: Array<{
        ti: TrialRun;
        tj: TrialRun;
        diff: number;
      }> = [];

      for (let i = 0; i < activeTrials.length; i++) {
        const ti = activeTrials[i];
        const yi = ti.outputs[output.id];
        if (!Number.isFinite(yi)) continue;

        for (let j = i + 1; j < activeTrials.length; j++) {
          const tj = activeTrials[j];
          const yj = tj.outputs[output.id];
          if (!Number.isFinite(yj)) continue;

          let distSq = 0;
          let count = 0;
          for (const p of activeParams) {
            const vi = ti.params[p.id];
            const vj = tj.params[p.id];
            if (!Number.isFinite(vi) || !Number.isFinite(vj)) continue;
            const dz = normalizeParamValue(vi, p) - normalizeParamValue(vj, p);
            distSq += dz * dz;
            count++;
          }
          if (count === 0) continue;
          // Exact repeats are summarised above only when pooled noise (df >= 2) was emitted
          if (emittedPooledNoise && settingsKey(ti, activeParams) === settingsKey(tj, activeParams)) continue;
          const rmsDist = Math.sqrt(distSq / count);
          if (rmsDist <= 0.04) {
            const diff = Math.abs(yi - yj);
            if (diff > threshold) {
              noisyPairs.push({ ti, tj, diff });
            }
          }
        }
      }

      noisyPairs.sort((a, b) => b.diff - a.diff);
      for (const pair of noisyPairs.slice(0, 3)) {
        const unit = getUnitLabel(output.quantity, unitSystem, output.customUnit);
        const diffDisp = formatDelta(pair.diff, output.quantity, unitSystem).replace(/^\+/, '');
        findings.push({
          id: `repeat-${output.id}-${pair.ti.id}-${pair.tj.id}`,
          severity: 'warning',
          category: 'repeatability',
          title: `T${pair.ti.trialNumber} & T${pair.tj.trialNumber} have identical settings but diverge on ${output.shortName}`,
          detail: `Near-replicate runs produced ${output.name} differing by ${diffDisp} ${unit} (>1.25× tolerance of ${formatDelta(output.tolerance, output.quantity, unitSystem).replace(/^\+/, '')} ${unit}).`,
          suggestion:
            'Inspect for gauge/scale error, cushion instability, check-ring wear, or different defect states between the two runs.',
          trialIds: [pair.ti.id, pair.tj.id],
          outputIds: [output.id],
          metricLabel: `Δ ${diffDisp} ${unit}`,
        });
      }
    }
  }

  // 7. Extrapolation Check on Current Recommendation
  if (recommendation && n >= 2) {
    findings.push(
      ...checkExtrapolation(job, recommendation.recommendedParams, unitSystem, 'Recommended setpoint')
    );
  }

  collapseRepeatedFindings(findings, activeTrials);

  // Sort findings: error -> warning -> info, then category
  findings.sort((a, b) => {
    const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (sevDiff !== 0) return sevDiff;
    return a.category.localeCompare(b.category);
  });

  // Build trialFlags map
  const trialFlags: Record<string, TrialFlagSummary> = {};
  for (const f of findings) {
    if (!f.trialIds) continue;
    for (const tid of f.trialIds) {
      const existing = trialFlags[tid];
      if (!existing) {
        trialFlags[tid] = {
          trialId: tid,
          highestSeverity: f.severity,
          findings: [f],
        };
      } else {
        existing.findings.push(f);
        if (SEVERITY_RANK[f.severity] < SEVERITY_RANK[existing.highestSeverity]) {
          existing.highestSeverity = f.severity;
        }
      }
    }
  }

  const errorCount = findings.filter((f) => f.severity === 'error').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;
  const infoCount = findings.filter((f) => f.severity === 'info').length;
  // Info findings are context, not problems, so they don't lower the score. Repeated
  // per-trial findings are already collapsed into one, so a large dataset isn't punished for size.
  const healthScore = Math.max(0, 100 - errorCount * 20 - warningCount * 5);
  const status: DataHealthReport['status'] =
    errorCount > 0 || warningCount >= 3 ? 'issues' : warningCount > 0 ? 'caution' : 'healthy';

  return {
    status,
    healthScore,
    errorCount,
    warningCount,
    infoCount,
    findings,
    trialFlags,
    collinearPairs,
    vifs,
  };
}

/**
 * Pre-import audit for CSV / pasted spreadsheet data inside CsvImportModal.
 */
export function auditImportPreview(
  rows: string[][],
  mappings: ColumnTarget[],
  importedTrials: TrialRun[],
  job: MoldingJob,
  csvUnitSystem: UnitSystem,
  options?: { headers?: string[]; suppressOobWarning?: boolean }
): { findings: DiagnosticFinding[]; suggestedUnitSystem: UnitSystem | null } {
  const findings: DiagnosticFinding[] = [];
  let suggestedUnitSystem: UnitSystem | null = null;

  if (rows.length === 0) {
    return { findings, suggestedUnitSystem };
  }

  if (options?.headers && options.headers.length > 0) {
    const unsupported = detectUnsupportedUnitsInHeaders(options.headers);
    if (unsupported.length > 0) {
      findings.push({
        id: 'import-unsupported-units',
        severity: 'warning',
        category: 'import',
        title: `Unsupported unit ${unsupported.length === 1 ? 'scale' : 'scales'} in CSV headers (${unsupported.map((u) => u.unit).join(', ')})`,
        detail: `MoldTune converts °C/°F, bar/psi, mm/in, mm/s–in/s, and g/oz only. Headers ${unsupported.map((u) => `"${u.header}"`).join(', ')} will be imported numerically without scaling.`,
        suggestion:
          'Convert those columns to bar/psi, mm/in, g/oz, or °C/°F before importing if exact unit scaling is needed.',
      });
    }
  }

  const activeParams = job.parameters.filter((p) => p.active);
  const mappedParamIds = new Set(
    mappings
      .filter((m): m is { kind: 'param'; id: string } => m.kind === 'param')
      .map((m) => m.id)
  );

  // 1. Unmapped active parameters backfilled with midpoint
  const unmappedActive = activeParams.filter((p) => !mappedParamIds.has(p.id));
  if (importedTrials.length > 0 && unmappedActive.length > 0) {
    findings.push({
      id: 'import-unmapped-params',
      severity: 'warning',
      category: 'import',
      title: `${unmappedActive.length} active ${unmappedActive.length === 1 ? 'parameter is' : 'parameters are'} unmapped`,
      detail: `${unmappedActive.map((p) => p.name).join(', ')} will be backfilled with parameter midpoints on every imported trial, which can flatten or bias sensitivity modeling.`,
      suggestion:
        'Map the column above if present in your sheet, or deactivate unused parameters in Job Setup.',
      paramIds: unmappedActive.map((p) => p.id),
    });
  }

  // 2. Unit-system mismatch detection across mapped unit-sensitive numeric cells
  const paramMap = new Map(job.parameters.map((p) => [p.id, p]));
  const outputMap = new Map(job.outputs.map((o) => [o.id, o]));
  const unitSensitiveQuantities = new Set<UnitQuantity>([
    'temp',
    'pressure',
    'speed',
    'distance',
    'weight',
  ]);
  const otherSystem: UnitSystem = csvUnitSystem === 'SI' ? 'US' : 'SI';

  let totalUnitCells = 0;
  let fitCurrent = 0;
  let fitOther = 0;

  for (const row of rows) {
    mappings.forEach((map, colIdx) => {
      const cell = (row[colIdx] ?? '').trim();
      if (!cell) return;
      const num = Number(cell);
      if (!Number.isFinite(num)) return;

      if (map.kind === 'param') {
        const p = paramMap.get(map.id);
        if (!p || !unitSensitiveQuantities.has(p.quantity)) return;
        const span = Math.max(p.max - p.min, 1e-6);
        const lo = p.min - 0.1 * span;
        const hi = p.max + 0.1 * span;
        const vCur = fromDisplayValue(num, p.quantity, csvUnitSystem);
        const vOther = fromDisplayValue(num, p.quantity, otherSystem);
        totalUnitCells++;
        if (vCur >= lo && vCur <= hi) fitCurrent++;
        if (vOther >= lo && vOther <= hi) fitOther++;
      } else if (map.kind === 'output') {
        const o = outputMap.get(map.id);
        if (!o || !unitSensitiveQuantities.has(o.quantity) || o.target <= 0) return;
        const margin = Math.max(10 * o.tolerance, o.target * 0.4);
        const lo = o.target - margin;
        const hi = o.target + margin;
        const vCur = fromDisplayValue(num, o.quantity, csvUnitSystem);
        const vOther = fromDisplayValue(num, o.quantity, otherSystem);
        totalUnitCells++;
        if (vCur >= lo && vCur <= hi) fitCurrent++;
        if (vOther >= lo && vOther <= hi) fitOther++;
      }
    });
  }

  let hasUnitMismatch = false;
  if (totalUnitCells >= 2) {
    const curRate = fitCurrent / totalUnitCells;
    const otherRate = fitOther / totalUnitCells;
    if (curRate < 0.5 && otherRate >= 0.8 && fitOther > fitCurrent) {
      hasUnitMismatch = true;
      suggestedUnitSystem = otherSystem;
      findings.push({
        id: 'import-unit-mismatch',
        severity: 'error',
        category: 'import',
        title: `Values look like ${otherSystem === 'US' ? 'US Customary' : 'Metric (SI)'}, but "${csvUnitSystem === 'SI' ? 'Metric (SI)' : 'US Customary'}" is selected`,
        detail: `Only ${fitCurrent}/${totalUnitCells} numeric values fit configured job ranges as ${csvUnitSystem}, whereas ${fitOther}/${totalUnitCells} fit cleanly as ${otherSystem}.`,
        suggestion: `Switch "Units in File" to ${otherSystem === 'US' ? 'US Customary' : 'Metric (SI)'} before importing.`,
        metricLabel: `${fitOther}/${totalUnitCells} match ${otherSystem}`,
      });
    }
  }

  // 3. Out-of-bounds mapped parameter values
  if (
    importedTrials.length > 0 &&
    !hasUnitMismatch &&
    !options?.suppressOobWarning &&
    mappedParamIds.size > 0
  ) {
    let oobTrials = 0;
    for (const trial of importedTrials) {
      let hasOob = false;
      for (const pid of mappedParamIds) {
        const p = paramMap.get(pid);
        const v = trial.params[pid];
        if (!p || !Number.isFinite(v)) continue;
        if (v < p.min - 1e-6 || v > p.max + 1e-6) {
          hasOob = true;
          break;
        }
      }
      if (hasOob) oobTrials++;
    }
    if (oobTrials > 0) {
      findings.push({
        id: 'import-oob-params',
        severity: 'warning',
        category: 'import',
        title: `${oobTrials} imported ${oobTrials === 1 ? 'trial has' : 'trials have'} parameter values outside job bounds`,
        detail: `${oobTrials} of ${importedTrials.length} parsed rows contain at least one mapped setting outside the active parameter min/max window.`,
        suggestion:
          'Verify the selected unit system or widen parameter bounds in Job Setup if these runs were intentional.',
      });
    }
  }

  // 4. Extreme output typo inside batch (n >= 4)
  if (importedTrials.length >= 4) {
    for (const output of job.outputs) {
      const posVals = importedTrials
        .map((t) => t.outputs[output.id])
        .filter((v): v is number => Number.isFinite(v) && v > 0);
      if (posVals.length < 4) continue;
      const med = median(posVals);
      if (med <= 1e-9) continue;

      const badCount = importedTrials.filter((t) => {
        const v = t.outputs[output.id];
        return Number.isFinite(v) && (v > 5 * med || (v > 0 && v < 0.2 * med));
      }).length;

      if (badCount > 0) {
        findings.push({
          id: `import-typo-${output.id}`,
          severity: 'warning',
          category: 'import',
          title: `${badCount} imported ${badCount === 1 ? 'row has' : 'rows have'} an extreme ${output.shortName} outlier (>5× median)`,
          detail: `One or more ${output.name} values differ by more than 5× from the batch median (${formatWithUnit(med, output.quantity, csvUnitSystem, output.customUnit)}).`,
          suggestion:
            'Check for a missing decimal point or mixed units in the pasted data before importing.',
          outputIds: [output.id],
        });
      }
    }
  }

  findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
  return { findings, suggestedUnitSystem };
}
