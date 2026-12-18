import { DEFECT_CATALOG, RESIN_PRESETS } from '../data/presets';
import {
  AiChatMessage,
  AiDeconfoundingExperiment,
  AiNoteInsight,
  AiProcessReviewResult,
  AiProvider,
  DataHealthReport,
  DefectType,
  MoldingJob,
  OptimizationRecommendation,
  UnitSystem,
} from '../types/molding';
import { ColumnTarget } from '../utils/csv';
import { formatDelta, formatValue, fromDisplayValue, getUnitLabel } from '../utils/units';
import { snapToTrustRegion } from './optimizer';

const VALID_DEFECT_IDS = new Set<DefectType>(DEFECT_CATALOG.map((d) => d.id));
const VALID_ISSUE_TYPES = new Set<AiNoteInsight['issueType']>([
  'hidden_confounder',
  'untagged_defect',
  'material_moisture',
  'process_event',
  'data_quality',
]);

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();

  const tryParse = (s: string): Record<string, unknown> | null => {
    const cleaned = s.trim();
    if (!cleaned) return null;
    for (const candidate of [
      cleaned,
      // Tolerate trailing commas before } or ]
      cleaned.replace(/,\s*([}\]])/g, '$1'),
    ]) {
      try {
        const parsed = JSON.parse(candidate);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        // fall through
      }
    }
    return null;
  };

  // 1. Direct parse
  const direct = tryParse(trimmed);
  if (direct) return direct;

  // 2. Inside a markdown code fence anywhere in the response
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    const fenced = tryParse(fenceMatch[1]);
    if (fenced) return fenced;
  }

  // 3. Outer brace slice (handles leading/trailing prose or unclosed fences)
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return tryParse(trimmed.slice(firstBrace, lastBrace + 1));
  }
  return null;
}

/**
 * Last-resort extractor for truncated/malformed JSON responses so raw ```json
 * markup is never displayed directly inside the Executive Engineering Summary.
 */
