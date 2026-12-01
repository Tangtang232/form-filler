// Knowledge-base digest: uploaded documents (often whole résumés, several versions, unrelated
// files from a folder) are condensed ONCE into a compact fact sheet, and every fill sends that
// sheet instead of all raw text. Notes are short and written by the user, so they are always
// sent verbatim. The digest is rebuilt automatically whenever the documents change.
import type { KbItem, Settings } from '../shared/types';
import { callLLM, type LlmResult } from './llm';
import { buildKnowledgeBase } from './prompt';

const KEY = 'kbDigest';
/** Below this many characters of document text, sending everything is cheap enough. */
export const DIGEST_MIN_CHARS = 6000;

interface Stored {
  hash: string;
  model: string;
  text: string;
  srcChars: number;
  ms: number;
  usage?: LlmResult['usage'];
  at: number;
}

const DIGEST_PROMPT = `You condense a person's documents into a fact sheet that will later be used to fill in web forms (job applications, sign-ups, registrations).

Keep every fact about the person that could answer a form field, copied exactly (names, dates, numbers, school / company / title names, IDs, links):
- names in every language/form given, gender, date of birth, nationality, hometown, political status, marital status, ID document types and numbers if present
- phone, email, addresses, social / portfolio links
- education: school, degree, major, start–end dates, GPA / ranking, courses, honours
- work and internships: company, title, department, location, start–end dates, and 1–3 short lines of responsibilities / results
- projects: name, role, dates, 1–3 short lines
- skills, languages and levels, certificates, awards, publications, patents
- job preferences, salary, availability, self-introduction / strengths (keep wording close to the original)

Rules:
- Never add, guess or infer anything. If two documents disagree, keep the more recent / complete one and mention the other in brackets.
- Merge duplicates (several versions of the same résumé become one).
- Drop content that is not about this person (tutorials, code, product or project documentation, templates, instructions).
- Write in the documents' original language(s). Plain text with short headings and "key: value" lines. No commentary.`;

const docs = (items: KbItem[]) => items.filter((i) => i.type === 'document');
const notes = (items: KbItem[]) => items.filter((i) => i.type !== 'document');

function hashOf(items: KbItem[]): string {
  const s = docs(items)
    .map((i) => `${i.id}:${i.updatedAt}`)
    .sort()
    .join('|');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36) + ':' + s.length;
}

export const docChars = (items: KbItem[]) => docs(items).reduce((n, i) => n + i.content.length, 0);

const inflight = new Map<string, Promise<Stored>>();

async function build(settings: Settings, items: KbItem[], hash: string): Promise<Stored> {
  const r = await callLLM(
    settings.llm,
    { system: DIGEST_PROMPT, stable: buildKnowledgeBase(docs(items)), variable: 'Write the fact sheet now.' },
    { json: false, maxTokens: 8000 },
  );
  const text = r.text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (text.length < 50) throw new Error('digest too short');
  const st: Stored = { hash, model: settings.llm.model, text, srcChars: docChars(items), ms: r.ms, usage: r.usage, at: Date.now() };
  await chrome.storage.local.set({ [KEY]: st });
  return st;
}

export type KbStatus =
  | { mode: 'full'; chars: number }
  | { mode: 'digest'; state: 'ready' | 'building' | 'failed'; rawChars: number; chars?: number };

/** Status for the settings page; starts building in the background when needed. */
export async function kbStatus(settings: Settings, items: KbItem[], start: boolean): Promise<KbStatus> {
  const raw = docChars(items);
  const noteChars = notes(items).reduce((n, i) => n + i.content.length, 0);
  if (settings.kbMode === 'full' || raw < DIGEST_MIN_CHARS) return { mode: 'full', chars: raw + noteChars };
  const hash = hashOf(items);
  const st = ((await chrome.storage.local.get(KEY))[KEY] as Stored | undefined) ?? null;
  if (st?.hash === hash) return { mode: 'digest', state: 'ready', rawChars: raw + noteChars, chars: st.text.length + noteChars };
  if (start && settings.llm.model && !inflight.has(hash)) {
    const p = build(settings, items, hash).finally(() => inflight.delete(hash));
    inflight.set(hash, p);
    p.catch(() => {});
  }
  return { mode: 'digest', state: inflight.has(hash) ? 'building' : 'failed', rawChars: raw + noteChars };
}

export interface Knowledge {
  text: string;
  mode: 'full' | 'digest';
  chars: number;
  /** time spent building the digest during this fill (first fill after a change) */
  buildMs?: number;
  buildUsage?: LlmResult['usage'];
}

/** The knowledge text to send with a fill. Falls back to the full text if the digest can't be built. */
export async function knowledgeFor(settings: Settings, items: KbItem[], onBuilding: () => void): Promise<Knowledge> {
  const full = (): Knowledge => {
    const text = buildKnowledgeBase(items);
    return { text, mode: 'full', chars: text.length };
  };
  if (settings.kbMode === 'full' || docChars(items) < DIGEST_MIN_CHARS) return full();
  const hash = hashOf(items);
  let st = ((await chrome.storage.local.get(KEY))[KEY] as Stored | undefined) ?? null;
  let buildMs: number | undefined;
  let buildUsage: LlmResult['usage'] | undefined;
  if (st?.hash !== hash) {
    onBuilding();
    try {
      let p = inflight.get(hash);
      if (!p) {
        p = build(settings, items, hash).finally(() => inflight.delete(hash));
        inflight.set(hash, p);
      }
      st = await p;
      buildMs = st.ms;
      buildUsage = st.usage;
    } catch {
      return full();
    }
  }
  const sheet = `<item type="document" title="Fact sheet condensed from the user's uploaded documents">\n${st!.text}\n</item>`;
  const rest = buildKnowledgeBase(notes(items)).replace('<knowledge_base>\n', '').replace('\n</knowledge_base>', '');
  const text = `<knowledge_base>\n${sheet}\n${notes(items).length ? rest + '\n' : ''}</knowledge_base>`;
  return { text, mode: 'digest', chars: text.length, buildMs, buildUsage };
}
