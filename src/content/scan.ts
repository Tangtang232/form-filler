import type { AddButtonInfo, FieldInfo, FrameScan } from '../shared/types';
import { FORM_ITEM_SEL, GROUP_ATTR, clean, ensureId, fieldNotes, findById, formItemLabel, isRendered, labelOf, textOf } from './dom';
import { WIDGET_ATTR, pickerGranularity, widgetOf, widgetValue } from './widgets';

const SKIP_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'file', 'password', 'search', 'range', 'color']);
const HEADING_SEL = 'h1,h2,h3,h4,h5,h6,[role=heading]';
const ADD_RE = /^\s*(\+|＋)|\badd\b|添加|新增|增加/i;
const MAX_FIELDS = 300;
const MAX_OPTIONS = 400;

function isSkippableControl(el: Element): boolean {
  if ((el as HTMLInputElement).disabled) return true;
  if ((el as HTMLInputElement).readOnly && !isComboLike(el)) return true;
  if (el.closest('[role=search],header nav')) return true;
  if (el.closest('#ai-autofill-fab-host')) return true;
  const hint = `${el.getAttribute('name') ?? ''} ${el.id} ${el.className}`.toLowerCase();
  if (/captcha|recaptcha|honeypot/.test(hint)) return true;
  return false;
}

function isComboLike(el: Element): boolean {
  const role = el.getAttribute('role');
  return role === 'combobox' || el.getAttribute('aria-haspopup') === 'listbox' ||
    el.getAttribute('aria-autocomplete') === 'list' || el.getAttribute('aria-autocomplete') === 'both' ||
    (el.tagName === 'INPUT' && el.hasAttribute('list'));
}

function radioLabel(el: Element): string {
  const labels = (el as HTMLInputElement).labels;
  if (labels && labels.length) return textOf(labels[0], 150);
  const aria = el.getAttribute('aria-label');
  if (aria) return clean(aria);
  const wrap = el.closest('label');
  if (wrap) return textOf(wrap, 150);
  const next = el.nextSibling;
  const t = next ? clean(next.textContent) : '';
  return t || clean((el as HTMLInputElement).value);
}

function controlVisible(el: Element): boolean {
  if (isRendered(el)) return true;
  // styled radios / checkboxes often hide the real input
  const labels = (el as HTMLInputElement).labels;
  if (labels) for (const l of Array.from(labels)) if (isRendered(l)) return true;
  const wrap = el.closest('label');
  return !!wrap && isRendered(wrap);
}

function isRequiredItem(el: Element): boolean {
  if (el.closest('.is-required')) return true;
  const item = el.closest(FORM_ITEM_SEL);
  return !!item?.querySelector('.ant-form-item-required, .arco-form-item-symbol, .ivu-form-item-required, [class*="required"]');
}

/** Other radios/checkboxes that belong to the same question. */
function groupPeers(input: HTMLInputElement, type: string): Element[] {
  if (input.name) {
    const scope = (input.form ?? input.getRootNode()) as ParentNode;
    return Array.from(scope.querySelectorAll(`input[type=${type}][name="${CSS.escape(input.name)}"]`));
  }
  // UI libraries often omit name: use the nearest container holding several of them
  let cur = input.parentElement;
  for (let i = 0; i < 6 && cur; i++) {
    if (cur.tagName === 'FORM' || cur.tagName === 'BODY') break; // too wide: would merge unrelated questions
    const list = Array.from(cur.querySelectorAll(`input[type=${type}]`)).filter((x) => !(x as HTMLInputElement).name);
    if (list.length > 1) return list;
    if (cur.matches(FORM_ITEM_SEL) || cur.tagName === 'FIELDSET') break;
    cur = cur.parentElement;
  }
  return [input];
}

/** Question text for a radio/checkbox group (not the label of a single option). */
function groupQuestion(first: Element): string {
  const item = formItemLabel(first);
  if (item) return item;
  const fs = first.closest('fieldset');
  if (fs) {
    const lg = fs.querySelector('legend');
    if (lg) return textOf(lg, 200);
  }
  const rg = first.closest('[role=radiogroup],[role=group]');
  if (rg) {
    const l = labelOf(rg);
    if (l) return l;
  }
  // walk up until we find a container that includes text besides the options
  let cur: Element | null = first.parentElement;
  for (let i = 0; i < 5 && cur; i++) {
    const prev = cur.previousElementSibling;
    if (prev && !prev.querySelector('input,select,textarea')) {
      const t = textOf(prev, 200);
      if (t) return t;
    }
    cur = cur.parentElement;
  }
  return '';
}

