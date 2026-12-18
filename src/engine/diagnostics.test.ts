import { describe, expect, it } from 'vitest';
import { createDefaultParameters } from '../data/presets';
import { SAMPLE_JOBS } from '../data/sampleJobs';
import { MoldingJob, TrialRun } from '../types/molding';
import { autoMapColumns, buildTrialsFromParsedRows, parseTabularText } from '../utils/csv';
import { auditImportPreview, checkExtrapolation, runDataHealthAudit } from './diagnostics';
import { runOptimization } from './optimizer';
import { normalizeParamValue } from './regression';

function makeSyntheticJob(
  trials: TrialRun[],
  paramIds: string[] = ['hold_pressure', 'hold_time'],
  overrides?: Partial<MoldingJob>
): MoldingJob {
  const params = createDefaultParameters().map((p) => ({
    ...p,
    active: paramIds.includes(p.id),
  }));
  return {
    id: 'syn-job',
    name: 'Synthetic Test Job',
    partNumber: 'SYN-01',
    resinId: 'ABS',
    machineName: 'Test Press',
    notes: '',
    createdAt: '2026-12-15T00:00:00.000Z',
    updatedAt: '2026-12-15T00:00:00.000Z',
    parameters: params,
    outputs: [
      {
        id: 'part_weight',
        name: 'Part Weight',
        shortName: 'Weight',
        category: 'part_weight',
        quantity: 'weight',
        goal: 'target',
        target: 40.0,
        tolerance: 0.2,
        weight: 1.0,
      },
    ],
    trials,
    ...overrides,
  };
}

