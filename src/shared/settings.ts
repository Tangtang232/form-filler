import type { LlmConfig, Settings } from './types';

/** Shown as an example in the empty URL box. */
export const EXAMPLE_URL = 'https://api.openai.com/v1';

export const DEFAULT_SETTINGS: Settings = {
  llm: {
    url: '',
    apiKey: '',
    model: '',
    format: 'auto',
    authHeader: '',
    extraHeaders: '',
    effort: 'low',
  },
  language: 'zh',
  showFab: true,
  highlight: true,
  kbMode: "auto",
};

/* eslint-disable @typescript-eslint/no-explicit-any */
/** Convert settings saved by older versions (provider + anthropic/openai/custom blocks). */
function migrateLlm(s: any): LlmConfig {
  const d = DEFAULT_SETTINGS.llm;
  if (s?.llm) return { ...d, ...s.llm };
  if (s?.provider === 'custom' && s.custom)
    // "openai" becomes auto: identical for non-claude models, and lets claude-* switch to /messages
    return { ...d, url: s.custom.url ?? d.url, apiKey: s.custom.apiKey ?? '', model: s.custom.model ?? '', format: s.custom.format === 'anthropic' ? 'anthropic' : 'auto', authHeader: s.custom.authHeader ?? '', extraHeaders: s.custom.extraHeaders ?? '' };
  if (s?.provider === 'openai' && s.openai?.apiKey)
    return { ...d, url: s.openai.baseUrl || d.url, apiKey: s.openai.apiKey, model: s.openai.model ?? '', format: 'auto' };
  if (s?.provider === 'anthropic' && s.anthropic?.apiKey)
    return { ...d, url: s.anthropic.baseUrl || 'https://api.anthropic.com', apiKey: s.anthropic.apiKey, model: s.anthropic.model ?? '', format: 'anthropic', effort: s.anthropic.effort ?? 'low' };
  return d;
}

export async function loadSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.local.get('settings');
  const s = (settings ?? {}) as any;
  return {
    llm: migrateLlm(s),
    language: s.language ?? DEFAULT_SETTINGS.language,
    showFab: s.showFab ?? DEFAULT_SETTINGS.showFab,
    highlight: s.highlight ?? DEFAULT_SETTINGS.highlight,
    kbMode: s.kbMode === "full" ? "full" : "auto",
  };
}

export async function saveSettings(s: Settings): Promise<void> {
  // write the new shape only (drops legacy keys)
  await chrome.storage.local.set({ settings: s });
}

export function isConfigured(s: Settings): boolean {
  return !!s.llm.url.trim() && !!s.llm.model.trim();
}
