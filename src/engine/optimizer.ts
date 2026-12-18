import {
  ConfidenceLevel,
  HeatmapCell,
  HeatmapData,
  MoldingJob,
  OptimizationRecommendation,
  OptimizationSettings,
  ProcessParameter,
  ResponseSlicePoint,
  SingleMoveAlternative,
  TargetModelSummary,
  TargetOutput,
  TargetPrediction,
  TrialRun,
} from '../types/molding';
import {
  computeCompositeDesirability,
  computeDefectRisk,
  computeTargetDesirability,
  isTargetInSpec,
  penalizedObjective,
} from './desirability';
import { computeHeuristicCandidates } from './physics';
import {
  fitRidgeModel,
  FittedTargetModel,
  NON_NEGATIVE_CATEGORIES,
  normalizeParamValue,
  settingsKey,
} from './regression';

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Snaps a candidate parameter value onto practical machine stepSize increments
 * while guaranteeing it stays strictly inside [trustMin, trustMax] and [param.min, param.max].
 */
export function snapToTrustRegion(
  rawValue: number,
  param: ProcessParameter,
  trustMin: number,
  trustMax: number,
  anchorVal: number
): number {
  // Bounds are widened to include the anchor so a trial logged outside the configured
  // window is never silently clipped; moves can head back toward the window but not further out.
  const lo = Math.max(Math.min(param.min, anchorVal), trustMin);
  const hi = Math.min(Math.max(param.max, anchorVal), trustMax);
  const clamped = clamp(rawValue, lo, hi);

  const step = param.stepSize;
  if (!Number.isFinite(step) || step <= 0) {
    return clamped;
  }

  const nearest = Math.round(clamped / step) * step;
  const eps = Math.min(step * 1e-6, 1e-9);

  if (nearest >= lo - eps && nearest <= hi + eps) {
    return clamp(nearest, lo, hi);
  }

  // Try floor and ceil multiples of step inside [lo, hi]
  const ceilVal = Math.ceil((lo - eps) / step) * step;
  const floorVal = Math.floor((hi + eps) / step) * step;

  const candidates: number[] = [];
  if (ceilVal >= lo - eps && ceilVal <= hi + eps) candidates.push(clamp(ceilVal, lo, hi));
  if (floorVal >= lo - eps && floorVal <= hi + eps) candidates.push(clamp(floorVal, lo, hi));

  if (candidates.length > 0) {
    candidates.sort((a, b) => Math.abs(a - clamped) - Math.abs(b - clamped));
    return candidates[0];
  }

  // If trust region is tighter than one machine stepSize, preserve anchor inside bounds
  return clamp(anchorVal, lo, hi);
}

export function scoreTrialMeasured(trial: TrialRun, outputs: TargetOutput[]): number {
  if (outputs.length === 0) return 0;
  const scores: Record<string, number> = {};
  for (const out of outputs) {
    const val = trial.outputs[out.id];
    scores[out.id] = Number.isFinite(val) ? computeTargetDesirability(val, out) : 0.01;
  }
  return computeCompositeDesirability(scores, outputs);
}

/**
 * Picks the anchor from clean trials, pooling repeated runs (identical settings) so a
 * single lucky shot among many repeats cannot become the anchor. The returned anchor is
 * the latest trial of the best group, with its outputs replaced by the group means.
 */
export function selectAnchorTrial(
  activeTrials: TrialRun[],
  outputs: TargetOutput[],
  activeParams: ProcessParameter[] = []
): {
  anchor: TrialRun | null;
  bestClean: TrialRun | null;
  replicateCount: number;
} {
  if (activeTrials.length === 0) {
    return { anchor: null, bestClean: null, replicateCount: 0 };
  }

  const cleanTrials = activeTrials.filter((t) => t.defects.length === 0);
  if (cleanTrials.length > 0) {
    const groups = new Map<string, TrialRun[]>();
    for (const t of cleanTrials) {
      const key = activeParams.length > 0 ? settingsKey(t, activeParams) : t.id;
      const arr = groups.get(key);
      if (arr) arr.push(t);
      else groups.set(key, [t]);
    }

    let best: { rep: TrialRun; latest: TrialRun; score: number; count: number } | null = null;
    for (const members of groups.values()) {
      const latest = members.reduce((a, c) => (c.trialNumber >= a.trialNumber ? c : a));
      const meanOutputs: Record<string, number> = { ...latest.outputs };
      for (const out of outputs) {
        const vals = members.map((m) => m.outputs[out.id]).filter((v) => Number.isFinite(v));
        if (vals.length > 0) meanOutputs[out.id] = vals.reduce((a, b) => a + b, 0) / vals.length;
      }
      const rep: TrialRun = { ...latest, outputs: meanOutputs };
      const score = scoreTrialMeasured(rep, outputs);
      if (
        !best ||
        score > best.score + 1e-6 ||
        (Math.abs(score - best.score) <= 1e-6 && latest.trialNumber > best.latest.trialNumber)
      ) {
        best = { rep, latest, score, count: members.length };
      }
    }
    return { anchor: best!.rep, bestClean: best!.latest, replicateCount: best!.count };
  }

  // All active trials have defects -> start recovery from most recent trial
  const latest = activeTrials.reduce((acc, cur) =>
    cur.trialNumber >= acc.trialNumber ? cur : acc
  );
  return { anchor: latest, bestClean: null, replicateCount: 1 };
}

