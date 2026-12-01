import type { Msg } from '../shared/types';
import { loadSettings } from '../shared/settings';
import { scanPage, countFillable } from './scan';
import { applyFills, applyClicks, markTodo } from './fill';
import { initFab, setFabVisible, showProgress, showStale } from './fab';
import { diagnose } from './diagnose';

declare global {
  interface Window {
    __aiAutofillLoaded?: boolean;
  }
}

if (!window.__aiAutofillLoaded) {
  window.__aiAutofillLoaded = true;
  main();
}

function main() {
  const isTop = window === window.top;

  // Only real keyboard/mouse input is trusted; our own fills dispatch synthetic events.
  const markUser = (e: Event) => {
    if (!e.isTrusted) return;
    const t = (e.composedPath?.()[0] ?? e.target) as Element | null;
    t?.setAttribute?.('data-af-user', '1');
  };
  document.addEventListener('input', markUser, true);
  document.addEventListener('change', markUser, true);

  chrome.runtime.onMessage.addListener((msg: Msg, _sender, sendResponse) => {
    switch (msg.type) {
      case 'ping':
        sendResponse({ ok: true });
        return;
      case 'scan':
        sendResponse(scanPage());
        return;
      case 'diagnose':
        sendResponse(diagnose());
        return;
      case 'fill':
        applyFills(msg.fills, msg.highlight).then(sendResponse);
        return true;
      case 'click':
        applyClicks(msg.clicks).then(sendResponse);
        return true;
      case 'markTodo':
        markTodo(msg.ids);
        return;
      case 'setFab':
        if (isTop) setFabVisible(msg.visible);
        return;
      case 'fillProgress':
        if (isTop) showProgress(msg.report);
        return;
    }
  });

  // Report how many fillable controls this frame has, so the background can
  // decide whether the top frame should show the floating button.
  let last = -1;
  let timer: number | undefined;
  const report = () => {
    timer = undefined;
    const n = countFillable();
    if (n !== last) {
      last = n;
      chrome.runtime.sendMessage({ type: 'fieldCount', count: n } satisfies Msg).catch(() => {});
    }
  };
  const schedule = () => {
    if (timer === undefined) timer = window.setTimeout(report, 1500);
  };
  report();
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });

  if (isTop) {
    loadSettings().then((s) => {
      initFab(s.language, () => {
        // After the extension is reloaded, a page opened earlier keeps this old script, which can
        // no longer talk to the extension: say so instead of silently doing nothing.
        try {
          if (!chrome.runtime?.id) return showStale();
          chrome.runtime.sendMessage({ type: 'startFill' } satisfies Msg).catch(() => showStale());
        } catch {
          showStale();
        }
      });
    });
  }
}
