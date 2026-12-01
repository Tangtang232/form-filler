// Adapters for component-library widgets used by most Chinese job sites
// (Ant Design, Arco Design, Element / Element Plus, iView / View UI).
// They hide the real <input> behind custom popups, so they need their own
// open → pick → confirm logic.
import type { FieldKind, FillOutcome } from '../shared/types';
import { clean, deepQuery, isRendered, sleep, textOf } from './dom';
import { bestMatch, fire, pressKey, realClick, setNativeValue } from './fill-core';

export const WIDGET_ATTR = 'data-af-widget';
export type WidgetKind = Extract<FieldKind, 'dropdown' | 'cascader' | 'date' | 'dateRange'>;

const RULES: [string, WidgetKind][] = [
  ['.ant-picker-range, .arco-picker-range, .el-range-editor, .ivu-date-picker-range', 'dateRange'],
  ['.ant-picker, .arco-picker, .el-date-editor, .ivu-date-picker', 'date'],
  ['.ant-cascader, .arco-cascader, .el-cascader, .ivu-cascader', 'cascader'],
  ['.ant-select, .arco-select, .el-select, .ivu-select', 'dropdown'],
];

export function widgetOf(el: Element): { root: Element; kind: WidgetKind } | null {
  for (const [sel, kind] of RULES) {
    const root = el.closest(sel);
    if (root) return { root, kind };
  }
  return null;
}

const TRIGGER_SEL =
  '.ant-select-selector, .arco-select-view, .arco-cascader-view, .el-select__wrapper, .el-input__wrapper, .ivu-select-selection, .ivu-cascader-rel';

const OPTION_SEL =
  '[role=option], .ant-select-item-option, .arco-select-option, .el-select-dropdown__item, .ivu-select-item';

const CASCADER_ITEM_SEL =
  '.ant-cascader-menu-item, .arco-cascader-list-item, .el-cascader-node, .ivu-cascader-menu-item';

const SELECTED_SEL =
  '.ant-select-selection-item, .arco-select-view-value, .arco-cascader-view-value, .el-select__selected-item:not(.is-transparent), .ivu-select-selected-value';

const PLACEHOLDER_TEXT = /^(请选择.*|选择.*|please select.*|select.*|-+)$/i;

/** Text the widget currently shows as its value ('' when only a placeholder is shown). */
export function widgetValue(root: Element, kind: WidgetKind): string {
  const inputs = Array.from(root.querySelectorAll('input')) as HTMLInputElement[];
  if (kind === 'dateRange') return inputs.map((i) => i.value).filter(Boolean).join(' ~ ');
  if (kind === 'date') return inputs[0]?.value ?? '';
  const placeholders = new Set(inputs.map((i) => i.placeholder.trim()).filter(Boolean));
  const accept = (t: string) => (t && !placeholders.has(t) && !PLACEHOLDER_TEXT.test(t) ? t : '');

  const shown = root.querySelector(SELECTED_SEL);
  if (shown && isRendered(shown)) {
    const t = accept(clean(textOf(shown, 120)));
    if (t) return t;
  }
  const iv = accept(inputs.find((i) => i.value)?.value.trim() ?? '');
  if (iv) return iv;
  // generic: visible text in the widget, minus placeholder / mirror / icon parts
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement;
    if (!p || !p.getClientRects().length) continue;
    if (insideDecoration(p, root)) continue;
    if (getComputedStyle(p).visibility === 'hidden') continue;
    text += n.textContent + ' ';
  }
  return accept(clean(text, 120));
}

const DECORATION_SEL = '[class*="placeholder"]:not(.el-select__selected-item), [class*="mirror"], [class*="suffix"], [class*="arrow"], [aria-hidden="true"]';

/** Is el (or an ancestor strictly inside root) a placeholder / icon part? Root's own classes don't count. */
function insideDecoration(el: Element, root: Element): boolean {
  for (let a: Element | null = el; a && a !== root; a = a.parentElement) {
    if (a.matches(DECORATION_SEL)) return true;
  }
  return false;
}

