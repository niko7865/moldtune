import {
  ProcessParameter,
  SensitivityItem,
  TargetOutput,
  TrialFitResidual,
  TrialRun,
} from '../types/molding';
import { dot, invertMatrix, matMul, matVecMul, transpose } from './linalg';

export const NON_NEGATIVE_CATEGORIES = new Set(['part_weight', 'dimension', 'warpage', 'cycle_time']);

const LAMBDA_GRID = [0.005, 0.02, 0.08, 0.3, 1.0, 3.0];

export interface FittedTargetModel {
  outputId: string;
  outputName: string;
  modelType: 'constant' | 'linear' | 'quadratic';
  sampleCount: number;
  r2: number;
  mae: number;
  rmse: number;
  loocvRmse: number;
  selectedLambda: number;
  variedParamIds: string[];
  /** Centroid of training points in normalized [-1, 1] space */
  centroidZ: Record<string, number>;
  /** Observed mean of output */
  meanY: number;
  /** Observed std of output */
  stdY: number;
  sensitivities: SensitivityItem[];
  trialResiduals: TrialFitResidual[];
  /** Pooled run-to-run standard deviation from repeated settings (null when no repeats) */
  pureErrorSd: number | null;
  /** Degrees of freedom behind pureErrorSd (sum of repeats minus groups) */
  pureErrorDf: number;
  /** Ids of varied parameters that received a squared (curvature) term */
  curvatureParamIds: string[];
  predict: (paramsSi: Record<string, number>) => { mean: number; stdError: number };
}

export function normalizeParamValue(value: number, param: ProcessParameter): number {
  const span = param.max - param.min;
  if (span <= 1e-12) return 0;
  const mid = (param.min + param.max) / 2;
  return (value - mid) / (span / 2);
}

export function denormalizeParamValue(z: number, param: ProcessParameter): number {
  const span = param.max - param.min;
  if (span <= 1e-12) return param.min;
  const mid = (param.min + param.max) / 2;
  return mid + z * (span / 2);
}

function buildDesignRow(
  zValues: number[],
  kind: 'linear' | 'quadratic',
  quadIdx: number[] = []
): number[] {
  if (kind === 'linear') {
    return [1, ...zValues];
  }
  return [1, ...zValues, ...quadIdx.map((i) => zValues[i] * zValues[i])];
}

/** Settings key used to recognise repeated runs (same values for every active parameter). */
export function settingsKey(trial: TrialRun, params: ProcessParameter[]): string {
  return params
    .map((p) => {
      const v = trial.params[p.id];
      return Number.isFinite(v) ? (Math.round(v * 1e6) / 1e6).toString() : 'NA';
    })
    .join('|');
}

/** Pooled within-group standard deviation of y across groups of repeated settings. */
export function computePureError(
  trials: TrialRun[],
  params: ProcessParameter[],
  outputId: string
): { sd: number | null; df: number; groupCount: number } {
  const groups = new Map<string, number[]>();
  for (const t of trials) {
    const y = t.outputs[outputId];
    if (!Number.isFinite(y)) continue;
    const key = settingsKey(t, params);
    const arr = groups.get(key);
    if (arr) arr.push(y);
    else groups.set(key, [y]);
  }
  let ss = 0;
  let df = 0;
  let groupCount = 0;
  for (const ys of groups.values()) {
    if (ys.length < 2) continue;
    groupCount++;
    const m = ys.reduce((a, b) => a + b, 0) / ys.length;
    ss += ys.reduce((a, v) => a + (v - m) * (v - m), 0);
    df += ys.length - 1;
  }
  return { sd: df > 0 ? Math.sqrt(ss / df) : null, df, groupCount };
}