function buildBaselineParams(
  activeParams: ProcessParameter[],
  anchor: TrialRun | null
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const p of activeParams) {
    const raw = anchor?.params[p.id];
    if (Number.isFinite(raw)) {
      // Keep the value that was actually run, even if it sits outside the configured bounds.
      out[p.id] = raw as number;
    } else {
      const mid = (p.min + p.max) / 2;
      out[p.id] = snapToTrustRegion(mid, p, p.min, p.max, mid);
    }
  }
  return out;
}

export interface EvaluatedPoint {
  predictions: TargetPrediction[];
  compositeDesirability: number;
  defectRisk: number;
  defectWarning: string | null;
  penalizedScore: number;
}

export function evaluateCandidate(
  candidateParams: Record<string, number>,
  models: Record<string, FittedTargetModel>,
  outputs: TargetOutput[],
  defectiveTrials: TrialRun[],
  activeParams: ProcessParameter[],
  anchorTrial?: TrialRun | null,
  anchorOffsets?: Record<string, number>
): EvaluatedPoint {
  const predictions: TargetPrediction[] = [];
  const dMap: Record<string, number> = {};

  for (const out of outputs) {
    const model = models[out.id];
    const pred = model ? model.predict(candidateParams) : { mean: out.target, stdError: out.tolerance };
    if (anchorOffsets && Number.isFinite(anchorOffsets[out.id])) {
      pred.mean += anchorOffsets[out.id];
    }
    if (NON_NEGATIVE_CATEGORIES.has(out.category)) {
      pred.mean = Math.max(0, pred.mean);
    }
    const d = computeTargetDesirability(pred.mean, out);
    dMap[out.id] = d;
    predictions.push({
      outputId: out.id,
      predictedMean: pred.mean,
      uncertainty: pred.stdError,
      desirability: d,
      inSpec: isTargetInSpec(pred.mean, out),
      anchorValue: anchorTrial?.outputs[out.id],
    });
  }

  const compositeDesirability = computeCompositeDesirability(dMap, outputs);
  const defectRes = computeDefectRisk(candidateParams, defectiveTrials, activeParams);
  const penalizedScore = penalizedObjective(compositeDesirability, defectRes.risk);

  return {
    predictions,
    compositeDesirability,
    defectRisk: defectRes.risk,
    defectWarning: defectRes.warning,
    penalizedScore,
  };
}

function summarizeModel(
  model: FittedTargetModel,
  confidenceLevel: ConfidenceLevel
): TargetModelSummary {
  return {
    outputId: model.outputId,
    outputName: model.outputName,
    modelType:
      confidenceLevel === 'heuristic' && model.variedParamIds.length === 0
        ? 'heuristic'
        : model.modelType,
    sampleCount: model.sampleCount,
    r2: model.r2,
    mae: model.mae,
    rmse: model.rmse,
    loocvRmse: model.loocvRmse,
    selectedLambda: model.selectedLambda,
    variedParamIds: model.variedParamIds,
    sensitivities: model.sensitivities,
    pureErrorSd: model.pureErrorSd,
    pureErrorDf: model.pureErrorDf,
    curvatureParamIds: model.curvatureParamIds,
  };
}

/** Share of the parameter window a data-driven move may go beyond the range actually run. */
const MAX_EXTRAPOLATION_FRACTION = 0.1;

