import { describe, expect, it } from 'vitest';
import { createDefaultParameters } from '../data/presets';
import { MoldingJob } from '../types/molding';
import {
  autoMapColumns,
  buildTrialsFromParsedRows,
  computeBoundsToCoverTrials,
  detectUnitSystemFromHeaders,
  parseTabularText,
  planImport,
} from './csv';

function emptyJob(): MoldingJob {
  return {
    id: 'j',
    name: 'New job',
    partNumber: '',
    resinId: 'ABS',
    machineName: '',
    notes: '',
    createdAt: '',
    updatedAt: '',
    parameters: createDefaultParameters(),
    outputs: [
      {
        id: 'part_weight',
        name: 'Part Weight',
        shortName: 'Part Weight',
        category: 'part_weight',
        quantity: 'weight',
        goal: 'target',
        target: 25,
        tolerance: 0.15,
        weight: 1,
      },
    ],
    trials: [],
  };
}

const CSV = [
  '"Hold Pressure (Plastic pressure, psi)",Hold Time (s),Melt Temp (F),Mold Temp (F),Inj Speed (in/s),Cool Time (s),Flatness (in)',
  '100,7.0,460,110,3.4,35,0.13',
  '5000,0.5,410,80,3.3,42,0.14',
  '9000,0.3,460,60,3.2,24,0.12',
].join('\n');

describe('import planning for real-world spreadsheets', () => {
  it('detects US units from header unit labels', () => {
    expect(detectUnitSystemFromHeaders(parseTabularText(CSV).headers)).toBe('US');
    expect(detectUnitSystemFromHeaders(['Hold Pressure (bar)', 'Melt Temp (°C)', 'Weight (g)'])).toBe('SI');
    expect(detectUnitSystemFromHeaders(['Hold Pressure', 'Hold Time (s)'])).toBeNull();
  });

  it('turns an unmatched result column into a new result and drops the unused default', () => {
    const job = emptyJob();
    const parsed = parseTabularText(CSV);
    const maps = autoMapColumns(parsed.headers, job);
    expect(maps[6]).toEqual({ kind: 'newOutput' });

    const plan = planImport(job, parsed.headers, parsed.rows, maps, 'US');
    expect(plan.newOutputs).toHaveLength(1);
    expect(plan.newOutputs[0].category).toBe('warpage');
    expect(plan.newOutputs[0].goal).toBe('minimize');
    expect(plan.droppedOutputIds).toEqual(['part_weight']);
    expect(plan.paramsToActivate.sort()).toEqual(['cooling_time', 'injection_speed']);

    const built = buildTrialsFromParsedRows(parsed.rows, plan.mappings, plan.job, 'US', 1);
    expect(built.trials).toHaveLength(3);
    expect(built.skippedCount).toBe(0);
    expect(built.trials[0].outputs[plan.newOutputs[0].id]).toBeCloseTo(0.13 * 25.4, 6);
  });

  it('keeps existing results when the job already has trials', () => {
    const job = { ...emptyJob(), trials: [{ id: 'x', trialNumber: 1, timestamp: '', params: {}, outputs: { part_weight: 25 }, defects: [], notes: '' }] };
    const parsed = parseTabularText(CSV);
    const plan = planImport(job, parsed.headers, parsed.rows, autoMapColumns(parsed.headers, job), 'US');
    expect(plan.droppedOutputIds).toEqual([]);
  });

  it('reports widened bounds that cover the imported runs', () => {
    const job = emptyJob();
    const parsed = parseTabularText(CSV);
    const plan = planImport(job, parsed.headers, parsed.rows, autoMapColumns(parsed.headers, job), 'US');
    const built = buildTrialsFromParsedRows(parsed.rows, plan.mappings, plan.job, 'US', 1);
    const changes = computeBoundsToCoverTrials(plan.job.parameters, built.trials);
    // Hold time 0.3 s is below the 1.5 s default minimum; max stays at 14 s
    expect(changes.hold_time.min).toBeCloseTo(0.3, 6);
    expect(changes.hold_time.max).toBe(14);
    // Hold pressure 100 psi (~6.9 bar) is below the 300 bar default minimum
    expect(changes.hold_pressure.min).toBeLessThan(10);
  });
});
