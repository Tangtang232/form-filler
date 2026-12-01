// DOM helpers shared by scanning and filling.

export const ID_ATTR = 'data-af-id';
export const GROUP_ATTR = 'data-af-group';

const RUN = Math.random().toString(36).slice(2, 6);
let counter = 0;
export function ensureId(el: Element, prefix: string): string {
  let id = el.getAttribute(ID_ATTR);
  if (!id) {
    id = `${prefix}${RUN}_${++counter}`;
    el.setAttribute(ID_ATTR, id);
  }
  return id;
}

/** Find element by our id, searching open shadow roots too. */
export function findById(id: string, attr = ID_ATTR): Element | null {
  const sel = `[${attr}="${CSS.escape(id)}"]`;
  return deepQuery(document, sel)[0] ?? null;
}

export function deepQuery(root: Document | ShadowRoot | Element, selector: string): Element[] {
  const out: Element[] = [];
  const visit = (r: Document | ShadowRoot | Element) => {
    out.push(...Array.from(r.querySelectorAll(selector)));
    for (const el of Array.from(r.querySelectorAll('*'))) {
      if (el.shadowRoot) visit(el.shadowRoot);
    }
  };
  visit(root);
  return out;
}

export function clean(s: string | null | undefined, max = 160): string {
  if (!s) return '';
  let t = s.replace(/\s+/g, ' ').trim();
  t = t.replace(/^[*：:\s]+|[*：:\s]+$/g, '').trim();
  return t.length > max ? t.slice(0, max) + '…' : t;
}

const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SELECT', 'OPTION', 'TEXTAREA', 'INPUT', 'BUTTON', 'svg', 'SVG']);