function getTrustBounds(
  param: ProcessParameter,
  anchorVal: number,
  maxStepFraction: number,
  observed?: { min: number; max: number }
): { trustMin: number; trustMax: number } {
  if (param.locked) {
    return { trustMin: anchorVal, trustMax: anchorVal };
  }
  const span = param.max - param.min;
  const maxDelta = span * clamp(maxStepFraction, 0.02, 1.0);
  let trustMin = Math.max(Math.min(param.min, anchorVal), anchorVal - maxDelta);
  let trustMax = Math.min(Math.max(param.max, anchorVal), anchorVal + maxDelta);
  if (observed) {
    // Model predictions are only trustworthy near data, so keep model-driven moves
    // within a small margin of the settings that were actually run.
    const margin = span * MAX_EXTRAPOLATION_FRACTION;
    trustMin = Math.max(trustMin, Math.min(anchorVal, observed.min - margin));
    trustMax = Math.min(trustMax, Math.max(anchorVal, observed.max + margin));
  }
  return { trustMin, trustMax };
}

/**
 * Deterministic quasi-random seed generator (Halton-like prime fractions)
 * so multi-parameter search never fluctuates unpredictably between renders.
 */
function deterministicSeedValue(seedIdx: number, dimIdx: number, lo: number, hi: number): number {
  const primes = [0.6180339887, 0.3247179572, 0.2207440846, 0.1673039782, 0.134724138, 0.112701665];
  const base = primes[dimIdx % primes.length];
  const frac = ((seedIdx + 1) * base) % 1;
  return lo + frac * (hi - lo);
}

export function fitJobModels(job: MoldingJob): {
  activeParams: ProcessParameter[];
  activeTrials: TrialRun[];
  defectiveTrials: TrialRun[];
  models: Record<string, FittedTargetModel>;
} {
  const activeParams = job.parameters.filter((p) => p.active);
  const activeTrials = job.trials.filter((t) => !t.excluded);
  const defectiveTrials = activeTrials.filter((t) => t.defects.length > 0);
  const models: Record<string, FittedTargetModel> = {};
  for (const out of job.outputs) {
    models[out.id] = fitRidgeModel(activeTrials, activeParams, out);
  }
  return { activeParams, activeTrials, defectiveTrials, models };
}

/**
 * Computes shrunk local bias offsets so model predictions align with the anchor's measured
 * result (pooled over repeats) while shrinking single shots halfway toward the raw fit.
 */
function computeAnchorOffsets(
  anchor: TrialRun | null,
  replicateCount: number,
  currentParams: Record<string, number>,
  outputs: TargetOutput[],
  models: Record<string, FittedTargetModel>,
  activeTrialCount: number
): Record<string, number> {
  const anchorOffsets: Record<string, number> = {};
  if (anchor && activeTrialCount >= 2) {
    const w = replicateCount / (replicateCount + 1);
    for (const out of outputs) {
      const measured = anchor.outputs[out.id];
      const model = models[out.id];
      if (!model || !Number.isFinite(measured) || model.variedParamIds.length === 0) continue;
      const raw = model.predict(currentParams).mean;
      anchorOffsets[out.id] = w * (measured - raw);
    }
  }
  return anchorOffsets;
}

