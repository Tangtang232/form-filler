import type { FieldInfo, FillOutcome, FillReport, FrameScan, KbItem, LearnEntry, Msg } from '../shared/types';
import { loadSettings, isConfigured } from '../shared/settings';
import { listItems, putItem } from '../shared/kb';
import { t } from '../shared/i18n';
import { callLLM, listModels, parsePlan, testLLM } from './llm';
import { PlanStreamParser, type Usage } from './stream';
import { knowledgeFor, kbStatus, type Knowledge } from './digest';
import { SYSTEM_PROMPT, buildPageRequest } from './prompt';

const MAX_ROUNDS = 4;
const MAX_CLICKS = 3;

/**
 * Last line of defence against a value landing in the wrong kind of box (e.g. a name in the
 * e-mail or ID-number field because the page's labels were read wrongly). Returns a reason or ''.
 */
function implausible(f: FieldInfo | undefined, v: string): string {
  if (!f || (f.kind !== 'text' && f.kind !== 'combobox')) return '';
  const what = `${f.label} ${f.placeholder ?? ''} ${f.name ?? ''}`;
  const value = v.trim();
  if (f.inputType === 'email' || /邮箱|e-?mail/i.test(what)) return /^[^\s@]+@[^\s@]+$/.test(value) ? '' : 'not an e-mail address';
  if (f.inputType === 'tel' || /手机|电话|phone|mobile|\btel\b/i.test(what)) return /^[+\d][\d\s\-()]{4,}$/.test(value) ? '' : 'not a phone number';
  if (/身份证|证件号|证件|护照号|passport|id (card )?(number|no)/i.test(what)) return /^[A-Za-z0-9\-]{5,}$/.test(value) ? '' : 'not an ID number';
  if (f.inputType === 'number') return /^-?\d+(\.\d+)?$/.test(value) ? '' : 'not a number';
  return '';
}
/** Character limit stated by the field: maxlength, or text like "200字以内" / "80-150字" / "under 200 characters". */
export function lengthLimit(f: FieldInfo | undefined): number {
  if (!f) return 0;
  let lim = f.maxLength && f.maxLength > 0 ? f.maxLength : 0;
  const text = `${f.label} ${f.placeholder ?? ''} ${f.hint ?? ''} ${f.error ?? ''}`;
  const pats = [
    /(\d+)\s*[-~～至到]\s*(\d+)\s*(?:个)?(?:字|字符|characters?|chars?|words?)/i, // range: take the upper bound
    /(?:不超过|不多于|最多|至多|限|以内|少于|under|within|max(?:imum)?|up to|no more than|less than|at most)\s*(\d+)\s*(?:个)?(?:字|字符|characters?|chars?)/i,
    /(\d+)\s*(?:个)?(?:字|字符|characters?|chars?)\s*(?:以内|以下|之内|内|max|or less)/i,
  ];
  for (const re of pats) {
    const m = text.match(re);
    if (!m) continue;
    const n = Number(m[2] ?? m[1]);
    if (n > 0 && (!lim || n < lim)) lim = n;
    break;
  }
  return lim;
}

/** Models can't count characters reliably: trim an over-long answer at a sentence end within the limit. */
function fitLength(f: FieldInfo | undefined, v: string): string {
  const lim = lengthLimit(f);
  if (!lim || v.length <= lim) return v;
  const cut = v.slice(0, lim);
  const end = Math.max(...['。', '！', '？', '. ', '! ', '? ', '；', '; '].map((p) => cut.lastIndexOf(p)));
  if (end >= lim * 0.5) return cut.slice(0, end + 1).trim();
  const soft = Math.max(cut.lastIndexOf('，'), cut.lastIndexOf(', '), cut.lastIndexOf(' '));
  return (soft >= lim * 0.6 ? cut.slice(0, soft) : cut).replace(/[，,;；\s]+$/, '').trim();
}

const running = new Set<number>();
const fieldCounts = new Map<number, Map<number, number>>();
const fabShown = new Map<number, boolean>();

// First install: open the settings page with the quick-start checklist.
chrome.runtime.onInstalled.addListener((d) => {
  if (d.reason === 'install') void chrome.runtime.openOptionsPage();
});

