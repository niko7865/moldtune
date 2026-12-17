import { DEFECT_CATALOG } from '../data/presets';
import { DefectType, MoldingJob, TrialRun, UnitSystem } from '../types/molding';
import { formatValue, fromDisplayValue, getUnitLabel } from './units';

export type ColumnTarget =
  | { kind: 'ignore' }
  | { kind: 'trialNumber' }
  | { kind: 'defects' }
  | { kind: 'notes' }
  | { kind: 'param'; id: string }
  | { kind: 'output'; id: string };

export interface ParsedTabularData {
  delimiter: string;
  headers: string[];
  rows: string[][];
}

function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0) ?? '';
  const tabCount = (firstLine.match(/\t/g) ?? []).length;
  const commaCount = (firstLine.match(/,/g) ?? []).length;
  const semiCount = (firstLine.match(/;/g) ?? []).length;

  if (tabCount > 0 && tabCount >= commaCount) return '\t';
  if (semiCount > commaCount && commaCount === 0) return ';';
  return ',';
}

/**
 * RFC-4180-compatible CSV / TSV parser supporting quoted fields, escaped quotes (""),
 * and embedded newlines inside quotes.
 */
export function parseTabularText(rawText: string): ParsedTabularData {
  const text = rawText.replace(/^\uFEFF/, '').trim();
  if (!text) {
    return { delimiter: ',', headers: [], rows: [] };
  }

  const delimiter = detectDelimiter(text);
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (i + 1 < text.length && text[i + 1] === '\n') {
        i++;
      }
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) {
        records.push(row);
      }
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) {
        records.push(row);
      }
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((c) => c.length > 0)) {
      records.push(row);
    }
  }

  if (records.length === 0) {
    return { delimiter, headers: [], rows: [] };
  }

  const headers = records[0];
  const rows = records.slice(1).map((r) => {
    const padded = [...r];
    while (padded.length < headers.length) padded.push('');
    return padded;
  });

  return { delimiter, headers, rows };
}

function normalizeHeader(h: string): string {
  return h
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function autoMapColumns(headers: string[], job: MoldingJob): ColumnTarget[] {
  const usedTargets = new Set<string>();

  return headers.map((rawHeader) => {
    const norm = normalizeHeader(rawHeader);
    if (!norm) return { kind: 'ignore' };

    if (
      norm === 'trial' ||
      norm === 'trial no' ||
      norm === 'trial number' ||
      norm === 'run' ||
      norm === 'run no' ||
      norm === 'id'
    ) {
      if (!usedTargets.has('trialNumber')) {
        usedTargets.add('trialNumber');
        return { kind: 'trialNumber' };
      }
    }

    if (norm === 'defect' || norm === 'defects' || norm === 'issue' || norm === 'issues' || norm === 'flag' || norm === 'flags') {
      if (!usedTargets.has('defects')) {
        usedTargets.add('defects');
        return { kind: 'defects' };
      }
    }

    if (norm === 'note' || norm === 'notes' || norm === 'comment' || norm === 'comments' || norm === 'remarks') {
      if (!usedTargets.has('notes')) {
        usedTargets.add('notes');
        return { kind: 'notes' };
      }
    }

    // Exact or fuzzy match against outputs first, then parameters
    for (const out of job.outputs) {
      const candidates = [
        normalizeHeader(out.id),
        normalizeHeader(out.name),
        normalizeHeader(out.shortName),
      ];
      if (candidates.includes(norm) || candidates.some((c) => c.length >= 3 && (norm.includes(c) || c.includes(norm)))) {
        const key = `output:${out.id}`;
        if (!usedTargets.has(key)) {
          usedTargets.add(key);
          return { kind: 'output', id: out.id };
        }
      }
    }

    for (const param of job.parameters) {
      const candidates = [
        normalizeHeader(param.id),
        normalizeHeader(param.name),
        normalizeHeader(param.shortName),
      ];
      if (candidates.includes(norm) || candidates.some((c) => c.length >= 3 && (norm.includes(c) || c.includes(norm)))) {
        const key = `param:${param.id}`;
        if (!usedTargets.has(key)) {
          usedTargets.add(key);
          return { kind: 'param', id: param.id };
        }
      }
    }

    return { kind: 'ignore' };
  });
}

const DEFECT_SYNONYMS: Record<string, DefectType> = {
  flash: 'flash',
  burr: 'flash',
  burrs: 'flash',
  short: 'short_shot',
  'short shot': 'short_shot',
  shortshot: 'short_shot',
  sink: 'sink_marks',
  'sink mark': 'sink_marks',
  'sink marks': 'sink_marks',
  warp: 'warpage',
  warpage: 'warpage',
  burn: 'burn_marks',
  'burn mark': 'burn_marks',
  'burn marks': 'burn_marks',
  dieseling: 'burn_marks',
  jet: 'jetting',
  jetting: 'jetting',
  splay: 'splay',
  silver: 'splay',
  void: 'voids',
  voids: 'voids',
  bubble: 'voids',
  bubbles: 'voids',
};

export function parseDefectsCell(raw: string): DefectType[] {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'none' || trimmed === '-' || trimmed === '0') {
    return [];
  }

  const tokens = trimmed
    .split(/[,;|/]+/)
    .map((t) => t.trim().toLowerCase().replace(/[_-]+/g, ' '))
    .filter(Boolean);

  const result = new Set<DefectType>();
  for (const tok of tokens) {
    if (DEFECT_SYNONYMS[tok]) {
      result.add(DEFECT_SYNONYMS[tok]);
      continue;
    }
    const found = DEFECT_CATALOG.find(
      (d) =>
        d.id.replace('_', ' ') === tok ||
        d.shortLabel.toLowerCase() === tok ||
        d.label.toLowerCase().includes(tok)
    );
    if (found) result.add(found.id);
  }
  return Array.from(result);
}