export function scanPage(): FrameScan {
  const fields: FieldInfo[] = [];
  const addButtons: AddButtonInfo[] = [];
  const seenGroups = new Set<string>();
  const seenWidgets = new Set<Element>();
  let section = '';

  const handle = (el: Element) => {
    if (fields.length >= MAX_FIELDS) return;
    const tag = el.tagName;

    if (el.matches(HEADING_SEL)) {
      const t = textOf(el, 120);
      if (t) section = t;
      return;
    }

    // Add-more buttons for repeatable sections
    if (tag === 'BUTTON' || el.getAttribute('role') === 'button' || (tag === 'A' && !el.closest('nav'))) {
      if (el.getAttribute('aria-haspopup') === 'listbox' && !widgetOf(el)) {
        // dropdown button (e.g. Workday "Select One")
        if (!isSkippableControl(el) && isRendered(el)) {
          fields.push({
            id: ensureId(el, 'f'),
            kind: 'listboxButton',
            label: labelOf(el) || section,
            section,
            currentValue: clean(textOf(el, 100)),
            required: el.getAttribute('aria-required') === 'true',
          });
        }
        return;
      }
      const txt = clean(textOf(el, 80) || el.getAttribute('aria-label') || '');
      if (txt && txt.length <= 60 && ADD_RE.test(txt) && isRendered(el)) {
        addButtons.push({ id: ensureId(el, 'b'), text: txt, section });
      }
      return;
    }

    if (tag === 'INPUT') {
      const input = el as HTMLInputElement;
      const type = (input.getAttribute('type') || 'text').toLowerCase();
      if (type === 'radio' || type === 'checkbox') {
        if (input.disabled || isSkippableControl(el) || !controlVisible(el)) return;
        const groupName = input.name;
        const peers = groupPeers(input, type);
        if (type === 'checkbox' && peers.length <= 1) {
          fields.push({
            id: ensureId(input, 'f'),
            kind: 'checkbox',
            label: labelOf(input) || radioLabel(input),
            section,
            currentValue: input.checked ? 'true' : 'false',
            required: input.required,
          });
          return;
        }
        const first = peers[0];
        const gid = ensureId(first, 'g');
        if (seenGroups.has(gid)) return;
        seenGroups.add(gid);
        for (const p of peers) p.setAttribute(GROUP_ATTR, gid);
        const checked = peers.filter((p) => (p as HTMLInputElement).checked).map(radioLabel);
        fields.push({
          id: gid,
          kind: type === 'radio' ? 'radio' : 'checkboxGroup',
          label: groupQuestion(first) || groupName || section,
          section,
          options: peers.map(radioLabel),
          currentValue: checked.join(' | '),
          required: peers.some((p) => (p as HTMLInputElement).required),
        });
        return;
      }

      // component-library widget (dropdown / cascader / date picker): one field per widget
      const w = widgetOf(el);
      if (w) {
        if (seenWidgets.has(w.root)) return;
        seenWidgets.add(w.root);
        if (input.disabled || !isRendered(w.root)) return;
        w.root.setAttribute(WIDGET_ATTR, w.kind);
        fields.push({
          id: ensureId(w.root, 'f'),
          kind: w.kind,
          inputType: w.kind === 'date' || w.kind === 'dateRange' ? pickerGranularity(w.root) : undefined,
          label: labelOf(w.root) || labelOf(el),
          section,
          placeholder: input.placeholder || undefined,
          required: input.required || el.getAttribute('aria-required') === 'true' || isRequiredItem(w.root),
          currentValue: widgetValue(w.root, w.kind),
        });
        return;
      }

      if (SKIP_INPUT_TYPES.has(type) || isSkippableControl(el)) return;
      if (!isRendered(el)) return;
      const combo = isComboLike(el);
      let options: string[] | undefined;
      if (input.list) options = Array.from(input.list.options).map((o) => clean(o.value || o.label)).slice(0, MAX_OPTIONS);
      fields.push({
        id: ensureId(el, 'f'),
        kind: combo ? 'combobox' : 'text',
        inputType: type,
        label: labelOf(el),
        section,
        name: input.name || undefined,
        placeholder: input.placeholder || undefined,
        required: input.required || el.getAttribute('aria-required') === 'true',
        currentValue: input.value,
        maxLength: input.maxLength > 0 ? input.maxLength : undefined,
        options,
      });
      return;
    }

    if (tag === 'TEXTAREA') {
      const ta = el as HTMLTextAreaElement;
      if (isSkippableControl(el) || !isRendered(el)) return;
      fields.push({
        id: ensureId(el, 'f'),
        kind: 'textarea',
        label: labelOf(el),
        section,
        name: ta.name || undefined,
        placeholder: ta.placeholder || undefined,
        required: ta.required,
        currentValue: ta.value,
        maxLength: ta.maxLength > 0 ? ta.maxLength : undefined,
      });
      return;
    }

    if (tag === 'SELECT') {
      const sel = el as HTMLSelectElement;
      if (isSkippableControl(el)) return;
      if (!isRendered(el) && !(sel.labels && Array.from(sel.labels).some(isRendered))) return;
      // "Select…" / "Open this select menu" / "请选择" first options are placeholders, not values
      const isPlaceholder = (o: HTMLOptionElement) =>
        o.value === '' || o.disabled || o.hidden || (o.index === 0 && /select|choose|pick|请选择|选择|^\s*-+/i.test(o.text));
      const opts = Array.from(sel.options).filter((o) => !isPlaceholder(o)).map((o) => clean(o.text || o.value)).filter(Boolean);
      const selected = Array.from(sel.selectedOptions).filter((o) => !isPlaceholder(o)).map((o) => clean(o.text));
      fields.push({
        id: ensureId(el, 'f'),
        kind: 'select',
        inputType: sel.multiple ? 'multiple' : undefined,
        label: labelOf(el),
        section,
        name: sel.name || undefined,
        required: sel.required,
        options: opts.slice(0, MAX_OPTIONS),
        currentValue: selected.join(' | '),
      });
      return;
    }

    // Non-input comboboxes / ARIA radios / rich text editors
    const role = el.getAttribute('role');
    if (role === 'combobox' && !el.querySelector('input') && !widgetOf(el)) {
      if (isSkippableControl(el) || !isRendered(el)) return;
      fields.push({
        id: ensureId(el, 'f'),
        kind: 'listboxButton',
        label: labelOf(el) || section,
        section,
        currentValue: clean(textOf(el, 100)),
        required: el.getAttribute('aria-required') === 'true',
      });
      return;
    }
    if (role === 'radiogroup' && el.querySelector('[role=radio]') && !el.querySelector('input[type=radio]')) {
      if (!isRendered(el)) return;
      const radios = Array.from(el.querySelectorAll('[role=radio]'));
      const gid = ensureId(el, 'g');
      for (const r of radios) r.setAttribute(GROUP_ATTR, gid);
      fields.push({
        id: gid,
        kind: 'radio',
        label: labelOf(el) || section,
        section,
        options: radios.map((r) => clean(r.getAttribute('aria-label') || textOf(r, 120))),
        currentValue: radios.filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => textOf(r, 80)).join(' | '),
      });
      return;
    }
    if ((el as HTMLElement).isContentEditable && el.getAttribute('contenteditable') !== null &&
      !el.parentElement?.closest('[contenteditable]')) {
      if (!isRendered(el)) return;
      fields.push({
        id: ensureId(el, 'f'),
        kind: 'contenteditable',
        label: labelOf(el) || section,
        section,
        currentValue: clean(el.textContent, 200),
      });
    }
  };

  const walk = (root: Element | ShadowRoot | Document) => {
    for (const child of Array.from(root.children)) {
      if (child.tagName === 'SELECT' || child.tagName === 'TEXTAREA') {
        handle(child);
        continue;
      }
      handle(child);
      if (child.shadowRoot) walk(child.shadowRoot);
      // don't descend into elements we've consumed as a single field
      if (child.getAttribute('aria-haspopup') === 'listbox' && child.tagName === 'BUTTON') continue;
      if (child.getAttribute('role') === 'radiogroup' && child.hasAttribute('data-af-id')) continue;
      walk(child);
    }
  };
  if (document.body) walk(document.body);

  for (const f of fields) {
    const el = findById(f.id) ?? findById(f.id, GROUP_ATTR);
    if (!el) continue;
    const notes = fieldNotes(el);
    if (notes.hint && notes.hint !== f.label) f.hint = notes.hint;
    if (notes.error && notes.error !== f.label) f.error = notes.error;
    const members = el.hasAttribute(GROUP_ATTR) ? [el] : [];
    if (el.closest('[data-af-user]') || el.querySelector('[data-af-user]') || members.some((m) => m.hasAttribute('data-af-user'))) f.userEdited = true;
  }

  return {
    url: location.href,
    title: document.title,
    lang: document.documentElement.lang || navigator.language,
    fields,
    addButtons,
  };
}

/** Cheap count used to decide whether to show the floating button. */
export function countFillable(): number {
  let n = 0;
  for (const el of Array.from(document.querySelectorAll('input,select,textarea'))) {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (el.tagName === 'INPUT' && SKIP_INPUT_TYPES.has(type)) continue;
    if ((el as HTMLInputElement).disabled) continue;
    if (el.closest('[role=search],#ai-autofill-fab-host')) continue;
    if (!isRendered(el) && type !== 'radio' && type !== 'checkbox') continue;
    n++;
    if (n > 20) break;
  }
  return n;
}
