// "Copy form diagnostics": the page's form *structure* (labels, control types,
// CSS classes, missed controls) so a developer can fix site-specific issues.
// Never includes what the user typed: values are reduced to "(has value)".
import { GROUP_ATTR, ID_ATTR, findById, isRendered, labelOf } from './dom';
import { scanPage } from './scan';

function cls(el: Element | null | undefined): string {
  return el ? String(el.getAttribute('class') ?? '').replace(/\s+/g, ' ').slice(0, 120) : '';
}

export function diagnose() {
  const scan = scanPage();
  const fields = scan.fields.map((f) => {
    const el = findById(f.id) ?? findById(f.id, GROUP_ATTR);
    return {
      ...f,
      currentValue: f.currentValue ? '(has value)' : '',
      tag: el?.tagName.toLowerCase(),
      cls: cls(el),
      parentCls: cls(el?.parentElement),
    };
  });

  // controls that are visible but ended up in no field: that's where scanning misses
  const covered = (el: Element) =>
    !!el.closest(`[${ID_ATTR}]`) || el.hasAttribute(GROUP_ATTR) || !!el.querySelector(`[${GROUP_ATTR}], [${ID_ATTR}]`);
  const candidates = document.querySelectorAll(
    'input:not([type=hidden]):not([type=submit]):not([type=button]), select, textarea, [contenteditable="true"], [contenteditable=""], [role=combobox], [role=listbox], [role=radiogroup]',
  );
  const missed = Array.from(candidates)
    .filter((el) => !covered(el) && (isRendered(el) || isRendered(el.parentElement ?? el)))
    .slice(0, 60)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      type: el.getAttribute('type') ?? undefined,
      role: el.getAttribute('role') ?? undefined,
      readonly: (el as HTMLInputElement).readOnly || undefined,
      placeholder: el.getAttribute('placeholder') ?? undefined,
      label: labelOf(el),
      cls: cls(el),
      parentCls: cls(el.parentElement),
      grandCls: cls(el.parentElement?.parentElement),
    }));

  return {
    page: location.origin + location.pathname, // no query string: may carry tokens
    title: scan.title,
    lang: scan.lang,
    fields,
    addButtons: scan.addButtons,
    missed,
  };
}
