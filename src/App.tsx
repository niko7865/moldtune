import { useState } from 'react';
import { Header } from './components/Header';
import { CsvImportModal } from './components/modals/CsvImportModal';
import { NewJobModal } from './components/modals/NewJobModal';
import { PrintSetupSheet } from './components/PrintSetupSheet';
import { AnalysisWhatIfTab } from './components/tabs/AnalysisWhatIfTab';
import { JobSetupTab } from './components/tabs/JobSetupTab';
import { OptimizeTab } from './components/tabs/OptimizeTab';
import { TrialLogTab } from './components/tabs/TrialLogTab';
import { JobProvider, useJobStore } from './store/JobContext';

function AppShell() {
  const { activeTab } = useJobStore();
  const [csvModalOpen, setCsvModalOpen] = useState(false);
  const [newJobModalOpen, setNewJobModalOpen] = useState(false);

  return (
    <>
      <div className="app-shell no-print">
        <Header
          onOpenCsvImport={() => setCsvModalOpen(true)}
          onOpenNewJob={() => setNewJobModalOpen(true)}
        />

        <main className="main-container">
          {activeTab === 'optimize' && <OptimizeTab />}
          {activeTab === 'trials' && (
            <TrialLogTab onOpenCsvImport={() => setCsvModalOpen(true)} />
          )}
          {activeTab === 'analysis' && <AnalysisWhatIfTab />}
          {activeTab === 'setup' && <JobSetupTab />}
        </main>
      </div>

      <PrintSetupSheet />

      <CsvImportModal open={csvModalOpen} onClose={() => setCsvModalOpen(false)} />
      <NewJobModal open={newJobModalOpen} onClose={() => setNewJobModalOpen(false)} />
    </>
  );
}

export function App() {
  return (
    <JobProvider>
      <AppShell />
    </JobProvider>
  );
}

export default App;