function extractFallbackSummaryFromMalformedJson(raw: string): string | null {
  const looksLikeAuditJson =
    /"executiveSummary"\s*:/i.test(raw) || /^```(?:json)?\s*\{/i.test(raw.trim());
  if (!looksLikeAuditJson) return null;

  const match = raw.match(/"executiveSummary"\s*:\s*"((?:\\.|[^"\\])*)"/s);
  if (match) {
    try {
      const decoded = JSON.parse(`"${match[1]}"`) as string;
      if (decoded.trim()) return decoded.trim();
    } catch {
      return match[1].replace(/\\n/g, ' ').replace(/\\"/g, '"').trim();
    }
  }
  return null;
}

/**
 * Builds a structured, unit-consistent summary of the MoldingJob, fitted models,
 * current recommendation, and Phase 1 deterministic DataHealthReport for LLM grounding.
 */
export function buildGroundedJobContext(
  job: MoldingJob,
  recommendation: OptimizationRecommendation,
  dataHealth: DataHealthReport,
  unitSystem: UnitSystem,
  anonymizeMetadata = true
): string {
  const resin = RESIN_PRESETS.find((r) => r.id === job.resinId);
  const activeParams = job.parameters.filter((p) => p.active);
  const lines: string[] = [];

  lines.push(`=== JOB OVERVIEW (${unitSystem} units) ===`);
  if (anonymizeMetadata) {
    lines.push('Job: [Redacted Job] | Part #: [Redacted] | Machine: [Redacted Press]');
  } else {
    lines.push(
      `Job: ${job.name} | Part #: ${job.partNumber || 'N/A'} | Machine: ${job.machineName || 'N/A'}`
    );
  }
  if (resin) {
    const tempUnit = getUnitLabel('temp', unitSystem);
    const pressUnit = getUnitLabel('pressure', unitSystem);
    lines.push(
      `Resin: ${resin.name} (${resin.fullName}, ${resin.family}) | Typical Melt: ${formatValue(resin.meltMin, 'temp', unitSystem)}–${formatValue(resin.meltMax, 'temp', unitSystem)} ${tempUnit} | Mold: ${formatValue(resin.moldMin, 'temp', unitSystem)}–${formatValue(resin.moldMax, 'temp', unitSystem)} ${tempUnit} | Hold Press: ${formatValue(resin.holdPressureMin, 'pressure', unitSystem)}–${formatValue(resin.holdPressureMax, 'pressure', unitSystem)} ${pressUnit} | Shrinkage: ${resin.shrinkagePercent}`
    );
    lines.push(`Resin Guidance: ${resin.notes}`);
  } else {
    lines.push(`Resin ID: ${job.resinId}`);
  }
  if (anonymizeMetadata) {
    if (job.notes.trim()) {
      lines.push('Job Notes: [Redacted for privacy]');
    }
  } else if (job.notes.trim()) {
    lines.push(`Job Notes: ${job.notes.trim()}`);
  }

  lines.push('');
  lines.push('=== ACTIVE PROCESS PARAMETERS ===');
  for (const p of activeParams) {
    const u = getUnitLabel(p.quantity, unitSystem, p.customUnit);
    lines.push(
      `- ${p.name} [id=${p.id}]: bounds ${formatValue(p.min, p.quantity, unitSystem)}–${formatValue(p.max, p.quantity, unitSystem)} ${u}, step ${formatDelta(p.stepSize, p.quantity, unitSystem).replace(/^\+/, '')} ${u}${p.locked ? ' (LOCKED)' : ''}`
    );
  }

  lines.push('');
  lines.push('=== TARGET QUALITY OUTPUTS ===');
  for (const o of job.outputs) {
    const u = getUnitLabel(o.quantity, unitSystem, o.customUnit);
    lines.push(
      `- ${o.name} [id=${o.id}]: goal=${o.goal}, target=${formatValue(o.target, o.quantity, unitSystem)} ± ${formatDelta(o.tolerance, o.quantity, unitSystem).replace(/^\+/, '')} ${u}, weight=${o.weight}`
    );
  }

  lines.push('');
  lines.push(`=== LOGGED TRIALS (${job.trials.length} total) ===`);
  const sortedTrials = [...job.trials].sort((a, b) => a.trialNumber - b.trialNumber);
  for (const t of sortedTrials) {
    const paramStr = activeParams
      .map((p) => {
        const u = getUnitLabel(p.quantity, unitSystem, p.customUnit);
        return `${p.shortName}=${formatValue(t.params[p.id], p.quantity, unitSystem)}${u}`;
      })
      .join(', ');
    const outStr = job.outputs
      .map((o) => {
        const u = getUnitLabel(o.quantity, unitSystem, o.customUnit);
        return `${o.shortName}=${formatValue(t.outputs[o.id], o.quantity, unitSystem)}${u}`;
      })
      .join(', ');
    const defectStr = t.defects.length > 0 ? t.defects.join(', ') : 'none';
    const noteStr = t.notes.trim() ? ` | notes="${t.notes.trim()}"` : '';
    const exclStr = t.excluded ? ' [EXCLUDED FROM MODEL]' : '';
    lines.push(`T${t.trialNumber}${exclStr}: ${paramStr} -> ${outStr} | defects=[${defectStr}]${noteStr}`);
  }

  lines.push('');
  lines.push('=== DETERMINISTIC MODEL & RECOMMENDATION ===');
  lines.push(
    `Engine Confidence: ${recommendation.confidenceLabel} | Anchor: ${recommendation.anchorTrialNumber ? `T${recommendation.anchorTrialNumber}` : 'Midpoint'} | Predicted Desirability: ${(recommendation.predictedCompositeScore * 100).toFixed(0)}%`
  );
  for (const m of recommendation.modelSummaries) {
    const sensStr = m.sensitivities
      .slice(0, 4)
      .map((s) => `${s.shortName} (${s.signedImpact >= 0 ? '+' : ''}${Math.round(s.importancePercent)}%)`)
      .join(', ');
    lines.push(
      `- ${m.outputName}: type=${m.modelType}, n=${m.sampleCount}, R²=${m.r2.toFixed(3)}, LOOCV_RMSE=${m.loocvRmse.toFixed(4)} SI${sensStr ? ` | sensitivities: ${sensStr}` : ''}`
    );
  }
  const recChanges = activeParams
    .filter((p) => Math.abs(recommendation.deltas[p.id] ?? 0) > 1e-6)
    .map((p) => {
      const u = getUnitLabel(p.quantity, unitSystem, p.customUnit);
      return `${p.shortName}: ${formatValue(recommendation.currentParams[p.id], p.quantity, unitSystem)} -> ${formatValue(recommendation.recommendedParams[p.id], p.quantity, unitSystem)} ${u}`;
    });
  lines.push(
    `Recommended Moves: ${recChanges.length > 0 ? recChanges.join('; ') : 'Hold current anchor settings'}`
  );
  if (recommendation.defectWarning) {
    lines.push(`Defect Warning: ${recommendation.defectWarning}`);
  }

  lines.push('');
  lines.push(`=== PHASE 1 STATISTICAL DATA HEALTH AUDIT (Score: ${dataHealth.healthScore}/100, Status: ${dataHealth.status}) ===`);
  if (dataHealth.findings.length === 0) {
    lines.push('No statistical anomalies, confounding, physics contradictions, drift, or bounds errors flagged.');
  } else {
    for (const f of dataHealth.findings) {
      lines.push(
        `- [${f.severity.toUpperCase()} / ${f.category}${f.metricLabel ? ` / ${f.metricLabel}` : ''}] ${f.title}: ${f.detail}`
      );
    }
  }

  return lines.join('\n');
}

