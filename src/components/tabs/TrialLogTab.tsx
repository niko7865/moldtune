import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  FileSpreadsheet,
  Info,
  Plus,
  Send,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { DEFECT_CATALOG } from '../../data/presets';
import { isTargetInSpec } from '../../engine/desirability';
import { useJobStore } from '../../store/JobContext';
import { DefectType, TrialRun } from '../../types/molding';
import { exportJobToCsv } from '../../utils/csv';
import { formatValue, fromDisplayValue, getUnitLabel } from '../../utils/units';

interface Props {
  onOpenCsvImport: () => void;
}

export function TrialLogTab({ onOpenCsvImport }: Props) {
  const {
    activeJob,
    unitSystem,
    dataHealth,
    addTrial,
    updateTrial,
    deleteTrial,
    applyParamsToTrialForm,
    setActiveTab,
  } = useJobStore();

  const [filter, setFilter] = useState<'all' | 'clean' | 'defects' | 'flagged'>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editParams, setEditParams] = useState<Record<string, string>>({});
  const [editOutputs, setEditOutputs] = useState<Record<string, string>>({});
  const [editDefects, setEditDefects] = useState<DefectType[]>([]);
  const [editNotes, setEditNotes] = useState('');

  const activeParams = useMemo(
    () => activeJob.parameters.filter((p) => p.active),
    [activeJob.parameters]
  );

  const flaggedCount = useMemo(
    () =>
      activeJob.trials.filter(
        (t) => !t.excluded && Boolean(dataHealth.trialFlags[t.id])
      ).length,
    [activeJob.trials, dataHealth.trialFlags]
  );

  const trialsSorted = useMemo(() => {
    const list = [...activeJob.trials].sort((a, b) => a.trialNumber - b.trialNumber);
    if (filter === 'clean') return list.filter((t) => t.defects.length === 0);
    if (filter === 'defects') return list.filter((t) => t.defects.length > 0);
    if (filter === 'flagged') {
      return list.filter((t) => !t.excluded && Boolean(dataHealth.trialFlags[t.id]));
    }
    return list;
  }, [activeJob.trials, filter, dataHealth.trialFlags]);

  const startEdit = (t: TrialRun) => {
    const ep: Record<string, string> = {};
    for (const p of activeParams) {
      const si = t.params[p.id];
      ep[p.id] = Number.isFinite(si) ? formatValue(si, p.quantity, unitSystem) : '';
    }
    const eo: Record<string, string> = {};
    for (const o of activeJob.outputs) {
      const si = t.outputs[o.id];
      eo[o.id] = Number.isFinite(si) ? formatValue(si, o.quantity, unitSystem) : '';
    }
    setEditingId(t.id);
    setEditParams(ep);
    setEditOutputs(eo);
    setEditDefects(t.defects);
    setEditNotes(t.notes);
  };

  const saveEdit = (t: TrialRun) => {
    const nextParams = { ...t.params };
    for (const p of activeParams) {
      const parsed = Number(editParams[p.id]);
      if (Number.isFinite(parsed)) {
        nextParams[p.id] = fromDisplayValue(parsed, p.quantity, unitSystem);
      }
    }
    const nextOutputs = { ...t.outputs };
    for (const o of activeJob.outputs) {
      const parsed = Number(editOutputs[o.id]);
      if (Number.isFinite(parsed)) {
        nextOutputs[o.id] = fromDisplayValue(parsed, o.quantity, unitSystem);
      }
    }
    updateTrial(t.id, {
      params: nextParams,
      outputs: nextOutputs,
      defects: editDefects,
      notes: editNotes.trim(),
    });
    setEditingId(null);
  };

  const handleDuplicate = (t: TrialRun) => {
    addTrial({
      params: { ...t.params },
      outputs: { ...t.outputs },
      defects: [...t.defects],
      notes: t.notes ? `${t.notes} (copy)` : 'Duplicated trial',
    });
  };

  const handleAddBlank = () => {
    const last = activeJob.trials[activeJob.trials.length - 1];
    const params: Record<string, number> = {};
    for (const p of activeParams) {
      params[p.id] = last?.params[p.id] ?? (p.min + p.max) / 2;
    }
    const outputs: Record<string, number> = {};
    for (const o of activeJob.outputs) {
      outputs[o.id] = o.target;
    }
    const created = addTrial({
      params,
      outputs,
      defects: [],
      notes: '',
    });
    startEdit(created);
  };

  const handleDownloadCsv = () => {
    const csv = exportJobToCsv(activeJob, unitSystem);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeJob.partNumber || 'moldtune'}-trials.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">Trial Run Log &amp; Batch Table</h2>
          <p className="card-subtitle">
            Edit past runs, exclude outlier trials from modeling, or batch import from CSV / Excel
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <div className="segmented" role="group" aria-label="Trial filter">
            <button
              type="button"
              className={`segmented-btn ${filter === 'all' ? 'active' : ''}`}
              onClick={() => setFilter('all')}
            >
              All ({activeJob.trials.length})
            </button>
            <button
              type="button"
              className={`segmented-btn ${filter === 'clean' ? 'active' : ''}`}
              onClick={() => setFilter('clean')}
            >
              Clean ({activeJob.trials.filter((t) => t.defects.length === 0).length})
            </button>
            <button
              type="button"
              className={`segmented-btn ${filter === 'defects' ? 'active' : ''}`}
              onClick={() => setFilter('defects')}
            >
              Defects ({activeJob.trials.filter((t) => t.defects.length > 0).length})
            </button>
            {flaggedCount > 0 && (
              <button
                type="button"
                className={`segmented-btn ${filter === 'flagged' ? 'active' : ''}`}
                onClick={() => setFilter('flagged')}
              >
                Flagged ({flaggedCount})
              </button>
            )}
          </div>

          <button type="button" className="btn" onClick={onOpenCsvImport}>
            <FileSpreadsheet size={15} />
            Import CSV / Paste
          </button>
          <button type="button" className="btn" onClick={handleDownloadCsv}>
            <Download size={15} />
            Export CSV
          </button>
          <button type="button" className="btn btn-primary" onClick={handleAddBlank}>
            <Plus size={15} />
            Add Row
          </button>
        </div>
      </div>

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th title="Exclude outlier from model fitting">Use</th>
              {activeParams.map((p) => (
                <th key={p.id} className="num-right">
                  {p.shortName} ({getUnitLabel(p.quantity, unitSystem, p.customUnit)})
                </th>
              ))}
              {activeJob.outputs.map((o) => (
                <th key={o.id} className="num-right">
                  {o.shortName} ({getUnitLabel(o.quantity, unitSystem, o.customUnit)})
                </th>
              ))}
              <th>Defects</th>
              <th>Notes</th>
              <th style={{ textAlign: 'right' }}>Actions</th>
            </tr>
          </thead>
          <tbody>
            {trialsSorted.length === 0 ? (
              <tr>
                <td
                  colSpan={5 + activeParams.length + activeJob.outputs.length}
                  style={{ textAlign: 'center', padding: 28, color: 'var(--text-muted)' }}
                >
                  No trials match this filter yet.
                </td>
              </tr>
            ) : (
              trialsSorted.map((t) => {
                const isEditing = editingId === t.id;
                return (
                  <tr key={t.id} className={t.excluded ? 'row-excluded' : undefined}>
                    <td className="tabular" style={{ fontWeight: 700 }}>
                      <div style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        <span>T{t.trialNumber}</span>
                        {!t.excluded &&
                          dataHealth.trialFlags[t.id] &&
                          (() => {
                            const flag = dataHealth.trialFlags[t.id];
                            const badgeClass =
                              flag.highestSeverity === 'error'
                                ? 'badge-danger'
                                : flag.highestSeverity === 'warning'
                                ? 'badge-warn'
                                : 'badge-info';
                            const tooltip = flag.findings.map((f) => f.title).join(' | ');
                            return (
                              <button
                                type="button"
                                className={`badge ${badgeClass} trial-flag-btn`}
                                title={`${tooltip} (Click to inspect in Data Health Audit)`}
                                aria-label={`Data health flags for Trial ${t.trialNumber}: ${tooltip}`}
                                onClick={() => setActiveTab('analysis')}
                              >
                                {flag.highestSeverity === 'error' ? (
                                  <XCircle size={11} />
                                ) : flag.highestSeverity === 'warning' ? (
                                  <AlertTriangle size={11} />
                                ) : (
                                  <Info size={11} />
                                )}
                                {flag.findings.length > 1 ? flag.findings.length : null}
                              </button>
                            );
                          })()}
                      </div>
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        checked={!t.excluded}
                        onChange={(e) =>
                          updateTrial(t.id, { excluded: !e.target.checked })
                        }
                        title={t.excluded ? 'Include in model' : 'Exclude from model'}
                        aria-label={`Include Trial ${t.trialNumber} in model`}
                      />
                    </td>
                    {activeParams.map((p) => (
                      <td key={p.id} className="num-right">
                        {isEditing ? (
                          <input
                            type="number"
                            step="any"
                            className="input input-sm tabular"
                            style={{ width: 82, textAlign: 'right' }}
                            value={editParams[p.id] ?? ''}
                            onChange={(e) =>
                              setEditParams((prev) => ({ ...prev, [p.id]: e.target.value }))
                            }
                          />
                        ) : (
                          formatValue(t.params[p.id], p.quantity, unitSystem)
                        )}
                      </td>
                    ))}
                    {activeJob.outputs.map((o) => {
                      const valSi = t.outputs[o.id];
                      const inSpec = isTargetInSpec(valSi, o);
                      return (
                        <td key={o.id} className="num-right">
                          {isEditing ? (
                            <input
                              type="number"
                              step="any"
                              className="input input-sm tabular"
                              style={{ width: 88, textAlign: 'right' }}
                              value={editOutputs[o.id] ?? ''}
                              onChange={(e) =>
                                setEditOutputs((prev) => ({ ...prev, [o.id]: e.target.value }))
                              }
                            />
                          ) : (
                            <span
                              style={{
                                fontWeight: 700,
                                color: inSpec ? 'var(--success)' : 'var(--text-primary)',
                              }}
                            >
                              {formatValue(valSi, o.quantity, unitSystem)}
                            </span>
                          )}
                        </td>
                      );
                    })}
                    <td>
                      {isEditing ? (
                        <div className="chip-group" style={{ maxWidth: 230 }}>
                          {DEFECT_CATALOG.map((d) => {
                            const sel = editDefects.includes(d.id);
                            return (
                              <button
                                key={d.id}
                                type="button"
                                className={`defect-chip ${sel ? 'selected' : ''}`}
                                onClick={() =>
                                  setEditDefects((prev) =>
                                    prev.includes(d.id)
                                      ? prev.filter((x) => x !== d.id)
                                      : [...prev, d.id]
                                  )
                                }
                              >
                                {d.shortLabel}
                              </button>
                            );
                          })}
                        </div>
                      ) : t.defects.length > 0 ? (
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {t.defects.map((d) => (
                            <span key={d} className="badge badge-danger">
                              {DEFECT_CATALOG.find((x) => x.id === d)?.shortLabel ?? d}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="badge badge-success">Clean</span>
                      )}
                    </td>
                    <td style={{ maxWidth: 240 }}>
                      {isEditing ? (
                        <input
                          className="input input-sm"
                          value={editNotes}
                          onChange={(e) => setEditNotes(e.target.value)}
                        />
                      ) : (
                        <span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                          {t.notes || '—'}
                        </span>
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4 }}>
                        {isEditing ? (
                          <>
                            <button
                              type="button"
                              className="btn btn-primary btn-icon btn-sm"
                              title="Save changes"
                              onClick={() => saveEdit(t)}
                            >
                              <Check size={14} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon btn-sm"
                              title="Cancel editing"
                              onClick={() => setEditingId(null)}
                            >
                              <X size={14} />
                            </button>
                          </>
                        ) : (
                          <>
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => startEdit(t)}
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon btn-sm"
                              title="Load settings into Optimize form"
                              onClick={() => applyParamsToTrialForm(t.params)}
                            >
                              <Send size={13} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-icon btn-sm"
                              title="Duplicate trial"
                              onClick={() => handleDuplicate(t)}
                            >
                              <Copy size={13} />
                            </button>
                            <button
                              type="button"
                              className="btn btn-danger-ghost btn-icon btn-sm"
                              title="Delete trial"
                              onClick={() => deleteTrial(t.id)}
                            >
                              <Trash2 size={13} />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
