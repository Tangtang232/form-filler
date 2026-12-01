import Anthropic from '@anthropic-ai/sdk';
import type { ApiFormat, FillPlan, LlmConfig } from '../shared/types';
import { readSSE, type Usage } from './stream';

export const PLAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['counts', 'clicks', 'fills'],
  properties: {
    counts: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['section', 'entries'],
        properties: { section: { type: 'string' }, entries: { type: 'integer' } },
      },
    },
    clicks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'times'],
        properties: { id: { type: 'string' }, times: { type: 'integer' } },
      },
    },
    fills: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'value'],
        properties: { id: { type: 'string' }, value: { type: 'string' } },
      },
    },
  },
} as const;

// Models that accept the server-side refusal fallback ("default" routing) on the official API.
const FALLBACK_MODELS = new Set(['claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

export interface LlmInput {
  system: string;
  /** Stable part (knowledge base) — cached across rounds on Anthropic. */
  stable: string;
  /** Per-request part (page fields). */
  variable: string;
}

// ---------- endpoint & auth resolution ----------
function isOfficialAnthropic(url: string): boolean {
  try {
    return new URL(url.trim()).hostname === 'api.anthropic.com';
  } catch {
    return false;
  }
}

export function resolveFormat(cfg: LlmConfig): ApiFormat {
  if (cfg.format !== 'auto') return cfg.format;
  if (isOfficialAnthropic(cfg.url) || /^claude/i.test(cfg.model.trim())) return 'anthropic';
  return 'openai';
}

function checkUrl(raw: string): URL {
  const s = raw.trim();
  if (!/^https?:\/\//i.test(s)) throw new Error('接口地址要以 http:// 或 https:// 开头 / URL must start with http(s)://');
  return new URL(s);
}

/** Base path without the operation suffix, e.g. https://gw/ai-platform/v1 */
function basePath(raw: string): URL {
  const u = checkUrl(raw);
  u.pathname = u.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|messages|models)$/i, '');
  return u;
}

/** Complete the operation path for the format, keeping any query string (e.g. Azure's ?api-version=…). */
export function completeEndpoint(raw: string, format: ApiFormat, op: 'generate' | 'models' = 'generate'): string {
  const u = basePath(raw);
  let path = u.pathname.replace(/\/+$/, '');
  // Anthropic-format bases are usually given without /v1 (e.g. https://api.anthropic.com)
  if (format === 'anthropic' && !/\/v\d+$/i.test(path)) path += '/v1';
  if (op === 'models') u.pathname = path + '/models';
  else u.pathname = path + (format === 'openai' ? '/chat/completions' : '/messages');
  return u.toString();
}

function parseExtraHeaders(json: string): Record<string, string> {
  if (!json.trim()) return {};
  let obj: unknown;
  try {
    obj = JSON.parse(json);
  } catch {
    throw new Error('额外请求头不是合法的 JSON / extra headers is not valid JSON');
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('额外请求头必须是 JSON 对象 / extra headers must be a JSON object');
  return Object.fromEntries(Object.entries(obj as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
}

/** Header name that carries the key. */
function authHeaderName(cfg: LlmConfig): string {
  return cfg.authHeader.trim() || (isOfficialAnthropic(cfg.url) ? 'x-api-key' : 'Authorization');
}

function plainHeaders(cfg: LlmConfig): Record<string, string> {
  const h: Record<string, string> = { ...parseExtraHeaders(cfg.extraHeaders) };
  const key = cfg.apiKey.trim();
  if (key) {
    const name = authHeaderName(cfg);
    h[name] = name.toLowerCase() === 'authorization' ? `Bearer ${key}` : key;
  }
  return h;
}

function httpHint(status: number): string {
  if (status === 401 || status === 403)
    return 'Key 被拒绝：检查 Key 是否正确、没有过期，并且有权限使用这个模型。/ Key rejected: check that it is correct, not expired, and allowed to use this model.';
  if (status === 404) return '地址不存在：检查接口地址。';
  return '';
}

async function httpError(res: Response, url: string): Promise<Error> {
  const body = (await res.text()).slice(0, 300);
  const hint = httpHint(res.status);
  return new Error(`${hint ? hint + '\n' : ''}API error ${res.status} (${url}): ${body}`);
}

// ---------- Anthropic client (official SDK) ----------
function anthropicClient(cfg: LlmConfig, fullUrl?: string): Anthropic {
  const key = cfg.apiKey.trim();
  const bearer = authHeaderName(cfg).toLowerCase() === 'authorization';
  // This SDK sends apiKey as "Authorization: Bearer". For any other header we set it ourselves
  // and explicitly omit Authorization (null) so the SDK doesn't add one.
  const headers: Record<string, string | null> = { ...parseExtraHeaders(cfg.extraHeaders) };
  if (!bearer) {
    if (key) headers[authHeaderName(cfg)] = key;
    headers['Authorization'] = null;
  }
  return new Anthropic({
    apiKey: null,
    authToken: bearer ? key : null,
    baseURL: basePath(cfg.url).origin,
    defaultHeaders: headers,
    fetch: fullUrl ? (_url, init) => fetch(fullUrl, init) : undefined,
    dangerouslyAllowBrowser: true, // extension service worker; key is the user's own, stored locally
    maxRetries: 2,
    timeout: 180_000,
  });
}

class FinalError extends Error {}

async function callAnthropic(cfg: LlmConfig, input: LlmInput, opts: CallOpts): Promise<Raw> {
  const url = completeEndpoint(cfg.url, 'anthropic');
  const client = anthropicClient(cfg, url);
  const official = isOfficialAnthropic(cfg.url);
  const json = opts.json !== false;
  const outputConfig: Record<string, unknown> = json ? { format: { type: 'json_schema', schema: PLAN_SCHEMA } } : {};
  if (cfg.effort !== 'default') outputConfig.effort = cfg.effort;

  const base: Record<string, unknown> = {
    model: cfg.model.trim(),
    max_tokens: opts.maxTokens ?? 16000,
    system: input.system,
    messages: [
      {
        role: 'user' as const,
        content: [
          { type: 'text' as const, text: input.stable, cache_control: { type: 'ephemeral' as const } },
          { type: 'text' as const, text: input.variable },
        ],
      },
    ],
  };
  if (Object.keys(outputConfig).length) base.output_config = outputConfig;

  let emitted = false;
  const onText = (t: string) => {
    emitted = true;
    opts.onText?.(t);
  };
  const finish = (msg: Anthropic.Message | Anthropic.Beta.BetaMessage): Raw => {
    if (msg.stop_reason === 'refusal') throw new FinalError('The model declined this request (refusal).');
    if (msg.stop_reason === 'max_tokens') throw new FinalError('LLM output was cut off (max_tokens).');
    const u = msg.usage as unknown as Record<string, number | null | undefined>;
    return {
      text: msg.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => b.text)
        .join(''),
      usage: {
        input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
        output: u.output_tokens ?? undefined,
        cached: u.cache_read_input_tokens ?? 0,
      },
    };
  };
  const streamed = async (params: Record<string, unknown>, beta = false) => {
    if (beta) {
      const s = client.beta.messages.stream(params as never);
      s.on('text', (delta: string) => onText(delta));
      return finish(await s.finalMessage());
    }
    const s = client.messages.stream(params as never);
    s.on('text', (delta: string) => onText(delta));
    return finish(await s.finalMessage());
  };
  const whole = async (params: Record<string, unknown>) => {
    const r = finish((await client.messages.create(params as never)) as Anthropic.Message);
    if (r.text) onText(r.text);
    return r;
  };
  const { output_config: _oc, ...plain } = base;

  // Try progressively simpler requests so gateways / older models still work.
  const attempts: Array<() => Promise<Raw>> = [];
  if (official && FALLBACK_MODELS.has(base.model as string)) {
    attempts.push(() => streamed({ ...base, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' }, true));
  }
  attempts.push(() => streamed(base));
  if (base.output_config) attempts.push(() => streamed(plain));
  attempts.push(() => whole(plain)); // gateways that can't stream

  let lastErr: unknown;
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (e) {
      lastErr = e;
      if (e instanceof FinalError || emitted) break;
      // fall through to a simpler request on 400 (unsupported parameter) or a broken stream
      const retry = e instanceof Anthropic.BadRequestError || !(e instanceof Anthropic.APIError || e instanceof Anthropic.APIConnectionError);
      if (!retry) break;
    }
  }
  throw friendlyError(lastErr, url);
}

function friendlyError(e: unknown, url: string): Error {
  if (e instanceof Anthropic.APIError && e.status) {
    const hint = httpHint(e.status);
    return new Error(`${hint ? hint + '\n' : ''}API error ${e.status} (${url}): ${e.message}`);
  }
  if (e instanceof Anthropic.APIConnectionError) return new Error('连不上 API / connection failed: ' + e.message);
  return e instanceof Error ? e : new Error(String(e));
}

// ---------- OpenAI-compatible ----------
function readWhole(j: Record<string, any>): Raw {
  // Some gateways route Claude models natively and return Anthropic's shape even on /chat/completions
  if (Array.isArray(j.content)) {
    if (j.stop_reason === 'refusal') throw new FinalError('The model declined this request (refusal).');
    const u = j.usage ?? {};
    return {
      text: j.content.filter((b: { type?: string }) => b.type === 'text').map((b: { text?: string }) => b.text ?? '').join(''),
      usage: { input: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), output: u.output_tokens, cached: u.cache_read_input_tokens },
    };
  }
  if (j.choices?.[0]?.finish_reason === 'length') throw new FinalError('LLM output was cut off (max_tokens).');
  return {
    text: String(j.choices?.[0]?.message?.content ?? ''),
    usage: { input: j.usage?.prompt_tokens, output: j.usage?.completion_tokens, cached: j.usage?.prompt_tokens_details?.cached_tokens ?? j.usage?.prompt_cache_hit_tokens },
  };
}

async function callOpenAI(cfg: LlmConfig, input: LlmInput, opts: CallOpts): Promise<Raw> {
  const url = completeEndpoint(cfg.url, 'openai');
  const body = {
    model: cfg.model.trim(),
    messages: [
      { role: 'system', content: input.system },
      // knowledge base first, so providers with automatic prefix caching can reuse it
      { role: 'user', content: input.stable + '\n\n' + input.variable },
    ],
  };
  // Reasoning ("thinking") models can spend minutes and most of the output tokens thinking before
  // they write a single field. Form filling needs no deep reasoning, so ask for as little as the
  // model allows. Gateways that reject these parameters get the plain request (400 → next variant).
  const think: Record<string, unknown> = {};
  if (cfg.effort !== 'default') {
    think.reasoning_effort = cfg.effort === 'low' ? 'low' : cfg.effort;
    if (/deepseek|qwen|glm|kimi/i.test(cfg.model)) think.thinking = { type: cfg.effort === 'high' ? 'enabled' : 'disabled' };
    if (/qwen/i.test(cfg.model)) think.enable_thinking = cfg.effort === 'high';
  }
  const stream = { stream: true, stream_options: { include_usage: true } };
  const variants: Record<string, unknown>[] = [
    ...(Object.keys(think).length ? [{ ...body, ...stream, ...think }, { ...body, ...stream, thinking: think.thinking }] : []),
    { ...body, ...stream },
    { ...body, stream: true },
    body,
  ].filter((v, i, arr) => arr.findIndex((x) => JSON.stringify(x) === JSON.stringify(v)) === i);
  let res: Response | null = null;
  for (const v of variants) {
    try {
      res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...plainHeaders(cfg) }, body: JSON.stringify(v) });
    } catch (e) {
      throw new Error('连不上 API / connection failed: ' + (e as Error).message);
    }
    if (res.status !== 400) break; // 400 = this gateway rejects a streaming option; try a simpler body
  }
  if (!res!.ok) throw await httpError(res!, url);
  if ((res!.headers.get('content-type') ?? '').includes('text/event-stream')) {
    return readSSE(res!, (t) => opts.onText?.(t));
  }
  const text = await res!.text();
  let r: Raw;
  try {
    r = readWhole(JSON.parse(text));
  } catch (e) {
    if (e instanceof FinalError) throw e;
    throw new Error('Unexpected API response: ' + text.slice(0, 200));
  }
  if (r.text) opts.onText?.(r.text);
  return r;
}

export interface CallOpts {
  /** called with each piece of generated text as it arrives */
  onText?: (t: string) => void;
  /** request the fill-plan JSON schema (default true) */
  json?: boolean;
  maxTokens?: number;
}
interface Raw {
  text: string;
  usage: Usage;
}
export interface LlmResult extends Raw {
  /** total time */
  ms: number;
  /** time until the first piece of text arrived */
  firstMs?: number;
}

export async function callLLM(cfg: LlmConfig, input: LlmInput, opts: CallOpts = {}): Promise<LlmResult> {
  const t0 = Date.now();
  let firstMs: number | undefined;
  const o: CallOpts = {
    ...opts,
    onText: (t) => {
      if (firstMs === undefined) firstMs = Date.now() - t0;
      opts.onText?.(t);
    },
  };
  const r = resolveFormat(cfg) === 'anthropic' ? await callAnthropic(cfg, input, o) : await callOpenAI(cfg, input, o);
  return { ...r, ms: Date.now() - t0, firstMs };
}

// ---------- model list ----------
export async function listModels(cfg: LlmConfig): Promise<string[]> {
  if (isOfficialAnthropic(cfg.url)) {
    const client = anthropicClient(cfg);
    const ids: string[] = [];
    try {
      for await (const m of client.models.list()) ids.push(m.id);
    } catch (e) {
      throw friendlyError(e, completeEndpoint(cfg.url, 'anthropic', 'models'));
    }
    return ids;
  }
  // OpenAI-style GET …/models (also what most gateways expose)
  const url = completeEndpoint(cfg.url, resolveFormat({ ...cfg, model: '' }), 'models');
  let res: Response;
  try {
    res = await fetch(url, { headers: plainHeaders(cfg) });
  } catch (e) {
    throw new Error('连不上 API / connection failed: ' + (e as Error).message);
  }
  if (!res.ok) throw await httpError(res, url);
  const j = await res.json().catch(() => null);
  const list: unknown[] = Array.isArray(j) ? j : (j?.data ?? j?.models ?? []);
  const ids = list
    .map((m) => (typeof m === 'string' ? m : ((m as Record<string, unknown>)?.id ?? (m as Record<string, unknown>)?.name ?? (m as Record<string, unknown>)?.model)))
    .filter((x): x is string => typeof x === 'string' && !!x);
  if (!ids.length) throw new Error('接口没有返回模型列表，请直接手动输入模型名。');
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
}

// ---------- plan parsing ----------
export function parsePlan(text: string): FillPlan {
  const cleaned = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('LLM did not return JSON');
  const obj = JSON.parse(cleaned.slice(start, end + 1));
  const fills = Array.isArray(obj.fills) ? obj.fills : [];
  const clicks = Array.isArray(obj.clicks) ? obj.clicks : [];
  const counts = Array.isArray(obj.counts) ? obj.counts : [];
  return {
    fills: fills
      .filter((f: unknown) => f && typeof (f as { id: unknown }).id === 'string')
      .map((f: { id: string; value: unknown }) => ({ id: f.id, value: String(f.value ?? '') })),
    clicks: clicks
      .filter((c: unknown) => c && typeof (c as { id: unknown }).id === 'string')
      .map((c: { id: string; times: unknown }) => ({ id: c.id, times: Number(c.times) || 0 })),
    counts: counts
      .filter((c: unknown) => c && typeof (c as { section: unknown }).section === 'string')
      .map((c: { section: string; entries: unknown }) => ({ section: c.section, entries: Number(c.entries) || 0 })),
  };
}

/** Minimal request used by the "Save & test" button. */
export async function testLLM(cfg: LlmConfig): Promise<string> {
  const { text } = await callLLM(cfg, {
    system: 'Reply with JSON only.',
    stable: 'Connection test.',
    variable: 'Return {"fills":[],"clicks":[]}',
  });
  parsePlan(text);
  return 'ok';
}