export function buildProcessAuditMessages(
  job: MoldingJob,
  recommendation: OptimizationRecommendation,
  dataHealth: DataHealthReport,
  unitSystem: UnitSystem,
  anonymizeMetadata = true
): AiChatMessage[] {
  const context = buildGroundedJobContext(
    job,
    recommendation,
    dataHealth,
    unitSystem,
    anonymizeMetadata
  );
  const validDefectList = DEFECT_CATALOG.map((d) => `"${d.id}" (${d.label})`).join(', ');
  const unlockedParamIds = job.parameters
    .filter((p) => p.active && !p.locked)
    .map((p) => `"${p.id}"`)
    .join(', ');

  const systemPrompt = [
    'You are a senior plastic injection molding process engineer and DOE statistician assisting inside MoldTune.',
    'STRICT GROUNDING RULES:',
    '1. Base all claims strictly on the provided job data, resin guidance, trial notes, fitted model summaries, and Phase 1 Data Health findings.',
    '2. NEVER invent trial numbers, measurements, or regression coefficients, and NEVER replace MoldTune\'s numerical optimization with guessed setpoints.',
    '3. Pay special attention to unstructured trial "notes" for hidden confounders (new resin lot, regrind %, moisture/drying issues, chiller/mold temp drift, purge, venting, check-ring slip) and untagged defects.',
    `4. Valid DefectType IDs for suggestedDefect are ONLY: ${validDefectList}. Use null if no defect tag applies.`,
    `5. For nextExperimentSuggestion.proposedParams, include ONLY unlocked active parameter IDs (${unlockedParamIds || 'none'}) with numeric values in ${unitSystem} units strictly inside the listed bounds. Never modify LOCKED parameters.`,
    '6. Respond with ONLY a raw valid JSON object (no markdown code fences, no ```json wrapper, no text before or after) matching this exact schema:',
    '{',
    '  "executiveSummary": "2-3 sentence engineering assessment of data quality and process state",',
    '  "hiddenNoteInsights": [',
    '    {',
    '      "trialNumber": 3,',
    '      "issueType": "hidden_confounder" | "untagged_defect" | "material_moisture" | "process_event" | "data_quality",',
    '      "summary": "concise explanation of what the note reveals",',
    '      "suggestedDefect": "splay" | null,',
    '      "suggestExclude": false,',
    '      "evidenceQuote": "short quote from the note"',
    '    }',
    '  ],',
    '  "biasAndErrorAssessment": ["concise interpretation of Phase 1 warnings/errors or model limitations"],',
    '  "nextExperimentSuggestion": {',
    '    "title": "short title e.g. Break Hold Pressure / Hold Time Confounding",',
    '    "rationale": "why this single trial resolves uncertainty or bias",',
    '    "suggestedChanges": "concrete guidance grounded in unlocked params and bounds",',
    '    "proposedParams": { "hold_pressure": 560 }',
    '  } | null,',
    '  "shopFloorChecklist": ["actionable press-side check item"]',
    '}',
  ].join('\n');

  const userPrompt = [
    'Perform a thorough Process & Data Quality Audit on this molding job. Keep JSON concise and return raw JSON only (no code fences).',
    '',
    context,
  ].join('\n');

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
}

