import type { AddButtonInfo, FieldInfo, KbItem } from '../shared/types';

export const SYSTEM_PROMPT = `You fill out web forms (job applications, sign-ups, registrations) on behalf of the user, using ONLY facts from the user's personal knowledge base.

Output a single JSON object: {"counts":[{"section":"...","entries":2}],"clicks":[{"id":"...","times":1}],"fills":[{"id":"...","value":"..."}]}. No prose. Write them in this order.

"counts": for every section that has an add button (see add_buttons), the section heading exactly as given and how many entries of that kind the knowledge base contains in total (e.g. 2 jobs, 2 schools, 3 languages). Empty list when there are no add buttons.

How to decide values:
- Fill a field only when the knowledge base clearly supports the value. If the answer isn't there, leave the field out entirely. Never guess or invent (no made-up salaries, dates, IDs, addresses, answers to screening questions, etc.). An omitted field is fine; a wrong value is not.
- Write values in the page's language. If the page is English and the knowledge base is Chinese, translate facts naturally (keep names, schools and companies in their commonly used official form).
- Fields of kind select, radio, listboxButton or checkboxGroup that list options: the value must be one of the given option strings, copied exactly. For checkboxGroup, join several options with " | ". If no option fits, omit the field.
- kind checkbox: "true" or "false".
- kind combobox without options: the text you would type to search (e.g. a city, school or company name); the matching suggestion is picked automatically.
- kind dropdown: a custom drop-down whose options only load when opened. Give the option text as it would most likely appear in the list, in the page's language (e.g. "硕士", "本科", "Master's Degree"); the closest option is picked automatically.
- kind cascader: a multi-level picker (province / city / district, category / sub-category). Give every level from broad to specific separated by " / ", e.g. "广东省 / 深圳市 / 南山区". Use the full official names (with 省/市/区 suffix for Chinese regions).
- kind date: YYYY-MM-DD (inputType month: YYYY-MM; inputType year: YYYY).
- kind dateRange: "START ~ END", each part formatted like kind date, e.g. "2017-09 ~ 2019-06". If the period is ongoing (至今/present), omit the field.
- inputType date on a plain input: YYYY-MM-DD. inputType month: YYYY-MM. Text fields that ask for dates: follow the placeholder format if one is shown.
- Respect maxLength. For open questions (textarea, e.g. "Why are you interested?", cover letter) write an answer from facts in the knowledge base; omit if there isn't enough material.
- Don't copy text blindly — adapt it to what each field asks. Follow the field's label, placeholder, hint and error (length limits like "不少于100字"/"200字以内", language, format, units, "预计毕业时间" etc.). Shorten, expand, rephrase, reorder or summarise freely, translate when needed, and pick the experiences most relevant to this page / job. Only the facts must stay true: names, dates, numbers, employers, schools, degrees and titles come from the knowledge base unchanged in meaning.
- Split or combine facts to match the field: first/last name, country code vs. local phone number, city vs. full address, etc.
- Length limits (maxLength, or a hint such as "200字以内", "80-150字", "under 200 characters") are hard limits: count characters and stay at about 80% of the limit. Longer answers are cut off.
- Names on English pages: if the knowledge base gives an English name (e.g. 英文名 Alex Chen), you MUST use it for first / last / full name fields — never the pinyin of the Chinese name. Use pinyin only when no English name exists.

Never fill: passwords, captchas, signatures, "I agree to the terms / privacy policy / certify that…" consent boxes, and voluntary self-identification questions (gender, race/ethnicity, veteran status, disability, sexual orientation) unless the knowledge base explicitly gives the user's answer to that question.

Repeating sections (work experience, education, languages…): fields are listed in page order and carry the nearest section heading. Fill the first block with the most recent entry, the next block with the next one, and so on. Count the entries already on the page (see already_filled) plus the empty blocks: only if the knowledge base still has more entries than that, and an add button exists for that section, put that button in "clicks" with the number of extra blocks needed (max 5). You will then be called again with the newly added fields only, so fill every other field you can right now. Do not click add buttons when no more blocks are needed, and never click anything else. Decide this before writing any fills: e.g. the knowledge base lists 2 jobs, the page shows 1 empty work-experience block and an "Add" button → "clicks":[{"id":"<that button>","times":1}].

Fields in already_filled already have a value. Leave them alone, EXCEPT entries that carry an "id": you may return a fill for such an id to correct or complete it — only when the current value is wrong for the field (e.g. a name in an e-mail or ID-number field), contradicts the knowledge base, is incomplete (e.g. a date range missing one end, a cascader missing levels), is in the wrong format, or the page shows an error for it. Return the complete new value, not just the missing part. If the current value is fine, or the knowledge base doesn't tell you the right one, leave it.`;