// ---------- messaging ----------
chrome.runtime.onMessage.addListener((msg: Msg, sender, sendResponse) => {
  switch (msg.type) {
    case 'startFill': {
      const tabId = msg.tabId ?? sender.tab?.id;
      if (tabId !== undefined) void runFill(tabId);
      sendResponse({ ok: true });
      return;
    }
    case 'fieldCount': {
      const tabId = sender.tab?.id;
      if (tabId === undefined) return;
      const m = fieldCounts.get(tabId) ?? new Map<number, number>();
      m.set(sender.frameId ?? 0, msg.count);
      fieldCounts.set(tabId, m);
      void updateFab(tabId);
      return;
    }
    case 'diagnoseTab':
      (async () => {
        const frames = await readyFrames(msg.tabId);
        const results = await Promise.all(
          frames.map(async (frameId) => ({
            frameId,
            ...((await chrome.tabs.sendMessage(msg.tabId, { type: 'diagnose' } satisfies Msg, { frameId }).catch(() => null)) ?? {}),
          })),
        );
        return {
          extension: chrome.runtime.getManifest().version,
          userAgent: navigator.userAgent,
          frames: results.filter((r) => 'fields' in r),
          recentRuns: (((await chrome.storage.local.get('runLog')).runLog ?? []) as unknown[]).slice(-5),
        };
      })()
        .then(sendResponse)
        .catch((e) => sendResponse({ error: String(e?.message ?? e) }));
      return true;
    case 'testLLM':
      testLLM(msg.settings.llm)
        .then(() => sendResponse({ ok: true }))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
      return true;
    case 'kbStatus':
      (async () => kbStatus(await loadSettings(), await listItems(), msg.start))()
        .then(sendResponse)
        .catch((e) => sendResponse({ error: String(e?.message ?? e) }));
      return true;
    case 'learnCollect': {
      const tabId = msg.tabId ?? sender.tab?.id;
      if (tabId === undefined) return;
      collectLearned(tabId)
        .then((entries) => sendResponse({ ok: true, entries }))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
      return true;
    }
    case 'learnSave':
      saveLearned(msg.entries)
        .then((n) => sendResponse({ ok: true, count: n }))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
      return true;
    case 'listModels':
      listModels(msg.settings.llm)
        .then((models) => sendResponse({ ok: true, models }))
        .catch((e) => sendResponse({ ok: false, error: String(e?.message ?? e) }));
      return true;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  fieldCounts.delete(tabId);
  fabShown.delete(tabId);
  void chrome.storage.session.remove(`report:${tabId}`);
});

chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0) return;
  fieldCounts.delete(d.tabId);
  fabShown.delete(d.tabId);
  void chrome.storage.session.remove(`report:${d.tabId}`);
});

async function updateFab(tabId: number) {
  const settings = await loadSettings();
  let total = 0;
  for (const n of fieldCounts.get(tabId)?.values() ?? []) total += n;
  const visible = settings.showFab && total >= 2;
  if (fabShown.get(tabId) === visible) return;
  fabShown.set(tabId, visible);
  chrome.tabs.sendMessage(tabId, { type: 'setFab', visible } satisfies Msg, { frameId: 0 }).catch(() => {});
}

// ---------- frames ----------
async function ping(tabId: number, frameId: number): Promise<boolean> {
  try {
    const r = await chrome.tabs.sendMessage(tabId, { type: 'ping' } satisfies Msg, { frameId });
    return !!r?.ok;
  } catch {
    return false;
  }
}

async function readyFrames(tabId: number): Promise<number[]> {
  const list = async () => {
    const frames = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
    const ok = await Promise.all(frames.map(async (f) => ((await ping(tabId, f.frameId)) ? f.frameId : -1)));
    return ok.filter((id) => id >= 0);
  };
  let ids = await list();
  if (!ids.includes(0)) {
    // tab was open before the extension was installed/reloaded — inject now
    try {
      await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['content.js'] });
    } catch {
      /* restricted page */
    }
    ids = await list();
  }
  return ids;
}

function scanFrame(tabId: number, frameId: number): Promise<FrameScan | null> {
  return chrome.tabs.sendMessage(tabId, { type: 'scan' } satisfies Msg, { frameId }).catch(() => null);
}

// ---------- helpers ----------
const PLACEHOLDER_RE = /^(|-+.*|select.*|choose.*|please (select|choose).*|请选择.*|选择.*|none|n\/a)$/i;

