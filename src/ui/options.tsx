import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Effort, KbItem, Lang, LlmConfig, Msg, Settings } from '../shared/types';
import { EXAMPLE_URL, isConfigured, loadSettings, saveSettings } from '../shared/settings';
import { deleteItem, isKbItem, listItems, mergeItems, newId, putItem, replaceAll } from '../shared/kb';
import { t, type Dict } from '../shared/i18n';
import { isSupportedFile, parseFile, UnsupportedFileError } from './parse';
import type { KbStatus } from '../background/digest';

function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [items, setItems] = useState<KbItem[]>([]);

  const reloadItems = () => listItems().then(setItems);
  useEffect(() => {
    loadSettings().then(setSettings);
    reloadItems();
  }, []);
  if (!settings) return null;
  const d = t(settings.language);

  const setLang = async (language: Lang) => {
    const s = { ...settings, language };
    setSettings(s);
    await saveSettings(s);
  };

  const connected = isConfigured(settings);
  return (
    <div style={{ maxWidth: 760, margin: '0 auto', padding: '32px 16px 64px' }}>
      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
        <h1>{d.appName}</h1>
        <div className="seg">
          <button className={settings.language === 'zh' ? 'active' : ''} onClick={() => setLang('zh')}>中文</button>
          <button className={settings.language === 'en' ? 'active' : ''} onClick={() => setLang('en')}>EN</button>
        </div>
      </div>
      <p className="muted" style={{ marginBottom: 24 }}>{d.intro}</p>

      <ConnectStep d={d} settings={settings} done={connected} onSaved={setSettings} />
      <InfoStep d={d} items={items} reload={reloadItems} />
      <section className="card step">
        <div className="step-head">
          <span className="step-num">3</span>
          <h2>{d.step3}</h2>
        </div>
        <ol className="howto">
          {d.howto.map((line) => <li key={line}>{line}</li>)}
        </ol>
        <p className="muted" style={{ marginTop: 12, marginBottom: 0 }}>{d.pinTip}</p>
      </section>

      <Backup d={d} reload={reloadItems} />
    </div>
  );
}

function StepHead({ n, title, done, children }: { n: number; title: string; done?: boolean; children?: ReactNode }) {
  return (
    <div className="step-head">
      <span className={`step-num${done ? ' done' : ''}`}>{done ? '✓' : n}</span>
      <h2>{title}</h2>
      {children}
    </div>
  );
}

