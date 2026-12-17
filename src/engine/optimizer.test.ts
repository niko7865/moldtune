import { describe, expect, it } from 'vitest';
import { createDefaultParameters } from '../data/presets';
import { SAMPLE_JOBS } from '../data/sampleJobs';
import { MoldingJob } from '../types/molding';
import { runOptimization } from './optimizer';

describe('hybrid molding optimizer', () => {
  it('recommends increasing hold pressure or hold time on cold-start underweight + sink marks', () => {
    const baseJob: MoldingJob = {
      id: 'cold-start-test',
      name: 'Cold Start',
      partNumber: 'P-1',
      resinId: 'ABS',
      machineName: 'Press 1',
      notes: '',
      createdAt: '',
      updatedAt: '',
      parameters: createDefaultParameters().slice(0, 4).map((p) => ({ ...p, active: true })),
      outputs: [
        {
          id: 'part_weight',
          name: 'Part Weight',
          shortName: 'Weight',
          category: 'part_weight',
          quantity: 'weight',
          goal: 'target',
          target: 42.5,
          tolerance: 0.15,
          weight: 1,
        },
      ],
      trials: [
        {
          id: 't1',
          trialNumber: 1,
          timestamp: '',
          params: { hold_pressure: 500, hold_time: 4.5, melt_temp: 230, mold_temp: 60 },
          outputs: { part_weight: 41.6 },
          defects: ['sink_marks'],
          notes: '',
        },
      ],
    };

    const rec = runOptimization(baseJob, { mode: 'single', maxStepFraction: 0.25 });
    expect(rec.confidenceLevel).toBe('heuristic');
    const changed = Object.entries(rec.deltas).filter(([, d]) => Math.abs(d) > 1e-6);
    expect(changed.length).toBe(1);
    const [changedParamId, delta] = changed[0];
    expect(['hold_pressure', 'hold_time']).toContain(changedParamId);
    expect(delta).toBeGreaterThan(0);
  });

  it('recovers away from flash boundary by backing off pressure/temp', () => {
    const flashJob: MoldingJob = {
      id: 'flash-test',
      name: 'Flash Recovery',
      partNumber: 'P-2',
      resinId: 'PP',
      machineName: 'Press 2',
      notes: '',
      createdAt: '',
      updatedAt: '',
      parameters: createDefaultParameters().slice(0, 4).map((p) => ({ ...p, active: true })),
      outputs: [
        {
          id: 'part_weight',
          name: 'Part Weight',
          shortName: 'Weight',
          category: 'part_weight',
          quantity: 'weight',
          goal: 'target',
          target: 11.4,
          tolerance: 0.1,
          weight: 1,
        },
      ],
      trials: [
        {
          id: 't1',
          trialNumber: 1,
          timestamp: '',
          params: { hold_pressure: 780, hold_time: 6.5, melt_temp: 245, mold_temp: 50 },
          outputs: { part_weight: 11.75 },
          defects: ['flash'],
          notes: '',
        },
      ],
    };

    const rec = runOptimization(flashJob, { mode: 'single', maxStepFraction: 0.25 });
    const changed = Object.entries(rec.deltas).filter(([, d]) => Math.abs(d) > 1e-6);
    expect(changed.length).toBe(1);
    const [paramId, delta] = changed[0];
    expect(['hold_pressure', 'melt_temp']).toContain(paramId);
    expect(delta).toBeLessThan(0);
  });

  it('solves Sample Job 1 (iterative ABS) toward 42.50 g within step & bounds constraints', () => {
    const absJob = SAMPLE_JOBS[0];
    const rec = runOptimization(absJob, { mode: 'single', maxStepFraction: 0.25 });
    expect(rec.anchorTrialNumber).toBe(3);

    const changed = Object.entries(rec.deltas).filter(([, d]) => Math.abs(d) > 1e-6);
    expect(changed.length).toBe(1);
    expect(rec.predictedCompositeScore).toBeGreaterThan(rec.anchorCompositeScore);
  });

  it('solves Sample Job 2 (batch PP) with R2 > 0.85 and predicts both targets in-spec and defect-free', () => {
    const ppJob = SAMPLE_JOBS[1];
    const rec = runOptimization(ppJob, { mode: 'multi', maxStepFraction: 0.4 });
    expect(rec.confidenceLevel).toBe('data_modeled');

    for (const summary of rec.modelSummaries) {
      expect(summary.r2).toBeGreaterThan(0.85);
    }

    expect(rec.defectRisk).toBeLessThan(0.35);
    for (const pred of rec.predictions) {
      expect(pred.inSpec).toBe(true);
    }
  });

  it('strictly enforces locked parameters, bounds, trust region, and stepSize snapping', () => {
    const ppJob: MoldingJob = JSON.parse(JSON.stringify(SAMPLE_JOBS[1])) as MoldingJob;
    // Lock hold_pressure and melt_temp
    ppJob.parameters = ppJob.parameters.map((p) =>
      p.id === 'hold_pressure' || p.id === 'melt_temp' ? { ...p, locked: true } : p
    );

    const maxStepFraction = 0.15;
    const rec = runOptimization(ppJob, { mode: 'multi', maxStepFraction });

    expect(rec.deltas['hold_pressure']).toBe(0);
    expect(rec.deltas['melt_temp']).toBe(0);

    for (const p of ppJob.parameters.filter((param) => param.active)) {
      const nextVal = rec.recommendedParams[p.id];
      const anchorVal = rec.currentParams[p.id];
      expect(nextVal).toBeGreaterThanOrEqual(p.min - 1e-9);
      expect(nextVal).toBeLessThanOrEqual(p.max + 1e-9);

      const maxAllowedDelta = (p.max - p.min) * maxStepFraction + 1e-6;
      expect(Math.abs(nextVal - anchorVal)).toBeLessThanOrEqual(maxAllowedDelta);

      // Step size snapping check
      const remainder = Math.abs(nextVal / p.stepSize - Math.round(nextVal / p.stepSize));
      expect(remainder).toBeLessThan(1e-6);
    }
  });
});
