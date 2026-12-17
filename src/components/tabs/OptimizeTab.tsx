import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Compass,
  Lock,
  PlusCircle,
  Sliders,
  Sparkles,
  Unlock,
} from 'lucide-react';
import { DEFECT_CATALOG } from '../../data/presets';
import { isTargetInSpec } from '../../engine/desirability';
import { useJobStore } from '../../store/JobContext';
import { DefectType } from '../../types/molding';
import {
  formatDelta,
  formatValue,
  fromDisplayValue,
  getDecimals,
  getUnitLabel,
  roundToDecimals,
  toDisplayValue,
} from '../../utils/units';
import { ConvergenceChart } from '../charts/ConvergenceChart';
import { ResponseCurveChart } from '../charts/ResponseCurveChart';

export function OptimizeTab() {
  const {
    activeJob,
    unitSystem,
    optimizationSettings,
    recommendation,
    dataHealth,
    draftTrialParams,
    setOptimizationSettings,
    updateActiveJob,
    addTrial,
    applyParamsToTrialForm,
    openInWhatIf,
    clearDraftTrialParams,
    setActiveTab,
  } = useJobStore();

  const activeParams = useMemo(
    () => activeJob.parameters.filter((p) => p.active),
    [activeJob.parameters]
  );

  // Canonical SI parameters held in form, synced with display text inputs
  const [formParamsSi, setFormParamsSi] = useState<Record<string, number>>(() => ({
    ...recommendation.currentParams,
  }));
  const [paramText, setParamText] = useState<Record<string, string>>({});
  const [outputText, setOutputText] = useState<Record<string, string>>({});
  const [defects, setDefects] = useState<DefectType[]>([]);
  const [notes, setNotes] = useState('');
  const [justLoggedNum, setJustLoggedNum] = useState<number | null>(null);

  // Re-sync form parameters when job changes or user clicks Apply / Load Recommended
  useEffect(() => {
    const source = draftTrialParams ?? recommendation.currentParams;
    const nextSi: Record<string, number> = {};
    const nextText: Record<string, string> = {};
    for (const p of activeParams) {
      const val = Number.isFinite(source[p.id]) ? source[p.id] : (p.min + p.max) / 2;
      nextSi[p.id] = val;
      nextText[p.id] = formatValue(val, p.quantity, unitSystem);
    }
    setFormParamsSi(nextSi);
    setParamText(nextText);
  }, [activeJob.id, draftTrialParams, recommendation.currentParams, activeParams, unitSystem]);

  // Clear output inputs when switching jobs
  useEffect(() => {
    setOutputText({});
    setDefects([]);
    setNotes('');
    setJustLoggedNum(null);
  }, [activeJob.id]);

  // When unitSystem flips, re-format existing form numbers cleanly without losing typed edits
  useEffect(() => {
    setParamText(() => {
      const next: Record<string, string> = {};
      for (const p of activeParams) {
        const si = formParamsSi[p.id];
        if (Number.isFinite(si)) {
          next[p.id] = formatValue(si, p.quantity, unitSystem);
        }
      }
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unitSystem]);

  const toggleLock = (paramId: string) => {
    updateActiveJob((job) => ({
      ...job,
      parameters: job.parameters.map((p) =>
        p.id === paramId ? { ...p, locked: !p.locked } : p
      ),
    }));
  };

  const handleParamInputChange = (paramId: string, raw: string) => {
    setParamText((prev) => ({ ...prev, [paramId]: raw }));
    const p = activeParams.find((x) => x.id === paramId);
    const num = Number(raw);
    if (p && raw.trim() !== '' && Number.isFinite(num)) {
      setFormParamsSi((prev) => ({
        ...prev,
        [paramId]: fromDisplayValue(num, p.quantity, unitSystem),
      }));
    }
  };

  const toggleDefect = (d: DefectType) => {
    setDefects((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d]));
  };

  const loadRecommendedIntoForm = () => {
    const nextSi: Record<string, number> = {};
    const nextText: Record<string, string> = {};
    for (const p of activeParams) {
      const val = recommendation.recommendedParams[p.id];
      nextSi[p.id] = val;
      nextText[p.id] = formatValue(val, p.quantity, unitSystem);
    }
    setFormParamsSi(nextSi);
    setParamText(nextText);
    clearDraftTrialParams();
  };

  const nextTrialNumber =
    activeJob.trials.reduce((m, t) => Math.max(m, t.trialNumber), 0) + 1;

  const canSubmitTrial = activeJob.outputs.every((o) => {
    const raw = outputText[o.id] ?? '';
    return raw.trim() !== '' && Number.isFinite(Number(raw));
  });

  const handleSubmitTrial = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmitTrial) return;

    const paramsSi: Record<string, number> = {};
    for (const p of activeParams) {
      const parsed = Number(paramText[p.id]);
      paramsSi[p.id] = Number.isFinite(parsed)
        ? fromDisplayValue(parsed, p.quantity, unitSystem)
        : formParamsSi[p.id] ?? (p.min + p.max) / 2;
    }

    const outputsSi: Record<string, number> = {};
    for (const o of activeJob.outputs) {
      const parsed = Number(outputText[o.id]);
      outputsSi[o.id] = fromDisplayValue(parsed, o.quantity, unitSystem);
    }

    const created = addTrial({
      params: paramsSi,
      outputs: outputsSi,
      defects,
      notes: notes.trim(),
    });

    clearDraftTrialParams();
    setOutputText({});
    setDefects([]);
    setNotes('');
    setJustLoggedNum(created.trialNumber);
  };

  const activeTrials = activeJob.trials.filter((t) => !t.excluded);
  const cleanCount = activeTrials.filter((t) => t.defects.length === 0).length;
  const defectCount = activeTrials.length - cleanCount;
  const lockedCount = activeParams.filter((p) => p.locked).length;

  const confidenceBadgeClass =
    recommendation.confidenceLevel === 'data_modeled'
      ? 'badge-success'
      : recommendation.confidenceLevel === 'early_model'
      ? 'badge-info'
      : 'badge-warn';

  const bannerTone =
    recommendation.anchorTrialId === null
      ? ''
      : recommendation.defectRisk >= 0.5 ||
        (recommendation.anchorInSpecCount < recommendation.totalTargets && defectCount > 0 && recommendation.bestCleanTrialId === null)
      ? 'danger'
      : recommendation.anchorInSpecCount === recommendation.totalTargets && recommendation.bestCleanTrialId !== null
      ? 'success'
      : 'warn';

  return (
    <div className="stack-gap">
      {/* KPI Strip */}
      <section className="kpi-strip" aria-label="Optimization summary metrics">
        <div className="kpi-tile">
          <span className="kpi-label">Logged Trials</span>
          <span className="kpi-value">{activeTrials.length}</span>
          <span className="kpi-sub">
            {cleanCount} clean · {defectCount} with defects
          </span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Optimization Engine</span>
          <div style={{ marginTop: 2 }}>
            <span className={`badge ${confidenceBadgeClass}`}>
              <Compass size={12} />
              {recommendation.confidenceLabel}
            </span>
          </div>
          <span className="kpi-sub">
            {lockedCount > 0 ? `${lockedCount} parameter(s) locked` : 'All active params unlocked'}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Anchor Baseline</span>
          <span className="kpi-value">
            {recommendation.anchorTrialNumber !== null
              ? `Trial #${recommendation.anchorTrialNumber}`
              : 'Midpoint'}
          </span>
          <span className="kpi-sub">
            {recommendation.anchorTrialNumber !== null
              ? `${recommendation.anchorInSpecCount}/${recommendation.totalTargets} targets in spec (${(
                  recommendation.anchorCompositeScore * 100
                ).toFixed(0)}%)`
              : 'Log Trial #1 to start tuning'}
          </span>
        </div>
        <div className="kpi-tile">
          <span className="kpi-label">Recommended Score</span>
          <span className="kpi-value">
            {(recommendation.predictedCompositeScore * 100).toFixed(0)}%
          </span>
          <span className="kpi-sub">
            Predicted composite desirability
          </span>
        </div>
      </section>

      {/* Primary 2-Column Workspace */}
      <section className="grid-2-uneven">
        {/* Left: Recommendation Panel */}
        <div className="card">
          <div className="card-header">
            <div className="card-title-group">
              <Sparkles size={17} color="var(--accent)" />
              <div>
                <h2 className="card-title">Next Recommended Adjustment</h2>
                <p className="card-subtitle">
                  Anchored on{' '}
                  {recommendation.anchorTrialNumber !== null
                    ? `Trial #${recommendation.anchorTrialNumber}`
                    : 'parameter midpoints'}
                </p>
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div className="segmented" role="group" aria-label="Adjustment mode">
                <button
                  id="btn-mode-single"
                  type="button"
                  className={`segmented-btn ${
                    optimizationSettings.mode === 'single' ? 'active' : ''
                  }`}
                  onClick={() => setOptimizationSettings({ mode: 'single' })}
                >
                  Single-Param Move
                </button>
                <button
                  id="btn-mode-multi"
                  type="button"
                  className={`segmented-btn ${
                    optimizationSettings.mode === 'multi' ? 'active' : ''
                  }`}
                  onClick={() => setOptimizationSettings({ mode: 'multi' })}
                >
                  Multi-Param Optimal
                </button>
              </div>
            </div>
          </div>

          <div className="card-body">
            {/* Status Banner */}
            <div className={`status-banner ${bannerTone}`}>
              <span>{recommendation.statusBanner}</span>
              <span className={`badge ${confidenceBadgeClass}`}>{recommendation.confidenceLabel}</span>
            </div>

            {/* Max Step Trust Region Control */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 14,
                padding: '8px 12px',
                borderRadius: 'var(--radius-sm)',
                background: 'var(--bg-subtle)',
                border: '1px solid var(--border)',
                marginBottom: 14,
                flexWrap: 'wrap',
              }}
            >
              <label
                htmlFor="max-step-slider"
                style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)' }}
              >
                Max Step per Trial:{' '}
                <strong className="tabular" style={{ color: 'var(--text-primary)' }}>
                  {Math.round(optimizationSettings.maxStepFraction * 100)}%
                </strong>{' '}
                of parameter window
              </label>
              <input
                id="max-step-slider"
                type="range"
                className="range-slider"
                style={{ maxWidth: 200 }}
                min={5}
                max={100}
                step={5}
                value={Math.round(optimizationSettings.maxStepFraction * 100)}
                onChange={(e) =>
                  setOptimizationSettings({ maxStepFraction: Number(e.target.value) / 100 })
                }
              />
            </div>

            {/* Parameter Delta Table */}
            <div className="table-wrap" style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Parameter</th>
                    <th className="num-right">Anchor</th>
                    <th className="num-right">Recommended</th>
                    <th className="num-right">Change</th>
                    <th className="num-right">Bounds</th>
                  </tr>
                </thead>
                <tbody>
                  {activeParams.map((p) => {
                    const unit = getUnitLabel(p.quantity, unitSystem, p.customUnit);
                    const cur = recommendation.currentParams[p.id];
                    const rec = recommendation.recommendedParams[p.id];
                    const delta = recommendation.deltas[p.id] ?? 0;
                    const changed = Math.abs(delta) > 1e-6;
                    return (
                      <tr
                        key={p.id}
                        style={changed ? { background: 'rgba(15, 76, 129, 0.04)' } : undefined}
                      >
                        <td>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <button
                              type="button"
                              className="btn btn-icon btn-sm"
                              title={p.locked ? 'Unlock parameter' : 'Lock parameter'}
                              aria-label={`${p.locked ? 'Unlock' : 'Lock'} ${p.name}`}
                              onClick={() => toggleLock(p.id)}
                              style={{
                                borderColor: p.locked ? 'var(--warn-border)' : 'var(--border)',
                                background: p.locked ? 'var(--warn-bg)' : 'var(--bg-surface)',
                                color: p.locked ? 'var(--warn)' : 'var(--text-muted)',
                              }}
                            >
                              {p.locked ? <Lock size={12} /> : <Unlock size={12} />}
                            </button>
                            <span style={{ fontWeight: changed ? 700 : 600 }}>{p.name}</span>
                          </div>
                        </td>
                        <td className="num-right">
                          {formatValue(cur, p.quantity, unitSystem)} {unit}
                        </td>
                        <td className="num-right" style={{ fontWeight: 700, color: changed ? 'var(--accent)' : 'inherit' }}>
                          {formatValue(rec, p.quantity, unitSystem)} {unit}
                        </td>
                        <td className="num-right">
                          {p.locked ? (
                            <span className="badge badge-warn">Locked</span>
                          ) : changed ? (
                            <span className={delta > 0 ? 'delta-pos' : 'delta-neg'}>
                              {formatDelta(delta, p.quantity, unitSystem)} {unit}
                            </span>
                          ) : (
                            <span className="delta-zero">Hold</span>
                          )}
                        </td>
                        <td className="num-right" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                          {formatValue(p.min, p.quantity, unitSystem)}–{formatValue(p.max, p.quantity, unitSystem)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Predicted Outcomes */}
            <div className="pred-grid">
              {activeJob.outputs.map((o) => {
                const pred = recommendation.predictions.find((pr) => pr.outputId === o.id);
                const unit = getUnitLabel(o.quantity, unitSystem, o.customUnit);
                return (
                  <div
                    key={o.id}
                    className={`pred-box ${pred?.inSpec ? 'in-spec' : ''}`}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)' }}>
                        {o.name}
                      </span>
                      <span className={`badge ${pred?.inSpec ? 'badge-success' : 'badge-warn'}`}>
                        {pred?.inSpec ? 'Predicted In Spec' : 'Approaching Spec'}
                      </span>
                    </div>
                    <div className="tabular" style={{ fontSize: 18, fontWeight: 700 }}>
                      {pred ? formatValue(pred.predictedMean, o.quantity, unitSystem) : '—'}{' '}
                      <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-muted)' }}>
                        {unit}
                      </span>
                    </div>
                    <div className="tabular" style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                      Target: {formatValue(o.target, o.quantity, unitSystem)} ±{' '}
                      {formatDelta(o.tolerance, o.quantity, unitSystem).replace('+', '')} {unit}
                    </div>
                  </div>
                );
              })}
            </div>

            {recommendation.defectWarning && (
              <div className="status-banner danger" style={{ marginTop: 12, marginBottom: 0 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <AlertTriangle size={15} />
                  {recommendation.defectWarning}
                </span>
              </div>
            )}

            {dataHealth.errorCount > 0 && (
              <div className="status-banner danger" style={{ marginTop: 12, marginBottom: 0 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <AlertTriangle size={15} />
                  <span>
                    <strong>
                      {dataHealth.errorCount} Data Health{' '}
                      {dataHealth.errorCount === 1 ? 'Error' : 'Errors'}:
                    </strong>{' '}
                    {dataHealth.findings[0]?.title}
                  </span>
                </span>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setActiveTab('analysis')}
                >
                  Review Audit
                </button>
              </div>
            )}

            {/* Rationale */}
            <div style={{ marginTop: 14 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 6 }}>
                Why This Adjustment
              </div>
              <ul className="rationale-list">
                {recommendation.rationale.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>

            {/* Primary Actions */}
            <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
              <button
                id="btn-apply-recommended"
                type="button"
                className="btn btn-primary"
                onClick={() => applyParamsToTrialForm(recommendation.recommendedParams)}
              >
                <ArrowRight size={15} />
                Apply to Trial Form
              </button>
              <button
                id="btn-open-whatif"
                type="button"
                className="btn"
                onClick={() => openInWhatIf(recommendation.recommendedParams)}
              >
                <Sliders size={15} />
                Explore in What-If
              </button>
            </div>

            {/* Quick Single-Move Alternatives */}
            {recommendation.singleMoveAlternatives.length > 0 && (
              <div style={{ marginTop: 16, paddingTop: 14, borderTop: '1px solid var(--border)' }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 8 }}>
                  Top Single-Parameter Alternatives
                </div>
                <div className="alt-grid">
                  {recommendation.singleMoveAlternatives.map((alt) => {
                    const p = activeParams.find((x) => x.id === alt.paramId);
                    if (!p) return null;
                    const unit = getUnitLabel(p.quantity, unitSystem, p.customUnit);
                    return (
                      <div key={alt.paramId} className="alt-item">
                        <div className="alt-header">
                          <strong style={{ fontSize: 13 }}>{alt.shortName}</strong>
                          <span className={alt.delta > 0 ? 'delta-pos tabular' : 'delta-neg tabular'}>
                            {formatDelta(alt.delta, p.quantity, unitSystem)} {unit}
                          </span>
                        </div>
                        <div className="tabular" style={{ fontSize: 12.5, color: 'var(--text-primary)' }}>
                          Set to <strong>{formatValue(alt.recommendedValue, p.quantity, unitSystem)} {unit}</strong>
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--text-muted)', flex: 1 }}>
                          {alt.rationale}
                        </div>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            applyParamsToTrialForm({
                              ...recommendation.currentParams,
                              [alt.paramId]: alt.recommendedValue,
                            })
                          }
                        >
                          Use This Move
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Right: Quick Press-Side Trial Entry Form */}
        <form className="card" onSubmit={handleSubmitTrial}>
          <div className="card-header">
            <div>
              <h2 className="card-title">Log Trial Run #{nextTrialNumber}</h2>
              <p className="card-subtitle">Enter actual press settings &amp; measured part results</p>
            </div>
            <button
              id="btn-load-rec-form"
              type="button"
              className="btn btn-sm"
              onClick={loadRecommendedIntoForm}
            >
              Load Recommended
            </button>
          </div>

          <div className="card-body stack-gap" style={{ gap: 14 }}>
            {justLoggedNum !== null && (
              <div className="status-banner success" style={{ marginBottom: 0 }}>
                <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <CheckCircle2 size={15} />
                  Trial #{justLoggedNum} logged and model updated.
                </span>
              </div>
            )}

            <div>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 8 }}>
                Process Parameters
              </div>
              <div className="form-grid">
                {activeParams.map((p) => {
                  const unit = getUnitLabel(p.quantity, unitSystem, p.customUnit);
                  const dec = getDecimals(p.quantity, unitSystem);
                  const stepDisp = roundToDecimals(
                    toDisplayValue(p.min + p.stepSize, p.quantity, unitSystem) -
                      toDisplayValue(p.min, p.quantity, unitSystem),
                    Math.max(2, dec)
                  );
                  return (
                    <div key={p.id} className="field">
                      <label className="field-label" htmlFor={`trial-param-${p.id}`}>
                        <span>{p.name}</span>
                        {p.locked && <Lock size={11} color="var(--warn)" />}
                      </label>
                      <div className="input-with-unit">
                        <input
                          id={`trial-param-${p.id}`}
                          type="number"
                          step={stepDisp > 0 ? stepDisp : 'any'}
                          className="input"
                          value={paramText[p.id] ?? ''}
                          onChange={(e) => handleParamInputChange(p.id, e.target.value)}
                          required
                        />
                        <span className="input-unit-tag">{unit}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: 8 }}>
                Measured Results
              </div>
              <div className="form-grid">
                {activeJob.outputs.map((o) => {
                  const unit = getUnitLabel(o.quantity, unitSystem, o.customUnit);
                  const raw = outputText[o.id] ?? '';
                  const parsed = Number(raw);
                  const hasVal = raw.trim() !== '' && Number.isFinite(parsed);
                  const siVal = hasVal ? fromDisplayValue(parsed, o.quantity, unitSystem) : NaN;
                  const inSpec = hasVal ? isTargetInSpec(siVal, o) : false;

                  return (
                    <div key={o.id} className="field">
                      <label className="field-label" htmlFor={`trial-out-${o.id}`}>
                        <span>{o.name}</span>
                        {hasVal && (
                          <span className={`badge ${inSpec ? 'badge-success' : 'badge-warn'}`}>
                            {inSpec ? 'In Spec' : 'Out'}
                          </span>
                        )}
                      </label>
                      <div className="input-with-unit">
                        <input
                          id={`trial-out-${o.id}`}
                          type="number"
                          step="any"
                          placeholder={`Target ${formatValue(o.target, o.quantity, unitSystem)}`}
                          className="input"
                          value={raw}
                          onChange={(e) =>
                            setOutputText((prev) => ({ ...prev, [o.id]: e.target.value }))
                          }
                          required
                        />
                        <span className="input-unit-tag">{unit}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 12 }}>
              <div className="field-label" style={{ marginBottom: 6 }}>
                Observed Molding Defects (optional boundary flags)
              </div>
              <div className="chip-group">
                {DEFECT_CATALOG.map((d) => {
                  const selected = defects.includes(d.id);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      className={`defect-chip ${selected ? 'selected' : ''}`}
                      onClick={() => toggleDefect(d.id)}
                      title={d.description}
                    >
                      {d.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="field">
              <label className="field-label" htmlFor="trial-notes">
                Notes (optional)
              </label>
              <input
                id="trial-notes"
                className="input"
                placeholder="e.g., Adjusted hold time, parting line clean"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
              />
            </div>

            <button
              id="btn-submit-trial"
              type="submit"
              className="btn btn-success"
              style={{ width: '100%', height: 38 }}
              disabled={!canSubmitTrial}
            >
              <PlusCircle size={16} />
              Log Trial #{nextTrialNumber} &amp; Re-Optimize
            </button>
          </div>
        </form>
      </section>

      {/* Bottom Charts Row */}
      <section className="grid-2-equal">
        <ConvergenceChart
          trials={activeJob.trials}
          outputs={activeJob.outputs}
          unitSystem={unitSystem}
        />
        <ResponseCurveChart
          job={activeJob}
          recommendation={recommendation}
          unitSystem={unitSystem}
        />
      </section>
    </div>
  );
}