/** month / year / date, guessed from placeholder. */
export function pickerGranularity(root: Element): string | undefined {
  const ph = Array.from(root.querySelectorAll('input')).map((i) => i.placeholder).join(' ');
  if (/月份|month/i.test(ph)) return 'month';
  if (/年份|year/i.test(ph)) return 'year';
  return undefined;
}

function openWidget(root: Element) {
  const trigger = root.querySelector(TRIGGER_SEL) ?? root.querySelector('input') ?? root;
  realClick(trigger);
}

function visible(sel: string): Element[] {
  return deepQuery(document, sel).filter((o) => isRendered(o) && !/disabled/.test(o.className.toString()) && o.getAttribute('aria-disabled') !== 'true');
}

async function waitFor<T>(fn: () => T | null | undefined, timeout: number): Promise<T | null> {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const r = fn();
    if (r) return r;
    await sleep(120);
  }
  return null;
}

function closeWidget(root: Element) {
  pressKey(document.activeElement ?? root, 'Escape');
  (document.activeElement as HTMLElement | null)?.blur?.();
}

// ---------- dropdown ----------
async function fillDropdown(root: Element, value: string): Promise<FillOutcome> {
  openWidget(root);
  const input = root.querySelector('input') as HTMLInputElement | null;
  // searchable selects filter as you type; readonly ones just open
  if (input && !input.readOnly) {
    input.focus();
    setNativeValue(input, value);
    fire(input, 'input');
  }
  const picked = await waitFor(() => {
    const opts = visible(OPTION_SEL);
    if (!opts.length) return null;
    const i = bestMatch(opts.map((o) => textOf(o, 150)), value);
    return i >= 0 ? opts[i] : null;
  }, 2500);
  if (!picked) {
    if (input && !input.readOnly) {
      setNativeValue(input, '');
      fire(input, 'input');
    }
    closeWidget(root);
    return { id: '', ok: false, reason: 'no matching option' };
  }
  const text = textOf(picked, 150);
  picked.scrollIntoView?.({ block: 'nearest' });
  realClick(picked);
  await sleep(200);
  return { id: '', ok: true, value: text };
}

// ---------- cascader (province / city / district …) ----------
function cascaderColumns(): Element[][] {
  const items = visible(CASCADER_ITEM_SEL);
  const cols = new Map<Element, Element[]>();
  for (const it of items) {
    const col = it.parentElement!;
    if (!cols.has(col)) cols.set(col, []);
    cols.get(col)!.push(it);
  }
  return [...cols.entries()]
    .sort((a, b) => a[0].getBoundingClientRect().left - b[0].getBoundingClientRect().left)
    .map(([, v]) => v);
}