export function runOptimization(
  job: MoldingJob,
  settings: OptimizationSettings
): OptimizationRecommendation {
  const { activeParams, activeTrials, defectiveTrials, models } = fitJobModels(job);
  const unlockedParams = activeParams.filter((p) => !p.locked);
  const { anchor, bestClean, replicateCount } = selectAnchorTrial(activeTrials, job.outputs, activeParams);
  const currentParams = buildBaselineParams(activeParams, anchor);

  // Local bias correction: shift each model toward the anchor's measured result
  // (pooled over repeats), shrunk by w = k/(k+1) so a single noisy shot only pulls halfway.
  const anchorOffsets = computeAnchorOffsets(
    anchor,
    replicateCount,
    currentParams,
    job.outputs,
    models,
    activeTrials.length
  );

  // Union of varied parameters across all outputs
  const variedSet = new Set<string>();
  for (const out of job.outputs) {
    for (const pid of models[out.id]?.variedParamIds ?? []) {
      variedSet.add(pid);
    }
  }
  const observedRange: Record<string, { min: number; max: number }> = {};
  for (const p of activeParams) {
    const vals = activeTrials.map((t) => t.params[p.id]).filter((v): v is number => Number.isFinite(v));
    if (vals.length > 0) observedRange[p.id] = { min: Math.min(...vals), max: Math.max(...vals) };
  }
  const variedUnlockedCount = unlockedParams.filter((p) => variedSet.has(p.id)).length;

  let confidenceLevel: ConfidenceLevel = 'data_modeled';
  let confidenceLabel = 'Data-Modeled';
  if (activeTrials.length < 2 || variedUnlockedCount === 0) {
    confidenceLevel = 'heuristic';
    confidenceLabel = 'Heuristic / Exploratory';
  } else if (activeTrials.length < Math.max(5, variedUnlockedCount + 3)) {
    confidenceLevel = 'early_model';
    confidenceLabel = 'Early Data Model';
  }

  const anchorEval = evaluateCandidate(
    currentParams,
    models,
    job.outputs,
    defectiveTrials,
    activeParams,
    anchor,
    anchorOffsets
  );
  const anchorMeasuredScore = anchor ? scoreTrialMeasured(anchor, job.outputs) : 0;
  const anchorInSpecCount = anchor
    ? job.outputs.filter((o) => isTargetInSpec(anchor.outputs[o.id], o)).length
    : 0;
  const anchorHasDefects = Boolean(anchor && anchor.defects.length > 0);

  const modelSummaries = job.outputs.map((o) => summarizeModel(models[o.id], confidenceLevel));

  // Build heuristic fallback rankings (used in heuristic regime or for unvaried parameters)
  const heuristicRankings = computeHeuristicCandidates(
    unlockedParams,
    job.outputs,
    anchor,
    currentParams,
    settings.maxStepFraction
  );
  const heuristicByParam = new Map(heuristicRankings.map((h) => [h.paramId, h]));

  // 1. Evaluate Single-Parameter Safe Moves for every unlocked parameter
  const singleAlternatives: SingleMoveAlternative[] = [];

  for (const param of unlockedParams) {
    const curVal = currentParams[param.id];
    const { trustMin, trustMax } = getTrustBounds(
      param,
      curVal,
      settings.maxStepFraction,
      variedSet.has(param.id) ? observedRange[param.id] : undefined
    );
    const isVaried = variedSet.has(param.id);

    if (isVaried && activeTrials.length >= 2) {
      // Dense 1D sweep inside trust region + discrete step grid
      const gridSet = new Set<number>();
      for (let i = 0; i <= 40; i++) {
        const raw = trustMin + (i / 40) * (trustMax - trustMin);
        gridSet.add(snapToTrustRegion(raw, param, trustMin, trustMax, curVal));
      }
      if (param.stepSize > 0) {
        const stepsCount = Math.min(200, Math.floor((trustMax - trustMin) / param.stepSize) + 2);
        for (let k = -stepsCount; k <= stepsCount; k++) {
          const raw = curVal + k * param.stepSize;
          if (raw >= trustMin - 1e-9 && raw <= trustMax + 1e-9) {
            gridSet.add(snapToTrustRegion(raw, param, trustMin, trustMax, curVal));
          }
        }
      }

      let bestVal = curVal;
      let bestEval = anchorEval;
      for (const candVal of gridSet) {
        if (Math.abs(candVal - curVal) < 1e-9) continue;
        const candParams = { ...currentParams, [param.id]: candVal };
        const ev = evaluateCandidate(candParams, models, job.outputs, defectiveTrials, activeParams, anchor, anchorOffsets);
        if (ev.penalizedScore > bestEval.penalizedScore + 1e-6) {
          bestEval = ev;
          bestVal = candVal;
        }
      }

      if (Math.abs(bestVal - curVal) > 1e-9) {
        const delta = bestVal - curVal;
        const dirWord = delta > 0 ? 'Increase' : 'Decrease';
        singleAlternatives.push({
          paramId: param.id,
          paramName: param.name,
          shortName: param.shortName,
          currentValue: curVal,
          recommendedValue: bestVal,
          delta,
          source: 'model',
          predictedScore: bestEval.penalizedScore,
          scoreGain: bestEval.penalizedScore - anchorEval.penalizedScore,
          defectRisk: bestEval.defectRisk,
          predictions: bestEval.predictions,
          rationale: `${dirWord} ${param.name} based on fitted trial response trend.`,
        });
        continue;
      }
    }

    // Unvaried parameter or cold-start: check heuristic move
    const heur = heuristicByParam.get(param.id);
    if (heur) {
      const span = param.max - param.min;
      const rawMove = curVal + heur.direction * span * heur.stepFraction;
      let nextVal = snapToTrustRegion(rawMove, param, trustMin, trustMax, curVal);
      // Ensure at least one stepSize movement if room exists and snapping collapsed to curVal
      if (Math.abs(nextVal - curVal) < 1e-9 && param.stepSize > 0) {
        const oneStep = curVal + heur.direction * param.stepSize;
        if (oneStep >= trustMin - 1e-9 && oneStep <= trustMax + 1e-9) {
          nextVal = snapToTrustRegion(oneStep, param, trustMin, trustMax, curVal);
        }
      }
      if (Math.abs(nextVal - curVal) > 1e-9) {
        const candParams = { ...currentParams, [param.id]: nextVal };
        const ev = evaluateCandidate(candParams, models, job.outputs, defectiveTrials, activeParams, anchor, anchorOffsets);
        // Synthetic ranking boost for heuristic moves so unvaried physics moves still surface clearly
        const baseScore = isVaried ? ev.penalizedScore : Math.max(ev.penalizedScore, anchorEval.penalizedScore + heur.score * 0.05);
        singleAlternatives.push({
          paramId: param.id,
          paramName: param.name,
          shortName: param.shortName,
          currentValue: curVal,
          recommendedValue: nextVal,
          delta: nextVal - curVal,
          source: 'heuristic',
          predictedScore: baseScore,
          scoreGain: heur.score * 0.05,
          defectRisk: ev.defectRisk,
          predictions: ev.predictions,
          rationale: heur.reason,
        });
      }
    }
  }

  singleAlternatives.sort((a, b) => {
    // Prefer model-backed positive gain, or higher scoreGain / heuristic priority
    if (a.source !== b.source && confidenceLevel !== 'heuristic') {
      if (a.source === 'model' && a.scoreGain > 0.005) return -1;
      if (b.source === 'model' && b.scoreGain > 0.005) return 1;
    }
    return b.scoreGain - a.scoreGain;
  });

  // 2. Compute Recommended Setpoint according to selected AdjustmentMode
  let recommendedParams = { ...currentParams };
  const rationale: string[] = [];

  const allTargetGoals = job.outputs.length > 0 && job.outputs.every((o) => o.goal === 'target');
  const alreadyCentered =
    anchor !== null &&
    !anchorHasDefects &&
    anchorInSpecCount === job.outputs.length &&
    job.outputs.length > 0 &&
    ((allTargetGoals && anchorMeasuredScore >= 0.985) ||
      (anchorMeasuredScore >= 0.96 && (singleAlternatives[0]?.scoreGain ?? 0) < 0.015));

  if (unlockedParams.length === 0) {
    rationale.push('All active parameters are currently locked. Unlock at least one parameter to generate adjustments.');
  } else if (alreadyCentered && settings.mode === 'single') {
    rationale.push(
      `Trial #${anchor!.trialNumber} is already clean and tightly centered inside all target tolerances. Hold current settings or switch to Multi-Param Optimal for fine multi-variable centering.`
    );
  } else if (settings.mode === 'single') {
    const topSingle = singleAlternatives[0];
    if (topSingle) {
      recommendedParams[topSingle.paramId] = topSingle.recommendedValue;
      rationale.push(topSingle.rationale);
    } else {
      rationale.push('Current anchor settings are already optimal inside the allowed step window.');
    }
  } else {
    // Multi-parameter optimal setpoint
    if (confidenceLevel === 'heuristic') {
      // Combine top 1-2 complementary heuristic moves
      const picked = singleAlternatives.slice(0, 2);
      if (picked.length > 0) {
        for (const alt of picked) {
          recommendedParams[alt.paramId] = alt.recommendedValue;
          rationale.push(alt.rationale);
        }
      } else {
        rationale.push('Not enough variation yet; adjust one parameter at a time to establish slope.');
      }
    } else {
      // Multi-start bounded coordinate pattern search across varied unlocked params
      const searchParams = unlockedParams.filter((p) => variedSet.has(p.id));
      const boundsByParam = new Map<string, { lo: number; hi: number }>();
      for (const p of searchParams) {
        const { trustMin, trustMax } = getTrustBounds(
          p,
          currentParams[p.id],
          settings.maxStepFraction,
          observedRange[p.id]
        );
        boundsByParam.set(p.id, { lo: trustMin, hi: trustMax });
      }

      if (searchParams.length > 0) {
        const starts: Array<Record<string, number>> = [{ ...currentParams }];
        if (singleAlternatives[0]) {
          starts.push({
            ...currentParams,
            [singleAlternatives[0].paramId]: singleAlternatives[0].recommendedValue,
          });
        }
        // Trust-region center
        const centerStart = { ...currentParams };
        for (const p of searchParams) {
          const b = boundsByParam.get(p.id)!;
          centerStart[p.id] = (b.lo + b.hi) / 2;
        }
        starts.push(centerStart);

        // 10 deterministic quasi-random starts
        for (let s = 0; s < 10; s++) {
          const pt = { ...currentParams };
          searchParams.forEach((p, dim) => {
            const b = boundsByParam.get(p.id)!;
            pt[p.id] = deterministicSeedValue(s, dim, b.lo, b.hi);
          });
          starts.push(pt);
        }

        let globalBestParams = { ...currentParams };
        let globalBestEval = anchorEval;

        const stepSchedule = [0.35, 0.14, 0.05, 0.015];

        for (const startPt of starts) {
          const cur = { ...startPt };
          let curEval = evaluateCandidate(cur, models, job.outputs, defectiveTrials, activeParams, anchor, anchorOffsets);

          for (const frac of stepSchedule) {
            let improved = true;
            let iter = 0;
            while (improved && iter < 12) {
              improved = false;
              iter++;
              for (const p of searchParams) {
                const b = boundsByParam.get(p.id)!;
                const delta = (b.hi - b.lo) * frac;
                if (delta <= 1e-9) continue;

                for (const dir of [-1, 1]) {
                  const tryVal = clamp(cur[p.id] + dir * delta, b.lo, b.hi);
                  if (Math.abs(tryVal - cur[p.id]) < 1e-9) continue;
                  const cand = { ...cur, [p.id]: tryVal };
                  const ev = evaluateCandidate(cand, models, job.outputs, defectiveTrials, activeParams, anchor, anchorOffsets);
                  if (ev.penalizedScore > curEval.penalizedScore + 1e-6) {
                    cur[p.id] = tryVal;
                    curEval = ev;
                    improved = true;
                  }
                }
              }
            }
          }

          // Snap all searched parameters to machine stepSize and polish +-1 step
          const snapped = { ...cur };
          for (const p of searchParams) {
            const b = boundsByParam.get(p.id)!;
            snapped[p.id] = snapToTrustRegion(cur[p.id], p, b.lo, b.hi, currentParams[p.id]);
          }
          let snappedEval = evaluateCandidate(snapped, models, job.outputs, defectiveTrials, activeParams, anchor, anchorOffsets);

          // Local coordinate polish on exact stepSize grid
          for (let pass = 0; pass < 2; pass++) {
            for (const p of searchParams) {
              if (p.stepSize <= 0) continue;
              const b = boundsByParam.get(p.id)!;
              for (const dir of [-1, 1]) {
                const tryVal = snapToTrustRegion(
                  snapped[p.id] + dir * p.stepSize,
                  p,
                  b.lo,
                  b.hi,
                  currentParams[p.id]
                );
                if (Math.abs(tryVal - snapped[p.id]) < 1e-9) continue;
                const cand = { ...snapped, [p.id]: tryVal };
                const ev = evaluateCandidate(cand, models, job.outputs, defectiveTrials, activeParams, anchor, anchorOffsets);
                if (ev.penalizedScore > snappedEval.penalizedScore + 1e-6) {
                  snapped[p.id] = tryVal;
                  snappedEval = ev;
                }
              }
            }
          }

          if (snappedEval.penalizedScore > globalBestEval.penalizedScore + 1e-6) {
            globalBestEval = snappedEval;
            globalBestParams = snapped;
          }
        }

        recommendedParams = globalBestParams;

        // If any unvaried unlocked param has a strong defect remedy on a defective anchor, apply it
        if (anchorHasDefects) {
          const unvariedHeuristic = singleAlternatives.find(
            (a) => !variedSet.has(a.paramId) && a.source === 'heuristic'
          );
          if (unvariedHeuristic) {
            recommendedParams[unvariedHeuristic.paramId] = unvariedHeuristic.recommendedValue;
            rationale.push(unvariedHeuristic.rationale);
          }
        }

        const changed = searchParams.filter(
          (p) => Math.abs(recommendedParams[p.id] - currentParams[p.id]) > 1e-9
        );
        if (changed.length > 0) {
          rationale.push(
            `Simultaneously tunes ${changed.map((p) => p.name).join(', ')} to maximize multi-target desirability while staying clear of defect boundaries.`
          );
        } else {
          rationale.push(
            `Anchor Trial #${anchor?.trialNumber ?? 1} is already at the modeled optimum within the selected step limit.`
          );
        }
      } else if (singleAlternatives[0]) {
        recommendedParams[singleAlternatives[0].paramId] = singleAlternatives[0].recommendedValue;
        rationale.push(singleAlternatives[0].rationale);
      }
    }
  }

  // Final evaluation of the recommended setpoint
  let recEval = evaluateCandidate(
    recommendedParams,
    models,
    job.outputs,
    defectiveTrials,
    activeParams,
    anchor,
    anchorOffsets
  );

  // Add context-aware rationale notes
  if (replicateCount > 1 && anchor) {
    rationale.push(
      `Anchor uses the mean of ${replicateCount} repeated runs at Trial #${anchor.trialNumber}'s settings, not a single shot.`
    );
  }
  const changedAny = activeParams.some((p) => Math.abs(recommendedParams[p.id] - currentParams[p.id]) > 1e-9);
  if (changedAny && anchor && confidenceLevel !== 'heuristic') {
    if (!anchorHasDefects && recEval.penalizedScore < anchorMeasuredScore - 1e-6) {
      rationale.push(
        `Note: Trial #${anchor.trialNumber}'s measured score (${(anchorMeasuredScore * 100).toFixed(0)}%) exceeds the bias-shrunk prediction here; verify with 3+ repeats before changing settings.`
      );
    }
    const withinNoise = recEval.predictions.filter((pr) => {
      const measured = anchor.outputs[pr.outputId];
      return Number.isFinite(measured) && Math.abs(pr.predictedMean - measured) < pr.uncertainty;
    });
    if (withinNoise.length > 0) {
      rationale.push(
        'Predicted change is smaller than the model uncertainty. Run 3+ repeats at the new setting before trusting the result.'
      );
    }
  }
  if (defectiveTrials.length > 0 && !anchorHasDefects) {
    rationale.push(
      `Respects ${defectiveTrials.length} defective trial boundary ${
        defectiveTrials.length === 1 ? 'point' : 'points'
      } (${Array.from(new Set(defectiveTrials.flatMap((d) => d.defects)))
        .map((d) => d.replace('_', ' '))
        .join(', ')}).`
    );
  }
  if (confidenceLevel === 'heuristic') {
    rationale.push(
      'Operating in Heuristic / Exploratory mode (fewer than 2 varied trials). Log 2–4 trials to unlock data-driven curve fitting.'
    );
  } else if (confidenceLevel === 'early_model') {
    rationale.push(
      'Early Ridge linear model active — keep step sizes conservative until 5+ varied trials are logged.'
    );
  }

  const deltas: Record<string, number> = {};
  for (const p of activeParams) {
    deltas[p.id] = recommendedParams[p.id] - currentParams[p.id];
  }

  let statusBanner = 'Ready to optimize — enter your first baseline trial or apply suggested settings.';
  const anchorLabel =
    anchor && replicateCount > 1
      ? `Trial #${anchor.trialNumber} (mean of ${replicateCount} repeats)`
      : `Trial #${anchor?.trialNumber ?? ''}`;
  if (anchor) {
    if (anchorHasDefects) {
      statusBanner = `Trial #${anchor.trialNumber} has defects (${anchor.defects
        .map((d) => d.replace('_', ' '))
        .join(', ')}). Prioritizing defect recovery.`;
    } else if (anchorInSpecCount === job.outputs.length && job.outputs.length > 0) {
      statusBanner = `${anchorLabel} is In-Spec across all ${job.outputs.length} ${
        job.outputs.length === 1 ? 'target' : 'targets'
      } (Desirability ${(anchorMeasuredScore * 100).toFixed(0)}%).`;
    } else {
      statusBanner = `${anchorLabel} is ${anchorInSpecCount}/${job.outputs.length} targets in spec (Desirability ${(anchorMeasuredScore * 100).toFixed(0)}%).`;
    }
  }

  return {
    confidenceLevel,
    confidenceLabel,
    statusBanner,
    mode: settings.mode,
    anchorTrialId: anchor?.id ?? null,
    anchorTrialNumber: anchor?.trialNumber ?? null,
    anchorReplicateCount: replicateCount,
    anchorCompositeScore: anchorMeasuredScore,
    anchorInSpecCount,
    totalTargets: job.outputs.length,
    currentParams,
    recommendedParams,
    deltas,
    predictedCompositeScore: recEval.compositeDesirability,
    predictedPenalizedScore: recEval.penalizedScore,
    defectRisk: recEval.defectRisk,
    defectWarning: recEval.defectWarning,
    predictions: recEval.predictions,
    rationale,
    singleMoveAlternatives: singleAlternatives.slice(0, 3),
    modelSummaries,
    bestCleanTrialId: bestClean?.id ?? null,
    bestCleanTrialNumber: bestClean?.trialNumber ?? null,
  };
}

