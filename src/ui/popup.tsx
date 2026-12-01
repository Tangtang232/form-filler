import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { FillReport, Msg, Settings } from '../shared/types';
import { loadSettings, isConfigured } from '../shared/settings';
import { listItems } from '../shared/kb';
import { t, type Dict } from '../shared/i18n';

function Running({ d, report }: { d: Dict; report: FillReport }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <p style={{ margin: 0 }}>
      {report.stage ?? d.filling} <span className="muted">· {d.seconds(Math.max(0, Math.round((now - report.startedAt) / 1000)))}</span>
    </p>
  );
}

/** Result of the last fill, in plain words. Shared look with the on-page panel. */
function Result({ d, report }: { d: Dict; report: FillReport }) {
  if (report.status === 'running') return <Running d={d} report={report} />;
  if (report.status === 'error')
    return (
      <div>
        <p className="err" style={{ fontWeight: 600, marginBottom: 4 }}>{d.error}</p>
        <p style={{ margin: 0, wordBreak: 'break-word', whiteSpace: 'pre-line' }}>{report.error}</p>
      </div>
    );
  const { filled, skipped, failed } = report;
  const todo = skipped.length + failed.length;
  return (
    <div>
      <p className="ok" style={{ fontWeight: 600, marginBottom: 4 }}>{filled.length ? d.filledN(filled.length) : d.nothingToFill}</p>
      {todo > 0 && <p style={{ margin: 0 }}>{d.todoN(todo)}</p>}
    </div>
  );
}

function Popup() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [kbCount, setKbCount] = useState(0);
  const [tabId, setTabId] = useState<number | null>(null);
  const [report, setReport] = useState<FillReport | null>(null);
  const [diag, setDiag] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    loadSettings().then(setSettings);
    listItems().then((l) => setKbCount(l.length));
    chrome.tabs.query({ active: true, currentWindow: true }).then(async ([tab]) => {
      if (tab?.id === undefined) return;
      setTabId(tab.id);
      const key = `report:${tab.id}`;
      const r = await chrome.storage.session.get(key);
      setReport((r[key] as FillReport) ?? null);
      chrome.storage.session.onChanged.addListener((changes) => {
        if (changes[key]) setReport((changes[key].newValue as FillReport) ?? null);
      });
    });
  }, []);

  if (!settings) return null;
  const d = t(settings.language);
  const ready = isConfigured(settings) && kbCount > 0;
  const running = report?.status === 'running';

  const start = () => {
    if (tabId !== null) chrome.runtime.sendMessage({ type: 'startFill', tabId } satisfies Msg);
  };

  const copyDiagnostics = async () => {
    if (tabId === null) return;
    const r = await chrome.runtime.sendMessage({ type: 'diagnoseTab', tabId } satisfies Msg);
    if (!r || r.error) return setDiag({ ok: false, text: r?.error ?? d.error });
    try {
      await navigator.clipboard.writeText(JSON.stringify(r, null, 1));
      setDiag({ ok: true, text: d.diagDone });
    } catch (e) {
      setDiag({ ok: false, text: String((e as Error).message) });
    }
  };

  return (
    <div style={{ width: 320, padding: 18 }}>
      <h2 style={{ marginBottom: 14 }}>{d.appName}</h2>

      {ready ? (
        <button className="primary" style={{ width: '100%', padding: '11px 0', fontSize: 16 }} disabled={running} onClick={start}>
          {running ? d.filling : d.fillPage}
        </button>
      ) : (
        <>
          <p>{d.notReady}</p>
          <button className="primary" style={{ width: '100%', padding: '10px 0' }} onClick={() => chrome.runtime.openOptionsPage()}>{d.goSetup}</button>
        </>
      )}

      {report && (
        <div className="card" style={{ marginTop: 14, padding: '14px 16px', maxHeight: 300, overflow: 'auto' }}>
          <Result d={d} report={report} />
        </div>
      )}

      <div className="row" style={{ marginTop: 14, justifyContent: 'space-between' }}>
        {ready && <button className="link" onClick={() => chrome.runtime.openOptionsPage()}>{d.openSettings}</button>}
        {report && report.status !== 'running' && <button className="link" onClick={copyDiagnostics}>{d.copyDiag}</button>}
      </div>
      {diag && <p className={diag.ok ? 'ok' : 'err'} style={{ marginTop: 8, marginBottom: 0 }}>{diag.text}</p>}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Popup />);