/**
 * Sanitizes AI-proposed experiment parameters:
 * - Ignores unknown, inactive, or locked parameters
 * - Converts from display unitSystem to canonical SI
 * - Clamps strictly inside [param.min, param.max] and snaps to param.stepSize
 * - Returns null if no unlocked active parameter meaningfully changed
 */
export function sanitizeProposedExperimentParams(
  rawParams: unknown,
  job: MoldingJob,
  anchorParamsSi: Record<string, number>,
  unitSystem: UnitSystem
): Record<string, number> | null {
  if (!rawParams || typeof rawParams !== 'object' || Array.isArray(rawParams)) {
    return null;
  }

  const paramMap = new Map(job.parameters.map((p) => [p.id, p]));
  const result: Record<string, number> = { ...anchorParamsSi };
  let changed = false;

  for (const [paramId, rawVal] of Object.entries(rawParams as Record<string, unknown>)) {
    const num = typeof rawVal === 'number' ? rawVal : Number(rawVal);
    if (!Number.isFinite(num)) continue;

    const param = paramMap.get(paramId);
    if (!param || !param.active || param.locked) continue;

    const siVal = fromDisplayValue(num, param.quantity, unitSystem);
    const anchorVal = Number.isFinite(anchorParamsSi[param.id])
      ? anchorParamsSi[param.id]
      : (param.min + param.max) / 2;
    const snapped = snapToTrustRegion(siVal, param, param.min, param.max, anchorVal);

    if (Math.abs(snapped - anchorVal) > 1e-6) {
      changed = true;
    }
    result[param.id] = snapped;
  }

  return changed ? result : null;
}

