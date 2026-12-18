import React, { useMemo, useState } from 'react';
import { AlertTriangle, FileSpreadsheet, Sparkles, Upload, X, XCircle } from 'lucide-react';
import { buildSmartColumnMappingMessages, parseAiColumnMappings } from '../../engine/aiPrompts';
import { callAiProvider, isLocalHostUrl } from '../../engine/aiClient';
import { auditImportPreview } from '../../engine/diagnostics';
import { useJobStore } from '../../store/JobContext';
import { UnitSystem } from '../../types/molding';
import {
  autoMapColumns,
  buildTrialsFromParsedRows,
  ColumnTarget,
  computeBoundsToCoverTrials,
  detectUnitSystemFromHeaders,
  parseTabularText,
  planImport,
} from '../../utils/csv';
import { formatValue, getUnitLabel } from '../../utils/units';

interface Props {
  open: boolean;
  onClose: () => void;
}

function encodeTarget(t: ColumnTarget): string {
  if (t.kind === 'param') return `param:${t.id}`;
  if (t.kind === 'output') return `output:${t.id}`;
  return t.kind;
}

function decodeTarget(val: string): ColumnTarget {
  if (val.startsWith('param:')) return { kind: 'param', id: val.slice(6) };
  if (val.startsWith('output:')) return { kind: 'output', id: val.slice(7) };
  if (val === 'trialNumber' || val === 'defects' || val === 'notes' || val === 'newOutput') return { kind: val };
  return { kind: 'ignore' };
}