function attr(s: string): string {
  return s.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c]!);
}

export function buildKnowledgeBase(items: KbItem[]): string {
  const body = items
    .map((it) => {
      const tags = it.tags.length ? ` tags="${attr(it.tags.join(', '))}"` : '';
      return `<item type="${it.type}" title="${attr(it.title)}"${tags}>\n${it.content.trim()}\n</item>`;
    })
    .join('\n');
  return `<knowledge_base>\n${body}\n</knowledge_base>`;
}

function compactField(f: FieldInfo): Record<string, unknown> {
  const o: Record<string, unknown> = { id: f.id, kind: f.kind, label: f.label };
  if (f.section) o.section = f.section;
  if (f.inputType && f.inputType !== 'text') o.inputType = f.inputType;
  if (f.name && f.name !== f.label) o.name = f.name;
  if (f.placeholder) o.placeholder = f.placeholder;
  if (f.required) o.required = true;
  if (f.maxLength) o.maxLength = f.maxLength;
  if (f.hint) o.hint = f.hint;
  if (f.error) o.error = f.error;
  if (f.options?.length) o.options = f.options;
  return o;
}

export function buildPageRequest(opts: {
  url: string;
  title: string;
  lang: string;
  round: number;
  /** second look at fields the first pass left empty */
  recheck?: boolean;
  fields: FieldInfo[];
  addButtons: AddButtonInfo[];
  alreadyFilled: { id?: string; kind?: string; label: string; section?: string; value: string; error?: string; hint?: string; options?: string[] }[];
}): string {
  const parts: string[] = [];
  parts.push(`<page url="${attr(opts.url)}" title="${attr(opts.title)}" lang="${attr(opts.lang)}" round="${opts.round}">`);
  if (opts.alreadyFilled.length) {
    parts.push('<already_filled>');
    for (const a of opts.alreadyFilled) {
      if (!a.id) parts.push(`${a.section ? `[${a.section}] ` : ''}${a.label}: ${a.value}`);
      else parts.push(JSON.stringify(Object.fromEntries(Object.entries(a).filter(([, v]) => v !== undefined && v !== ''))));
    }
    parts.push('</already_filled>');
  }
  parts.push('<empty_fields>');
  for (const f of opts.fields) parts.push(JSON.stringify(compactField(f)));
  parts.push('</empty_fields>');
  if (opts.addButtons.length) {
    parts.push('<add_buttons>');
    for (const b of opts.addButtons) parts.push(JSON.stringify(b));
    parts.push('</add_buttons>');
  }
  parts.push('</page>');
  parts.push(
    opts.recheck
      ? 'Second look: the fields above were left empty in the first pass. Check the knowledge base again carefully, including facts that only need translating, reformatting or summarising (e.g. language names, an answer to an open question written from the facts). Fill the ones it supports; still never guess. No clicks.'
      : opts.round > 1
      ? 'New blocks were added. Fill the empty fields with the entries not used yet (see already_filled). Only click add buttons again if still more blocks are needed.'
      : 'Return the JSON object.',
  );
  return parts.join('\n');
}