export function buildTrialsFromParsedRows(
  rows: string[][],
  mappings: ColumnTarget[],
  job: MoldingJob,
  csvUnitSystem: UnitSystem,
  startingTrialNumber: number
): { trials: TrialRun[]; skippedCount: number; warnings: string[] } {
  const paramMap = new Map(job.parameters.map((p) => [p.id, p]));
  const outputMap = new Map(job.outputs.map((o) => [o.id, o]));
  const warnings: string[] = [];
  const trials: TrialRun[] = [];
  let skippedCount = 0;

  let nextNum = startingTrialNumber;
  const nowBase = Date.now();

  rows.forEach((row, rowIdx) => {
    const params: Record<string, number> = {};
    const outputs: Record<string, number> = {};
    let defects: DefectType[] = [];
    let notes = '';
    let explicitTrialNum: number | null = null;
    let hasNumericData = false;

    mappings.forEach((map, colIdx) => {
      const cell = (row[colIdx] ?? '').trim();
      if (!cell || map.kind === 'ignore') return;

      if (map.kind === 'trialNumber') {
        const parsed = Number(cell.replace(/[^0-9.-]/g, ''));
        if (Number.isFinite(parsed) && parsed > 0) explicitTrialNum = Math.round(parsed);
      } else if (map.kind === 'defects') {
        defects = parseDefectsCell(cell);
      } else if (map.kind === 'notes') {
        notes = cell;
      } else if (map.kind === 'param') {
        const p = paramMap.get(map.id);
        const parsed = Number(cell);
        if (p && Number.isFinite(parsed)) {
          params[p.id] = fromDisplayValue(parsed, p.quantity, csvUnitSystem);
          hasNumericData = true;
        }
      } else if (map.kind === 'output') {
        const o = outputMap.get(map.id);
        const parsed = Number(cell);
        if (o && Number.isFinite(parsed)) {
          outputs[o.id] = fromDisplayValue(parsed, o.quantity, csvUnitSystem);
          hasNumericData = true;
        }
      }
    });

    const missingOutput = job.outputs.some((o) => !Number.isFinite(outputs[o.id]));
    if (!hasNumericData || missingOutput) {
      skippedCount++;
      warnings.push(`Row ${rowIdx + 2} skipped (missing required target output value).`);
      return;
    }

    // Backfill unmapped active params with midpoint so trial objects stay complete
    for (const p of job.parameters) {
      if (p.active && !Number.isFinite(params[p.id])) {
        params[p.id] = (p.min + p.max) / 2;
      }
    }

    const trialNumber = explicitTrialNum ?? nextNum++;
    if (explicitTrialNum !== null && explicitTrialNum >= nextNum) {
      nextNum = explicitTrialNum + 1;
    }

    trials.push({
      id: `imp-${nowBase}-${rowIdx}`,
      trialNumber,
      timestamp: new Date(nowBase + rowIdx * 1000).toISOString(),
      params,
      outputs,
      defects,
      notes,
    });
  });

  return { trials, skippedCount, warnings };
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

export function exportJobToCsv(job: MoldingJob, unitSystem: UnitSystem): string {
  const activeParams = job.parameters.filter((p) => p.active);
  const headers = [
    'Trial',
    'Timestamp',
    ...activeParams.map((p) => `${p.name} (${getUnitLabel(p.quantity, unitSystem, p.customUnit)})`),
    ...job.outputs.map((o) => `${o.name} (${getUnitLabel(o.quantity, unitSystem, o.customUnit)})`),
    'Defects',
    'Excluded',
    'Notes',
  ];

  const lines = [headers.map(csvEscape).join(',')];

  const sortedTrials = [...job.trials].sort((a, b) => a.trialNumber - b.trialNumber);
  for (const t of sortedTrials) {
    const row = [
      String(t.trialNumber),
      t.timestamp,
      ...activeParams.map((p) =>
        Number.isFinite(t.params[p.id]) ? formatValue(t.params[p.id], p.quantity, unitSystem) : ''
      ),
      ...job.outputs.map((o) =>
        Number.isFinite(t.outputs[o.id]) ? formatValue(t.outputs[o.id], o.quantity, unitSystem) : ''
      ),
      t.defects.join('; '),
      t.excluded ? 'yes' : 'no',
      t.notes ?? '',
    ];
    lines.push(row.map(csvEscape).join(','));
  }

  return lines.join('\n');
}

export function exportJobToJson(job: MoldingJob): string {
  return JSON.stringify(job, null, 2);
}

export function parseJobFromJson(raw: string): MoldingJob {
  const parsed = JSON.parse(raw) as Partial<MoldingJob>;
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    !Array.isArray(parsed.parameters) ||
    !Array.isArray(parsed.outputs) ||
    !Array.isArray(parsed.trials)
  ) {
    throw new Error('Invalid MoldTune job JSON structure.');
  }
  const now = new Date().toISOString();
  return {
    id: `job-${Date.now()}`,
    name: parsed.name?.trim() || 'Imported Molding Job',
    partNumber: parsed.partNumber ?? '',
    resinId: parsed.resinId ?? 'ABS',
    machineName: parsed.machineName ?? '',
    notes: parsed.notes ?? '',
    createdAt: parsed.createdAt ?? now,
    updatedAt: now,
    parameters: parsed.parameters,
    outputs: parsed.outputs,
    trials: parsed.trials,
  };
}
