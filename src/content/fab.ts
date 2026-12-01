// "Fill form" button + result panel on the page, isolated in a shadow root.
import type { FillReport, Lang, LearnEntry } from '../shared/types';
import { t } from '../shared/i18n';

let host: HTMLElement | null = null;
let shadow: ShadowRoot | null = null;
let lang: Lang = 'zh';
let busy = false;
let hiddenByUser = false;
let onClick: () => void = () => {};
let timer: ReturnType<typeof setInterval> | undefined;


const CSS = `
:host { all: initial; }
.wrap { position: fixed; right: 20px; bottom: 24px; z-index: 2147483646;
  font: 14px/1.6 system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif; color: #1f2328; }
.btn { display: block; padding: 10px 18px; border: none; border-radius: 10px; background: #1a7f52; color: #fff;
  font: inherit; font-weight: 600; cursor: pointer; box-shadow: 0 4px 14px rgba(0,0,0,.16); }
.btn:hover { background: #146b44; }
.btn[disabled] { background: #59636e; cursor: progress; }
.x { position: absolute; top: -8px; right: -8px; width: 20px; height: 20px; border-radius: 50%; border: none;
  background: #59636e; color: #fff; font-size: 12px; line-height: 20px; text-align: center; cursor: pointer; display: none; padding: 0; }
.wrap:hover .x { display: block; }
.panel { position: absolute; right: 0; bottom: 54px; width: 320px; max-height: 60vh; overflow: auto; background: #fff;
  border: 1px solid #e3e6ea; border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,.16); padding: 14px 16px; }
.panel p { margin: 0 0 6px; }
.panel ul { margin: 0 0 8px; padding-left: 20px; }
.panel li { word-break: break-word; }
.head { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; }
.ok { color: #1a7f52; font-weight: 600; }
.err { color: #c4372b; }
.dim { color: #59636e; }
.sec { margin-top: 8px; padding: 6px 12px; border: 1px solid #1a7f52; border-radius: 8px; background: #fff; color: #1a7f52;
  font: inherit; font-weight: 600; cursor: pointer; }
.sec.primary { background: #1a7f52; color: #fff; }
.learn label { display: flex; gap: 6px; align-items: flex-start; margin: 4px 0; word-break: break-word; }
.learn input { margin-top: 4px; }
.close { border: none; background: none; color: #59636e; cursor: pointer; font: inherit; padding: 0; }
@media (prefers-color-scheme: dark) {
  .panel { background: #1b1e24; border-color: #2e333b; color: #e6e8eb; }
  .ok { color: #3fb27f; }
  .dim { color: #9aa4af; }
}
`;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function ensureHost() {
  if (host) return;
  // a button left behind by an older copy of this script (extension reloaded) — replace it
  document.getElementById('ai-autofill-fab-host')?.remove();
  host = document.createElement('div');
  host.id = 'ai-autofill-fab-host';
  shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<style>${CSS}</style><div class="wrap"><div class="panel" hidden></div><button class="btn"></button><button class="x" aria-label="hide">×</button></div>`;
  shadow.querySelector('.btn')!.addEventListener('click', () => {
    if (busy) return;
    // react at once; the real progress replaces this a moment later
    showProgress({ status: 'running', url: '', startedAt: Date.now(), stage: t(lang).stageScan, filled: [], failed: [], skipped: [] });
    onClick();
  });
  shadow.querySelector('.x')!.addEventListener('click', () => {
    host?.remove();
    host = null;
    hiddenByUser = true;
  });
  document.documentElement.appendChild(host);
  renderButton();
}

function renderButton() {
  if (!shadow) return;
  const d = t(lang);
  const btn = shadow.querySelector<HTMLButtonElement>('.btn')!;
  btn.disabled = busy;
  btn.textContent = busy ? d.filling : d.fabFill;
}

export function initFab(l: Lang, handler: () => void) {
  lang = l;
  onClick = handler;
  renderButton();
}

export function setFabVisible(visible: boolean) {
  if (visible && !hiddenByUser) ensureHost();
  else if (!visible && host && !busy) {
    host.remove();
    host = null;
  }
}

export function showStale() {
  ensureHost();
  busy = false;
  renderButton();
  clearInterval(timer);
  const panel = shadow!.querySelector<HTMLElement>('.panel')!;
  panel.hidden = false;
  panel.innerHTML = `<p class="err" style="margin:0">${esc(t(lang).stale)}</p>`;
}

export function showProgress(report: FillReport) {
  ensureHost();
  busy = report.status === 'running';
  renderButton();
  const panel = shadow!.querySelector<HTMLElement>('.panel')!;
  const d = t(lang);
  panel.hidden = false;
  clearInterval(timer);
  if (report.status === 'running') {
    // a visible clock so a slow model never looks like nothing is happening
    const tick = () => {
      const sec = Math.max(0, Math.round((Date.now() - report.startedAt) / 1000));
      panel.innerHTML = `<p style="margin:0">${esc(report.stage ?? d.filling)} <span class="dim">· ${esc(d.seconds(sec))}</span></p>`;
    };
    tick();
    timer = setInterval(tick, 1000);
    return;
  }
  const closeBtn = `<button class="close">${esc(d.close)}</button>`;
  if (report.status === 'error') {
    panel.innerHTML = `<div class="head"><p class="err"><b>${esc(d.error)}</b></p>${closeBtn}</div><p style="white-space:pre-line">${esc(report.error ?? '')}</p>`;
  } else {
    const { filled, skipped, failed } = report;
    const todo = skipped.length + failed.length;
    panel.innerHTML =
      `<div class="head"><p class="ok">${esc(filled.length ? d.filledN(filled.length) : d.nothingToFill)}</p>${closeBtn}</div>` +
      (todo ? `<p style="margin:0">${esc(d.todoN(todo))}</p>` : '') +
      (skipped.some((x) => x.id) ? `<div class="learn"><button class="sec" data-act="learn">${esc(d.learnBtn)}</button></div>` : '');
  }
  panel.querySelector('.close')?.addEventListener('click', () => (panel.hidden = true));
  panel.querySelector('[data-act="learn"]')?.addEventListener('click', () => void learn(panel.querySelector('.learn')!));
}

/** Read back what the user typed into the skipped fields and offer to save it. */
async function learn(box: HTMLElement) {
  const d = t(lang);
  box.innerHTML = `<p class="dim">${esc(d.learnLoading)}</p>`;
  const r = await chrome.runtime.sendMessage({ type: 'learnCollect' }).catch(() => null);
  const entries: LearnEntry[] = r?.entries ?? [];
  if (!entries.length) {
    box.innerHTML = `<p>${esc(r?.error ?? d.learnNone)}</p><button class="sec" data-act="learn">${esc(d.learnBtn)}</button>`;
    box.querySelector('[data-act="learn"]')!.addEventListener('click', () => void learn(box));
    return;
  }
  box.innerHTML =
    `<p style="margin:8px 0 0">${esc(d.learnTitle)}</p>` +
    entries.map((e, i) => `<label><input type="checkbox" checked data-i="${i}"><span>${esc(e.label)}：${esc(e.value)}</span></label>`).join('') +
    `<button class="sec primary" data-act="save">${esc(d.learnSave)}</button> <button class="sec" data-act="cancel">${esc(d.cancel)}</button>`;
  box.querySelector('[data-act="cancel"]')!.addEventListener('click', () => {
    box.innerHTML = `<button class="sec" data-act="learn">${esc(d.learnBtn)}</button>`;
    box.querySelector('[data-act="learn"]')!.addEventListener('click', () => void learn(box));
  });
  box.querySelector('[data-act="save"]')!.addEventListener('click', async () => {
    const picked = [...box.querySelectorAll<HTMLInputElement>('input[data-i]')].filter((c) => c.checked).map((c) => entries[Number(c.dataset.i)]);
    if (!picked.length) return;
    const res = await chrome.runtime.sendMessage({ type: 'learnSave', entries: picked }).catch(() => null);
    box.innerHTML = `<p class="ok" style="margin-top:8px">${esc(res?.ok ? d.learnDone(res.count) : (res?.error ?? d.error))}</p>`;
  });
}