export function evaluateWhatIf(
  job: MoldingJob,
  candidateParams: Record<string, number>
): EvaluatedPoint {
  const { activeParams, activeTrials, defectiveTrials, models } = fitJobModels(job);
  const { anchor, replicateCount } = selectAnchorTrial(activeTrials, job.outputs, activeParams);
  const baseline = buildBaselineParams(activeParams, anchor);
  const anchorOffsets = computeAnchorOffsets(
    anchor,
    replicateCount,
    baseline,
    job.outputs,
    models,
    activeTrials.length
  );
  return evaluateCandidate(
    candidateParams,
    models,
    job.outputs,
    defectiveTrials,
    activeParams,
    anchor,
    anchorOffsets
  );
}

export function computeResponseSlice(
  job: MoldingJob,
  paramId: string,
  outputId: string,
  baselineParams: Record<string, number>,
  steps = 41
): ResponseSlicePoint[] {
  const param = job.parameters.find((p) => p.id === paramId);
  const output = job.outputs.find((o) => o.id === outputId);
  if (!param || !output) return [];

  const { activeParams, activeTrials, models } = fitJobModels(job);
  const model = models[outputId];
  if (!model) return [];

  const { anchor, replicateCount } = selectAnchorTrial(activeTrials, job.outputs, activeParams);
  const anchorBaseline = buildBaselineParams(activeParams, anchor);
  const anchorOffsets = computeAnchorOffsets(
    anchor,
    replicateCount,
    anchorBaseline,
    job.outputs,
    models,
    activeTrials.length
  );
  const offset = anchorOffsets[outputId] ?? 0;

  const nonNegative = NON_NEGATIVE_CATEGORIES.has(output.category);
  const points: ResponseSlicePoint[] = [];
  for (let i = 0; i < steps; i++) {
    const val = param.min + (i / (steps - 1)) * (param.max - param.min);
    const pred = model.predict({ ...baselineParams, [paramId]: val });
    const shiftedMean = pred.mean + offset;
    const mean = nonNegative ? Math.max(0, shiftedMean) : shiftedMean;
    points.push({
      paramValue: val,
      predictedMean: mean,
      lowerBand: nonNegative ? Math.max(0, mean - pred.stdError) : mean - pred.stdError,
      upperBand: mean + pred.stdError,
    });
  }
  return points;
}

