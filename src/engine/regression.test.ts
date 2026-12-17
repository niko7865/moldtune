import { describe, expect, it } from 'vitest';
import { createDefaultParameters } from '../data/presets';
import { TargetOutput, TrialRun } from '../types/molding';
import { fitRidgeModel, normalizeParamValue } from './regression';

function makeOutput(): TargetOutput {
  return {
    id: 'part_weight',
    name: 'Part Weight',
    shortName: 'Weight',
    category: 'part_weight',
    quantity: 'weight',
    goal: 'target',
    target: 40,
    tolerance: 0.2,
    weight: 1,
  };
}

describe('fitRidgeModel', () => {
  it('recovers a synthetic linear response accurately and preserves large constant intercept', () => {
    const params = createDefaultParameters().slice(0, 2); // hold_pressure [300..1100], hold_time [1.5..14]
    const output = makeOutput();

    const rawPoints = [
      [400, 3],
      [500, 8],
      [700, 4],
      [850, 9],
      [950, 5],
      [650, 11],
      [1000, 12],
    ];

    const trials: TrialRun[] = rawPoints.map(([hp, ht], idx) => {
      const z1 = normalizeParamValue(hp, params[0]);
      const z2 = normalizeParamValue(ht, params[1]);
      // Huge intercept (1000) tests that intercept is NOT shrunk by Ridge penalty
      const y = 1000 + 2.4 * z1 - 1.1 * z2;
      return {
        id: `t-${idx}`,
        trialNumber: idx + 1,
        timestamp: '',
        params: { hold_pressure: hp, hold_time: ht },
        outputs: { part_weight: y },
        defects: [],
        notes: '',
      };
    });

    const model = fitRidgeModel(trials, params, output);
    expect(model.modelType).toBe('linear');
    expect(model.r2).toBeGreaterThan(0.995);
    expect(model.rmse).toBeLessThan(0.05);

    const pred = model.predict({ hold_pressure: 700, hold_time: 7.75 });
    const z1 = normalizeParamValue(700, params[0]);
    const z2 = normalizeParamValue(7.75, params[1]);
    const truth = 1000 + 2.4 * z1 - 1.1 * z2;
    expect(pred.mean).toBeCloseTo(truth, 1);

    // Sensitivity sign check: hold_pressure positive, hold_time negative
    const hpSens = model.sensitivities.find((s) => s.paramId === 'hold_pressure')!;
    const htSens = model.sensitivities.find((s) => s.paramId === 'hold_time')!;
    expect(hpSens.signedImpact).toBeGreaterThan(0.5);
    expect(htSens.signedImpact).toBeLessThan(-0.2);
  });

  it('automatically upgrades to quadratic when strong curvature exists and n >= 7 with 3+ levels', () => {
    const params = [createDefaultParameters()[0]]; // hold_pressure only
    const output = makeOutput();

    const hps = [350, 450, 550, 650, 700, 800, 900, 1000, 1080];
    const trials: TrialRun[] = hps.map((hp, idx) => {
      const z = normalizeParamValue(hp, params[0]);
      const y = 42.0 - 2.5 * z * z + 0.3 * z;
      return {
        id: `q-${idx}`,
        trialNumber: idx + 1,
        timestamp: '',
        params: { hold_pressure: hp },
        outputs: { part_weight: y },
        defects: [],
        notes: '',
      };
    });

    const model = fitRidgeModel(trials, params, output);
    expect(model.modelType).toBe('quadratic');
    expect(model.r2).toBeGreaterThan(0.99);
    // Peak near mid-range z ~ 0.06 -> hp ~ 724 -> y ~ 42.009
    const peakPred = model.predict({ hold_pressure: 720 });
    expect(peakPred.mean).toBeCloseTo(42.0, 1);
  });

  it('remains numerically stable on underdetermined and collinear small datasets (n=2, 3)', () => {
    const params = createDefaultParameters().slice(0, 3); // 3 parameters
    const output = makeOutput();

    // Only 2 trials with 3 varied parameters (underdetermined)
    const trials: TrialRun[] = [
      {
        id: 'u1',
        trialNumber: 1,
        timestamp: '',
        params: { hold_pressure: 500, hold_time: 4, melt_temp: 210 },
        outputs: { part_weight: 39.2 },
        defects: [],
        notes: '',
      },
      {
        id: 'u2',
        trialNumber: 2,
        timestamp: '',
        params: { hold_pressure: 600, hold_time: 6, melt_temp: 230 },
        outputs: { part_weight: 40.1 },
        defects: [],
        notes: '',
      },
    ];

    const model = fitRidgeModel(trials, params, output);
    expect(model.modelType).toBe('linear');
    const pred = model.predict({ hold_pressure: 550, hold_time: 5, melt_temp: 220 });
    expect(Number.isFinite(pred.mean)).toBe(true);
    expect(pred.mean).toBeCloseTo(39.65, 2);
  });
});
