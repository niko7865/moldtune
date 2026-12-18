import { describe, expect, it } from 'vitest';
import { createDefaultParameters } from '../data/presets';
import { MoldingJob, TargetOutput, TrialRun } from '../types/molding';
import { evaluateCandidate, evaluateWhatIf, runOptimization } from './optimizer';
import { computePureError, fitRidgeModel } from './regression';

/**
 * Synthetic data shaped like real shop-floor history (not real measurements):
 * - a hold-pressure sweep with a curved (convex) flatness response
 * - melt temp run at only two levels
 * - a large block of repeated runs at one setting with run-to-run scatter, including one lucky low shot
 * - many values outside the default parameter bounds
 */
const FLATNESS: TargetOutput = {
  id: 'flatness',
  name: 'Flatness',
  shortName: 'Flatness',
  category: 'warpage',
  quantity: 'distance',
  goal: 'minimize',
  target: 2.5,
  tolerance: 1.25,
  weight: 1,
};

function buildJob(): MoldingJob {
  const parameters = createDefaultParameters().map((p) => ({
    ...p,
    active: ['hold_pressure', 'hold_time', 'melt_temp', 'mold_temp'].includes(p.id),
  }));
  // Defaults: hold_pressure 300..1100 bar, hold_time 1.5..14 s, mold_temp 20..85 °C

  const trials: TrialRun[] = [];
  let n = 1;
  const add = (hp: number, ht: number, melt: number, mold: number, y: number) =>
    trials.push({
      id: `t${n}`,
      trialNumber: n++,
      timestamp: '',
      params: { hold_pressure: hp, hold_time: ht, melt_temp: melt, mold_temp: mold },
      outputs: { flatness: y },
      defects: [],
      notes: '',
    });

  // Curved hold-pressure sweep (many points below the 300 bar minimum and with hold time < 1.5 s)
  const curve = (hp: number) => 3 + 0.000012 * hp * hp;
  for (const hp of [5, 190, 380, 560, 750, 845]) add(hp, 7, 238, 43, curve(hp));
  // Two-level melt temp, short hold time, cold mold (below bounds)
  for (const hp of [190, 380, 560, 660]) add(hp, 0.5, 210, 27, curve(hp) - 0.4);
  // 12 repeats at one setting: mean ~4.0 with one lucky 2.2 shot
  const repeats = [4.1, 3.9, 4.3, 4.0, 4.4, 3.8, 4.2, 4.1, 3.9, 4.3, 4.0, 2.2];
  for (const y of repeats) add(660, 0.7, 238, 29, y);
  // A singleton that is genuinely decent
  add(190, 0.4, 210, 27, 2.8);
  return {
    id: 'job',
    name: 'Synthetic shop data',
    partNumber: '',
    resinId: 'ABS',
    machineName: '',
    notes: '',
    createdAt: '',
    updatedAt: '',
    parameters,
    outputs: [FLATNESS],
    trials,
  };
}

