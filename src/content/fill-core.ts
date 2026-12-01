// Low-level helpers shared by fill.ts and widgets.ts.

function norm(s: string): string {
  return s.toLowerCase().replace(/[\s _\-–—.,()（）'"`]+/g, ' ').trim();
}

/** Index of the best matching candidate, or -1. */
export function bestMatch(candidates: string[], wanted: string): number {
  const w = norm(wanted);
  if (!w) return -1;
  let best = -1;
  let bestScore = 0;
  candidates.forEach((c, i) => {
    const n = norm(c);
    if (!n) return;
    let score = 0;
    if (n === w) score = 100;
    else if (n.startsWith(w) || w.startsWith(n)) score = 60 - Math.abs(n.length - w.length) / 10;
    else if (n.includes(w) || w.includes(n)) score = 40 - Math.abs(n.length - w.length) / 10;
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

export function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : el instanceof HTMLSelectElement
      ? HTMLSelectElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

export function fire(el: Element, ...types: string[]) {
  for (const t of types) el.dispatchEvent(new Event(t, { bubbles: true, composed: true }));
}

export function realClick(el: Element) {
  const opts = { bubbles: true, cancelable: true, composed: true, view: window };
  el.dispatchEvent(new PointerEvent('pointerdown', opts));
  el.dispatchEvent(new MouseEvent('mousedown', opts));
  el.dispatchEvent(new PointerEvent('pointerup', opts));
  el.dispatchEvent(new MouseEvent('mouseup', opts));
  (el as HTMLElement).click();
}

const KEY_CODES: Record<string, number> = { Enter: 13, Escape: 27, Tab: 9 };

export function pressKey(el: Element, key: string) {
  const keyCode = KEY_CODES[key] ?? key.toUpperCase().charCodeAt(0);
  const opts = { key, code: key, keyCode, which: keyCode, bubbles: true, cancelable: true, composed: true };
  el.dispatchEvent(new KeyboardEvent('keydown', opts));
  if (key === 'Enter') el.dispatchEvent(new KeyboardEvent('keypress', opts));
  el.dispatchEvent(new KeyboardEvent('keyup', opts));
}
