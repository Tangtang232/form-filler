// ---------- Knowledge base ----------
export type KbItemType = 'document' | 'note';

export interface KbItem {
  id: string;
  type: KbItemType;
  title: string;
  content: string; // extracted / user-entered plain text
  tags: string[];
  fileName?: string;
  fileType?: string;
  createdAt: number;
  updatedAt: number;
}

// ---------- Settings ----------
export type ApiFormat = 'openai' | 'anthropic';

/** One LLM connection: works for the company gateway, OpenAI-compatible services and Anthropic. */
export interface LlmConfig {
  /** Base URL (…/v1) or a full endpoint; the path is completed for the format. */
  url: string;
  apiKey: string;
  model: string;
  /** auto = Anthropic format for claude-* models / api.anthropic.com, otherwise OpenAI format. */
  format: 'auto' | ApiFormat;
  /** Header that carries the key. Empty = auto (x-api-key for api.anthropic.com, otherwise Authorization: Bearer). */
  authHeader: string;
  /** Extra request headers as a JSON object string. */
  extraHeaders: string;
  effort: Effort;
}
export type Lang = 'zh' | 'en';
export type Effort = 'default' | 'low' | 'medium' | 'high';

export interface Settings {
  llm: LlmConfig;
  language: Lang;
  showFab: boolean;
  highlight: boolean;
  /** auto: send a condensed digest of large documents; full: always send all raw text */
  kbMode: "auto" | "full";
}

// ---------- Form scanning ----------
export type FieldKind =
  | 'text'
  | 'textarea'
  | 'select'
  | 'radio'
  | 'checkbox'
  | 'checkboxGroup'
  | 'combobox'
  | 'listboxButton'
  | 'contenteditable'
  // component-library widgets (Ant Design / Arco / Element / iView)
  | 'dropdown'
  | 'cascader'
  | 'date'
  | 'dateRange';

export interface FieldInfo {
  id: string;
  kind: FieldKind;
  label: string;
  section?: string;
  inputType?: string;
  name?: string;
  placeholder?: string;
  required?: boolean;
  options?: string[];
  currentValue?: string;
  maxLength?: number;
  /** help text shown with the field (e.g. "无准确的毕业时间可填写预计毕业时间") */
  hint?: string;
  /** validation message the page currently shows for the field (e.g. "请输入正确的邮箱") */
  error?: string;
  /** the user typed / picked this value by hand — never overwrite it */
  userEdited?: boolean;
}

export interface AddButtonInfo {
  id: string;
  text: string;
  section?: string;
}

export interface FrameScan {
  url: string;
  title: string;
  lang: string;
  fields: FieldInfo[];
  addButtons: AddButtonInfo[];
}

// ---------- LLM plan ----------
export interface FillPlan {
  fills: { id: string; value: string }[];
  clicks: { id: string; times: number }[];
  /** how many entries the knowledge base has for each repeatable section (keyed by section heading) */
  counts: { section: string; entries: number }[];
}

export interface FillOutcome {
  id: string;
  ok: boolean;
  value?: string;
  reason?: string;
}

// ---------- Report ----------
export interface FillReport {
  status: 'running' | 'done' | 'error';
  url: string;
  startedAt: number;
  finishedAt?: number;
  stage?: string;
  filled: { label: string; value: string }[];
  failed: { label: string; value: string; reason: string; id?: string }[];
  /** id = frame~field id, so the user's own answers can be read back later */
  skipped: { label: string; required?: boolean; id?: string; section?: string }[];
  error?: string;
  /** tokens used by this fill (when the API reports them) */
  usage?: { input: number; output: number; cached: number };
}

// ---------- Messages ----------
export type Msg =
  | { type: 'ping' }
  | { type: 'scan' }
  | { type: 'diagnose' }
  | { type: 'diagnoseTab'; tabId: number }
  | { type: 'fill'; fills: { id: string; value: string }[]; highlight: boolean }
  | { type: 'click'; clicks: { id: string; times: number }[] }
  | { type: 'startFill'; tabId?: number }
  | { type: 'fieldCount'; count: number }
  | { type: 'setFab'; visible: boolean }
  | { type: 'fillProgress'; report: FillReport }
  | { type: 'testLLM'; settings: Settings }
  | { type: 'listModels'; settings: Settings }
  | { type: 'kbStatus'; start: boolean }
  | { type: 'learnCollect'; tabId?: number }
  | { type: 'markTodo'; ids: string[] }
  | { type: 'learnSave'; entries: LearnEntry[] };

/** A value the user typed by hand into a field the knowledge base couldn't answer. */
export interface LearnEntry {
  label: string;
  section?: string;
  value: string;
}
