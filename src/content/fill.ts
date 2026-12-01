import type { FillOutcome } from '../shared/types';
import { GROUP_ATTR, clean, deepQuery, findById, isRendered, sleep, textOf } from './dom';
import { bestMatch, fire, pressKey, realClick, setNativeValue } from './fill-core';
import { WIDGET_ATTR, fillWidget, type WidgetKind } from './widgets';

export { bestMatch, realClick };

const TRUE_RE = /^(true|yes|y|1|on|checked|是|对|同意|有)$/i;

// ---------- highlight ----------
const HL_COLOR = '#16a34a';
function highlight(el: Element | null, on: boolean) {
  if (!on || !el) return;
  const h = el as HTMLElement;
  h.style.setProperty('outline', `2px solid ${HL_COLOR}`, 'important');
  h.style.setProperty('outline-offset', '1px', 'important');
  h.setAttribute('data-af-filled', '1');
}

function highlightTarget(el: Element): Element {
  const input = el as HTMLInputElement;
  if (input.type === 'radio' || input.type === 'checkbox') {
    if (!isRendered(el)) return input.labels?.[0] ?? el.closest('label') ?? el.parentElement ?? el;
  }
  if (el.tagName === 'SELECT' && !isRendered(el)) return el.parentElement ?? el;
  return el;
}

// ---------- option popups (custom dropdowns) ----------
function visibleOptions(owner?: Element): Element[] {
  let scope: Element[] = [];
  const ctl = owner?.getAttribute('aria-controls') || owner?.getAttribute('aria-owns');
  if (ctl) {
    const lb = document.getElementById(ctl);
    if (lb) scope = Array.from(lb.querySelectorAll('[role=option]')).filter(isRendered);
  }
  // the aria-controls list can be a hidden a11y mirror (e.g. Ant Design); fall back to all visible options
  if (!scope.length) scope = deepQuery(document, '[role=option]').filter(isRendered);
  // libraries without ARIA roles (e.g. older react-select: "react-select-2-option-0", "xxx__option")
  if (!scope.length) scope = deepQuery(document, '[id*="-option-"], [class*="__option"]:not([class*="__option-"])').filter(isRendered);
  return scope.filter((o) => o.getAttribute('aria-disabled') !== 'true');
}

async function pickOption(owner: Element, value: string, timeout = 2000): Promise<'picked' | 'nomatch' | 'none'> {
  const start = Date.now();
  let sawOptions = false;
  while (Date.now() - start < timeout) {
    const opts = visibleOptions(owner);
    if (opts.length) {
      sawOptions = true;
      const idx = bestMatch(opts.map((o) => textOf(o, 200)), value);
      if (idx >= 0) {
        opts[idx].scrollIntoView?.({ block: 'nearest' });
        realClick(opts[idx]);
        return 'picked';
      }
    }
    await sleep(150);
  }
  return sawOptions ? 'nomatch' : 'none';
}

// ---------- per-kind fillers ----------
async function fillText(el: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<FillOutcome> {
  el.focus();
  let v = value;
  if (el instanceof HTMLInputElement) {
    if (el.type === 'date') v = normDate(value, 'date');
    else if (el.type === 'month') v = normDate(value, 'month');
    if (el.maxLength > 0 && v.length > el.maxLength) v = v.slice(0, el.maxLength);
  }
  setNativeValue(el, v);
  fire(el, 'input', 'change');
  el.blur();
  fire(el, 'focusout');
  return { id: '', ok: el.value === v || el.value !== '', value: v };
}

function normDate(value: string, kind: 'date' | 'month'): string {
  const m = value.match(/(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2}))?/);
  if (!m) return value;
  const y = m[1];
  const mo = m[2].padStart(2, '0');
  const d = (m[3] ?? '01').padStart(2, '0');
  return kind === 'month' ? `${y}-${mo}` : `${y}-${mo}-${d}`;
}

function fillSelect(el: HTMLSelectElement, value: string): FillOutcome {
  const opts = Array.from(el.options);
  const texts = opts.map((o) => clean(o.text || o.value));
  if (el.multiple) {
    const wants = value.split(/\s*[|,;]\s*/).filter(Boolean);
    let any = false;
    for (const w of wants) {
      const i = bestMatch(texts, w);
      if (i >= 0) {
        opts[i].selected = true;
        any = true;
      }
    }
    fire(el, 'input', 'change');
    return any ? { id: '', ok: true, value } : { id: '', ok: false, reason: 'no matching option' };
  }
  let i = bestMatch(texts, value);
  if (i < 0) i = bestMatch(opts.map((o) => o.value), value);
  if (i < 0) return { id: '', ok: false, reason: 'no matching option' };
  el.focus();
  setNativeValue(el, opts[i].value);
  el.selectedIndex = i;
  fire(el, 'input', 'change');
  el.blur();
  return { id: '', ok: true, value: texts[i] };
}

