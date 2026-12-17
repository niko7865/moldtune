import { useState } from 'react';
import { Copy, Lock, Plus, RotateCcw, Trash2, Unlock, Zap } from 'lucide-react';
import { RESIN_PRESETS } from '../../data/presets';
import { useJobStore } from '../../store/JobContext';
import {
  GoalType,
  ProcessParameter,
  ResponseCategory,
  TargetOutput,
  UnitQuantity,
} from '../../types/molding';
import {
  formatValue,
  fromDisplayDelta,
  fromDisplayValue,
  getDecimals,
  getUnitLabel,
  roundToDecimals,
  toDisplayDelta,
  toDisplayValue,
} from '../../utils/units';

export function JobSetupTab() {
  const {
    activeJob,
    unitSystem,
    updateActiveJob,
    duplicateActiveJob,
    deleteJob,
    resetSampleJobs,
  } = useJobStore();

  const [newParamName, setNewParamName] = useState('');
  const [newParamQty, setNewParamQty] = useState<UnitQuantity>('custom');
  const [newParamUnit, setNewParamUnit] = useState('unit');
  const [newParamMin, setNewParamMin] = useState('0');
  const [newParamMax, setNewParamMax] = useState('100');
  const [newParamStep, setNewParamStep] = useState('5');
  const [appliedResinMsg, setAppliedResinMsg] = useState<string | null>(null);

  const selectedResin =
    RESIN_PRESETS.find((r) => r.id === activeJob.resinId) ?? RESIN_PRESETS[0];

  const applyResinWindows = () => {
    updateActiveJob((job) => ({
      ...job,
      parameters: job.parameters.map((p) => {
        if (p.id === 'melt_temp') {
          return { ...p, min: selectedResin.meltMin, max: selectedResin.meltMax };
        }
        if (p.id === 'mold_temp') {
          return { ...p, min: selectedResin.moldMin, max: selectedResin.moldMax };
        }
        if (p.id === 'hold_pressure') {
          return {
            ...p,
            min: selectedResin.holdPressureMin,
            max: selectedResin.holdPressureMax,
          };
        }
        return p;
      }),
    }));
    setAppliedResinMsg(
      `Applied ${selectedResin.name} melt, mold, and hold pressure windows.`
    );
  };

  const updateParam = (id: string, patch: Partial<ProcessParameter>) => {
    updateActiveJob((job) => ({
      ...job,
      parameters: job.parameters.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    }));
  };

  const addCustomParam = () => {
    const trimmed = newParamName.trim();
    if (!trimmed) return;
    const minNum = Number(newParamMin);
    const maxNum = Number(newParamMax);
    const stepNum = Number(newParamStep);
    if (!Number.isFinite(minNum) || !Number.isFinite(maxNum) || maxNum <= minNum) return;

    const id =
      'custom_' +
      trimmed
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .slice(0, 24) +
      '_' +
      Date.now().toString(36).slice(-3);

    const param: ProcessParameter = {
      id,
      name: trimmed,
      shortName: trimmed.slice(0, 12),
      category: 'custom',
      quantity: newParamQty,
      customUnit: newParamQty === 'custom' ? newParamUnit.trim() || 'unit' : undefined,
      min: fromDisplayValue(minNum, newParamQty, unitSystem),
      max: fromDisplayValue(maxNum, newParamQty, unitSystem),
      stepSize: Math.max(
        0.001,
        fromDisplayDelta(Number.isFinite(stepNum) && stepNum > 0 ? stepNum : 1, newParamQty, unitSystem)
      ),
      active: true,
      locked: false,
    };

    updateActiveJob((job) => ({
      ...job,
      parameters: [...job.parameters, param],
    }));
    setNewParamName('');
  };

  const updateOutput = (id: string, patch: Partial<TargetOutput>) => {
    updateActiveJob((job) => ({
      ...job,
      outputs: job.outputs.map((o) => (o.id === id ? { ...o, ...patch } : o)),
    }));
  };

  const addTargetOutput = () => {
    const nextIdx = activeJob.outputs.length + 1;
    const out: TargetOutput = {
      id: `target_${Date.now().toString(36).slice(-4)}`,
      name: `Dimension ${nextIdx}`,
      shortName: `Dim ${nextIdx}`,
      category: 'dimension',
      quantity: 'distance',
      goal: 'target',
      target: 20,
      tolerance: 0.05,
      weight: 1,
    };
    updateActiveJob((job) => ({
      ...job,
      outputs: [...job.outputs, out],
    }));
  };

  const removeTargetOutput = (id: string) => {
    if (activeJob.outputs.length <= 1) return;
    updateActiveJob((job) => ({
      ...job,
      outputs: job.outputs.filter((o) => o.id !== id),
    }));
  };

  return (
    <div className="stack-gap">
      {/* Top 2-col: Job Metadata & Resin Preset */}
      <section className="grid-2-equal">
        <div className="card">
          <div className="card-header">
            <h2 className="card-title">Job Information</h2>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="btn btn-sm" onClick={duplicateActiveJob}>
                <Copy size={13} />
                Duplicate
              </button>
              <button type="button" className="btn btn-sm" onClick={resetSampleJobs}>
                <RotateCcw size={13} />
                Restore Samples
              </button>
              <button
                type="button"
                className="btn btn-danger-ghost btn-sm"
                onClick={() => deleteJob(activeJob.id)}
              >
                <Trash2 size={13} />
                Delete Job
              </button>
            </div>
          </div>

          <div className="card-body form-grid">
            <div className="field">
              <label className="field-label" htmlFor="setup-job-name">Job Name</label>
              <input
                id="setup-job-name"
                className="input"
                value={activeJob.name}
                onChange={(e) =>
                  updateActiveJob((job) => ({ ...job, name: e.target.value }))
                }
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="setup-part-num">Part Number</label>
              <input
                id="setup-part-num"
                className="input"
                value={activeJob.partNumber}
                onChange={(e) =>
                  updateActiveJob((job) => ({ ...job, partNumber: e.target.value }))
                }
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="setup-machine">Machine / Press</label>
              <input
                id="setup-machine"
                className="input"
                value={activeJob.machineName}
                onChange={(e) =>
                  updateActiveJob((job) => ({ ...job, machineName: e.target.value }))
                }
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="setup-notes">Job Notes</label>
              <input
                id="setup-notes"
                className="input"
                value={activeJob.notes}
                onChange={(e) =>
                  updateActiveJob((job) => ({ ...job, notes: e.target.value }))
                }
              />
            </div>
          </div>
        </div>

        {/* Resin Preset Selector */}
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">Resin Material Preset</h2>
              <p className="card-subtitle">Quickly apply safe melt, mold, and hold pressure windows</p>
            </div>
            <button
              id="btn-apply-resin-window"
              type="button"
              className="btn btn-primary btn-sm"
              onClick={applyResinWindows}
            >
              <Zap size={13} />
              Apply Resin Window
            </button>
          </div>

          <div className="card-body stack-gap" style={{ gap: 10 }}>
            <div className="field">
              <label className="field-label" htmlFor="setup-resin-select">Material Grade</label>
              <select
                id="setup-resin-select"
                className="select"
                value={activeJob.resinId}
                onChange={(e) => {
                  setAppliedResinMsg(null);
                  updateActiveJob((job) => ({ ...job, resinId: e.target.value }));
                }}
              >
                {RESIN_PRESETS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} — {r.fullName} ({r.family})
                  </option>
                ))}
              </select>
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
                gap: 8,
                fontSize: 12.5,
              }}
            >
              <div style={{ padding: '8px 10px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>MELT TEMP</div>
                <strong className="tabular">
                  {formatValue(selectedResin.meltMin, 'temp', unitSystem)}–
                  {formatValue(selectedResin.meltMax, 'temp', unitSystem)}{' '}
                  {getUnitLabel('temp', unitSystem)}
                </strong>
              </div>
              <div style={{ padding: '8px 10px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>MOLD TEMP</div>
                <strong className="tabular">
                  {formatValue(selectedResin.moldMin, 'temp', unitSystem)}–
                  {formatValue(selectedResin.moldMax, 'temp', unitSystem)}{' '}
                  {getUnitLabel('temp', unitSystem)}
                </strong>
              </div>
              <div style={{ padding: '8px 10px', background: 'var(--bg-subtle)', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', fontWeight: 600 }}>SHRINKAGE</div>
                <strong className="tabular">{selectedResin.shrinkagePercent}</strong>
              </div>
            </div>

            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
              {selectedResin.notes}
            </div>

            {appliedResinMsg && (
              <div className="status-banner success" style={{ marginBottom: 0 }}>
                <span>{appliedResinMsg}</span>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Process Parameters Manager */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Process Parameters &amp; Machine Bounds ({unitSystem})</h2>
            <p className="card-subtitle">
              Activate parameters you want to track, lock fixed settings, and set safe min/max/step limits
            </p>
          </div>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Active</th>
                <th>Lock</th>
                <th>Parameter</th>
                <th>Unit</th>
                <th>Min</th>
                <th>Max</th>
                <th>Step Size</th>
              </tr>
            </thead>
            <tbody>
              {activeJob.parameters.map((p) => {
                const unit = getUnitLabel(p.quantity, unitSystem, p.customUnit);
                const dec = getDecimals(p.quantity, unitSystem);
                const minDisp = roundToDecimals(toDisplayValue(p.min, p.quantity, unitSystem), dec);
                const maxDisp = roundToDecimals(toDisplayValue(p.max, p.quantity, unitSystem), dec);
                const stepDisp = roundToDecimals(toDisplayDelta(p.stepSize, p.quantity, unitSystem), Math.max(1, dec));

                return (
                  <tr key={p.id} style={!p.active ? { opacity: 0.65 } : undefined}>
                    <td>
                      <input
                        type="checkbox"
                        checked={p.active}
                        onChange={(e) => updateParam(p.id, { active: e.target.checked })}
                        aria-label={`Activate ${p.name}`}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-icon btn-sm"
                        onClick={() => updateParam(p.id, { locked: !p.locked })}
                        title={p.locked ? 'Unlock' : 'Lock'}
                        style={{
                          borderColor: p.locked ? 'var(--warn-border)' : 'var(--border)',
                          background: p.locked ? 'var(--warn-bg)' : 'var(--bg-surface)',
                          color: p.locked ? 'var(--warn)' : 'var(--text-muted)',
                        }}
                      >
                        {p.locked ? <Lock size={12} /> : <Unlock size={12} />}
                      </button>
                    </td>
                    <td>
                      <strong>{p.name}</strong>
                    </td>
                    <td>{unit}</td>
                    <td>
                      <input
                        type="number"
                        step="any"
                        className="input input-sm tabular"
                        style={{ width: 92 }}
                        value={minDisp}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            updateParam(p.id, {
                              min: fromDisplayValue(v, p.quantity, unitSystem),
                            });
                          }
                        }}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step="any"
                        className="input input-sm tabular"
                        style={{ width: 92 }}
                        value={maxDisp}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v)) {
                            updateParam(p.id, {
                              max: fromDisplayValue(v, p.quantity, unitSystem),
                            });
                          }
                        }}
                      />
                    </td>
                    <td>
                      <input
                        type="number"
                        step="any"
                        min="0.001"
                        className="input input-sm tabular"
                        style={{ width: 84 }}
                        value={stepDisp}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v > 0) {
                            updateParam(p.id, {
                              stepSize: fromDisplayDelta(v, p.quantity, unitSystem),
                            });
                          }
                        }}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Add Custom Parameter Bar */}
        <div
          style={{
            padding: '12px 16px',
            borderTop: '1px solid var(--border)',
            background: 'var(--bg-subtle)',
            display: 'flex',
            alignItems: 'flex-end',
            gap: 8,
            flexWrap: 'wrap',
          }}
        >
          <div className="field" style={{ minWidth: 160, flex: 1 }}>
            <label className="field-label" htmlFor="custom-p-name">Add Custom Parameter</label>
            <input
              id="custom-p-name"
              className="input input-sm"
              placeholder="e.g., Screw Speed, Cushion"
              value={newParamName}
              onChange={(e) => setNewParamName(e.target.value)}
            />
          </div>
          <div className="field" style={{ width: 120 }}>
            <label className="field-label" htmlFor="custom-p-qty">Type</label>
            <select
              id="custom-p-qty"
              className="select input-sm"
              value={newParamQty}
              onChange={(e) => setNewParamQty(e.target.value as UnitQuantity)}
            >
              <option value="custom">Custom</option>
              <option value="temp">Temperature</option>
              <option value="pressure">Pressure</option>
              <option value="speed">Speed</option>
              <option value="distance">Distance</option>
              <option value="time">Time</option>
              <option value="rpm">Screw RPM</option>
              <option value="percent">Percent</option>
            </select>
          </div>
          {newParamQty === 'custom' && (
            <div className="field" style={{ width: 85 }}>
              <label className="field-label" htmlFor="custom-p-unit">Unit</label>
              <input
                id="custom-p-unit"
                className="input input-sm"
                value={newParamUnit}
                onChange={(e) => setNewParamUnit(e.target.value)}
              />
            </div>
          )}
          <div className="field" style={{ width: 82 }}>
            <label className="field-label" htmlFor="custom-p-min">Min</label>
            <input
              id="custom-p-min"
              type="number"
              className="input input-sm tabular"
              value={newParamMin}
              onChange={(e) => setNewParamMin(e.target.value)}
            />
          </div>
          <div className="field" style={{ width: 82 }}>
            <label className="field-label" htmlFor="custom-p-max">Max</label>
            <input
              id="custom-p-max"
              type="number"
              className="input input-sm tabular"
              value={newParamMax}
              onChange={(e) => setNewParamMax(e.target.value)}
            />
          </div>
          <div className="field" style={{ width: 82 }}>
            <label className="field-label" htmlFor="custom-p-step">Step</label>
            <input
              id="custom-p-step"
              type="number"
              className="input input-sm tabular"
              value={newParamStep}
              onChange={(e) => setNewParamStep(e.target.value)}
            />
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={addCustomParam}>
            <Plus size={14} />
            Add Parameter
          </button>
        </div>
      </section>

      {/* Target Outputs Manager */}
      <section className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Target Quality Outputs</h2>
            <p className="card-subtitle">
              Define target values, tolerances, and priority weights for desirability scoring
            </p>
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={addTargetOutput}>
            <Plus size={14} />
            Add Target Output
          </button>
        </div>

        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Output Name</th>
                <th>Category</th>
                <th>Goal</th>
                <th>Target</th>
                <th>Tolerance ±</th>
                <th>Weight</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {activeJob.outputs.map((o) => {
                const unit = getUnitLabel(o.quantity, unitSystem, o.customUnit);
                const dec = getDecimals(o.quantity, unitSystem);
                const targetDisp = roundToDecimals(
                  toDisplayValue(o.target, o.quantity, unitSystem),
                  dec
                );
                const tolDisp = roundToDecimals(
                  toDisplayDelta(o.tolerance, o.quantity, unitSystem),
                  Math.max(2, dec)
                );

                return (
                  <tr key={o.id}>
                    <td>
                      <input
                        className="input input-sm"
                        value={o.name}
                        onChange={(e) =>
                          updateOutput(o.id, {
                            name: e.target.value,
                            shortName: e.target.value.slice(0, 12) || o.shortName,
                          })
                        }
                      />
                    </td>
                    <td>
                      <select
                        className="select input-sm"
                        value={o.category}
                        onChange={(e) => {
                          const cat = e.target.value as ResponseCategory;
                          const qtyMap: Record<ResponseCategory, UnitQuantity> = {
                            part_weight: 'weight',
                            dimension: 'distance',
                            warpage: 'distance',
                            cycle_time: 'time',
                            appearance: 'percent',
                            custom: 'custom',
                          };
                          updateOutput(o.id, { category: cat, quantity: qtyMap[cat] });
                        }}
                      >
                        <option value="part_weight">Part Weight</option>
                        <option value="dimension">Dimension</option>
                        <option value="warpage">Warpage</option>
                        <option value="cycle_time">Cycle Time</option>
                        <option value="appearance">Appearance</option>
                        <option value="custom">Custom</option>
                      </select>
                    </td>
                    <td>
                      <select
                        className="select input-sm"
                        value={o.goal}
                        onChange={(e) => updateOutput(o.id, { goal: e.target.value as GoalType })}
                      >
                        <option value="target">Target ±</option>
                        <option value="minimize">Minimize</option>
                        <option value="maximize">Maximize</option>
                      </select>
                    </td>
                    <td>
                      <div className="input-with-unit" style={{ width: 130 }}>
                        <input
                          type="number"
                          step="any"
                          className="input input-sm tabular"
                          value={targetDisp}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v)) {
                              updateOutput(o.id, {
                                target: fromDisplayValue(v, o.quantity, unitSystem),
                              });
                            }
                          }}
                        />
                        <span className="input-unit-tag">{unit}</span>
                      </div>
                    </td>
                    <td>
                      <div className="input-with-unit" style={{ width: 120 }}>
                        <input
                          type="number"
                          step="any"
                          min="0.0001"
                          className="input input-sm tabular"
                          value={tolDisp}
                          onChange={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isFinite(v) && v > 0) {
                              updateOutput(o.id, {
                                tolerance: fromDisplayDelta(v, o.quantity, unitSystem),
                              });
                            }
                          }}
                        />
                        <span className="input-unit-tag">{unit}</span>
                      </div>
                    </td>
                    <td>
                      <input
                        type="number"
                        step="0.1"
                        min="0.1"
                        className="input input-sm tabular"
                        style={{ width: 72 }}
                        value={o.weight}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v >= 0.1) {
                            updateOutput(o.id, { weight: v });
                          }
                        }}
                      />
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn btn-danger-ghost btn-icon btn-sm"
                        disabled={activeJob.outputs.length <= 1}
                        title="Remove output"
                        onClick={() => removeTargetOutput(o.id)}
                      >
                        <Trash2 size={13} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