describe('Offline Data Health & Bias Audit (diagnostics)', () => {
  it('audits built-in SAMPLE_JOBS cleanly with zero errors or false-positive alarms', () => {
    for (const job of SAMPLE_JOBS) {
      const rec = runOptimization(job, { mode: 'multi', maxStepFraction: 0.25 });
      const report = runDataHealthAudit(job, rec, 'SI');
      expect(report.errorCount).toBe(0);
      expect(report.findings.filter((f) => f.category === 'outlier')).toHaveLength(0);
      expect(report.findings.filter((f) => f.category === 'physics')).toHaveLength(0);
      expect(report.findings.filter((f) => f.category === 'drift')).toHaveLength(0);
      expect(report.findings.filter((f) => f.category === 'bounds')).toHaveLength(0);
    }
  });

  it('detects an injected regression outlier and clears it when excluded', () => {
    const baseParams = createDefaultParameters();
    const hp = baseParams.find((p) => p.id === 'hold_pressure')!;
    const ht = baseParams.find((p) => p.id === 'hold_time')!;

    const points: Array<[number, number]> = [
      [400, 4.0],
      [500, 9.0],
      [550, 5.0],
      [620, 10.5],
      [700, 6.0],
      [760, 11.0],
      [820, 4.5],
      [900, 8.5],
      [950, 6.5],
      [1000, 11.5],
    ];

    const trials: TrialRun[] = points.map(([pVal, tVal], idx) => {
      const z1 = normalizeParamValue(pVal, hp);
      const z2 = normalizeParamValue(tVal, ht);
      // True linear physics response + 2.0g typo on trial #5 (idx 4)
      const w = 40.0 + 1.1 * z1 + 0.45 * z2 + (idx === 4 ? 2.0 : 0);
      return {
        id: `out-${idx + 1}`,
        trialNumber: idx + 1,
        timestamp: '',
        params: { hold_pressure: pVal, hold_time: tVal },
        outputs: { part_weight: w },
        defects: [],
        notes: '',
      };
    });

    const job = makeSyntheticJob(trials);
    const report = runDataHealthAudit(job, undefined, 'SI');
    const outlierErr = report.findings.find(
      (f) => f.category === 'outlier' && f.severity === 'error'
    );
    expect(outlierErr).toBeDefined();
    expect(outlierErr?.trialIds).toContain('out-5');
    expect(report.trialFlags['out-5']).toBeDefined();
    expect(report.trialFlags['out-5'].highestSeverity).toBe('error');

    // Excluding the outlier trial clears the outlier finding
    const cleanedJob = makeSyntheticJob(
      trials.map((t) => (t.id === 'out-5' ? { ...t, excluded: true } : t))
    );
    const cleanReport = runDataHealthAudit(cleanedJob, undefined, 'SI');
    expect(cleanReport.findings.filter((f) => f.category === 'outlier')).toHaveLength(0);
  });

  it('flags strongly collinear / confounded parameters and populates collinearPairs', () => {
    const baseParams = createDefaultParameters();
    const hp = baseParams.find((p) => p.id === 'hold_pressure')!;
    const ht = baseParams.find((p) => p.id === 'hold_time')!;

    // Move hold_pressure and hold_time together almost identically (r > 0.98)
    const hps = [450, 500, 560, 620, 680, 740, 800, 860];
    const hts = [3.5, 4.5, 5.4, 6.6, 7.5, 8.6, 9.5, 10.5];

    const trials: TrialRun[] = hps.map((pVal, idx) => {
      const tVal = hts[idx];
      const z1 = normalizeParamValue(pVal, hp);
      const z2 = normalizeParamValue(tVal, ht);
      return {
        id: `col-${idx + 1}`,
        trialNumber: idx + 1,
        timestamp: '',
        params: { hold_pressure: pVal, hold_time: tVal },
        outputs: { part_weight: 40.0 + 1.0 * z1 + 0.5 * z2 },
        defects: [],
        notes: '',
      };
    });

    const report = runDataHealthAudit(makeSyntheticJob(trials), undefined, 'SI');
    const colWarning = report.findings.find(
      (f) => f.category === 'collinearity' && f.severity === 'warning'
    );
    expect(colWarning).toBeDefined();
    expect(report.collinearPairs.length).toBeGreaterThanOrEqual(1);
    expect(report.collinearPairs[0].correlation).toBeGreaterThan(0.95);
  });

  it('flags physics sign contradiction when higher hold_pressure decreases part_weight', () => {
    const baseParams = createDefaultParameters();
    const hp = baseParams.find((p) => p.id === 'hold_pressure')!;
    const ht = baseParams.find((p) => p.id === 'hold_time')!;

    const points: Array<[number, number]> = [
      [450, 5.0],
      [550, 8.0],
      [620, 4.5],
      [700, 9.0],
      [780, 5.5],
      [840, 8.5],
    ];
    const trials: TrialRun[] = points.map(([pVal, tVal], idx) => {
      const z1 = normalizeParamValue(pVal, hp);
      const z2 = normalizeParamValue(tVal, ht);
      // Deliberately inverted slope on hold_pressure
      return {
        id: `phy-${idx + 1}`,
        trialNumber: idx + 1,
        timestamp: '',
        params: { hold_pressure: pVal, hold_time: tVal },
        outputs: { part_weight: 40.0 - 1.5 * z1 + 0.2 * z2 },
        defects: [],
        notes: '',
      };
    });

    const report = runDataHealthAudit(makeSyntheticJob(trials), undefined, 'SI');
    const physWarn = report.findings.find(
      (f) => f.category === 'physics' && f.paramIds?.includes('hold_pressure')
    );
    expect(physWarn).toBeDefined();
    expect(physWarn?.severity).toBe('warning');
  });

  it('detects monotonic time-order residual drift across trialNumber', () => {
    const baseParams = createDefaultParameters();
    const hp = baseParams.find((p) => p.id === 'hold_pressure')!;
    const ht = baseParams.find((p) => p.id === 'hold_time')!;

    const points: Array<[number, number]> = [
      [500, 5.0],
      [750, 9.0],
      [600, 7.0],
      [800, 5.5],
      [520, 8.5],
      [700, 6.0],
      [620, 9.5],
      [780, 7.5],
      [560, 6.5],
      [680, 8.0],
    ];

    const trials: TrialRun[] = points.map(([pVal, tVal], idx) => {
      const z1 = normalizeParamValue(pVal, hp);
      const z2 = normalizeParamValue(tVal, ht);
      // Unlogged barrel heat-soak drift (+0.07g per trial)
      const drift = (idx - 4.5) * 0.07;
      return {
        id: `dr-${idx + 1}`,
        trialNumber: idx + 1,
        timestamp: '',
        params: { hold_pressure: pVal, hold_time: tVal },
        outputs: { part_weight: 40.0 + 0.9 * z1 + 0.4 * z2 + drift },
        defects: [],
        notes: '',
      };
    });

    const report = runDataHealthAudit(makeSyntheticJob(trials), undefined, 'SI');
    const driftFinding = report.findings.find((f) => f.category === 'drift');
    expect(driftFinding).toBeDefined();
    expect(driftFinding?.severity).toBe('warning');
  });

  it('detects repeatability noise on near-replicate parameter runs', () => {
    const trials: TrialRun[] = [
      {
        id: 'rep-1',
        trialNumber: 1,
        timestamp: '',
        params: { hold_pressure: 600, hold_time: 6.0 },
        outputs: { part_weight: 39.8 },
        defects: [],
        notes: '',
      },
      {
        id: 'rep-2',
        trialNumber: 2,
        timestamp: '',
        params: { hold_pressure: 602, hold_time: 6.0 },
        outputs: { part_weight: 40.35 },
        defects: [],
        notes: '',
      },
    ];

    const report = runDataHealthAudit(makeSyntheticJob(trials), undefined, 'SI');
    const repFinding = report.findings.find((f) => f.category === 'repeatability');
    expect(repFinding).toBeDefined();
    expect(repFinding?.trialIds).toEqual(expect.arrayContaining(['rep-1', 'rep-2']));
  });

  it('detects repeatability noise on an exact 2-run duplicate pair (df = 1)', () => {
    const trials: TrialRun[] = [
      {
        id: 'dup-1',
        trialNumber: 1,
        timestamp: '',
        params: { hold_pressure: 600, hold_time: 6.0 },
        outputs: { part_weight: 39.75 },
        defects: [],
        notes: '',
      },
      {
        id: 'dup-2',
        trialNumber: 2,
        timestamp: '',
        params: { hold_pressure: 600, hold_time: 6.0 },
        outputs: { part_weight: 40.35 },
        defects: [],
        notes: '',
      },
    ];

    const report = runDataHealthAudit(makeSyntheticJob(trials), undefined, 'SI');
    const repFinding = report.findings.find((f) => f.category === 'repeatability');
    expect(repFinding).toBeDefined();
    expect(repFinding?.trialIds).toEqual(expect.arrayContaining(['dup-1', 'dup-2']));
  });

  it('flags severe bounds / unit-scale errors (e.g. °F typed as °C)', () => {
    const trials: TrialRun[] = [
      {
        id: 'bnd-1',
        trialNumber: 1,
        timestamp: '',
        params: { hold_pressure: 600, melt_temp: 446 }, // 446 °F entered in SI
        outputs: { part_weight: 40.0 },
        defects: [],
        notes: '',
      },
    ];

    const report = runDataHealthAudit(
      makeSyntheticJob(trials, ['hold_pressure', 'melt_temp']),
      undefined,
      'SI'
    );
    const boundsErr = report.findings.find(
      (f) => f.category === 'bounds' && f.severity === 'error'
    );
    expect(boundsErr).toBeDefined();
    expect(boundsErr?.paramIds).toContain('melt_temp');
  });

  it('checkExtrapolation flags out-of-observed-range candidates and stays silent inside range', () => {
    const absJob = SAMPLE_JOBS[0];
    const insideFindings = checkExtrapolation(
      absJob,
      { hold_pressure: 580, hold_time: 5.5, melt_temp: 230, mold_temp: 60 },
      'SI'
    );
    expect(insideFindings).toHaveLength(0);

    const outsideFindings = checkExtrapolation(
      absJob,
      { hold_pressure: 780, hold_time: 5.5, melt_temp: 230, mold_temp: 60 },
      'SI',
      'What-If settings'
    );
    expect(outsideFindings).toHaveLength(1);
    expect(outsideFindings[0].category).toBe('extrapolation');
    expect(outsideFindings[0].paramIds).toContain('hold_pressure');
  });

  it('auditImportPreview detects US-units pasted as SI and unmapped active parameter backfill', () => {
    const absJob = SAMPLE_JOBS[0];
    // US Customary values (psi, °F, oz) pasted while csvUnitSystem = 'SI', and Mold Temp omitted
    const tsv = [
      'Hold Pressure\tHold Time\tMelt Temp\tPart Weight',
      '8702\t6.5\t446\t1.499',
      '9427\t7.0\t455\t1.510',
    ].join('\n');

    const parsed = parseTabularText(tsv);
    const mappings = autoMapColumns(parsed.headers, absJob);
    const preview = buildTrialsFromParsedRows(parsed.rows, mappings, absJob, 'SI', 4);
    const audit = auditImportPreview(parsed.rows, mappings, preview.trials, absJob, 'SI');

    expect(audit.suggestedUnitSystem).toBe('US');
    expect(audit.findings.some((f) => f.id === 'import-unit-mismatch' && f.severity === 'error')).toBe(
      true
    );
    expect(audit.findings.some((f) => f.id === 'import-unmapped-params' && f.severity === 'warning')).toBe(
      true
    );
  });
});