function groupMembers(gid: string): Element[] {
  return deepQuery(document, `[${GROUP_ATTR}="${CSS.escape(gid)}"]`);
}

function optionLabel(el: Element): string {
  const input = el as HTMLInputElement;
  if (input.labels && input.labels.length) return textOf(input.labels[0], 150);
  const aria = el.getAttribute('aria-label');
  if (aria) return clean(aria);
  const wrap = el.closest('label');
  if (wrap) return textOf(wrap, 150);
  if (el.getAttribute('role') === 'radio') return textOf(el, 150);
  return clean(el.nextSibling?.textContent) || clean(input.value);
}

function isChecked(el: Element): boolean {
  if (el instanceof HTMLInputElement) return el.checked;
  return el.getAttribute('aria-checked') === 'true';
}

function fillRadio(gid: string, value: string): FillOutcome {
  const members = groupMembers(gid);
  const i = bestMatch(members.map(optionLabel), value);
  if (i < 0) return { id: gid, ok: false, reason: 'no matching option' };
  if (!isChecked(members[i])) realClickOrLabel(members[i]);
  return { id: gid, ok: true, value: optionLabel(members[i]) };
}

async function fillCheckboxGroup(gid: string, value: string): Promise<FillOutcome> {
  const members = groupMembers(gid);
  const labels = members.map(optionLabel);
  const wants = value.split(/\s*[|;；,，、]\s*/).filter(Boolean);
  const targets = new Set<number>();
  for (const w of wants) {
    const i = bestMatch(labels, w);
    if (i >= 0) targets.add(i);
  }
  if (!targets.size) return { id: gid, ok: false, reason: 'no matching option' };
  for (let i = 0; i < members.length; i++) {
    if (targets.has(i) !== isChecked(members[i])) {
      realClickOrLabel(members[i]);
      // let Vue/React commit the model before the next click, or it gets overwritten
      await sleep(120);
    }
  }
  return { id: gid, ok: true, value: [...targets].map((i) => labels[i]).join(' | ') };
}

function realClickOrLabel(el: Element) {
  if (el instanceof HTMLInputElement && !isRendered(el)) {
    const lbl = el.labels?.[0] ?? el.closest('label');
    if (lbl) {
      (lbl as HTMLElement).click();
      return;
    }
  }
  (el as HTMLElement).click();
}

function fillCheckbox(el: HTMLInputElement, value: string): FillOutcome {
  const want = TRUE_RE.test(value.trim());
  if (el.checked !== want) realClickOrLabel(el);
  return { id: '', ok: el.checked === want, value: want ? 'true' : 'false' };
}

async function fillCombobox(el: HTMLInputElement, value: string): Promise<FillOutcome> {
  el.focus();
  realClick(el);
  setNativeValue(el, '');
  fire(el, 'input');
  setNativeValue(el, value);
  fire(el, 'input');
  pressKey(el, value.slice(-1) || 'a');
  const res = await pickOption(el, value, 2500);
  if (res === 'picked') {
    await sleep(100);
    return { id: '', ok: true, value };
  }
  if (res === 'nomatch') {
    // a list appeared but nothing matched: don't leave junk text behind
    setNativeValue(el, '');
    fire(el, 'input', 'change');
    pressKey(el, 'Escape');
    el.blur();
    return { id: '', ok: false, reason: 'no matching option' };
  }
  // no popup at all — treat as free text input, but only count it if the widget keeps the text
  fire(el, 'change');
  el.blur();
  await sleep(200);
  if (!el.value.trim()) return { id: '', ok: false, reason: 'no suggestion to pick; text was not kept' };
  return { id: '', ok: true, value };
}

async function fillListboxButton(el: Element, value: string): Promise<FillOutcome> {
  realClick(el);
  const res = await pickOption(el, value, 2500);
  if (res === 'picked') {
    await sleep(150);
    return { id: '', ok: true, value };
  }
  pressKey(document.activeElement ?? el, 'Escape');
  return { id: '', ok: false, reason: res === 'nomatch' ? 'no matching option' : 'dropdown did not open' };
}