/** Visible-ish text of a node, skipping form controls and scripts. */
export function textOf(node: Node | null, max = 400): string {
  if (!node) return '';
  let out = '';
  const walk = (n: Node) => {
    if (out.length > max) return;
    if (n.nodeType === Node.TEXT_NODE) {
      out += n.textContent + ' ';
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const el = n as Element;
    if (n !== node && SKIP_TEXT_TAGS.has(el.tagName)) return;
    if (el.getAttribute('aria-hidden') === 'true') return;
    for (const c of Array.from(el.childNodes)) walk(c);
  };
  walk(node);
  return clean(out, max);
}

export function isRendered(el: Element): boolean {
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  const st = getComputedStyle(el);
  return st.visibility !== 'hidden' && st.display !== 'none';
}

function byIdInRoot(el: Element, id: string): Element | null {
  const root = el.getRootNode() as Document | ShadowRoot;
  return (root as Document).getElementById?.(id) ?? root.querySelector?.(`#${CSS.escape(id)}`) ?? null;
}

/** Best-effort human label for a control. */
export function labelOf(el: Element): string {
  const lb = el.getAttribute('aria-labelledby');
  if (lb) {
    const t = clean(lb.split(/\s+/).map((id) => textOf(byIdInRoot(el, id))).join(' '));
    if (t) return t;
  }
  const labels = (el as HTMLInputElement).labels;
  if (labels && labels.length) {
    const t = clean(Array.from(labels).map((l) => textOf(l)).join(' '));
    if (t) return t;
  }
  const aria = clean(el.getAttribute('aria-label'));
  if (aria) return aria;
  const wrap = el.closest('label');
  if (wrap) {
    const t = textOf(wrap);
    if (t) return t;
  }
  const item = formItemLabel(el);
  if (item) return item;
  const near = nearbyText(el);
  if (near) return near;
  return clean(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '');
}

// "Form item" containers of common UI libraries and hand-written forms.
/** Exact form-item classes of the UI libraries we know. */
export const FORM_ITEM_SEL = '.ant-form-item, .arco-form-item, .el-form-item, .ivu-form-item';
/** Loose patterns for hand-written forms (may also hit inner wrappers, so walk upwards). */
const GENERIC_ITEM_SEL = '[class*="form-item"], [class*="formItem"], [class*="form-field"], [class*="form-group"]';
const ITEM_LABEL_SEL =
  '.ant-form-item-label, .arco-form-label-item, .el-form-item__label, .ivu-form-item-label, label, [class*="label"]';

function labelInside(item: Element, el: Element): string {
  for (const lab of Array.from(item.querySelectorAll(ITEM_LABEL_SEL))) {
    if (lab.contains(el) || lab.querySelector('input,select,textarea')) continue;
    // must come before the control
    if (!(lab.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const t = textOf(lab, 120);
    if (t) return t;
  }
  return '';
}

/** Label of the form-item container the control lives in. */
export function formItemLabel(el: Element): string {
  const known = el.closest(FORM_ITEM_SEL);
  if (known) return labelInside(known, el);
  let item = el.closest(GENERIC_ITEM_SEL);
  for (let i = 0; i < 4 && item; i++) {
    if (!item.matches('label')) {
      const t = labelInside(item, el);
      if (t) return t;
    }
    item = item.parentElement?.closest(GENERIC_ITEM_SEL) ?? null;
  }
  return '';
}

/** Text immediately before the control (walking up a few levels). */
export function nearbyText(el: Element): string {
  let cur: Node | null = el;
  for (let depth = 0; depth < 7 && cur; depth++) {
    let sib: Node | null = cur.previousSibling;
    let steps = 0;
    while (sib && steps < 4) {
      if (sib.nodeType === Node.ELEMENT_NODE) {
        const e = sib as Element;
        // stop if sibling itself contains another control: its text belongs to that control
        if (e.matches('input,select,textarea') || e.querySelector('input:not([type=hidden]),select,textarea')) break;
      }
      const t = sib.nodeType === Node.TEXT_NODE ? clean(sib.textContent) : textOf(sib, 200);
      if (t && t.length <= 150) return t;
      sib = sib.previousSibling;
      steps++;
    }
    cur = (cur as Element).parentElement;
    if (cur && (cur as Element).matches?.('form,body')) break;
  }
  return '';
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

const ERROR_RE = /(^|[-_\s])(error|explain|invalid|feedback|err-?msg|warning)([-_\s]|$)|__error|-error|error-/i;
const HINT_RE = /(^|[-_\s])(extra|help|hint|tips?|desc|description|note|sub-?title)([-_\s]|$)|__extra|-extra|-help|-tip/i;

/** The form item that holds this control (known UI libraries first, then generic wrappers). */
function itemOf(el: Element): Element | null {
  const known = el.closest(FORM_ITEM_SEL);
  if (known) return known;
  let item = el.closest(GENERIC_ITEM_SEL);
  // generic class names may hit an inner wrapper — climb to the one that also holds a label
  for (let i = 0; i < 3 && item; i++) {
    if (item.querySelector(ITEM_LABEL_SEL)) return item;
    item = item.parentElement?.closest(GENERIC_ITEM_SEL) ?? null;
  }
  return item ?? null;
}

/** Help text and the current validation message shown next to a field. */
export function fieldNotes(el: Element): { hint?: string; error?: string } {
  const item = itemOf(el);
  if (!item) return {};
  const out: { hint?: string; error?: string } = {};
  for (const n of Array.from(item.querySelectorAll('[class], [role="alert"]')).slice(0, 80)) {
    if (n.contains(el) || n.querySelector('input,select,textarea,[contenteditable="true"]')) continue;
    const cls = typeof n.className === 'string' ? n.className : n.getAttribute('class') ?? '';
    const isErr = n.getAttribute('role') === 'alert' || ERROR_RE.test(cls);
    const isHint = !isErr && HINT_RE.test(cls);
    if (!isErr && !isHint) continue;
    if (!isRendered(n)) continue;
    const t = clean(n.textContent, 120);
    if (!t || t.length < 2) continue;
    if (isErr && !out.error) out.error = t;
    if (isHint && !out.hint) out.hint = t;
  }
  return out;
}
