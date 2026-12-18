import React, { useState } from 'react';
import { FolderPlus, X } from 'lucide-react';
import { createDefaultParameters, RESIN_PRESETS } from '../../data/presets';
import { useJobStore } from '../../store/JobContext';
import { GoalType, MoldingJob, ResponseCategory, UnitQuantity } from '../../types/molding';
import { fromDisplayDelta, fromDisplayValue, getUnitLabel, toDisplayDelta, toDisplayValue } from '../../utils/units';

function formatDefault(v: number): string {
  return String(Number(v.toPrecision(3)));
}

interface Props {
  open: boolean;
  onClose: () => void;
}

export function NewJobModal({ open, onClose }: Props) {
  const { createJob, unitSystem, setActiveTab } = useJobStore();

  const [name, setName] = useState('New Molding Trial');
  const [partNumber, setPartNumber] = useState('');
  const [machineName, setMachineName] = useState('');
  const [resinId, setResinId] = useState('ABS');
  const [activeParamIds, setActiveParamIds] = useState<string[]>([
    'hold_pressure',
    'hold_time',
    'melt_temp',
    'mold_temp',
  ]);

  const [outputName, setOutputName] = useState('Part Weight');
  const [outputCategory, setOutputCategory] = useState<ResponseCategory>('part_weight');
  const [outputQty, setOutputQty] = useState<UnitQuantity>('weight');
  const [outputGoal, setOutputGoal] = useState<GoalType>('target');
  const [targetDisplay, setTargetDisplay] = useState(() =>
    toDisplayValue(25.0, 'weight', unitSystem).toFixed(unitSystem === 'US' ? 3 : 2)
  );
  const [tolDisplay, setTolDisplay] = useState(() =>
    toDisplayDelta(0.15, 'weight', unitSystem).toFixed(unitSystem === 'US' ? 3 : 2)
  );

  if (!open) return null;

  const defaultParams = createDefaultParameters();
  const selectedResin = RESIN_PRESETS.find((r) => r.id === resinId) ?? RESIN_PRESETS[0];

  const toggleParam = (id: string) => {
    setActiveParamIds((prev) =>
      prev.includes(id) ? (prev.length > 1 ? prev.filter((x) => x !== id) : prev) : [...prev, id]
    );
  };

  const handleCategoryChange = (cat: ResponseCategory) => {
    setOutputCategory(cat);
    const qtyMap: Record<ResponseCategory, UnitQuantity> = {
      part_weight: 'weight',
      dimension: 'distance',
      warpage: 'distance',
      cycle_time: 'time',
      appearance: 'percent',
      custom: 'custom',
    };
    const nextQty = qtyMap[cat];
    setOutputQty(nextQty);
    const defaultsSi: Record<ResponseCategory, { name: string; target: number; tol: number; goal: GoalType }> = {
      part_weight: { name: 'Part Weight', target: 25.0, tol: 0.15, goal: 'target' },
      dimension: { name: 'Critical Dimension', target: 20.0, tol: 0.05, goal: 'target' },
      warpage: { name: 'Flatness / Warpage', target: 0.1, tol: 0.1, goal: 'minimize' },
      cycle_time: { name: 'Cycle Time', target: 18.0, tol: 2.0, goal: 'minimize' },
      appearance: { name: 'Surface Score', target: 95, tol: 5, goal: 'maximize' },
      custom: { name: 'Custom Metric', target: 10, tol: 1, goal: 'target' },
    };
    const d = defaultsSi[cat];
    setOutputName(d.name);
    setOutputGoal(d.goal);
    // 3 significant digits so small US values (e.g. 0.1 mm = 0.00394 in) don't round to 0.00
    setTargetDisplay(formatDefault(toDisplayValue(d.target, nextQty, unitSystem)));
    setTolDisplay(formatDefault(toDisplayDelta(d.tol, nextQty, unitSystem)));
  };

  const handleCreate = (e: React.FormEvent) => {
    e.preventDefault();
    const now = new Date().toISOString();
    const targetNum = Number(targetDisplay);
    const tolNum = Number(tolDisplay);

    const parameters = defaultParams.map((p) => {
      const active = activeParamIds.includes(p.id);
      if (p.id === 'melt_temp') {
        return { ...p, active, min: selectedResin.meltMin, max: selectedResin.meltMax };
      }
      if (p.id === 'mold_temp') {
        return { ...p, active, min: selectedResin.moldMin, max: selectedResin.moldMax };
      }
      if (p.id === 'hold_pressure') {
        return {
          ...p,
          active,
          min: selectedResin.holdPressureMin,
          max: selectedResin.holdPressureMax,
        };
      }
      return { ...p, active };
    });

    const outId =
      outputName
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_|_$/g, '') || 'target_1';

    const job: MoldingJob = {
      id: `job-${Date.now()}`,
      name: name.trim() || 'Untitled Molding Job',
      partNumber: partNumber.trim(),
      resinId,
      machineName: machineName.trim(),
      notes: `${selectedResin.fullName} (${selectedResin.notes})`,
      createdAt: now,
      updatedAt: now,
      parameters,
      outputs: [
        {
          id: outId,
          name: outputName.trim() || 'Target Output',
          shortName: (outputName.trim() || 'Output').slice(0, 12),
          category: outputCategory,
          quantity: outputQty,
          goal: outputGoal,
          target: fromDisplayValue(Number.isFinite(targetNum) ? targetNum : 10, outputQty, unitSystem),
          tolerance: Math.max(
            0.001,
            fromDisplayDelta(Number.isFinite(tolNum) ? tolNum : 0.5, outputQty, unitSystem)
          ),
          weight: 1,
        },
      ],
      trials: [],
    };

    createJob(job);
    setActiveTab('optimize');
    onClose();
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="new-job-title">
      <form className="modal-panel" onSubmit={handleCreate}>
        <div className="modal-header">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <FolderPlus size={18} color="var(--accent)" />
            <h2 id="new-job-title" style={{ margin: 0, fontSize: 16 }}>
              Create New Molding Job
            </h2>
          </div>
          <button type="button" className="btn btn-icon" onClick={onClose} aria-label="Close modal">
            <X size={16} />
          </button>
        </div>

        <div className="modal-body stack-gap">
          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="nj-name">Job Name</label>
              <input
                id="nj-name"
                className="input"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="nj-resin">Resin Preset (auto-fills temp window)</label>
              <select
                id="nj-resin"
                className="select"
                value={resinId}
                onChange={(e) => setResinId(e.target.value)}
              >
                {RESIN_PRESETS.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} — {r.fullName}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="nj-part">Part Number (optional)</label>
              <input
                id="nj-part"
                className="input"
                placeholder="e.g., HSG-104"
                value={partNumber}
                onChange={(e) => setPartNumber(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="nj-press">Press / Machine (optional)</label>
              <input
                id="nj-press"
                className="input"
                placeholder="e.g., 120T Press #4"
                value={machineName}
                onChange={(e) => setMachineName(e.target.value)}
              />
            </div>
          </div>

          <div className="status-banner" style={{ marginBottom: 0 }}>
            <span>
              <strong>{selectedResin.name} Window:</strong> Melt {selectedResin.meltMin}–{selectedResin.meltMax} °C, Mold {selectedResin.moldMin}–{selectedResin.moldMax} °C, Shrinkage {selectedResin.shrinkagePercent}
            </span>
          </div>

          <div>
            <div className="field-label" style={{ marginBottom: 6 }}>
              Active Process Parameters (you can customize bounds anytime in Job Setup)
            </div>
            <div className="chip-group">
              {defaultParams.map((p) => {
                const active = activeParamIds.includes(p.id);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`btn btn-sm ${active ? 'btn-primary' : ''}`}
                    onClick={() => toggleParam(p.id)}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <div className="field-label" style={{ marginBottom: 8 }}>Primary Target Result</div>
            <div className="form-grid">
              <div className="field">
                <label className="field-label" htmlFor="nj-cat">Result Type</label>
                <select
                  id="nj-cat"
                  className="select"
                  value={outputCategory}
                  onChange={(e) => handleCategoryChange(e.target.value as ResponseCategory)}
                >
                  <option value="part_weight">Part Weight</option>
                  <option value="dimension">Dimension</option>
                  <option value="warpage">Warpage / Flatness</option>
                  <option value="cycle_time">Cycle Time</option>
                  <option value="appearance">Appearance Score</option>
                  <option value="custom">Custom Numeric Metric</option>
                </select>
              </div>
              <div className="field">
                <label className="field-label" htmlFor="nj-out-name">Output Label</label>
                <input
                  id="nj-out-name"
                  className="input"
                  required
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="nj-target">
                  Target ({getUnitLabel(outputQty, unitSystem)})
                </label>
                <input
                  id="nj-target"
                  type="number"
                  step="any"
                  required
                  className="input tabular"
                  value={targetDisplay}
                  onChange={(e) => setTargetDisplay(e.target.value)}
                />
              </div>
              <div className="field">
                <label className="field-label" htmlFor="nj-tol">
                  Tolerance ± ({getUnitLabel(outputQty, unitSystem)})
                </label>
                <input
                  id="nj-tol"
                  type="number"
                  step="any"
                  min="0.0001"
                  required
                  className="input tabular"
                  value={tolDisplay}
                  onChange={(e) => setTolDisplay(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="modal-footer">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button id="btn-create-job-submit" type="submit" className="btn btn-primary">
            Create Job
          </button>
        </div>
      </form>
    </div>
  );
}
