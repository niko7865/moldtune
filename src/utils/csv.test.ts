import { describe, expect, it } from 'vitest';
import { SAMPLE_JOBS } from '../data/sampleJobs';
import {
  autoMapColumns,
  buildTrialsFromParsedRows,
  exportJobToCsv,
  parseDefectsCell,
  parseTabularText,
} from './csv';

describe('CSV and Excel TSV import/export utilities', () => {
  it('parses quoted CSV with escaped quotes and detects TSV from Excel copy-paste', () => {
    const csv = `Trial,"Hold Pressure (bar)",Notes\n1,550,"Slight sink, ""check rib"""`;
    const parsedCsv = parseTabularText(csv);
    expect(parsedCsv.delimiter).toBe(',');
    expect(parsedCsv.headers).toEqual(['Trial', 'Hold Pressure (bar)', 'Notes']);
    expect(parsedCsv.rows[0]).toEqual(['1', '550', 'Slight sink, "check rib"']);

    const tsv = `Trial\tHold Pressure\tPart Weight\n1\t560\t42.3`;
    const parsedTsv = parseTabularText(tsv);
    expect(parsedTsv.delimiter).toBe('\t');
    expect(parsedTsv.rows[0]).toEqual(['1', '560', '42.3']);
  });

  it('auto-maps columns, parses defect labels, and converts US units to canonical SI on import', () => {
    const absJob = SAMPLE_JOBS[0];
    const tsv = [
      'Hold Pressure (psi)\tHold Time (s)\tMelt Temp (°F)\tMold Temp (°F)\tPart Weight (oz)\tDefects\tNotes',
      '8702\t6.5\t446\t140\t1.499\tsink; flash\tTest US import',
    ].join('\n');

    const parsed = parseTabularText(tsv);
    const mappings = autoMapColumns(parsed.headers, absJob);

    expect(mappings[0]).toEqual({ kind: 'param', id: 'hold_pressure' });
    expect(mappings[4]).toEqual({ kind: 'output', id: 'part_weight' });
    expect(mappings[5]).toEqual({ kind: 'defects' });
    expect(mappings[6]).toEqual({ kind: 'notes' });

    const { trials, skippedCount } = buildTrialsFromParsedRows(
      parsed.rows,
      mappings,
      absJob,
      'US',
      4
    );

    expect(skippedCount).toBe(0);
    expect(trials).toHaveLength(1);
    expect(trials[0].trialNumber).toBe(4);
    expect(trials[0].params.hold_pressure).toBeCloseTo(600, 0);
    expect(trials[0].params.melt_temp).toBeCloseTo(230, 1);
    expect(trials[0].outputs.part_weight).toBeCloseTo(42.5, 1);
    expect(trials[0].defects).toEqual(['sink_marks', 'flash']);
  });

  it('round-trips exported CSV cleanly', () => {
    const ppJob = SAMPLE_JOBS[1];
    const exported = exportJobToCsv(ppJob, 'SI');
    const reparsed = parseTabularText(exported);
    const mappings = autoMapColumns(reparsed.headers, ppJob);
    const { trials, skippedCount } = buildTrialsFromParsedRows(
      reparsed.rows,
      mappings,
      ppJob,
      'SI',
      1
    );

    expect(skippedCount).toBe(0);
    expect(trials).toHaveLength(ppJob.trials.length);
    expect(trials[7].defects).toEqual(['flash']);
    expect(trials[9].defects).toEqual(['short_shot']);
    expect(parseDefectsCell('short shot | burn')).toEqual(['short_shot', 'burn_marks']);
  });
});