interface CandidateFit {
  kind: 'linear' | 'quadratic';
  quadIdx: number[];
  lambda: number;
  k: number;
  beta: number[];
  sse: number;
  rmse: number;
  mae: number;
  r2: number;
  loocvRmse: number;
  yHat: number[];
  residuals: number[];
  leverages: number[];
  looResiduals: number[];
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function evaluateRidgeCandidate(
  X: number[][],
  y: number[],
  kind: 'linear' | 'quadratic',
  lambda: number,
  meanY: number,
  quadIdx: number[] = []
): CandidateFit | null {
  const n = X.length;
  const k = X[0].length;
  const Xt = transpose(X);
  const XtX = matMul(Xt, X);

  // CRITICAL: Do NOT regularize the intercept column (index 0)
  for (let i = 1; i < k; i++) {
    XtX[i][i] += lambda;
  }

  const M = invertMatrix(XtX);
  if (!M) return null;

  const Xty = matVecMul(Xt, y);
  const beta = matVecMul(M, Xty);
  if (beta.some((v) => !Number.isFinite(v))) return null;

  const yHat = matVecMul(X, beta);

  let sse = 0;
  let sae = 0;
  let sst = 0;
  let looSse = 0;
  const residuals: number[] = new Array(n);
  const leverages: number[] = new Array(n);
  const looResiduals: number[] = new Array(n);

  for (let i = 0; i < n; i++) {
    const resid = y[i] - yHat[i];
    sse += resid * resid;
    sae += Math.abs(resid);
    const dev = y[i] - meanY;
    sst += dev * dev;

    // Exact Ridge LOOCV via hat matrix diagonal: h_i = x_i^T M x_i
    const Mx = matVecMul(M, X[i]);
    const h = Math.min(0.9999, Math.max(0, dot(X[i], Mx)));
    const looResid = resid / Math.max(1 - h, 1e-4);
    looSse += looResid * looResid;

    residuals[i] = resid;
    leverages[i] = h;
    looResiduals[i] = looResid;
  }

  const rmse = Math.sqrt(sse / n);
  const mae = sae / n;
  const loocvRmse = Math.sqrt(looSse / n);
  const r2 = sst > 1e-12 ? Math.max(0, 1 - sse / sst) : 1;

  return {
    kind,
    quadIdx,
    lambda,
    k,
    beta,
    sse,
    rmse,
    mae,
    r2,
    loocvRmse,
    yHat,
    residuals,
    leverages,
    looResiduals,
  };
}

export function fitRidgeModel(
  trials: TrialRun[],
  activeParams: ProcessParameter[],
  output: TargetOutput
): FittedTargetModel {
  const validTrials = trials.filter(
    (t) => !t.excluded && Number.isFinite(t.outputs[output.id])
  );
  const n = validTrials.length;

  const paramMap = new Map(activeParams.map((p) => [p.id, p]));

  // Fallback for 0 trials
  if (n === 0) {
    return {
      outputId: output.id,
      outputName: output.name,
      modelType: 'constant',
      sampleCount: 0,
      r2: 0,
      mae: 0,
      rmse: 0,
      loocvRmse: output.tolerance,
      selectedLambda: 0,
      variedParamIds: [],
      centroidZ: {},
      meanY: output.target,
      stdY: 0,
      sensitivities: [],
      trialResiduals: [],
      pureErrorSd: null,
      pureErrorDf: 0,
      curvatureParamIds: [],
      predict: () => ({ mean: output.target, stdError: output.tolerance }),
    };
  }

  const y = validTrials.map((t) => t.outputs[output.id]);
  const meanY = y.reduce((s, v) => s + v, 0) / n;
  const varianceY = y.reduce((s, v) => s + (v - meanY) * (v - meanY), 0) / n;
  const stdY = Math.sqrt(varianceY);

  // Identify parameters that actually varied across valid trials
  const variedParams: ProcessParameter[] = [];
  const centroidZ: Record<string, number> = {};

  for (const param of activeParams) {
    const vals = validTrials.map((t) => {
      const v = t.params[param.id];
      return Number.isFinite(v) ? v : (param.min + param.max) / 2;
    });
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const zVals = vals.map((v) => normalizeParamValue(v, param));
    centroidZ[param.id] = zVals.reduce((s, z) => s + z, 0) / n;

    if (maxV - minV > 1e-6) {
      variedParams.push(param);
    }
  }

  const p = variedParams.length;

  if (n < 2 || p === 0) {
    return {
      outputId: output.id,
      outputName: output.name,
      modelType: 'constant',
      sampleCount: n,
      r2: 0,
      mae: stdY * 0.8,
      rmse: stdY,
      loocvRmse: Math.max(stdY, output.tolerance * 0.5),
      selectedLambda: 0,
      variedParamIds: [],
      centroidZ,
      meanY,
      stdY,
      sensitivities: [],
      trialResiduals: [],
      pureErrorSd: null,
      pureErrorDf: 0,
      curvatureParamIds: [],
      predict: () => ({ mean: meanY, stdError: Math.max(stdY, output.tolerance * 0.5) }),
    };
  }

  const zMatrix: number[][] = validTrials.map((t) =>
    variedParams.map((param) => {
      const raw = t.params[param.id];
      const val = Number.isFinite(raw) ? raw : (param.min + param.max) / 2;
      return normalizeParamValue(val, param);
    })
  );

  // Fit Ridge Linear across lambda grid
  const XLinear = zMatrix.map((row) => buildDesignRow(row, 'linear'));
  let bestLinear: CandidateFit | null = null;
  for (const lambda of LAMBDA_GRID) {
    const cand = evaluateRidgeCandidate(XLinear, y, 'linear', lambda, meanY);
    if (cand && (!bestLinear || cand.loocvRmse < bestLinear.loocvRmse)) {
      bestLinear = cand;
    }
  }

  // Check if Quadratic curvature is statistically justified. Only parameters run at
  // 3+ distinct levels can support a squared term; 2-level parameters stay linear
  // without blocking curvature on the others.
  let bestModel = bestLinear;
  const quadIdx: number[] = [];
  variedParams.forEach((_, idx) => {
    const sorted = [...zMatrix.map((r) => r[idx])].sort((a, b) => a - b);
    let distinct = 1;
    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] - sorted[i - 1] > 1e-4) distinct++;
    }
    if (distinct >= 3) quadIdx.push(idx);
  });

  if (bestLinear && quadIdx.length > 0 && n >= Math.max(7, p + quadIdx.length + 3)) {
    const XQuad = zMatrix.map((row) => buildDesignRow(row, 'quadratic', quadIdx));
    let bestQuad: CandidateFit | null = null;
    for (const lambda of LAMBDA_GRID) {
      const cand = evaluateRidgeCandidate(XQuad, y, 'quadratic', lambda, meanY, quadIdx);
      if (cand && (!bestQuad || cand.loocvRmse < bestQuad.loocvRmse)) {
        bestQuad = cand;
      }
    }
    // Upgrade to quadratic only if LOOCV RMSE improves by >= 5%
    if (bestQuad && bestQuad.loocvRmse <= bestLinear.loocvRmse * 0.95) {
      bestModel = bestQuad;
    }
  }

  if (!bestModel) {
    return {
      outputId: output.id,
      outputName: output.name,
      modelType: 'constant',
      sampleCount: n,
      r2: 0,
      mae: stdY,
      rmse: stdY,
      loocvRmse: Math.max(stdY, output.tolerance * 0.5),
      selectedLambda: 0,
      variedParamIds: [],
      centroidZ,
      meanY,
      stdY,
      sensitivities: [],
      trialResiduals: [],
      pureErrorSd: null,
      pureErrorDf: 0,
      curvatureParamIds: [],
      predict: () => ({ mean: meanY, stdError: Math.max(stdY, output.tolerance * 0.5) }),
    };
  }

  const chosen = bestModel;
  const variedIds = variedParams.map((vp) => vp.id);

  // Compute robust residual scale (resistant to single-outlier masking) and per-trial diagnostics
  const absResids = chosen.residuals.map(Math.abs);
  const madScale = 1.4826 * median(absResids);
  const sortedSq = [...chosen.residuals.map((r) => r * r)].sort((a, b) => a - b);
  const trimmedRmse =
    n > 2
      ? Math.sqrt(sortedSq.slice(0, n - 1).reduce((a, b) => a + b, 0) / (n - 1))
      : chosen.rmse;
  const robustScale = Math.max(madScale, trimmedRmse, output.tolerance * 0.2, 1e-9);
  const mse = Math.max(
    chosen.sse / Math.max(1, n - chosen.k),
    Math.pow(output.tolerance * 0.1, 2),
    1e-12
  );

  const trialResiduals: TrialFitResidual[] = validTrials.map((trial, i) => {
    const residual = chosen.residuals[i];
    const h = chosen.leverages[i];
    const looResidual = chosen.looResiduals[i];
    const studentizedResidual = looResidual / robustScale;
    const cooksDistance =
      ((residual * residual) / (chosen.k * mse)) *
      (h / Math.max((1 - h) * (1 - h), 1e-6));

    return {
      trialId: trial.id,
      trialNumber: trial.trialNumber,
      observed: y[i],
      predicted: chosen.yHat[i],
      residual,
      leverage: h,
      looResidual,
      studentizedResidual,
      cooksDistance,
    };
  });

  const predictZ = (zVec: number[]): number => {
    const row = buildDesignRow(zVec, chosen.kind, chosen.quadIdx);
    return dot(row, chosen.beta);
  };

  const predict = (paramsSi: Record<string, number>): { mean: number; stdError: number } => {
    const zVec = variedParams.map((param) => {
      const raw = paramsSi[param.id];
      const val = Number.isFinite(raw) ? raw : denormalizeParamValue(centroidZ[param.id] ?? 0, param);
      return normalizeParamValue(val, param);
    });
    const rawMean = predictZ(zVec);
    // Physical outputs (weight, dimensions, flatness, cycle time) cannot go negative;
    // a curved model extrapolating past zero would otherwise look like a perfect result.
    const mean = NON_NEGATIVE_CATEGORIES.has(output.category) ? Math.max(0, rawMean) : rawMean;

    // Distance from centroid of training cloud in normalized units
    let distSq = 0;
    for (let i = 0; i < variedParams.length; i++) {
      const dz = zVec[i] - (centroidZ[variedParams[i].id] ?? 0);
      distSq += dz * dz;
    }
    const rmsDist = Math.sqrt(distSq / variedParams.length);
    const baseErr = Math.max(chosen.loocvRmse, chosen.rmse);
    const stdError = baseErr * (1 + 0.35 * rmsDist);
    return { mean, stdError };
  };

  // Extract standardized parameter sensitivities around centroid
  const centroidVec = variedParams.map((vp) => centroidZ[vp.id] ?? 0);
  const rawEffects = variedParams.map((vp, idx) => {
    // Local slope around the data centroid. Not clamped to [-1, 1]: when trials sit
    // outside the configured bounds the centroid does too, and clamping collapsed the
    // span to ~0 and blew the slope up by orders of magnitude.
    const zLow = [...centroidVec];
    const zHigh = [...centroidVec];
    zLow[idx] = centroidVec[idx] - 0.5;
    zHigh[idx] = centroidVec[idx] + 0.5;
    const spanZ = zHigh[idx] - zLow[idx];
    // Full [-1, 1] normalized slope effect (delta over 1.0 unit of z = half full range)
    const slopePerZ = (predictZ(zHigh) - predictZ(zLow)) / spanZ;
    const spanSi = vp.max - vp.min;
    const zPerStep = spanSi > 1e-12 ? (2 * vp.stepSize) / spanSi : 0;
    const effectPerStepSi = slopePerZ * zPerStep;
    return {
      param: vp,
      slopePerZ,
      effectPerStepSi,
    };
  });

  const maxAbsSlope = Math.max(1e-12, ...rawEffects.map((e) => Math.abs(e.slopePerZ)));
  const totalAbsSlope = rawEffects.reduce((s, e) => s + Math.abs(e.slopePerZ), 0);

  const sensitivities: SensitivityItem[] = rawEffects
    .map((e) => ({
      paramId: e.param.id,
      paramName: e.param.name,
      shortName: e.param.shortName,
      signedImpact: Math.max(-1, Math.min(1, e.slopePerZ / maxAbsSlope)),
      importancePercent: totalAbsSlope > 1e-12 ? (Math.abs(e.slopePerZ) / totalAbsSlope) * 100 : 0,
      effectPerStepSi: e.effectPerStepSi,
    }))
    .sort((a, b) => Math.abs(b.signedImpact) - Math.abs(a.signedImpact));

  // Suppress unused import warning on paramMap if needed
  void paramMap;

  const pureError = computePureError(validTrials, activeParams, output.id);

  return {
    outputId: output.id,
    outputName: output.name,
    modelType: chosen.kind,
    sampleCount: n,
    r2: chosen.r2,
    mae: chosen.mae,
    rmse: chosen.rmse,
    loocvRmse: chosen.loocvRmse,
    selectedLambda: chosen.lambda,
    variedParamIds: variedIds,
    centroidZ,
    meanY,
    stdY,
    sensitivities,
    trialResiduals,
    pureErrorSd: pureError.sd,
    pureErrorDf: pureError.df,
    curvatureParamIds: chosen.kind === 'quadratic' ? chosen.quadIdx.map((i) => variedParams[i].id) : [],
    predict,
  };
}
