import { DEFECT_CATALOG } from '../data/presets';
import {
  DefectType,
  GoalType,
  MoldingJob,
  ProcessParameter,
  ResponseCategory,
  TargetOutput,
  TrialRun,
  UnitQuantity,
  UnitSystem,
} from '../types/molding';
import { formatValue, fromDisplayDelta, fromDisplayValue, getUnitLabel } from './units';

export type ColumnTarget =
  | { kind: 'ignore' }
  | { kind: 'trialNumber' }
  | { kind: 'defects' }
  | { kind: 'notes' }
  | { kind: 'param'; id: string }
  | { kind: 'output'; id: string }
  /** Create a new result (target output) on the job from this column */
  | { kind: 'newOutput' };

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

function isColumnMostlyNumeric(rows: string[][], colIdx: number): boolean {
  let nonEmpty = 0;
  let numeric = 0;
  const limit = Math.min(rows.length, 20);
  for (let r = 0; r < limit; r++) {
    const raw = (rows[r]?.[colIdx] ?? '').trim();
    if (!raw) continue;
    nonEmpty++;
    if (Number.isFinite(Number(raw))) {
      numeric++;
    }
  }
  return nonEmpty > 0 && numeric / nonEmpty >= 0.5;
}

export function autoMapColumns(
  headers: string[],
  job: MoldingJob,
  sampleRows?: string[][]
): ColumnTarget[] {
  const usedTargets = new Set<string>();

  return headers.map((rawHeader, colIdx) => {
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

    if (
      looksLikeResultHeader(rawHeader) &&
      (!sampleRows || sampleRows.length === 0 || isColumnMostlyNumeric(sampleRows, colIdx)) &&
      !usedTargets.has(`new:${norm}`)
    ) {
      usedTargets.add(`new:${norm}`);
      return { kind: 'newOutput' };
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

    const missing = job.outputs.filter((o) => !Number.isFinite(outputs[o.id]));
    if (!hasNumericData || missing.length > 0) {
      skippedCount++;
      warnings.push(
        `Row ${rowIdx + 2} skipped (no value for ${missing.map((o) => o.name).join(', ') || 'any column'}).`
      );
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


const US_UNIT_TOKENS = ['psi', 'f', '°f', 'degf', 'deg f', 'in', 'in/s', 'ips', 'inch', 'inches', 'oz'];
const SI_UNIT_TOKENS = ['bar', 'c', '°c', 'degc', 'deg c', 'mm', 'mm/s', 'g'];
const UNSUPPORTED_SCALE_TOKENS = ['mpa', 'kpa', 'kpsi', 'cm', 'kg', 'lb', 'lbs', 'ton', 'tons', 'kn'];

function extractHeaderUnitTokens(header: string): string[] {
  const groups = header.match(/\(([^)]*)\)|\[([^\]]*)\]/g) ?? [];
  const out: string[] = [];
  for (const g of groups) {
    const tokens = g
      .slice(1, -1)
      .toLowerCase()
      .split(/[,;]/)
      .flatMap((part) => {
        const t = part.trim();
        const words = t.split(/\s+/);
        return [t, words[words.length - 1]];
      });
    out.push(...tokens.filter(Boolean));
  }
  return out;
}

/**
 * Flags headers containing unit scales that MoldTune does not automatically convert
 * (e.g. MPa, kPa, kg, lb, cm, kpsi).
 */
export function detectUnsupportedUnitsInHeaders(
  headers: string[]
): Array<{ header: string; unit: string }> {
  const found: Array<{ header: string; unit: string }> = [];
  for (const header of headers) {
    const tokens = extractHeaderUnitTokens(header);
    const bad = tokens.find((t) => UNSUPPORTED_SCALE_TOKENS.includes(t));
    if (bad) {
      found.push({ header, unit: bad });
    }
  }
  return found;
}

/**
 * Guesses the unit system from units written in headers, e.g. "Melt Temp (F)" or
 * "Hold Pressure [bar]". Returns null when the headers carry no clear signal.
 */
export function detectUnitSystemFromHeaders(headers: string[]): UnitSystem | null {
  let us = 0;
  let si = 0;
  for (const h of headers) {
    const tokens = extractHeaderUnitTokens(h);
    if (tokens.some((t) => US_UNIT_TOKENS.includes(t))) us++;
    else if (tokens.some((t) => SI_UNIT_TOKENS.includes(t))) si++;
  }
  if (us > 0 && si === 0) return 'US';
  if (si > 0 && us === 0) return 'SI';
  if (us >= 2 * si && us > 0) return 'US';
  if (si >= 2 * us && si > 0) return 'SI';
  return null;
}

const IDENTIFIER_HEADER_RE =
  /\b(part|lot|batch|cavity|cav|operator|sample|serial|mold|machine|run|trial|job|item|order|shot|row)\s+id\b/i;

const RESULT_HEADER_HINTS: Array<{ re: RegExp; category: ResponseCategory; quantity: UnitQuantity; goal: GoalType }> = [
  { re: /flat|warp|bow|twist/, category: 'warpage', quantity: 'distance', goal: 'minimize' },
  { re: /weight|mass/, category: 'part_weight', quantity: 'weight', goal: 'target' },
  { re: /cycle/, category: 'cycle_time', quantity: 'time', goal: 'minimize' },
  { re: /\b(id|od|dia|diameter|length|width|height|thickness|dimension|dim|bore|wall)\b/, category: 'dimension', quantity: 'distance', goal: 'target' },
];

/** True when a header looks like a measured part result rather than a machine setting. */
export function looksLikeResultHeader(header: string): boolean {
  const norm = normalizeHeader(header);
  if (IDENTIFIER_HEADER_RE.test(norm)) return false;
  return RESULT_HEADER_HINTS.some((h) => h.re.test(norm));
}

function slugify(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '') || 'result'
  );
}

/**
 * Builds a new target output from an imported column, guessing category and goal from the
 * header and a starting target/tolerance from the data (median and spread). The user is
 * expected to confirm the target in Job Setup.
 */
export function buildOutputFromColumn(
  header: string,
  rawValues: string[],
  csvUnitSystem: UnitSystem,
  existingIds: string[]
): TargetOutput {
  const norm = normalizeHeader(header);
  const hint = RESULT_HEADER_HINTS.find((h) => h.re.test(norm));
  const category = hint?.category ?? 'custom';
  const quantity = hint?.quantity ?? 'custom';
  const goal = hint?.goal ?? 'target';

  const values = rawValues
    .filter((v) => v.trim() !== '')
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v));
  const sorted = [...values].sort((a, b) => a - b);
  const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : 1;
  const mean = values.length ? values.reduce((a, b) => a + b, 0) / values.length : median;
  const sd = values.length > 1
    ? Math.sqrt(values.reduce((a, v) => a + (v - mean) * (v - mean), 0) / (values.length - 1))
    : Math.abs(median) * 0.05 || 1;

  const name = header.replace(/\([^)]*\)|\[[^\]]*\]/g, '').trim() || 'Result';
  let id = slugify(header);
  while (existingIds.includes(id)) id = `${id}_2`;

  return {
    id,
    name,
    shortName: name.slice(0, 12),
    category,
    quantity,
    customUnit: quantity === 'custom' ? '' : undefined,
    goal,
    target: fromDisplayValue(median, quantity, csvUnitSystem),
    tolerance: Math.max(1e-6, fromDisplayDelta(sd || 1, quantity, csvUnitSystem)),
    weight: 1,
  };
}