export function parseAiProcessReview(
  rawText: string,
  meta: { provider: AiProvider; model: string; anonymized: boolean },
  context?: {
    job: MoldingJob;
    anchorParamsSi: Record<string, number>;
    unitSystem: UnitSystem;
  }
): AiProcessReviewResult {
  const now = new Date().toISOString();
  const obj = extractJsonObject(rawText);

  if (!obj) {
    const recovered = extractFallbackSummaryFromMalformedJson(rawText);
    if (recovered) {
      return {
        generatedAt: now,
        providerUsed: meta.provider,
        modelUsed: meta.model,
        anonymized: meta.anonymized,
        executiveSummary: recovered,
        hiddenNoteInsights: [],
        biasAndErrorAssessment: [
          'The AI response was truncated or contained invalid JSON, so only the executive summary could be recovered. Run the audit again for full structured insights.',
        ],
        nextExperimentSuggestion: null,
        shopFloorChecklist: [],
      };
    }

    const stripped = rawText
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/i, '')
      .trim();
    const isBrokenJson = stripped.startsWith('{') && /"\w+"\s*:/.test(stripped);
    return {
      generatedAt: now,
      providerUsed: meta.provider,
      modelUsed: meta.model,
      anonymized: meta.anonymized,
      executiveSummary: isBrokenJson
        ? 'The AI returned incomplete or malformed JSON that could not be parsed. Try running the audit again.'
        : stripped || 'No summary returned by model.',
      hiddenNoteInsights: [],
      biasAndErrorAssessment: [],
      nextExperimentSuggestion: null,
      shopFloorChecklist: [],
    };
  }

  const executiveSummary =
    typeof obj.executiveSummary === 'string' && obj.executiveSummary.trim()
      ? obj.executiveSummary.trim()
      : 'AI process review completed.';

  const hiddenNoteInsights: AiNoteInsight[] = [];
  if (Array.isArray(obj.hiddenNoteInsights)) {
    for (const item of obj.hiddenNoteInsights) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const summary = typeof rec.summary === 'string' ? rec.summary.trim() : '';
      if (!summary) continue;

      const rawTrialNum = Number(rec.trialNumber);
      const trialNumber =
        Number.isFinite(rawTrialNum) && rawTrialNum > 0 ? Math.round(rawTrialNum) : null;

      const rawIssue = typeof rec.issueType === 'string' ? rec.issueType.trim() : '';
      const issueType = VALID_ISSUE_TYPES.has(rawIssue as AiNoteInsight['issueType'])
        ? (rawIssue as AiNoteInsight['issueType'])
        : 'process_event';

      const rawDef =
        typeof rec.suggestedDefect === 'string'
          ? (rec.suggestedDefect.trim().toLowerCase() as DefectType)
          : null;
      const suggestedDefect = rawDef && VALID_DEFECT_IDS.has(rawDef) ? rawDef : null;
      const suggestExclude = Boolean(rec.suggestExclude);

      const evidenceQuote =
        typeof rec.evidenceQuote === 'string' && rec.evidenceQuote.trim()
          ? rec.evidenceQuote.trim()
          : undefined;

      hiddenNoteInsights.push({
        trialNumber,
        issueType,
        summary,
        suggestedDefect,
        suggestExclude,
        evidenceQuote,
      });
    }
  }

  const biasAndErrorAssessment = Array.isArray(obj.biasAndErrorAssessment)
    ? obj.biasAndErrorAssessment
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim())
    : [];

  let nextExperimentSuggestion: AiDeconfoundingExperiment | null = null;
  if (obj.nextExperimentSuggestion && typeof obj.nextExperimentSuggestion === 'object') {
    const exp = obj.nextExperimentSuggestion as Record<string, unknown>;
    const title = typeof exp.title === 'string' ? exp.title.trim() : '';
    const rationale = typeof exp.rationale === 'string' ? exp.rationale.trim() : '';
    const suggestedChanges =
      typeof exp.suggestedChanges === 'string' ? exp.suggestedChanges.trim() : '';
    const resolvedParamsSi = context
      ? sanitizeProposedExperimentParams(
          exp.proposedParams,
          context.job,
          context.anchorParamsSi,
          context.unitSystem
        )
      : null;

    if (title || rationale || suggestedChanges || resolvedParamsSi) {
      nextExperimentSuggestion = {
        title: title || 'Suggested Verification Run',
        rationale,
        suggestedChanges,
        resolvedParamsSi,
      };
    }
  }

  const shopFloorChecklist = Array.isArray(obj.shopFloorChecklist)
    ? obj.shopFloorChecklist
        .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        .map((x) => x.trim())
    : [];

  return {
    generatedAt: now,
    providerUsed: meta.provider,
    modelUsed: meta.model,
    anonymized: meta.anonymized,
    executiveSummary,
    hiddenNoteInsights,
    biasAndErrorAssessment,
    nextExperimentSuggestion,
    shopFloorChecklist,
  };
}

export function buildCopilotChatMessages(
  job: MoldingJob,
  recommendation: OptimizationRecommendation,
  dataHealth: DataHealthReport,
  unitSystem: UnitSystem,
  history: AiChatMessage[],
  userQuestion: string,
  anonymizeMetadata = true
): AiChatMessage[] {
  const context = buildGroundedJobContext(
    job,
    recommendation,
    dataHealth,
    unitSystem,
    anonymizeMetadata
  );
  const systemPrompt = [
    'You are MoldTune\'s AI Injection Molding Process Copilot.',
    'Answer concisely and practically for a process engineer or setup technician.',
    `Always use ${unitSystem} units matching the job context, cite exact trial numbers (e.g., T4), and never fabricate measurements.`,
    'Defer numerical curve-fitting and setpoint optimization to MoldTune\'s deterministic Ridge/Desirability engine; focus on explaining trade-offs, interpreting sensitivities, catching hidden confounders in trial notes, and suggesting practical press checks.',
    '',
    context,
  ].join('\n');

  const recentHistory = history
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-8);

  return [
    { role: 'system', content: systemPrompt },
    ...recentHistory,
    { role: 'user', content: userQuestion.trim() },
  ];
}