// ================= Step 1: connect =================
function ConnectStep({ d, settings, done, onSaved }: { d: Dict; settings: Settings; done: boolean; onSaved: (s: Settings) => void }) {
  const [editing, setEditing] = useState(!done);
  const [s, setS] = useState<Settings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [msg, setMsg] = useState<{ cls: string; text: string } | null>(null);
  const [busy, setBusy] = useState<'' | 'test' | 'models'>('');
  const [models, setModels] = useState<string[]>([]);

  useEffect(() => setS((cur) => ({ ...cur, language: settings.language })), [settings.language]);

  const llm = s.llm;
  const setLlm = (patch: Partial<LlmConfig>) => setS({ ...s, llm: { ...llm, ...patch } });

  // An unpacked extension updated on disk keeps running the old service worker until reloaded;
  // the old worker silently ignores new message types, so no reply means "please reload".
  const ask = async (m: Msg): Promise<{ ok?: boolean; error?: string; models?: string[] }> => {
    try {
      const r = await chrome.runtime.sendMessage(m);
      return r && typeof r === 'object' ? r : { ok: false, error: d.noBackground };
    } catch {
      return { ok: false, error: d.noBackground };
    }
  };

  const fetchModels = async () => {
    setBusy('models');
    setMsg(null);
    const r = await ask({ type: 'listModels', settings: s });
    setBusy('');
    if (r?.ok) {
      setModels(r.models!);
      setMsg({ cls: 'ok', text: d.modelsFound(r.models!.length) });
      if (!r.models!.includes(llm.model) && r.models!.length) setLlm({ model: r.models![0] });
    } else setMsg({ cls: 'err', text: r.error ?? d.noBackground });
  };

  const saveAndTest = async () => {
    await saveSettings(s);
    onSaved(s);
    if (!llm.model.trim()) return setMsg({ cls: 'warn', text: d.savedNoModel });
    setBusy('test');
    setMsg(null);
    const r = await ask({ type: 'testLLM', settings: s });
    setBusy('');
    if (r?.ok) {
      setMsg(null);
      setEditing(false);
    } else setMsg({ cls: 'err', text: `${d.testFail}\n${r.error ?? ''}` });
  };

  if (!editing) {
    return (
      <section className="card step">
        <StepHead n={1} title={d.step1} done>
          <button onClick={() => setEditing(true)}>{d.change}</button>
        </StepHead>
        <p style={{ margin: 0 }} className="ok">{d.step1Done(settings.llm.model)}</p>
      </section>
    );
  }

  return (
    <section className="card step">
      <StepHead n={1} title={d.step1} done={false} />
      <label className="field">
        <span>{d.baseUrl}</span>
        <input placeholder={EXAMPLE_URL} value={llm.url} onChange={(e) => setLlm({ url: e.target.value })} />
      </label>

      <label className="field">
        <span>{d.apiKey}</span>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <input type={showKey ? 'text' : 'password'} autoComplete="off" value={llm.apiKey} onChange={(e) => setLlm({ apiKey: e.target.value })} />
          <button type="button" onClick={() => setShowKey(!showKey)}>{showKey ? d.hide : d.show}</button>
        </div>
      </label>

      <label className="field">
        <span>{d.model}</span>
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          {models.length ? (
            <select value={models.includes(llm.model) ? llm.model : ''} onChange={(e) => setLlm({ model: e.target.value })}>
              {!models.includes(llm.model) && <option value="">{llm.model || d.pickModel}</option>}
              {models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          ) : (
            <input placeholder={d.modelPlaceholder} value={llm.model} onChange={(e) => setLlm({ model: e.target.value })} />
          )}
          <button type="button" onClick={fetchModels} disabled={busy !== '' || !llm.url.trim()}>
            {busy === 'models' ? d.fetching : d.fetchModels}
          </button>
          {models.length > 0 && <button type="button" className="link" onClick={() => setModels([])}>{d.typeModel}</button>}
        </div>
      </label>

      {msg && <p className={msg.cls} style={{ wordBreak: 'break-word', whiteSpace: 'pre-line' }}>{msg.text}</p>}

      <div className="row" style={{ justifyContent: 'space-between' }}>
        <button className="primary" onClick={saveAndTest} disabled={busy !== ''}>{busy === 'test' ? d.testing : d.saveTest}</button>
        {done && <button onClick={() => { setS(settings); setMsg(null); setEditing(false); }}>{d.cancel}</button>}
      </div>

      <details style={{ marginTop: 16 }}>
        <summary>{d.advanced}</summary>
        <label className="field">
          <span>{d.format}</span>
          <select value={llm.format} onChange={(e) => setLlm({ format: e.target.value as LlmConfig['format'] })}>
            <option value="auto">{d.formatAuto}</option>
            <option value="openai">{d.formatOpenAI}</option>
            <option value="anthropic">{d.formatAnthropic}</option>
          </select>
        </label>
        <label className="field">
          <span>{d.authHeader}</span>
          <input placeholder="Authorization" value={llm.authHeader} onChange={(e) => setLlm({ authHeader: e.target.value })} />
        </label>
        <label className="field">
          <span>{d.extraHeaders}</span>
          <textarea rows={3} style={{ minHeight: 70 }} placeholder={'{"X-End-User-Id": "zhangsan"}'} value={llm.extraHeaders} onChange={(e) => setLlm({ extraHeaders: e.target.value })} />
        </label>
        <label className="field">
          <span>{d.effort}</span>
          <select value={llm.effort} onChange={(e) => setLlm({ effort: e.target.value as Effort })}>
            <option value="low">low</option>
            <option value="medium">medium</option>
            <option value="high">high</option>
            <option value="default">{d.effortDefault}</option>
          </select>
        </label>
        <label className="field">
          <span>{d.kbMode}</span>
          <select value={s.kbMode} onChange={(e) => setS({ ...s, kbMode: e.target.value as Settings['kbMode'] })}>
            <option value="auto">{d.kbModeAuto}</option>
            <option value="full">{d.kbModeFull}</option>
          </select>
        </label>
        <label className="row" style={{ marginBottom: 10, flexWrap: 'nowrap' }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={s.showFab} onChange={(e) => setS({ ...s, showFab: e.target.checked })} />
          {d.showFab}
        </label>
        <label className="row" style={{ flexWrap: 'nowrap' }}>
          <input type="checkbox" style={{ width: 'auto' }} checked={s.highlight} onChange={(e) => setS({ ...s, highlight: e.target.checked })} />
          {d.highlight}
        </label>
      </details>
    </section>
  );
}

// ================= Step 2: information =================
function InfoStep({ d, items, reload }: { d: Dict; items: KbItem[]; reload: () => void }) {
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<KbItem | null>(null);
  const [status, setStatus] = useState<{ cls: string; text: string }[]>([]);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);

  // How much gets sent per fill; large documents are condensed once in the background.
  const [kb, setKb] = useState<KbStatus | null>(null);
  useEffect(() => {
    if (!items.length) return setKb(null);
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async (start: boolean) => {
      const r = (await chrome.runtime.sendMessage({ type: 'kbStatus', start } satisfies Msg).catch(() => null)) as KbStatus | null;
      if (stop || !r || 'error' in r) return;
      setKb(r);
      if (r.mode === 'digest' && r.state === 'building') timer = setTimeout(() => poll(false), 3000);
    };
    void poll(true);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [items]);
  const num = (n: number) => n.toLocaleString();

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return items;
    return items.filter((i) => `${i.title}\n${i.tags.join(' ')}\n${i.content}`.toLowerCase().includes(s));
  }, [items, q]);

  const onFolder = async (files: FileList | null) => {
    if (!files?.length) return;
    const all = Array.from(files);
    // Skip hidden folders/files, Office lock files (~$x.docx) and build/dependency folders.
    const usable = all.filter((f) => {
      const parts = (f.webkitRelativePath || f.name).split('/');
      if (parts.some((p) => p.startsWith('.') || p === 'node_modules')) return false;
      return !f.name.startsWith('~$') && isSupportedFile(f.name);
    });
    if (folderRef.current) folderRef.current.value = '';
    if (!usable.length) return setStatus([{ cls: 'warn', text: d.folderEmpty }]);
    const msgs = await importFiles(usable);
    setStatus([{ cls: 'ok', text: d.folderDone(usable.length - msgs.filter((m) => m.cls === 'err').length, all.length - usable.length) }, ...msgs]);
    reload();
  };

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    const msgs = await importFiles(Array.from(files));
    setStatus(msgs);
    if (fileRef.current) fileRef.current.value = '';
    reload();
  };

  const importFiles = async (files: File[]) => {
    const msgs: { cls: string; text: string }[] = [];
    for (const [i, f] of files.entries()) {
      setStatus([...msgs, { cls: 'muted', text: `${files.length > 1 ? `(${i + 1}/${files.length}) ` : ''}${f.name}：${d.parsing}` }]);
      try {
        const content = await parseFile(f);
        const now = Date.now();
        await putItem({ id: newId(), type: 'document', title: f.name.replace(/\.[^.]+$/, ''), content, tags: [], fileName: f.name, fileType: f.type, createdAt: now, updatedAt: now });
        if (!content) msgs.push({ cls: 'warn', text: `${f.name}：${d.emptyPdf}` });
      } catch (e) {
        msgs.push({ cls: 'err', text: `${f.name}：${e instanceof UnsupportedFileError ? d.docNotSupported : `${d.parseFail}（${(e as Error).message}）`}` });
      }
    }
    return msgs;
  };

  const newNote = () => {
    const now = Date.now();
    setEditing({ id: newId(), type: 'note', title: '', content: '', tags: [], createdAt: now, updatedAt: now });
  };

  return (
    <section className="card step">
      <StepHead n={2} title={d.step2} done={items.length > 0} />
      <p>{d.step2Desc}</p>
      <div className="row" style={{ marginBottom: 12 }}>
        <button className="primary" onClick={() => fileRef.current?.click()}>{d.upload}</button>
        <button onClick={() => folderRef.current?.click()}>{d.uploadFolder}</button>
        <button onClick={newNote}>{d.addNote}</button>
        {items.length > 5 && <input style={{ flex: 1, minWidth: 160 }} placeholder={d.search} value={q} onChange={(e) => setQ(e.target.value)} />}
        <input ref={fileRef} type="file" multiple accept=".pdf,.docx,.txt,.md,.markdown,.csv,.json" hidden onChange={(e) => onFiles(e.target.files)} />
        <input ref={folderRef} type="file" {...{ webkitdirectory: '' }} hidden onChange={(e) => onFolder(e.target.files)} />
      </div>
      {status.map((s, i) => <p key={i} className={s.cls}>{s.text}</p>)}
      {kb && (
        <p className="muted">
          {kb.mode === 'full'
            ? d.kbFull(num(kb.chars))
            : kb.state === 'ready'
              ? d.kbDigestReady(num(kb.chars ?? 0), num(kb.rawChars))
              : kb.state === 'building'
                ? d.kbDigestBuilding
                : d.kbDigestFailed}
        </p>
      )}

      {editing && (
        <Editor d={d} item={editing} onCancel={() => setEditing(null)} onSave={async (it) => { await putItem({ ...it, updatedAt: Date.now() }); setEditing(null); reload(); }} />
      )}

      <div>
        {filtered.map((it) => (
          <div key={it.id} className="item">
            <div className="item-main">
              <div className="item-title">{it.title || '—'}</div>
              <div className="item-preview">{it.content.replace(/\s+/g, ' ').slice(0, 120)}</div>
            </div>
            <button onClick={() => setEditing(it)}>{d.edit}</button>
            {confirmId === it.id ? (
              <button className="danger" onClick={async () => { await deleteItem(it.id); setConfirmId(null); reload(); }}>{d.confirmDel}</button>
            ) : (
              <button className="danger" onClick={() => setConfirmId(it.id)}>{d.del}</button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}

function Editor({ d, item, onSave, onCancel }: { d: Dict; item: KbItem; onSave: (i: KbItem) => void; onCancel: () => void }) {
  const [title, setTitle] = useState(item.title);
  const [content, setContent] = useState(item.content);
  return (
    <div style={{ border: '1px solid var(--accent)', borderRadius: 10, padding: 16, marginBottom: 12 }}>
      <label className="field"><span>{d.title}</span><input placeholder={d.titlePh} value={title} onChange={(e) => setTitle(e.target.value)} autoFocus /></label>
      <label className="field"><span>{d.content}</span><textarea rows={10} placeholder={d.contentPh} value={content} onChange={(e) => setContent(e.target.value)} /></label>
      <div className="row">
        <button className="primary" disabled={!title.trim() && !content.trim()} onClick={() => onSave({ ...item, title: title.trim(), content })}>{d.save}</button>
        <button onClick={onCancel}>{d.cancel}</button>
      </div>
    </div>
  );
}

// ================= Backup =================
function Backup({ d, reload }: { d: Dict; reload: () => void }) {
  const [msg, setMsg] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const modeRef = useRef<'merge' | 'replace'>('merge');

  const doExport = async () => {
    const items = await listItems();
    const blob = new Blob([JSON.stringify({ app: 'ai-autofill', version: 1, exportedAt: new Date().toISOString(), items }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `form-filler-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const doImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      const items = (Array.isArray(data) ? data : data.items) as unknown[];
      if (!Array.isArray(items)) throw new Error();
      const valid = items.filter(isKbItem);
      if (modeRef.current === 'replace') await replaceAll(valid);
      else await mergeItems(valid);
      setMsg(d.importDone(valid.length));
      reload();
    } catch {
      setMsg(d.importBad);
    }
    if (fileRef.current) fileRef.current.value = '';
  };

  return (
    <details className="card" style={{ marginTop: 8 }}>
      <summary style={{ margin: 0 }}>{d.backup}</summary>
      <p style={{ marginTop: 12 }}>{d.backupDesc}</p>
      <div className="row">
        <button onClick={doExport}>{d.export}</button>
        <button onClick={() => { modeRef.current = 'merge'; fileRef.current?.click(); }}>{d.importMerge}</button>
        <button className="danger" onClick={() => { modeRef.current = 'replace'; fileRef.current?.click(); }}>{d.importReplace}</button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => doImport(e.target.files?.[0])} />
      </div>
      {msg && <p style={{ marginTop: 12, marginBottom: 0 }}>{msg}</p>}
    </details>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