function fillEditable(el: HTMLElement, value: string): FillOutcome {
  el.focus();
  const sel = window.getSelection();
  if (sel) {
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  }
  // execCommand keeps editors (Quill/Draft/ProseMirror) in sync better than textContent
  const ok = document.execCommand('insertText', false, value);
  if (!ok) {
    el.textContent = value;
    fire(el, 'input');
  }
  el.blur();
  return { id: '', ok: true, value };
}

// ---------- entry points ----------
export async function applyFills(fills: { id: string; value: string }[], doHighlight: boolean): Promise<FillOutcome[]> {
  const out: FillOutcome[] = [];
  for (const f of fills) {
    try {
      const r = await fillOne(f.id, String(f.value ?? ''), doHighlight);
      out.push({ ...r, id: f.id });
    } catch (e) {
      out.push({ id: f.id, ok: false, reason: String((e as Error)?.message ?? e) });
    }
    await sleep(60);
  }
  return out;
}

async function fillOne(id: string, value: string, doHighlight: boolean): Promise<FillOutcome> {
  if (!value.trim()) return { id, ok: false, reason: 'empty value' };

  // groups (radio / checkbox group)
  const members = groupMembers(id);
  if (members.length) {
    const isCheckbox = members[0] instanceof HTMLInputElement && (members[0] as HTMLInputElement).type === 'checkbox';
    const r = isCheckbox ? await fillCheckboxGroup(id, value) : fillRadio(id, value);
    await sleep(120); // let the framework update checked state before highlighting
    if (r.ok) members.filter(isChecked).forEach((m) => highlight(highlightTarget(m), doHighlight));
    return r;
  }

  const el = findById(id);
  if (!el) return { id, ok: false, reason: 'element not found' };
  el.scrollIntoView?.({ block: 'center' });

  let r: FillOutcome;
  const widget = el.getAttribute(WIDGET_ATTR) as WidgetKind | null;
  if (widget) r = await fillWidget(el, widget, value);
  else if (el instanceof HTMLSelectElement) r = fillSelect(el, value);
  else if (el instanceof HTMLTextAreaElement) r = await fillText(el, value);
  else if (el instanceof HTMLInputElement) {
    if (el.type === 'checkbox') r = fillCheckbox(el, value);
    else if (isComboInput(el)) r = await fillCombobox(el, value);
    else r = await fillText(el, value);
  } else if ((el as HTMLElement).isContentEditable) r = fillEditable(el as HTMLElement, value);
  else r = await fillListboxButton(el, value);

  if (r.ok) highlight(highlightTarget(el), doHighlight);
  return r;
}

function isComboInput(el: HTMLInputElement): boolean {
  const role = el.getAttribute('role');
  const ac = el.getAttribute('aria-autocomplete');
  return role === 'combobox' || ac === 'list' || ac === 'both' || el.getAttribute('aria-haspopup') === 'listbox';
}

export async function applyClicks(clicks: { id: string; times: number }[]): Promise<number> {
  let n = 0;
  for (const c of clicks) {
    const el = findById(c.id);
    if (!el) continue;
    const times = Math.max(0, Math.min(5, Math.floor(c.times || 0)));
    for (let i = 0; i < times; i++) {
      el.scrollIntoView?.({ block: 'center' });
      (el as HTMLElement).click();
      n++;
      await sleep(500);
    }
  }
  return n;
}

/** Orange outline on fields the user still has to fill; disappears once they touch it. */
export function markTodo(ids: string[]) {
  for (const id of ids) {
    const members = groupMembers(id);
    const targets = members.length ? members.map(highlightTarget) : [findById(id)];
    for (const t of targets) {
      if (!t) continue;
      const h = t as HTMLElement;
      if (h.hasAttribute('data-af-filled')) continue;
      h.style.setProperty('outline', '2px dashed #e08a00', 'important');
      h.style.setProperty('outline-offset', '1px', 'important');
      h.setAttribute('data-af-todo', '1');
      const clear = () => {
        for (const x of targets) {
          (x as HTMLElement | null)?.style.removeProperty('outline');
          (x as HTMLElement | null)?.removeAttribute('data-af-todo');
        }
      };
      h.addEventListener('change', clear, { once: true });
      h.addEventListener('input', clear, { once: true });
    }
  }
}