export function CsvImportModal({ open, onClose }: Props) {
  const {
    activeJob,
    unitSystem,
    recommendation,
    aiSettings,
    aiApiKey,
    updateActiveJob,
    setActiveTab,
  } = useJobStore();
  const [rawText, setRawText] = useState('');
  const [csvUnits, setCsvUnits] = useState<UnitSystem>(unitSystem);
  const [manualMappings, setManualMappings] = useState<ColumnTarget[] | null>(null);
  const [widenBounds, setWidenBounds] = useState(true);
  const [detectedUnits, setDetectedUnits] = useState<UnitSystem | null>(null);
  const [aiMappingBusy, setAiMappingBusy] = useState(false);
  const [aiMappingInfo, setAiMappingInfo] = useState<string | null>(null);
  const [aiMappingError, setAiMappingError] = useState<string | null>(null);

  /** Sets the raw text and, when the headers say which units they use, switches the units toggle. */
  const loadText = (text: string) => {
    setRawText(text);
    const detected = detectUnitSystemFromHeaders(parseTabularText(text).headers);
    setDetectedUnits(detected);
    if (detected) setCsvUnits(detected);
  };

  const buildExamplePaste = () => {
    const activeParams = activeJob.parameters.filter((p) => p.active);
    const headers = [
      ...activeParams.map((p) => `${p.name} (${getUnitLabel(p.quantity, csvUnits, p.customUnit)})`),
      ...activeJob.outputs.map((o) => `${o.name} (${getUnitLabel(o.quantity, csvUnits, o.customUnit)})`),
      'Defects',
      'Notes',
    ];
    const row1 = [
      ...activeParams.map((p) => {
        const base = recommendation.currentParams[p.id] ?? (p.min + p.max) / 2;
        return formatValue(base, p.quantity, csvUnits);
      }),
      ...activeJob.outputs.map((o) => formatValue(o.target - o.tolerance * 0.4, o.quantity, csvUnits)),
      '',
      'Example check run A',
    ];
    const row2 = [
      ...activeParams.map((p) => {
        const rec = recommendation.recommendedParams[p.id] ?? (p.min + p.max) / 2;
        return formatValue(rec, p.quantity, csvUnits);
      }),
      ...activeJob.outputs.map((o) => formatValue(o.target, o.quantity, csvUnits)),
      '',
      'Example verification run B',
    ];
    return [headers.join('\t'), row1.join('\t'), row2.join('\t')].join('\n');
  };

  const parsed = useMemo(() => parseTabularText(rawText), [rawText]);

  const mappings = useMemo(() => {
    if (manualMappings && manualMappings.length === parsed.headers.length) {
      return manualMappings;
    }
    return autoMapColumns(parsed.headers, activeJob, parsed.rows);
  }, [manualMappings, parsed.headers, parsed.rows, activeJob]);

  const nextTrialNum = useMemo(
    () => activeJob.trials.reduce((m, t) => Math.max(m, t.trialNumber), 0) + 1,
    [activeJob.trials]
  );

  const plan = useMemo(
    () => planImport(activeJob, parsed.headers, parsed.rows, mappings, csvUnits),
    [activeJob, parsed.headers, parsed.rows, mappings, csvUnits]
  );

  const preview = useMemo(() => {
    if (parsed.rows.length === 0) return { trials: [], skippedCount: 0, warnings: [] };
    return buildTrialsFromParsedRows(
      parsed.rows,
      plan.mappings,
      plan.job,
      csvUnits,
      nextTrialNum
    );
  }, [parsed.rows, plan, csvUnits, nextTrialNum]);

  const boundsChanges = useMemo(
    () => computeBoundsToCoverTrials(plan.job.parameters, preview.trials),
    [plan.job.parameters, preview.trials]
  );

  const jobBeforeWidening = useMemo(() => {
    const parameters = plan.job.parameters.map((p) => ({
      ...p,
      active: p.active || plan.paramsToActivate.includes(p.id),
    }));
    return { ...plan.job, parameters };
  }, [plan]);

  const importAudit = useMemo(() => {
    if (parsed.rows.length === 0) {
      return { findings: [], suggestedUnitSystem: null };
    }
    return auditImportPreview(
      parsed.rows,
      plan.mappings,
      preview.trials,
      jobBeforeWidening,
      csvUnits,
      {
        headers: parsed.headers,
        suppressOobWarning: widenBounds,
      }
    );
  }, [parsed.rows, parsed.headers, plan.mappings, preview.trials, jobBeforeWidening, csvUnits, widenBounds]);

  /** The job as it will look after import (outputs, activated params, widened bounds). */
  const jobAfterImport = useMemo(() => {
    const shouldWiden = widenBounds && importAudit.suggestedUnitSystem === null;
    const parameters = jobBeforeWidening.parameters.map((p) => {
      const b = shouldWiden ? boundsChanges[p.id] : undefined;
      return b ? { ...p, min: b.min, max: b.max } : p;
    });
    return { ...jobBeforeWidening, parameters };
  }, [jobBeforeWidening, widenBounds, boundsChanges, importAudit.suggestedUnitSystem]);

  const unfedOutputs = plan.job.outputs.filter(
    (o) => !plan.mappings.some((m) => m.kind === 'output' && m.id === o.id)
  );

  if (!open) return null;

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    loadText(text);
    setManualMappings(null);
    setAiMappingInfo(null);
    setAiMappingError(null);
  };

  const handleMappingChange = (colIdx: number, val: string) => {
    const next = [...mappings];
    next[colIdx] = decodeTarget(val);
    setManualMappings(next);
  };

  const canAiMap =
    aiSettings.enabled &&
    aiSettings.model.trim().length > 0 &&
    (aiApiKey.trim().length > 0 ||
      (aiSettings.provider === 'openai_compat' && isLocalHostUrl(aiSettings.baseUrl)));

  const handleAiSmartMap = async () => {
    if (!canAiMap || parsed.headers.length === 0 || aiMappingBusy) return;
    setAiMappingBusy(true);
    setAiMappingInfo(null);
    setAiMappingError(null);
    try {
      const messages = buildSmartColumnMappingMessages(
        parsed.headers,
        parsed.rows,
        activeJob
      );
      const raw = await callAiProvider(aiSettings, aiApiKey, messages, { jsonMode: true });
      const res = parseAiColumnMappings(raw, parsed.headers, activeJob);
      setManualMappings(res.mappings);
      if (res.suggestedUnitSystem) {
        setCsvUnits(res.suggestedUnitSystem);
      }
      setAiMappingInfo(
        `AI (${aiSettings.model.trim()}) mapped ${res.mappedCount} of ${parsed.headers.length} columns${
          res.suggestedUnitSystem ? ` and detected ${res.suggestedUnitSystem} units` : ''
        }.`
      );
    } catch (err) {
      setAiMappingError(
        err instanceof Error ? err.message : 'AI column mapping failed.'
      );
    } finally {
      setAiMappingBusy(false);
    }
  };

  const handleImport = () => {
    if (preview.trials.length === 0) return;
    const trials = preview.trials;
    const { outputs, parameters } = jobAfterImport;
    updateActiveJob((job) => ({
      ...job,
      outputs,
      parameters,
      trials: [...job.trials, ...trials],
    }));
    onClose();
    setRawText('');
    setManualMappings(null);
    setDetectedUnits(null);
    setWidenBounds(true);
    setAiMappingInfo(null);
    setAiMappingError(null);
    setActiveTab('trials');
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="csv-modal-title">
      <div className="modal-panel">
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FileSpreadsheet size={18} color="var(--accent)" />
            <h2 id="csv-modal-title" style={{ margin: 0, fontSize: 16 }}>
              Batch Import Trials (CSV or Excel Copy-Paste)
            </h2>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} aria-label="Close modal">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body stack-gap">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label className="btn" style={{ cursor: 'pointer' }}>
                <Upload size={14} />
                Upload .CSV / .TSV File
                <input
                  type="file"
                  accept=".csv,.tsv,.txt,text/csv"
                  style={{ display: 'none' }}
                  onChange={handleFileUpload}
                />
              </label>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setRawText(buildExamplePaste());
                  setManualMappings(null);
                  setDetectedUnits(null);
                  setAiMappingInfo(null);
                  setAiMappingError(null);
                }}
              >
                Load Example Paste
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                Units in File:
              </span>
              <div className="segmented">
                <button
                  type="button"
                  className={`segmented-btn ${csvUnits === 'SI' ? 'active' : ''}`}
                  onClick={() => {
                    setCsvUnits('SI');
                    setDetectedUnits(null);
                  }}
                >
                  Metric (SI)
                </button>
                <button
                  type="button"
                  className={`segmented-btn ${csvUnits === 'US' ? 'active' : ''}`}
                  onClick={() => {
                    setCsvUnits('US');
                    setDetectedUnits(null);
                  }}
                >
                  US Customary
                </button>
              </div>
            </div>
          </div>

          <div className="field">
            <label htmlFor="csv-paste-area" className="field-label">
              Paste CSV or tab-separated spreadsheet rows (first row = headers)
            </label>
            <textarea
              id="csv-paste-area"
              className="textarea mono"
              rows={5}
              placeholder="Paste rows directly from Excel / Google Sheets or upload a CSV file..."
              value={rawText}
              onChange={(e) => {
                loadText(e.target.value);
                setManualMappings(null);
                setAiMappingInfo(null);
                setAiMappingError(null);
              }}
            />
          </div>

          {parsed.headers.length > 0 && (
            <div>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  marginBottom: 8,
                  flexWrap: 'wrap',
                }}
              >
                <h3 style={{ margin: 0, fontSize: 13.5 }}>
                  Column Mapping ({parsed.rows.length} data {parsed.rows.length === 1 ? 'row' : 'rows'} detected)
                </h3>
                {canAiMap && (
                  <button
                    id="btn-ai-smart-map"
                    type="button"
                    className="btn btn-sm"
                    disabled={aiMappingBusy}
                    onClick={handleAiSmartMap}
                  >
                    <Sparkles size={13} />
                    {aiMappingBusy ? 'Mapping…' : 'AI Smart Map'}
                  </button>
                )}
              </div>

              {aiMappingInfo && (
                <div className="status-banner success" style={{ marginBottom: 8 }}>
                  <span style={{ fontSize: 12.5 }}>{aiMappingInfo}</span>
                </div>
              )}
              {aiMappingError && (
                <div className="status-banner warn" style={{ marginBottom: 8 }}>
                  <span style={{ fontSize: 12.5 }}>{aiMappingError}</span>
                </div>
              )}
              <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Source Header</th>
                      <th>Sample Cell</th>
                      <th>Map To Job Field</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.headers.map((header, idx) => (
                      <tr key={idx}>
                        <td>
                          <strong>{header}</strong>
                        </td>
                        <td className="mono" style={{ color: 'var(--text-muted)' }}>
                          {parsed.rows[0]?.[idx] || '—'}
                        </td>
                        <td>
                          <select
                            className="select input-sm"
                            value={encodeTarget(mappings[idx] ?? { kind: 'ignore' })}
                            onChange={(e) => handleMappingChange(idx, e.target.value)}
                          >
                            <option value="ignore">— Ignore Column —</option>
                            <option value="trialNumber">Trial #</option>
                            <optgroup label="Process Parameters">
                              {activeJob.parameters.map((p) => (
                                <option key={p.id} value={`param:${p.id}`}>
                                  {p.name} ({getUnitLabel(p.quantity, csvUnits, p.customUnit)})
                                </option>
                              ))}
                            </optgroup>
                            <optgroup label="Target Outputs">
                              {activeJob.outputs.map((o) => (
                                <option key={o.id} value={`output:${o.id}`}>
                                  {o.name} ({getUnitLabel(o.quantity, csvUnits, o.customUnit)})
                                </option>
                              ))}
                            </optgroup>
                            <option value="newOutput">+ New result from this column</option>
                            <option value="defects">Defects</option>
                            <option value="notes">Notes</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {parsed.rows.length > 0 && (importAudit.findings.length > 0 || preview.warnings.length > 0) && (
            <div className="stack-gap" style={{ gap: 8 }}>
              {importAudit.findings.map((finding) => {
                const isUnitMismatch =
                  finding.id === 'import-unit-mismatch' &&
                  importAudit.suggestedUnitSystem !== null;
                return (
                  <div
                    key={finding.id}
                    className={`status-banner ${finding.severity === 'error' ? 'danger' : 'warn'}`}
                    style={{ marginBottom: 0, alignItems: 'flex-start' }}
                  >
                    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                      {finding.severity === 'error' ? (
                        <XCircle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                      ) : (
                        <AlertTriangle size={15} style={{ flexShrink: 0, marginTop: 2 }} />
                      )}
                      <div>
                        <div style={{ fontWeight: 700 }}>{finding.title}</div>
                        <div style={{ fontSize: 12 }}>{finding.detail}</div>
                      </div>
                    </div>
                    {isUnitMismatch && importAudit.suggestedUnitSystem && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          setCsvUnits(importAudit.suggestedUnitSystem!);
                          setDetectedUnits(null);
                        }}
                      >
                        Switch to{' '}
                        {importAudit.suggestedUnitSystem === 'US'
                          ? 'US Customary'
                          : 'Metric (SI)'}
                      </button>
                    )}
                  </div>
                );
              })}
              {preview.warnings.length > 0 && (
                <div className="status-banner warn" style={{ marginBottom: 0 }}>
                  <span style={{ fontSize: 12 }}>
                    {preview.warnings.slice(0, 3).join(' ')}
                    {preview.warnings.length > 3
                      ? ` (+${preview.warnings.length - 3} more)`
                      : ''}
                  </span>
                </div>
              )}
            </div>
          )}

          {parsed.rows.length > 0 && (() => {
            const notes: string[] = [];
            if (detectedUnits) {
              notes.push(
                `Headers use ${detectedUnits === 'US' ? 'US Customary' : 'Metric'} units, so the file is read as ${detectedUnits === 'US' ? 'US Customary' : 'Metric (SI)'}.`
              );
            }
            for (const o of plan.newOutputs) {
              notes.push(
                `Adds result "${o.name}" (goal: ${o.goal}, starting target ${formatValue(o.target, o.quantity, csvUnits)} ${getUnitLabel(o.quantity, csvUnits, o.customUnit)} from your data). Adjust it in Job Setup.`
              );
            }
            for (const id of plan.droppedOutputIds) {
              const o = activeJob.outputs.find((x) => x.id === id);
              if (o) notes.push(`Removes the unused default result "${o.name}" (no column feeds it).`);
            }
            if (plan.paramsToActivate.length > 0) {
              notes.push(
                `Turns on ${plan.paramsToActivate
                  .map((id) => activeJob.parameters.find((p) => p.id === id)?.name ?? id)
                  .join(', ')} so the model uses that data.`
              );
            }
            const boundIds = Object.keys(boundsChanges);
            return notes.length > 0 || boundIds.length > 0 ? (
              <div className="status-banner" style={{ marginBottom: 0, display: 'block' }}>
                <div style={{ fontWeight: 700, marginBottom: 4 }}>This import will also:</div>
                <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
                  {notes.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
                {boundIds.length > 0 && (
                  <label style={{ display: 'flex', gap: 6, alignItems: 'flex-start', fontSize: 12.5, marginTop: 6 }}>
                    <input
                      id="csv-widen-bounds"
                      type="checkbox"
                      checked={widenBounds}
                      onChange={(e) => setWidenBounds(e.target.checked)}
                    />
                    <span>
                      Widen parameter windows to cover the imported runs:{' '}
                      {boundIds
                        .map((id) => {
                          const p = plan.job.parameters.find((x) => x.id === id)!;
                          const b = boundsChanges[id];
                          return `${p.name} ${formatValue(b.min, p.quantity, csvUnits)}–${formatValue(b.max, p.quantity, csvUnits)} ${getUnitLabel(p.quantity, csvUnits, p.customUnit)}`;
                        })
                        .join('; ')}
                    </span>
                  </label>
                )}
              </div>
            ) : null;
          })()}

          {parsed.rows.length > 0 && (
            <div className={`status-banner ${preview.trials.length > 0 ? 'success' : 'warn'}`} style={{ marginBottom: 0 }}>
              <span>
                Ready to import <strong>{preview.trials.length}</strong> valid{' '}
                {preview.trials.length === 1 ? 'trial' : 'trials'}
                {preview.skippedCount > 0 ? ` (${preview.skippedCount} skipped due to missing required outputs)` : ''}.
                {unfedOutputs.length > 0 && (
                  <>
                    {' '}No column is mapped to <strong>{unfedOutputs.map((o) => o.name).join(', ')}</strong>. Map
                    the matching column to it, or choose “+ New result from this column”.
                  </>
                )}
              </span>
            </div>
          )}
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            id="btn-confirm-csv-import"
            type="button"
            className="btn btn-primary"
            disabled={preview.trials.length === 0}
            onClick={handleImport}
          >
            Import {preview.trials.length} {preview.trials.length === 1 ? 'Trial' : 'Trials'}
          </button>
        </div>
      </div>
    </div>
  );
}