export function buildSmartColumnMappingMessages(
  headers: string[],
  sampleRows: string[][],
  job: MoldingJob
): AiChatMessage[] {
  const colDescriptions = headers.map((h, idx) => {
    const samples = sampleRows
      .slice(0, 2)
      .map((r) => (r[idx] ?? '').trim())
      .filter(Boolean)
      .join(' | ');
    return `col ${idx}: header="${h}"${samples ? `, samples=[${samples}]` : ''}`;
  });

  const paramList = job.parameters
    .map((p) => `"param:${p.id}" (${p.name}, quantity=${p.quantity}, active=${p.active})`)
    .join('\n  ');
  const outputList = job.outputs
    .map((o) => `"output:${o.id}" (${o.name}, quantity=${o.quantity})`)
    .join('\n  ');

  const systemPrompt = [
    'You map CSV/controller export columns to MoldTune injection molding job fields.',
    'Return ONLY a raw valid JSON object (no markdown code fences) with schema:',
    '{"mappings":[{"columnIndex":0,"target":"ignore"|"trialNumber"|"defects"|"notes"|"param:<id>"|"output:<id>"}],"suggestedUnitSystem":"SI"|"US"|null}',
    'Rules:',
    '- Each param:<id>, output:<id>, trialNumber, defects, and notes target may be assigned at most ONCE.',
    '- Use "SI" if values/headers indicate °C, bar, mm, mm/s, g; use "US" if °F, psi, in, in/s, oz; else null.',
    '- If a column does not clearly match any field, use "ignore".',
  ].join('\n');

  const userPrompt = [
    'Available MoldTune targets:',
    `  ${paramList}`,
    `  ${outputList}`,
    '  "trialNumber", "defects", "notes", "ignore"',
    '',
    'CSV Columns:',
    ...colDescriptions,
  ].join('\n');

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
}

export function parseAiColumnMappings(
  rawText: string,
  headers: string[],
  job: MoldingJob
): {
  mappings: ColumnTarget[];
  suggestedUnitSystem: UnitSystem | null;
  mappedCount: number;
} {
  const result: ColumnTarget[] = headers.map(() => ({ kind: 'ignore' }));
  const obj = extractJsonObject(rawText);
  if (!obj) {
    return { mappings: result, suggestedUnitSystem: null, mappedCount: 0 };
  }

  const validParamIds = new Set(job.parameters.map((p) => p.id));
  const validOutputIds = new Set(job.outputs.map((o) => o.id));
  const usedTargets = new Set<string>();

  if (Array.isArray(obj.mappings)) {
    for (const entry of obj.mappings) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const colIdx = Number(rec.columnIndex);
      const rawTarget = typeof rec.target === 'string' ? rec.target.trim() : '';
      if (!Number.isInteger(colIdx) || colIdx < 0 || colIdx >= headers.length || !rawTarget) {
        continue;
      }

      if (rawTarget === 'trialNumber' || rawTarget === 'defects' || rawTarget === 'notes') {
        if (!usedTargets.has(rawTarget)) {
          usedTargets.add(rawTarget);
          result[colIdx] = { kind: rawTarget };
        }
      } else if (rawTarget.startsWith('param:')) {
        const id = rawTarget.slice(6);
        if (validParamIds.has(id) && !usedTargets.has(rawTarget)) {
          usedTargets.add(rawTarget);
          result[colIdx] = { kind: 'param', id };
        }
      } else if (rawTarget.startsWith('output:')) {
        const id = rawTarget.slice(7);
        if (validOutputIds.has(id) && !usedTargets.has(rawTarget)) {
          usedTargets.add(rawTarget);
          result[colIdx] = { kind: 'output', id };
        }
      }
    }
  }

  const rawUnit = obj.suggestedUnitSystem;
  const suggestedUnitSystem: UnitSystem | null =
    rawUnit === 'SI' || rawUnit === 'US' ? rawUnit : null;
  const mappedCount = result.filter((m) => m.kind !== 'ignore').length;

  return { mappings: result, suggestedUnitSystem, mappedCount };
}
