import { RESIN_PRESETS } from '../data/presets';
import { useJobStore } from '../store/JobContext';
import { formatDelta, formatValue, getUnitLabel } from '../utils/units';

export function PrintSetupSheet() {
  const { activeJob, unitSystem, recommendation } = useJobStore();
  const activeParams = activeJob.parameters.filter((p) => p.active);
  const resin = RESIN_PRESETS.find((r) => r.id === activeJob.resinId);
  const sortedTrials = [...activeJob.trials].sort((a, b) => a.trialNumber - b.trialNumber);

  return (
    <div className="print-only print-sheet" aria-hidden="true">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', borderBottom: '2px solid #0f172a', paddingBottom: 8, marginBottom: 10 }}>
        <div>
          <h1>MoldTune — Process Setup &amp; Optimization Sheet</h1>
          <div style={{ fontSize: '10pt', color: '#334155' }}>
            <strong>Job:</strong> {activeJob.name}
            {activeJob.partNumber ? ` · Part #: ${activeJob.partNumber}` : ''}
            {activeJob.machineName ? ` · Press: ${activeJob.machineName}` : ''}
          </div>
        </div>
        <div style={{ textAlign: 'right', fontSize: '9pt', color: '#475569' }}>
          <div>Resin: {resin ? `${resin.name} (${resin.fullName})` : activeJob.resinId}</div>
          <div>Units: {unitSystem === 'SI' ? 'Metric (SI)' : 'US Customary'} · Printed {new Date().toLocaleDateString()}</div>
        </div>
      </div>

      <h2>Recommended Process Setpoints ({recommendation.confidenceLabel})</h2>
      <table>
        <thead>
          <tr>
            <th>Parameter</th>
            <th>Anchor Baseline</th>
            <th>Recommended Setpoint</th>
            <th>Delta</th>
            <th>Operating Window</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {activeParams.map((p) => {
            const unit = getUnitLabel(p.quantity, unitSystem, p.customUnit);
            const cur = recommendation.currentParams[p.id];
            const rec = recommendation.recommendedParams[p.id];
            const delta = recommendation.deltas[p.id] ?? 0;
            return (
              <tr key={p.id}>
                <td><strong>{p.name}</strong></td>
                <td className="tabular">{formatValue(cur, p.quantity, unitSystem)} {unit}</td>
                <td className="tabular"><strong>{formatValue(rec, p.quantity, unitSystem)} {unit}</strong></td>
                <td className="tabular">{formatDelta(delta, p.quantity, unitSystem)} {unit}</td>
                <td className="tabular">
                  {formatValue(p.min, p.quantity, unitSystem)}–{formatValue(p.max, p.quantity, unitSystem)} {unit}
                </td>
                <td>{p.locked ? 'Locked' : 'Unlocked'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h2>Target Outputs &amp; Predicted Performance</h2>
      <table>
        <thead>
          <tr>
            <th>Target Output</th>
            <th>Specification</th>
            <th>Anchor Measured</th>
            <th>Predicted Setpoint</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {activeJob.outputs.map((o) => {
            const unit = getUnitLabel(o.quantity, unitSystem, o.customUnit);
            const pred = recommendation.predictions.find((pr) => pr.outputId === o.id);
            return (
              <tr key={o.id}>
                <td><strong>{o.name}</strong></td>
                <td className="tabular">
                  {o.goal.toUpperCase()} {formatValue(o.target, o.quantity, unitSystem)} ± {formatDelta(o.tolerance, o.quantity, unitSystem)} {unit}
                </td>
                <td className="tabular">
                  {pred?.anchorValue !== undefined ? `${formatValue(pred.anchorValue, o.quantity, unitSystem)} ${unit}` : '—'}
                </td>
                <td className="tabular">
                  {pred ? `${formatValue(pred.predictedMean, o.quantity, unitSystem)} ± ${formatDelta(pred.uncertainty, o.quantity, unitSystem)} ${unit}` : '—'}
                </td>
                <td>{pred?.inSpec ? 'In Spec' : 'Adjusting'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <h2>Optimization Rationale</h2>
      <ul style={{ margin: '4px 0 10px', paddingLeft: 18, fontSize: '9.5pt' }}>
        {recommendation.rationale.map((r, i) => (
          <li key={i}>{r}</li>
        ))}
      </ul>

      <h2>Trial History ({sortedTrials.length} Runs)</h2>
      <table>
        <thead>
          <tr>
            <th>#</th>
            {activeParams.map((p) => (
              <th key={p.id}>{p.shortName}</th>
            ))}
            {activeJob.outputs.map((o) => (
              <th key={o.id}>{o.shortName}</th>
            ))}
            <th>Defects</th>
            <th>Notes</th>
          </tr>
        </thead>
        <tbody>
          {sortedTrials.map((t) => (
            <tr key={t.id}>
              <td className="tabular">{t.trialNumber}</td>
              {activeParams.map((p) => (
                <td key={p.id} className="tabular">
                  {formatValue(t.params[p.id], p.quantity, unitSystem)}
                </td>
              ))}
              {activeJob.outputs.map((o) => (
                <td key={o.id} className="tabular">
                  {formatValue(t.outputs[o.id], o.quantity, unitSystem)}
                </td>
              ))}
              <td>{t.defects.length > 0 ? t.defects.join(', ') : 'Clean'}</td>
              <td>{t.notes}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