function isEmptyField(f: FieldInfo): boolean {
  const v = (f.currentValue ?? '').trim();
  switch (f.kind) {
    case 'checkbox':
      return v !== 'true';
    case 'select':
    case 'listboxButton':
    case 'dropdown':
    case 'cascader':
      return PLACEHOLDER_RE.test(v);
    default:
      return v === '';
  }
}

const gid = (frameId: number, id: string) => `${frameId}~${id}`;
function splitGid(g: string): [number, string] {
  const i = g.indexOf('~');
  return [Number(g.slice(0, i)), g.slice(i + 1)];
}

function groupByFrame<T extends { id: string }>(items: T[]): Map<number, T[]> {
  const m = new Map<number, T[]>();
  for (const it of items) {
    const [frameId, local] = splitGid(it.id);
    const arr = m.get(frameId) ?? [];
    arr.push({ ...it, id: local });
    m.set(frameId, arr);
  }
  return m;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Human-readable name for the report, never an internal id. */
function fieldName(f: FieldInfo | undefined, d: ReturnType<typeof t>): string {
  if (!f) return d.unnamed;
  return f.label || f.placeholder || f.name || (f.section ? `${d.unnamed}（${f.section}）` : d.unnamed);
}

// ---------- main flow ----------
async function publish(tabId: number, report: FillReport) {
  await chrome.storage.session.set({ [`report:${tabId}`]: report });
  chrome.tabs.sendMessage(tabId, { type: 'fillProgress', report } satisfies Msg, { frameId: 0 }).catch(() => {});
}

async function runFill(tabId: number) {
  if (running.has(tabId)) return;
  running.add(tabId);
  // keep the MV3 service worker alive while waiting on the LLM
  const keepAlive = setInterval(() => void chrome.runtime.getPlatformInfo(), 20_000);

  const settings = await loadSettings();
  const d = t(settings.language);
  const t0 = Date.now();
  const report: FillReport = { status: 'running', url: '', startedAt: t0, stage: d.stageScan, filled: [], failed: [], skipped: [] };
  const log: RunLog = { at: t0, host: '', model: settings.llm.model, kbMode: 'full', kbChars: 0, rounds: [], totalMs: 0, filled: 0, status: 'running' };
  const usage: Required<Usage> = { input: 0, output: 0, cached: 0 };
  const addUsage = (u?: Usage) => {
    if (!u) return;
    usage.input += u.input ?? 0;
    usage.output += u.output ?? 0;
    usage.cached += u.cached ?? 0;
  };
  await publish(tabId, report);

  try {
    if (!isConfigured(settings)) throw new Error(d.notConfigured);
    const items = await listItems();
    if (!items.length) throw new Error(d.kbEmpty);

    const frames = await readyFrames(tabId);
    if (!frames.length) throw new Error(d.noFields);

    const meta = new Map<string, FieldInfo>();
    const attempted = new Set<string>();
    const clickCount = new Map<string, number>();
    const skippedIds: string[] = [];
    let kb: Knowledge | null = null;
    // The model occasionally leaves out a field it could answer. Once the normal rounds are done,
    // the still-empty fields get one more, focused look (no add buttons, nothing else re-sent).
    let recheckIds: Set<string> | null = null;
    const startRecheck = () => {
      if (recheckIds || !kb) return false;
      const ids = skippedIds.filter((id) => {
        const f = meta.get(id);
        return f && f.kind !== 'checkbox' && f.inputType !== 'password';
      });
      if (!ids.length) return false;
      recheckIds = new Set(ids);
      for (const id of ids) attempted.delete(id);
      skippedIds.splice(0, skippedIds.length, ...skippedIds.filter((id) => !recheckIds!.has(id)));
      return true;
    };

    for (let round = 1; round <= MAX_ROUNDS + 1; round++) {
      const rc = recheckIds as Set<string> | null; // set from inside startRecheck()
      report.stage = round === 1 ? d.stageScan : d.stageMore;
      await publish(tabId, report);

      const scanStart = Date.now();
      const scans = (await Promise.all(frames.map(async (f) => ({ frameId: f, scan: await scanFrame(tabId, f) }))))
        .filter((s): s is { frameId: number; scan: FrameScan } => !!s.scan);
      const top = scans.find((s) => s.frameId === 0)?.scan ?? scans[0]?.scan;
      if (top && !report.url) {
        report.url = top.url;
        try {
          log.host = new URL(top.url).host;
        } catch {
          /* ignore */
        }
      }

      const fields: FieldInfo[] = [];
      // everything that already has a value on the page (typed by the user earlier, prefilled by
      // the site, or filled by us) — so the LLM doesn't add duplicate blocks or redo work
      const pageFilled: { id?: string; kind?: string; label: string; section?: string; value: string; error?: string; hint?: string; options?: string[] }[] = [];
      const fixable = new Set<string>();
      for (const { frameId, scan } of scans) {
        for (const f of scan.fields) {
          const g = gid(frameId, f.id);
          meta.set(g, f);
          if (!isEmptyField(f)) {
            // Correctable: not typed by the user (unless the page flags it as wrong), not already
            // handled in this run, and a kind whose value we can rewrite.
            const canFix = !attempted.has(g) && (!f.userEdited || !!f.error) && f.kind !== 'checkbox';
            if (canFix) fixable.add(g);
            pageFilled.push({
              id: canFix ? g : undefined,
              kind: canFix ? f.kind : undefined,
              label: f.label || f.placeholder || f.name || '?',
              section: f.section,
              value: (f.currentValue ?? '').slice(0, canFix ? 300 : 80),
              error: canFix ? f.error : undefined,
              hint: canFix ? f.hint : undefined,
              options: canFix && f.options?.length ? f.options : undefined,
            });
          } else if (!attempted.has(g)) fields.push({ ...f, id: g });
        }
      }
      const buttons = rc
        ? []
        : scans.flatMap(({ frameId, scan }) =>
            scan.addButtons.map((b) => ({ ...b, id: gid(frameId, b.id) })).filter((b) => (clickCount.get(b.id) ?? 0) < MAX_CLICKS),
          );
      if (rc) {
        fields.splice(0, fields.length, ...fields.filter((f) => rc.has(f.id)));
        fixable.clear();
        for (const p of pageFilled) p.id = p.kind = p.error = p.hint = p.options = undefined;
      }
      const scanMs = Date.now() - scanStart;

      if (round === 1 && meta.size === 0) throw new Error(d.noFields);
      if (!fields.length && !fixable.size) {
        if (startRecheck()) continue;
        break;
      }

      if (!kb) {
        kb = await knowledgeFor(settings, items, () => {
          report.stage = d.stageDigest;
          void publish(tabId, report);
        });
        log.kbMode = kb.mode;
        log.kbChars = kb.chars;
        log.digestMs = kb.buildMs;
        addUsage(kb.buildUsage);
      }

      report.stage = d.stageLLM;
      await publish(tabId, report);

      // Fill each field the moment the model has written it, one after another.
      const roundIds = new Set([...fields.map((f) => f.id), ...fixable]);
      const applied = new Set<string>();
      let queue: Promise<void> = Promise.resolve();
      let firstFillMs: number | undefined;
      const enqueue = (id: unknown, value: unknown) => {
        if (typeof id !== 'string' || !roundIds.has(id) || applied.has(id)) return;
        let v = String(value ?? '');
        if (!v.trim()) return;
        applied.add(id);
        v = fitLength(meta.get(id), v);
        const bad = implausible(meta.get(id), v);
        if (bad) {
          report.failed.push({ label: fieldName(meta.get(id), d), value: v, reason: bad, id });
          return;
        }
        queue = queue.then(async () => {
          const [frameId, local] = splitGid(id);
          const [o] =
            (await chrome.tabs
              .sendMessage(tabId, { type: 'fill', fills: [{ id: local, value: v }], highlight: settings.highlight } satisfies Msg, { frameId })
              .catch(() => null)) ?? [{ id: local, ok: false, reason: 'frame unavailable' } as FillOutcome];
          const label = fieldName(meta.get(id), d);
          if (o?.ok) report.filled.push({ label, value: o.value ?? v });
          else report.failed.push({ label, value: v, reason: o?.reason ?? '', id });
          if (firstFillMs === undefined) firstFillMs = Date.now() - t0;
          report.stage = d.stageFilling(report.filled.length);
          await publish(tabId, report);
        });
      };
      const parser = new PlanStreamParser((key, obj) => {
        if (key === 'fills') enqueue(obj.id, obj.value);
      });

      const pageReq = buildPageRequest({
        url: top?.url ?? '',
        title: top?.title ?? '',
        lang: top?.lang ?? '',
        round,
        recheck: !!rc,
        fields,
        addButtons: buttons,
        alreadyFilled: pageFilled,
      });
      const res = await callLLM(settings.llm, { system: SYSTEM_PROMPT, stable: kb.text, variable: pageReq }, { onText: (x) => parser.feed(x) });
      addUsage(res.usage);
      // local troubleshooting only: chrome.storage.local.set({ debug: true }) in the service worker console
      if ((await chrome.storage.local.get('debug')).debug) console.debug(`[自动填表] request\n${pageReq}\n[自动填表] reply\n${res.text}`);
      const plan = parsePlan(res.text);
      for (const f of plan.fills) enqueue(f.id, f.value); // anything the stream parser missed
      const llmDone = Date.now();
      await queue;

      for (const id of roundIds) {
        attempted.add(id);
        if (!applied.has(id) && !fixable.has(id)) skippedIds.push(id);
      }
      log.rounds.push({
        fields: fields.length,
        fills: applied.size,
        promptChars: SYSTEM_PROMPT.length + kb.text.length + pageReq.length,
        scanMs,
        firstTextMs: res.firstMs,
        llmMs: res.ms,
        firstFillMs,
        fillTailMs: Date.now() - llmDone,
        usage: res.usage,
      });

      const buttonIds = new Set(buttons.map((b) => b.id));
      // Don't rely on the model remembering to click "add": it reports how many entries the
      // knowledge base has per section, we count the blocks on the page and add the difference.
      const blocksIn = (section: string) => {
        const perLabel = new Map<string, number>();
        for (const f of meta.values()) {
          if ((f.section ?? '').toLowerCase() !== section.toLowerCase() || !f.label) continue;
          perLabel.set(f.label, (perLabel.get(f.label) ?? 0) + 1);
        }
        return Math.max(0, ...perLabel.values());
      };
      for (const b of buttons) {
        if (!b.section || plan.clicks.some((c) => c.id === b.id)) continue;
        const c = plan.counts.find((x) => x.section.trim().toLowerCase() === b.section!.trim().toLowerCase());
        const blocks = blocksIn(b.section);
        if (c && blocks > 0 && c.entries > blocks) plan.clicks.push({ id: b.id, times: c.entries - blocks });
      }
      // Be conservative with "add" buttons: never more than MAX_CLICKS blocks per button, and stop as
      // soon as a round of newly added blocks got nothing filled (more blocks would only stay empty).
      const clicks = plan.clicks
        .filter((c) => buttonIds.has(c.id) && c.times > 0)
        .map((c) => ({ ...c, times: Math.min(c.times, MAX_CLICKS - (clickCount.get(c.id) ?? 0)) }))
        .filter((c) => c.times > 0);
      if (!clicks.length || round >= MAX_ROUNDS || (round > 1 && applied.size === 0)) {
        if (startRecheck()) continue;
        break;
      }

      report.stage = d.stageMore;
      await publish(tabId, report);
      for (const [frameId, list] of groupByFrame(clicks)) {
        await chrome.tabs.sendMessage(tabId, { type: 'click', clicks: list } satisfies Msg, { frameId }).catch(() => 0);
        for (const c of list) {
          const g = gid(frameId, c.id);
          clickCount.set(g, (clickCount.get(g) ?? 0) + c.times);
        }
      }
      await sleep(1200);
    }

    report.skipped = skippedIds.map((id) => {
      const f = meta.get(id);
      return { label: fieldName(f, d), required: f?.required, id, section: f?.section };
    });
    report.status = 'done';
    // outline what's left for the user, right on the page
    const todo = [...report.skipped.map((x) => x.id), ...report.failed.map((x) => x.id)].filter((x): x is string => !!x);
    for (const [frameId, list] of groupByFrame(todo.map((id) => ({ id })))) {
      await chrome.tabs.sendMessage(tabId, { type: 'markTodo', ids: list.map((l) => l.id) } satisfies Msg, { frameId }).catch(() => {});
    }
  } catch (e) {
    report.status = 'error';
    report.error = String((e as Error)?.message ?? e);
    log.error = report.error.slice(0, 200);
  } finally {
    report.finishedAt = Date.now();
    report.stage = undefined;
    if (usage.input || usage.output) report.usage = usage;
    await publish(tabId, report);
    clearInterval(keepAlive);
    running.delete(tabId);
    log.totalMs = report.finishedAt - t0;
    log.filled = report.filled.length;
    log.status = report.status;
    log.usage = usage;
    await saveRunLog(log);
  }
}

// ---------- run log (numbers only — no page content or personal data) ----------
export interface RunLog {
  at: number;
  host: string;
  model: string;
  kbMode: 'full' | 'digest';
  kbChars: number;
  digestMs?: number;
  rounds: {
    fields: number;
    fills: number;
    promptChars: number;
    scanMs: number;
    firstTextMs?: number;
    llmMs: number;
    firstFillMs?: number;
    fillTailMs: number;
    usage: Usage;
  }[];
  totalMs: number;
  filled: number;
  status: FillReport['status'];
  usage?: Usage;
  error?: string;
}

async function saveRunLog(log: RunLog) {
  console.info('[自动填表] run', JSON.stringify(log));
  const { runLog } = await chrome.storage.local.get('runLog');
  const list = (Array.isArray(runLog) ? runLog : []) as RunLog[];
  list.push(log);
  await chrome.storage.local.set({ runLog: list.slice(-20) });
}

// ---------- learning the user's own answers ----------
const LEARN_ID = 'learned-answers';
const SENSITIVE_RE = /password|passwd|密码|captcha|验证码|校验码|verification|one[- ]time|otp|cvv|信用卡|card number/i;

/** Values the user has since typed into the fields that the last fill skipped. */
async function collectLearned(tabId: number): Promise<LearnEntry[]> {
  const report = (await chrome.storage.session.get(`report:${tabId}`))[`report:${tabId}`] as FillReport | undefined;
  const skipped = (report?.skipped ?? []).filter((s) => s.id);
  if (!skipped.length) return [];
  const frames = await readyFrames(tabId);
  const now = new Map<string, FieldInfo>();
  for (const frameId of frames) {
    const scan = await scanFrame(tabId, frameId);
    for (const f of scan?.fields ?? []) now.set(gid(frameId, f.id), f);
  }
  const out: LearnEntry[] = [];
  for (const s of skipped) {
    const f = now.get(s.id!);
    if (!f || isEmptyField(f) || f.kind === 'checkbox') continue;
    if (f.inputType === 'password' || SENSITIVE_RE.test(`${f.label} ${f.name ?? ''} ${f.placeholder ?? ''}`)) continue;
    const value = (f.currentValue ?? '').trim();
    if (value) out.push({ label: s.label, section: s.section, value: value.slice(0, 500) });
  }
  return out;
}

const lineKey = (label: string, section?: string) => `${section ?? ''}|${label}`.toLowerCase();
const LINE_RE = /^(?:\[(.+?)\] )?(.+?)[:：] ?(.*)$/;

/** Merge the entries into one note (same field name → value replaced), which every fill sends. */
async function saveLearned(entries: LearnEntry[]): Promise<number> {
  const clean = entries.filter((e) => e.label?.trim() && e.value?.trim());
  if (!clean.length) return 0;
  const settings = await loadSettings();
  const d = t(settings.language);
  const existing = (await listItems()).find((i) => i.id === LEARN_ID);
  const lines = (existing?.content ?? '').split('\n').filter((l) => l.trim());
  const index = new Map<string, number>();
  lines.forEach((l, i) => {
    const m = l.match(LINE_RE);
    if (m) index.set(lineKey(m[2].trim(), m[1]?.trim()), i);
  });
  for (const e of clean) {
    const line = `${e.section ? `[${e.section}] ` : ''}${e.label.trim()}: ${e.value.replace(/\s*\n\s*/g, ' ').trim()}`;
    const k = lineKey(e.label.trim(), e.section);
    if (index.has(k)) lines[index.get(k)!] = line;
    else {
      index.set(k, lines.length);
      lines.push(line);
    }
  }
  const now = Date.now();
  const item: KbItem = {
    id: LEARN_ID,
    type: 'note',
    title: existing?.title ?? d.learnNoteTitle,
    content: lines.join('\n'),
    tags: existing?.tags ?? [],
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await putItem(item);
  return clean.length;
}
