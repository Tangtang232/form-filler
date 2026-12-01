// Streaming helpers: read SSE bodies and pull completed items out of a JSON plan while it is
// still being generated, so fields can be filled one by one instead of after the whole reply.

export interface Usage {
  input?: number;
  output?: number;
  /** input tokens served from the provider's prompt cache */
  cached?: number;
}

/**
 * Incremental scanner for {"fills":[{...},{...}],"clicks":[{...}]}.
 * Emits each array element of the top-level object as soon as its closing brace arrives.
 */
export class PlanStreamParser {
  private buf = '';
  private i = 0;
  private depth = 0;
  private inStr = false;
  private esc = false;
  private strStart = -1;
  private lastKey = '';
  private arrKey: string | null = null;
  private objStart = -1;

  constructor(private onItem: (key: string, obj: Record<string, unknown>) => void) {}

  feed(chunk: string) {
    this.buf += chunk;
    for (; this.i < this.buf.length; this.i++) {
      const c = this.buf[this.i];
      if (this.inStr) {
        if (this.esc) this.esc = false;
        else if (c === '\\') this.esc = true;
        else if (c === '"') {
          this.inStr = false;
          if (this.depth === 1) this.lastKey = this.buf.slice(this.strStart + 1, this.i);
        }
        continue;
      }
      if (c === '"') {
        this.inStr = true;
        this.strStart = this.i;
      } else if (c === '{' || c === '[') {
        this.depth++;
        if (c === '[' && this.depth === 2) this.arrKey = this.lastKey;
        if (c === '{' && this.depth === 3 && this.arrKey) this.objStart = this.i;
      } else if (c === '}' || c === ']') {
        if (c === '}' && this.depth === 3 && this.objStart >= 0 && this.arrKey) {
          try {
            this.onItem(this.arrKey, JSON.parse(this.buf.slice(this.objStart, this.i + 1)));
          } catch {
            /* malformed element — the final parse will still see the whole reply */
          }
          this.objStart = -1;
        }
        if (c === ']' && this.depth === 2) this.arrKey = null;
        this.depth = Math.max(0, this.depth - 1);
      }
    }
  }
}

/**
 * Read a text/event-stream body. Understands both OpenAI chat-completion chunks and
 * Anthropic message events (some gateways pass Claude's native stream through).
 */
export async function readSSE(res: Response, onText: (t: string) => void): Promise<{ text: string; usage: Usage }> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let pending = '';
  let text = '';
  const usage: Usage = {};
  let stop = '';

  const handle = (data: string) => {
    if (!data || data === '[DONE]') return;
    let j: Record<string, any>;
    try {
      j = JSON.parse(data);
    } catch {
      return;
    }
    if (j.error) throw new Error('API error: ' + (j.error.message ?? JSON.stringify(j.error)).slice(0, 300));
    // OpenAI
    const delta = j.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta) {
      text += delta;
      onText(delta);
    }
    if (j.choices?.[0]?.finish_reason) stop = j.choices[0].finish_reason;
    if (j.usage && typeof j.usage.prompt_tokens === 'number') {
      usage.input = j.usage.prompt_tokens;
      usage.output = j.usage.completion_tokens;
      usage.cached = j.usage.prompt_tokens_details?.cached_tokens ?? j.usage.prompt_cache_hit_tokens;
    }
    // Anthropic
    if (j.type === 'message_start' && j.message?.usage) {
      const u = j.message.usage;
      usage.cached = u.cache_read_input_tokens ?? 0;
      usage.input = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    }
    if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta' && j.delta.text) {
      text += j.delta.text;
      onText(j.delta.text);
    }
    if (j.type === 'message_delta') {
      if (j.usage?.output_tokens != null) usage.output = j.usage.output_tokens;
      if (j.delta?.stop_reason) stop = j.delta.stop_reason;
    }
  };

  for (;;) {
    const { value, done } = await reader.read();
    if (value) pending += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, nl).replace(/\r$/, '');
      pending = pending.slice(nl + 1);
      if (line.startsWith('data:')) handle(line.slice(5).trim());
    }
    if (done) break;
  }
  if (pending.startsWith('data:')) handle(pending.slice(5).trim());
  if (stop === 'refusal') throw new Error('The model declined this request (refusal).');
  if (stop === 'length' || stop === 'max_tokens') throw new Error('LLM output was cut off (max_tokens).');
  return { text, usage };
}
