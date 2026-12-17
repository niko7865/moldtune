import React, { useRef, useState } from 'react';
import {
  Activity,
  Download,
  FileSpreadsheet,
  FolderPlus,
  Printer,
  Settings,
  Sliders,
  Table2,
  Upload,
} from 'lucide-react';
import { ActiveTab, useJobStore } from '../store/JobContext';
import { exportJobToCsv, exportJobToJson, parseJobFromJson } from '../utils/csv';

interface Props {
  onOpenCsvImport: () => void;
  onOpenNewJob: () => void;
}

function triggerDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function Header({ onOpenCsvImport, onOpenNewJob }: Props) {
  const {
    jobs,
    activeJob,
    unitSystem,
    dataHealth,
    activeTab,
    setActiveTab,
    setUnitSystem,
    selectJob,
    createJob,
  } = useJobStore();

  const [exportOpen, setExportOpen] = useState(false);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);

  const safeSlug = activeJob.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'moldtune-job';

  const handleJsonUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const imported = parseJobFromJson(text);
      createJob(imported);
      setJsonError(null);
      setExportOpen(false);
    } catch (err) {
      setJsonError(err instanceof Error ? err.message : 'Failed to parse JSON job.');
    }
  };

  const tabs: Array<{
    id: ActiveTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgeTone?: 'warn' | 'danger';
  }> = [
    { id: 'optimize', label: 'Optimize', icon: <Activity size={15} /> },
    {
      id: 'trials',
      label: 'Trial Log',
      icon: <Table2 size={15} />,
      badge: activeJob.trials.length,
    },
    {
      id: 'analysis',
      label: 'Analysis & What-If',
      icon: <Sliders size={15} />,
      badge:
        dataHealth.errorCount > 0
          ? dataHealth.errorCount
          : dataHealth.warningCount > 0
          ? dataHealth.warningCount
          : undefined,
      badgeTone:
        dataHealth.errorCount > 0
          ? 'danger'
          : dataHealth.warningCount > 0
          ? 'warn'
          : undefined,
    },
    { id: 'setup', label: 'Job Setup', icon: <Settings size={15} /> },
  ];

  return (
    <header className="app-header no-print">
      <div className="header-inner">
        <div className="brand-group">
          <div className="brand-mark" aria-hidden="true">
            <Sliders size={18} />
          </div>
          <div>
            <h1 className="brand-title">MoldTune</h1>
            <span className="brand-subtitle">Injection Molding Process Optimizer</span>
          </div>
        </div>

        <div className="header-controls">
          <div className="job-selector-group">
            <select
              id="job-selector"
              className="job-select"
              value={activeJob.id}
              onChange={(e) => selectJob(e.target.value)}
              aria-label="Select molding job"
            >
              {jobs.map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name} ({j.resinId})
                </option>
              ))}
            </select>
            <button
              id="btn-new-job"
              type="button"
              className="btn btn-primary"
              onClick={onOpenNewJob}
            >
              <FolderPlus size={15} />
              New Job
            </button>
          </div>

          <div className="segmented" role="group" aria-label="Unit system">
            <button
              id="btn-unit-si"
              type="button"
              className={`segmented-btn ${unitSystem === 'SI' ? 'active' : ''}`}
              onClick={() => setUnitSystem('SI')}
            >
              Metric (SI)
            </button>
            <button
              id="btn-unit-us"
              type="button"
              className={`segmented-btn ${unitSystem === 'US' ? 'active' : ''}`}
              onClick={() => setUnitSystem('US')}
            >
              US Customary
            </button>
          </div>

          <button
            id="btn-import-csv"
            type="button"
            className="btn"
            onClick={onOpenCsvImport}
          >
            <FileSpreadsheet size={15} />
            Import CSV
          </button>

          <div className="dropdown-wrap">
            <button
              id="btn-data-menu"
              type="button"
              className="btn"
              onClick={() => {
                setJsonError(null);
                setExportOpen((v) => !v);
              }}
              aria-expanded={exportOpen}
            >
              <Download size={15} />
              Export / Backup
            </button>
            {exportOpen && (
              <div className="dropdown-menu">
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    triggerDownload(
                      `${safeSlug}-trials.csv`,
                      exportJobToCsv(activeJob, unitSystem),
                      'text/csv;charset=utf-8;'
                    );
                    setExportOpen(false);
                  }}
                >
                  <FileSpreadsheet size={14} />
                  Export Trials CSV ({unitSystem})
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => {
                    triggerDownload(
                      `${safeSlug}.moldtune.json`,
                      exportJobToJson(activeJob),
                      'application/json;charset=utf-8;'
                    );
                    setExportOpen(false);
                  }}
                >
                  <Download size={14} />
                  Export Job JSON
                </button>
                <button
                  type="button"
                  className="dropdown-item"
                  onClick={() => jsonInputRef.current?.click()}
                >
                  <Upload size={14} />
                  Import Job JSON…
                </button>
                {jsonError && (
                  <div style={{ padding: '6px 10px', fontSize: 12, color: 'var(--danger)' }}>
                    {jsonError}
                  </div>
                )}
              </div>
            )}
            <input
              ref={jsonInputRef}
              type="file"
              accept=".json,application/json"
              style={{ display: 'none' }}
              onChange={handleJsonUpload}
            />
          </div>

          <button
            id="btn-print-sheet"
            type="button"
            className="btn"
            onClick={() => window.print()}
          >
            <Printer size={15} />
            Print Setup
          </button>
        </div>
      </div>

      <nav className="tab-bar" aria-label="Main workspace tabs">
        <div className="tab-bar-inner">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              id={`tab-${tab.id}`}
              type="button"
              className={`tab-btn ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.icon}
              <span>{tab.label}</span>
              {tab.badge !== undefined && (
                <span className={`tab-count ${tab.badgeTone ?? ''}`}>{tab.badge}</span>
              )}
            </button>
          ))}
        </div>
      </nav>
    </header>
  );
}