export interface ImportPlan {
  /** Job as it should look for building trials (new outputs added, unused defaults dropped) */
  job: MoldingJob;
  /** Mappings with newOutput resolved to concrete output ids */
  mappings: ColumnTarget[];
  newOutputs: TargetOutput[];
  droppedOutputIds: string[];
  paramsToActivate: string[];
}

/**
 * Resolves "new result" columns into outputs, and when the job has no trials yet drops
 * default outputs that no column feeds (otherwise every row would be rejected).
 */
export function planImport(
  job: MoldingJob,
  headers: string[],
  rows: string[][],
  mappings: ColumnTarget[],
  csvUnitSystem: UnitSystem
): ImportPlan {
  const newOutputs: TargetOutput[] = [];
  const resolved: ColumnTarget[] = mappings.map((m, idx) => {
    if (m.kind !== 'newOutput') return m;
    const out = buildOutputFromColumn(
      headers[idx] ?? `Result ${idx + 1}`,
      rows.map((r) => r[idx] ?? ''),
      csvUnitSystem,
      [...job.outputs.map((o) => o.id), ...newOutputs.map((o) => o.id)]
    );
    newOutputs.push(out);
    return { kind: 'output', id: out.id };
  });

  const fedOutputIds = new Set(
    resolved.filter((m): m is { kind: 'output'; id: string } => m.kind === 'output').map((m) => m.id)
  );
  const droppedOutputIds =
    job.trials.length === 0 && fedOutputIds.size > 0
      ? job.outputs.filter((o) => !fedOutputIds.has(o.id)).map((o) => o.id)
      : [];

  const paramsToActivate = job.parameters
    .filter((p) => !p.active && resolved.some((m) => m.kind === 'param' && m.id === p.id))
    .map((p) => p.id);

  return {
    job: {
      ...job,
      outputs: [...job.outputs.filter((o) => !droppedOutputIds.includes(o.id)), ...newOutputs],
    },
    mappings: resolved,
    newOutputs,
    droppedOutputIds,
    paramsToActivate,
  };
}

/**
 * Returns widened [min, max] for parameters whose imported values fall outside the current
 * window, so the model and recommendations work in the region that was actually run.
 */
export function computeBoundsToCoverTrials(
  parameters: ProcessParameter[],
  trials: TrialRun[]
): Record<string, { min: number; max: number }> {
  const changes: Record<string, { min: number; max: number }> = {};
  for (const p of parameters) {
    const vals = trials.map((t) => t.params[p.id]).filter((v): v is number => Number.isFinite(v));
    if (vals.length === 0) continue;
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    if (lo < p.min - 1e-9 || hi > p.max + 1e-9) {
      changes[p.id] = { min: Math.min(p.min, lo), max: Math.max(p.max, hi) };
    }
  }
  return changes;
}
