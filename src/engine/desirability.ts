import { ProcessParameter, TargetOutput, TrialRun } from '../types/molding';
import { normalizeParamValue } from './regression';

export function isTargetInSpec(value: number, target: TargetOutput): boolean {
  if (!Number.isFinite(value)) return false;
  const tol = Math.max(target.tolerance, 0);
  if (target.goal === 'target') {
    return Math.abs(value - target.target) <= tol + 1e-9;
  }
  if (target.goal === 'minimize') {
    return value <= target.target + tol + 1e-9;
  }
  return value >= target.target - tol - 1e-9;
}

/**
 * Smooth Derringer-Suich-inspired desirability in [0, 1].
 * Scores 0.85..1.00 inside tolerance and decays smoothly via exponential tail outside spec
 * so optimization gradients remain informative even far from target.
 */
export function computeTargetDesirability(value: number, target: TargetOutput): number {
  if (!Number.isFinite(value)) return 0;
  const tol = Math.max(target.tolerance, 1e-6);

  if (target.goal === 'target') {
    const u = Math.abs(value - target.target) / tol;
    if (u <= 1) {
      return 0.85 + 0.15 * (1 - u * u);
    }
    return 0.85 * Math.exp(-0.75 * (u - 1));
  }

  if (target.goal === 'minimize') {
    if (value <= target.target) {
      // Bonus inside ideal region
      const bonus = Math.min(1, (target.target - value) / (2 * tol));
      return 0.92 + 0.08 * bonus;
    }
    const u = (value - target.target) / tol;
    if (u <= 1) {
      return 0.85 + 0.07 * (1 - u);
    }
    return 0.85 * Math.exp(-0.75 * (u - 1));
  }

  // maximize
  if (value >= target.target) {
    const bonus = Math.min(1, (value - target.target) / (2 * tol));
    return 0.92 + 0.08 * bonus;
  }
  const u = (target.target - value) / tol;
  if (u <= 1) {
    return 0.85 + 0.07 * (1 - u);
  }
  return 0.85 * Math.exp(-0.75 * (u - 1));
}

export function computeCompositeDesirability(
  scoresByOutputId: Record<string, number>,
  outputs: TargetOutput[]
): number {
  if (outputs.length === 0) return 0;
  let logSum = 0;
  let weightSum = 0;
  for (const out of outputs) {
    const w = Math.max(out.weight, 0.05);
    const d = Math.max(1e-6, Math.min(1, scoresByOutputId[out.id] ?? 1e-6));
    logSum += w * Math.log(d);
    weightSum += w;
  }
  if (weightSum <= 0) return 0;
  return Math.exp(logSum / weightSum);
}

export interface DefectRiskResult {
  risk: number;
  nearestDefectTrial?: TrialRun;
  warning: string | null;
}

/**
 * Evaluates soft avoidance risk in [0, 1] near historical defective trials,
 * plus directional boundary guardrails for flash (excess pressure/temp) and short_shot.
 */
export function computeDefectRisk(
  candidateParams: Record<string, number>,
  defectiveTrials: TrialRun[],
  activeParams: ProcessParameter[]
): DefectRiskResult {
  if (defectiveTrials.length === 0 || activeParams.length === 0) {
    return { risk: 0, warning: null };
  }

  let maxRisk = 0;
  let nearestTrial: TrialRun | undefined;

  for (const bad of defectiveTrials) {
    let distSq = 0;
    let count = 0;
    for (const p of activeParams) {
      const cVal = candidateParams[p.id];
      const bVal = bad.params[p.id];
      if (!Number.isFinite(cVal) || !Number.isFinite(bVal)) continue;
      const dz = normalizeParamValue(cVal, p) - normalizeParamValue(bVal, p);
      distSq += dz * dz;
      count++;
    }
    if (count === 0) continue;
    const rmsDist = Math.sqrt(distSq / count);
    let trialRisk = Math.exp(-(rmsDist * rmsDist) / (2 * 0.22 * 0.22));

    // Directional guardrails for key boundary defects
    if (bad.defects.includes('flash')) {
      const hpParam = activeParams.find((p) => p.id === 'hold_pressure');
      const meltParam = activeParams.find((p) => p.id === 'melt_temp');
      const cHp = hpParam ? candidateParams[hpParam.id] : undefined;
      const bHp = hpParam ? bad.params[hpParam.id] : undefined;
      const cMelt = meltParam ? candidateParams[meltParam.id] : undefined;
      const bMelt = meltParam ? bad.params[meltParam.id] : undefined;

      const hpAboveOrNear =
        cHp !== undefined && bHp !== undefined && cHp >= bHp - (hpParam!.max - hpParam!.min) * 0.04;
      const meltNotMuchLower =
        cMelt === undefined || bMelt === undefined || cMelt >= bMelt - (meltParam!.max - meltParam!.min) * 0.1;

      if (hpAboveOrNear && meltNotMuchLower) {
        trialRisk = Math.max(trialRisk, 0.85);
      }
    }

    if (bad.defects.includes('short_shot')) {
      const hpParam = activeParams.find((p) => p.id === 'hold_pressure');
      const meltParam = activeParams.find((p) => p.id === 'melt_temp');
      const cHp = hpParam ? candidateParams[hpParam.id] : undefined;
      const bHp = hpParam ? bad.params[hpParam.id] : undefined;
      const cMelt = meltParam ? candidateParams[meltParam.id] : undefined;
      const bMelt = meltParam ? bad.params[meltParam.id] : undefined;

      const hpBelowOrNear =
        cHp !== undefined && bHp !== undefined && cHp <= bHp + (hpParam!.max - hpParam!.min) * 0.04;
      const meltNotMuchHigher =
        cMelt === undefined || bMelt === undefined || cMelt <= bMelt + (meltParam!.max - meltParam!.min) * 0.1;

      if (hpBelowOrNear && meltNotMuchHigher) {
        trialRisk = Math.max(trialRisk, 0.85);
      }
    }

    if (trialRisk > maxRisk) {
      maxRisk = trialRisk;
      nearestTrial = bad;
    }
  }

  const clampedRisk = Math.max(0, Math.min(1, maxRisk));
  let warning: string | null = null;
  if (clampedRisk >= 0.45 && nearestTrial) {
    warning = `Close to Trial #${nearestTrial.trialNumber} (${nearestTrial.defects
      .map((d) => d.replace('_', ' '))
      .join(', ')}) boundary.`;
  }

  return {
    risk: clampedRisk,
    nearestDefectTrial: nearestTrial,
    warning,
  };
}

export function penalizedObjective(compositeDesirability: number, defectRisk: number): number {
  return compositeDesirability * (1 - 0.85 * Math.max(0, Math.min(1, defectRisk)));
}
