import { useMemo, useState } from 'react';
import { computeOperatingWindowGrid } from '../../engine/optimizer';
import { HeatmapCell, MoldingJob, UnitSystem } from '../../types/molding';
import { formatValue, getUnitLabel, toDisplayValue } from '../../utils/units';

interface Props {
  job: MoldingJob;
  baselineParams: Record<string, number>;
  optimalParams: Record<string, number>;
  unitSystem: UnitSystem;
}

function getCellColor(cell: HeatmapCell): string {
  if (cell.defectRisk >= 0.55) {
    return '#fecaca'; // Defect danger zone
  }
  const s = cell.penalizedScore;
  if (cell.inSpecAll && s >= 0.85) {
    return '#16a34a';
  }
  if (s >= 0.78) return '#4ade80';
  if (s >= 0.65) return '#bef264';
  if (s >= 0.5) return '#fde047';
  if (s >= 0.35) return '#fdba74';
  return '#fca5a5';
}

export function OperatingWindowHeatmap({
  job,
  baselineParams,
  optimalParams,
  unitSystem,
}: Props) {
  const activeParams = useMemo(() => job.parameters.filter((p) => p.active), [job.parameters]);
  const [xParamId, setXParamId] = useState<string>(activeParams[0]?.id ?? '');
  const [yParamId, setYParamId] = useState<string>(activeParams[1]?.id ?? activeParams[0]?.id ?? '');
  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null);

  const xParam = activeParams.find((p) => p.id === xParamId) ?? activeParams[0];
  const yParam =
    activeParams.find((p) => p.id === yParamId && p.id !== xParam?.id) ??
    activeParams.find((p) => p.id !== xParam?.id) ??
    activeParams[0];

  const grid = useMemo(() => {
    if (!xParam || !yParam || xParam.id === yParam.id) return null;
    return computeOperatingWindowGrid(job, xParam.id, yParam.id, baselineParams, 26);
  }, [job, xParam, yParam, baselineParams]);

  if (activeParams.length < 2 || !xParam || !yParam || !grid) {
    return (
      <div className="card">
        <div className="card-body" style={{ color: 'var(--text-muted)' }}>
          Activate at least 2 process parameters to map a 2D operating window.
        </div>
      </div>
    );
  }

  const width = 560;
  const height = 340;
  const pad = { top: 18, right: 20, bottom: 42, left: 64 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const nY = grid.yValues.length;
  const nX = grid.xValues.length;
  const cellW = plotW / nX;
  const cellH = plotH / nY;

  const xMin = xParam.min;
  const xMax = xParam.max;
  const yMin = yParam.min;
  const yMax = yParam.max;

  const scaleX = (valSi: number) =>
    pad.left + ((valSi - xMin) / Math.max(1e-9, xMax - xMin)) * plotW;
  const scaleY = (valSi: number) =>
    pad.top + plotH - ((valSi - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;

  const xUnit = getUnitLabel(xParam.quantity, unitSystem, xParam.customUnit);
  const yUnit = getUnitLabel(yParam.quantity, unitSystem, yParam.customUnit);

  const xTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => xMin + f * (xMax - xMin));
  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((f) => yMin + f * (yMax - yMin));

  const optX = optimalParams[xParam.id];
  const optY = optimalParams[yParam.id];

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h3 className="card-title">2D Operating Window &amp; Defect Map</h3>
          <p className="card-subtitle">
            Desirability surface across {xParam.name} &amp; {yParam.name} (other parameters held at What-If levels)
          </p>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <select
            className="select input-sm"
            style={{ width: 'auto' }}
            value={xParam.id}
            onChange={(e) => setXParamId(e.target.value)}
            aria-label="Heatmap X parameter"
          >
            {activeParams.map((p) => (
              <option key={p.id} value={p.id}>
                X: {p.name}
              </option>
            ))}
          </select>
          <select
            className="select input-sm"
            style={{ width: 'auto' }}
            value={yParam.id}
            onChange={(e) => setYParamId(e.target.value)}
            aria-label="Heatmap Y parameter"
          >
            {activeParams
              .filter((p) => p.id !== xParam.id)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  Y: {p.name}
                </option>
              ))}
          </select>
        </div>
      </div>

      <div className="card-body">
        <div className="chart-wrap">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            style={{ width: '100%', height: 'auto', display: 'block' }}
            role="img"
            aria-label={`2D Operating Window Heatmap of ${xParam.name} versus ${yParam.name}`}
            onMouseLeave={() => setHoveredCell(null)}
          >
            {/* Heatmap Grid */}
            {grid.cells.map((row, yi) =>
              row.map((cell, xi) => {
                const xPos = pad.left + xi * cellW;
                const yPos = pad.top + plotH - (yi + 1) * cellH;
                return (
                  <rect
                    key={`${xi}-${yi}`}
                    x={xPos}
                    y={yPos}
                    width={cellW + 0.5}
                    height={cellH + 0.5}
                    fill={getCellColor(cell)}
                    stroke={cell.defectRisk >= 0.55 ? '#ef4444' : 'none'}
                    strokeWidth={cell.defectRisk >= 0.55 ? 0.5 : 0}
                    onMouseEnter={() => setHoveredCell(cell)}
                  />
                );
              })
            )}

            {/* Plot border */}
            <rect
              x={pad.left}
              y={pad.top}
              width={plotW}
              height={plotH}
              fill="none"
              stroke="#64748b"
              strokeWidth={1}
            />

            {/* Axis Ticks */}
            {xTicks.map((valSi, i) => {
              const px = scaleX(valSi);
              const disp = toDisplayValue(valSi, xParam.quantity, unitSystem);
              return (
                <text
                  key={i}
                  x={px}
                  y={height - 20}
                  textAnchor="middle"
                  fontSize={10.5}
                  fill="#475569"
                  className="tabular"
                >
                  {disp.toFixed(xParam.quantity === 'pressure' || xParam.quantity === 'temp' ? 0 : 1)}
                </text>
              );
            })}
            <text
              x={pad.left + plotW / 2}
              y={height - 4}
              textAnchor="middle"
              fontSize={11}
              fontWeight={600}
              fill="#0f172a"
            >
              {xParam.name} ({xUnit})
            </text>

            {yTicks.map((valSi, i) => {
              const py = scaleY(valSi);
              const disp = toDisplayValue(valSi, yParam.quantity, unitSystem);
              return (
                <text
                  key={i}
                  x={pad.left - 8}
                  y={py + 4}
                  textAnchor="end"
                  fontSize={10.5}
                  fill="#475569"
                  className="tabular"
                >
                  {disp.toFixed(yParam.quantity === 'pressure' || yParam.quantity === 'temp' ? 0 : 1)}
                </text>
              );
            })}

            {/* Logged Trials Overlay */}
            {job.trials
              .filter(
                (t) =>
                  !t.excluded &&
                  Number.isFinite(t.params[xParam.id]) &&
                  Number.isFinite(t.params[yParam.id])
              )
              .map((t) => {
                const cx = scaleX(t.params[xParam.id]);
                const cy = scaleY(t.params[yParam.id]);
                const bad = t.defects.length > 0;
                if (bad) {
                  return (
                    <g key={t.id}>
                      <line x1={cx - 4.5} y1={cy - 4.5} x2={cx + 4.5} y2={cy + 4.5} stroke="#991b1b" strokeWidth={2.2} />
                      <line x1={cx - 4.5} y1={cy + 4.5} x2={cx + 4.5} y2={cy - 4.5} stroke="#991b1b" strokeWidth={2.2} />
                    </g>
                  );
                }
                return (
                  <circle
                    key={t.id}
                    cx={cx}
                    cy={cy}
                    r={4.2}
                    fill="#ffffff"
                    stroke="#0f172a"
                    strokeWidth={1.6}
                  />
                );
              })}

            {/* Optimal Setpoint Crosshair */}
            {Number.isFinite(optX) && Number.isFinite(optY) && (
              <g>
                <circle
                  cx={scaleX(optX)}
                  cy={scaleY(optY)}
                  r={7}
                  fill="none"
                  stroke="#0f4c81"
                  strokeWidth={2.2}
                />
                <circle cx={scaleX(optX)} cy={scaleY(optY)} r={2.8} fill="#0f4c81" />
              </g>
            )}
          </svg>
        </div>

        <div className="chart-tooltip">
          {hoveredCell ? (
            <span>
              <strong>
                {xParam.shortName}: {formatValue(hoveredCell.xValue, xParam.quantity, unitSystem)} {xUnit}
              </strong>
              {' · '}
              <strong>
                {yParam.shortName}: {formatValue(hoveredCell.yValue, yParam.quantity, unitSystem)} {yUnit}
              </strong>
              {' · '}
              Desirability: <strong className="tabular">{(hoveredCell.desirability * 100).toFixed(0)}%</strong>
              {hoveredCell.defectRisk >= 0.45 && (
                <>
                  {' · '}
                  <span className="badge badge-danger">
                    Defect Risk {(hoveredCell.defectRisk * 100).toFixed(0)}%
                  </span>
                </>
              )}
              {hoveredCell.inSpecAll && hoveredCell.defectRisk < 0.45 && (
                <>
                  {' '}
                  <span className="badge badge-success">Sweet Spot (All In Spec)</span>
                </>
              )}
            </span>
          ) : (
            <span>
              Green = All targets in spec · Red/hatched = Defect boundary · Circles = Clean trials · X = Defective trials · Ring = Optimal setpoint
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
