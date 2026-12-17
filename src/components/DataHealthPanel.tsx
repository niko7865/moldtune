import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Info,
  ShieldAlert,
  ShieldCheck,
  Table2,
  XCircle,
} from 'lucide-react';
import { useJobStore } from '../store/JobContext';
import { DiagnosticCategory, DiagnosticSeverity } from '../types/molding';

const CATEGORY_LABELS: Record<DiagnosticCategory, string> = {
  outlier: 'Outlier',
  leverage: 'Leverage',
  collinearity: 'Confounding',
  physics: 'Physics Check',
  drift: 'Sequence Drift',
  repeatability: 'Repeatability',
  bounds: 'Bounds / Scale',
  extrapolation: 'Extrapolation',
  import: 'Import',
};

const SEVERITY_LABELS: Record<DiagnosticSeverity, string> = {
  error: 'Error',
  warning: 'Warning',
  info: 'Note',
};

export function DataHealthPanel() {
  const { activeJob, dataHealth, updateTrial, setActiveTab } = useJobStore();
  const [expanded, setExpanded] = useState(
    dataHealth.errorCount > 0 || dataHealth.warningCount > 0
  );
  const [severityFilter, setSeverityFilter] = useState<'all' | DiagnosticSeverity>('all');

  useEffect(() => {
    if (dataHealth.errorCount > 0 || dataHealth.warningCount > 0) {
      setExpanded(true);
    } else {
      setExpanded(false);
    }
    setSeverityFilter('all');
  }, [activeJob.id, dataHealth.errorCount, dataHealth.warningCount]);

  const severitiesPresent = new Set(dataHealth.findings.map((f) => f.severity));
  const showSeverityFilters = severitiesPresent.size > 1;
  const visibleFindings =
    severityFilter === 'all'
      ? dataHealth.findings
      : dataHealth.findings.filter((f) => f.severity === severityFilter);

  const isHealthy = dataHealth.status === 'healthy';
  const scoreBadgeClass =
    dataHealth.status === 'issues'
      ? 'badge-danger'
      : dataHealth.status === 'caution'
      ? 'badge-warn'
      : 'badge-success';

  return (
    <section className="card" aria-label="Data Health and Bias Audit">
      <div className="card-header">
        <div className="card-title-group">
          {isHealthy ? (
            <ShieldCheck size={18} color="var(--success)" />
          ) : (
            <ShieldAlert
              size={18}
              color={dataHealth.errorCount > 0 ? 'var(--danger)' : 'var(--warn)'}
            />
          )}
          <div>
            <h2 className="card-title">Data Health &amp; Bias Audit</h2>
            <p className="card-subtitle">
              Offline statistical checks for outliers, confounding, physics contradictions, drift, and bounds
            </p>
          </div>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className={`badge ${scoreBadgeClass} tabular`}>
            Health Score: {dataHealth.healthScore}/100
          </span>
          {dataHealth.errorCount > 0 && (
            <span className="badge badge-danger tabular">
              {dataHealth.errorCount} {dataHealth.errorCount === 1 ? 'Error' : 'Errors'}
            </span>
          )}
          {dataHealth.warningCount > 0 && (
            <span className="badge badge-warn tabular">
              {dataHealth.warningCount} {dataHealth.warningCount === 1 ? 'Warning' : 'Warnings'}
            </span>
          )}
          {dataHealth.infoCount > 0 && (
            <span className="badge badge-info tabular">
              {dataHealth.infoCount} {dataHealth.infoCount === 1 ? 'Note' : 'Notes'}
            </span>
          )}
          <button
            id="btn-toggle-data-health"
            type="button"
            className="btn btn-sm"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
          >
            {expanded ? (
              <>
                <ChevronUp size={14} />
                Hide Details
              </>
            ) : (
              <>
                <ChevronDown size={14} />
                {dataHealth.findings.length > 0
                  ? `Inspect (${dataHealth.findings.length})`
                  : 'Details'}
              </>
            )}
          </button>
        </div>
      </div>

      {expanded && (
        <div className="card-body stack-gap" style={{ gap: 12 }}>
          {dataHealth.findings.length === 0 ? (
            <div className="status-banner success" style={{ marginBottom: 0 }}>
              <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <ShieldCheck size={16} />
                No outliers, parameter confounding, molding-physics contradictions, sequence drift, or bounds issues detected across active trials.
              </span>
            </div>
          ) : (
            <>
              {showSeverityFilters && (
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                  <div className="segmented" role="group" aria-label="Filter audit findings">
                    <button
                      type="button"
                      className={`segmented-btn ${severityFilter === 'all' ? 'active' : ''}`}
                      onClick={() => setSeverityFilter('all')}
                    >
                      All ({dataHealth.findings.length})
                    </button>
                    {dataHealth.errorCount > 0 && (
                      <button
                        type="button"
                        className={`segmented-btn ${severityFilter === 'error' ? 'active' : ''}`}
                        onClick={() => setSeverityFilter('error')}
                      >
                        Errors ({dataHealth.errorCount})
                      </button>
                    )}
                    {dataHealth.warningCount > 0 && (
                      <button
                        type="button"
                        className={`segmented-btn ${severityFilter === 'warning' ? 'active' : ''}`}
                        onClick={() => setSeverityFilter('warning')}
                      >
                        Warnings ({dataHealth.warningCount})
                      </button>
                    )}
                    {dataHealth.infoCount > 0 && (
                      <button
                        type="button"
                        className={`segmented-btn ${severityFilter === 'info' ? 'active' : ''}`}
                        onClick={() => setSeverityFilter('info')}
                      >
                        Notes ({dataHealth.infoCount})
                      </button>
                    )}
                  </div>
                </div>
              )}

              <div className="health-list">
                {visibleFindings.map((finding) => {
                  const sevClass =
                    finding.severity === 'error'
                      ? 'badge-danger'
                      : finding.severity === 'warning'
                      ? 'badge-warn'
                      : 'badge-info';

                  const outlierTrialId =
                    finding.category === 'outlier' && finding.trialIds?.length === 1
                      ? finding.trialIds[0]
                      : null;
                  const outlierTrial = outlierTrialId
                    ? activeJob.trials.find((t) => t.id === outlierTrialId && !t.excluded)
                    : undefined;

                  return (
                    <div key={finding.id} className={`health-item ${finding.severity}`}>
                      <div className="health-item-header">
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span className={`badge ${sevClass}`}>
                            {finding.severity === 'error' ? (
                              <XCircle size={12} />
                            ) : finding.severity === 'warning' ? (
                              <AlertTriangle size={12} />
                            ) : (
                              <Info size={12} />
                            )}
                            {SEVERITY_LABELS[finding.severity]}
                          </span>
                          <span className="badge badge-neutral">
                            {CATEGORY_LABELS[finding.category]}
                          </span>
                          <strong style={{ fontSize: 13.5, color: 'var(--text-primary)' }}>
                            {finding.title}
                          </strong>
                        </div>

                        {finding.metricLabel && (
                          <span className="badge badge-neutral tabular">
                            {finding.metricLabel}
                          </span>
                        )}
                      </div>

                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                        {finding.detail}
                      </div>

                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                        <strong>Action:</strong> {finding.suggestion}
                      </div>

                      {(outlierTrial || (finding.trialIds && finding.trialIds.length > 0)) && (
                        <div className="health-item-actions">
                          {outlierTrial && (
                            <button
                              type="button"
                              className="btn btn-sm btn-danger-ghost"
                              onClick={() => updateTrial(outlierTrial.id, { excluded: true })}
                            >
                              Exclude T{outlierTrial.trialNumber} from Model
                            </button>
                          )}
                          {finding.trialIds && finding.trialIds.length > 0 && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() => setActiveTab('trials')}
                            >
                              <Table2 size={13} />
                              Inspect in Trial Log
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