async function fillCascader(root: Element, value: string): Promise<FillOutcome> {
  const parts = value.split(/\s*[\/>＞,，、|｜]\s*|\s+-\s+/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return { id: '', ok: false, reason: 'empty value' };
  openWidget(root);
  const chosen: string[] = [];
  for (let level = 0; level < parts.length; level++) {
    const col = await waitFor(() => cascaderColumns()[level], 2000);
    if (!col) break; // fewer levels than given (e.g. "北京市 / 北京市 / 海淀区" vs 2-level data)
    let i = bestMatch(col.map((c) => textOf(c, 80)), parts[level]);
    // tolerate a skipped level, e.g. "深圳市 / 南山区" when the first column is provinces
    if (i < 0 && level === 0) {
      const all = col.map((c) => textOf(c, 80));
      const loose = all.findIndex((t) => parts.some((p) => p.includes(t.replace(/[省市区]$/, '')) || t.includes(p)));
      i = loose;
    }
    if (i < 0) {
      closeWidget(root);
      return { id: '', ok: false, reason: `no option for "${parts[level]}"` };
    }
    chosen.push(textOf(col[i], 80));
    // some libraries (Arco) bind the handler on the inner label, not the <li>; the event bubbles up anyway
    realClick(col[i].querySelector('[class*="label"], [class*="content"]') ?? col[i]);
    await sleep(300);
  }
  await sleep(200);
  if (!widgetValue(root, 'cascader')) {
    // some cascaders need an explicit close to commit
    closeWidget(root);
    await sleep(150);
  }
  const ok = !!widgetValue(root, 'cascader');
  if (!ok) closeWidget(root);
  return ok ? { id: '', ok: true, value: chosen.join(' / ') } : { id: '', ok: false, reason: 'cascader did not accept value' };
}

// ---------- date / date range ----------
function dateCandidates(value: string, gran?: string): string[] {
  const m = value.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})(?:\s*[-/.月]\s*(\d{1,2}))?/);
  if (!m) {
    const y = value.match(/\d{4}/);
    return y && gran === 'year' ? [y[0]] : [value.trim()];
  }
  const [, y, mo0, d0] = m;
  const mo = mo0.padStart(2, '0');
  const d = (d0 ?? '01').padStart(2, '0');
  if (gran === 'year') return [y];
  if (gran === 'month') return [`${y}-${mo}`, `${y}-${mo}-${d}`];
  return d0 ? [`${y}-${mo}-${d}`, `${y}/${mo}/${d}`, `${y}-${mo}`] : [`${y}-${mo}`, `${y}-${mo}-01`, `${y}/${mo}`];
}

async function typeDate(input: HTMLInputElement, text: string) {
  input.focus();
  realClick(input);
  await sleep(120);
  setNativeValue(input, text);
  fire(input, 'input');
  await sleep(120);
  pressKey(input, 'Enter');
  fire(input, 'change');
  await sleep(150);
}

async function fillDate(root: Element, value: string): Promise<FillOutcome> {
  const input = root.querySelector('input') as HTMLInputElement | null;
  if (!input) return { id: '', ok: false, reason: 'no input' };
  if (input.readOnly) return { id: '', ok: false, reason: 'read-only date picker' };
  for (const c of dateCandidates(value, pickerGranularity(root))) {
    await typeDate(input, c);
    closeWidget(root);
    await sleep(150);
    if (input.value.trim()) return { id: '', ok: true, value: input.value };
  }
  return { id: '', ok: false, reason: 'date not accepted' };
}

const RANGE_SPLIT = /\s*(?:至|到|~|～|—|–|\bto\b|\s-\s)\s*/i;

async function fillDateRange(root: Element, value: string): Promise<FillOutcome> {
  const inputs = Array.from(root.querySelectorAll('input')) as HTMLInputElement[];
  const parts = value.split(RANGE_SPLIT).filter(Boolean);
  if (inputs.length < 2 || parts.length < 2) return { id: '', ok: false, reason: 'need "start ~ end"' };
  if (inputs[0].readOnly) return { id: '', ok: false, reason: 'read-only date picker' };
  const gran = pickerGranularity(root);
  const startC = dateCandidates(parts[0], gran);
  const endC = dateCandidates(parts[1], gran);
  for (let k = 0; k < Math.max(startC.length, endC.length); k++) {
    const s = startC[Math.min(k, startC.length - 1)];
    const e = endC[Math.min(k, endC.length - 1)];
    await typeDate(inputs[0], s);
    await typeDate(inputs[1], e);
    closeWidget(root);
    await sleep(200);
    if (inputs[0].value.trim() && inputs[1].value.trim()) return { id: '', ok: true, value: `${inputs[0].value} ~ ${inputs[1].value}` };
  }
  return { id: '', ok: false, reason: 'date range not accepted' };
}

export async function fillWidget(root: Element, kind: WidgetKind, value: string): Promise<FillOutcome> {
  root.scrollIntoView?.({ block: 'center' });
  switch (kind) {
    case 'dropdown':
      return fillDropdown(root, value);
    case 'cascader':
      return fillCascader(root, value);
    case 'date':
      return fillDate(root, value);
    case 'dateRange':
      return fillDateRange(root, value);
  }
}