export function computeOperatingWindowGrid(
  job: MoldingJob,
  xParamId: string,
  yParamId: string,
  baselineParams: Record<string, number>,
  gridSize = 26
): HeatmapData | null {
  const xParam = job.parameters.find((p) => p.id === xParamId);
  const yParam = job.parameters.find((p) => p.id === yParamId);
  if (!xParam || !yParam || xParamId === yParamId) return null;

  const { activeParams, activeTrials, defectiveTrials, models } = fitJobModels(job);
  const { anchor, replicateCount } = selectAnchorTrial(activeTrials, job.outputs, activeParams);
  const anchorBaseline = buildBaselineParams(activeParams, anchor);
  const anchorOffsets = computeAnchorOffsets(
    anchor,
    replicateCount,
    anchorBaseline,
    job.outputs,
    models,
    activeTrials.length
  );

  const xValues: number[] = [];
  const yValues: number[] = [];
  for (let i = 0; i < gridSize; i++) {
    xValues.push(xParam.min + (i / (gridSize - 1)) * (xParam.max - xParam.min));
    yValues.push(yParam.min + (i / (gridSize - 1)) * (yParam.max - yParam.min));
  }

  const cells: HeatmapCell[][] = [];
  for (let yi = 0; yi < gridSize; yi++) {
    const row: HeatmapCell[] = [];
    for (let xi = 0; xi < gridSize; xi++) {
      const cand = {
        ...baselineParams,
        [xParamId]: xValues[xi],
        [yParamId]: yValues[yi],
      };
      const ev = evaluateCandidate(
        cand,
        models,
        job.outputs,
        defectiveTrials,
        activeParams,
        anchor,
        anchorOffsets
      );
      row.push({
        xValue: xValues[xi],
        yValue: yValues[yi],
        desirability: ev.compositeDesirability,
        penalizedScore: ev.penalizedScore,
        defectRisk: ev.defectRisk,
        inSpecAll: ev.predictions.length > 0 && ev.predictions.every((pr) => pr.inSpec),
      });
    }
    cells.push(row);
  }

  return {
    xParamId,
    yParamId,
    xValues,
    yValues,
    cells,
  };
}

export { normalizeParamValue };