describe('real-world shaped data', () => {
  it('keeps sensitivities finite and sane when trials sit outside the configured bounds', () => {
    const job = buildJob();
    const model = fitRidgeModel(job.trials, job.parameters.filter((p) => p.active), FLATNESS);
    const yRange = Math.max(...job.trials.map((t) => t.outputs.flatness)) -
      Math.min(...job.trials.map((t) => t.outputs.flatness));
    for (const s of model.sensitivities) {
      expect(Number.isFinite(s.effectPerStepSi)).toBe(true);
      expect(Math.abs(s.effectPerStepSi)).toBeLessThan(yRange);
      expect(s.importancePercent).toBeLessThan(95);
    }
  });

  it('fits curvature for multi-level parameters even when another parameter has only two levels', () => {
    const job = buildJob();
    const model = fitRidgeModel(job.trials, job.parameters.filter((p) => p.active), FLATNESS);
    expect(model.modelType).toBe('quadratic');
    expect(model.curvatureParamIds).toContain('hold_pressure');
    expect(model.curvatureParamIds).not.toContain('melt_temp');
  });

  it('estimates run-to-run noise from repeated settings', () => {
    const job = buildJob();
    const pe = computePureError(job.trials, job.parameters.filter((p) => p.active), 'flatness');
    expect(pe.groupCount).toBeGreaterThanOrEqual(1);
    expect(pe.df).toBeGreaterThanOrEqual(11);
    expect(pe.sd).toBeGreaterThan(0.3);
    expect(pe.sd).toBeLessThan(1.0);
  });

  it('does not pick a single lucky shot out of a block of repeats as the anchor', () => {
    const job = buildJob();
    const rec = runOptimization(job, { mode: 'single', maxStepFraction: 0.25 });
    const lucky = job.trials.find((t) => t.outputs.flatness === 2.2)!;
    expect(rec.anchorTrialId).not.toBe(lucky.id);
    // The decent singleton (2.8) beats the repeat block mean (~3.9)
    expect(rec.anchorTrialNumber).toBe(job.trials[job.trials.length - 1].trialNumber);
  });

  it('reports the pooled mean when the anchor is a block of repeats', () => {
    const job = buildJob();
    job.trials = job.trials.filter((t) => t.trialNumber !== job.trials.length); // drop the singleton
    // make the repeat block the best option
    job.trials = job.trials.map((t) =>
      t.params.hold_time === 0.7 ? t : { ...t, outputs: { flatness: t.outputs.flatness + 3 } }
    );
    const rec = runOptimization(job, { mode: 'single', maxStepFraction: 0.25 });
    expect(rec.anchorReplicateCount).toBe(12);
    const pooledMean = [4.1, 3.9, 4.3, 4.0, 4.4, 3.8, 4.2, 4.1, 3.9, 4.3, 4.0, 2.2].reduce((a, b) => a + b) / 12;
    expect(rec.predictions[0].anchorValue).toBeCloseTo(pooledMean, 6);
    expect(rec.statusBanner).toContain('mean of 12 repeats');
  });

  it('never silently clips the anchor settings to the configured bounds', () => {
    const job = buildJob();
    const rec = runOptimization(job, { mode: 'single', maxStepFraction: 0.25 });
    const anchorTrial = job.trials.find((t) => t.id === rec.anchorTrialId)!;
    for (const p of job.parameters.filter((x) => x.active)) {
      expect(rec.currentParams[p.id]).toBeCloseTo(anchorTrial.params[p.id], 9);
    }
  });

  it('does not recommend a move predicted worse than the measured anchor', () => {
    const job = buildJob();
    for (const mode of ['single', 'multi'] as const) {
      const rec = runOptimization(job, { mode, maxStepFraction: 0.25 });
      const moved = Object.values(rec.deltas).some((d) => Math.abs(d) > 1e-9);
      if (moved) {
        expect(rec.predictedPenalizedScore).toBeGreaterThanOrEqual(rec.anchorCompositeScore - 1e-6);
      }
    }
  });

  it('never predicts a negative flatness', () => {
    const job = buildJob();
    const model = fitRidgeModel(job.trials, job.parameters.filter((p) => p.active), FLATNESS);
    for (const hp of [0, 300, 1500]) {
      for (const ht of [0, 20]) {
        const pred = model.predict({ hold_pressure: hp, hold_time: ht, melt_temp: 300, mold_temp: 0 });
        expect(pred.mean).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('keeps model-driven moves close to the range that was actually run', () => {
    const job = buildJob();
    for (const mode of ['single', 'multi'] as const) {
      const rec = runOptimization(job, { mode, maxStepFraction: 1 });
      for (const p of job.parameters.filter((x) => x.active)) {
        const vals = job.trials.map((t) => t.params[p.id]);
        const margin = (p.max - p.min) * 0.1 + 1e-9;
        expect(rec.recommendedParams[p.id]).toBeGreaterThanOrEqual(Math.min(...vals) - margin);
        expect(rec.recommendedParams[p.id]).toBeLessThanOrEqual(Math.max(...vals) + margin);
      }
    }
  });

  it('never returns a negative physical prediction after adding a negative anchorOffset', () => {
    const job = buildJob();
    const activeParams = job.parameters.filter((p) => p.active);
    const model = fitRidgeModel(job.trials, activeParams, FLATNESS);
    const ev = evaluateCandidate(
      { hold_pressure: 5, hold_time: 7, melt_temp: 238, mold_temp: 43 },
      { flatness: model },
      [FLATNESS],
      [],
      activeParams,
      job.trials[0],
      { flatness: -100 }
    );
    expect(ev.predictions[0].predictedMean).toBe(0);
  });

  it('keeps Optimize and What-If predictions consistent using the same anchor bias offset', () => {
    const job = buildJob();
    const rec = runOptimization(job, { mode: 'multi', maxStepFraction: 0.25 });
    const whatIf = evaluateWhatIf(job, rec.recommendedParams);
    expect(whatIf.predictions[0].predictedMean).toBeCloseTo(
      rec.predictions[0].predictedMean,
      9
    );
  });
});
