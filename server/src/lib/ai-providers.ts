/**
 * AI provider catalogue and the pure parts of talking to them (request bodies, response parsing,
 * code extraction). The I/O lives in services/ai.ts.
 *
 * Claude goes through the official Anthropic SDK. GitHub Copilot (GitHub Models) and xAI Grok expose
 * OpenAI-compatible chat-completions endpoints; Gemini uses generateContent.
 */
export type ProviderId = 'claude' | 'copilot' | 'gemini' | 'grok';
export type Protocol = 'anthropic' | 'openai-chat' | 'gemini';

export interface ProviderDef {
  id: ProviderId;
  integrationId: string;
  name: string;
  protocol: Protocol;
  /** Secrets tried in order; the first one present is used. */
  secretKeys: string[];
  defaultModel: string;
  defaultEndpoint?: string;
  keyHelp: string;
}

export const PROVIDERS: ProviderDef[] = [
  {
    id: 'claude', integrationId: 'ai-claude', name: 'Claude (Anthropic)', protocol: 'anthropic',
    secretKeys: ['ANTHROPIC_API_KEY'], defaultModel: 'claude-opus-5-5',
    keyHelp: 'Secret ANTHROPIC_API_KEY: an API key from console.anthropic.com → API keys.',
  },
  {
    id: 'copilot', integrationId: 'ai-copilot', name: 'GitHub Copilot (GitHub Models)', protocol: 'openai-chat',
    secretKeys: ['GITHUB_MODELS_TOKEN', 'GITHUB_TOKEN'], defaultModel: 'openai/gpt-4.1', defaultEndpoint: 'https://models.github.ai/inference/chat/completions',
    keyHelp: 'Secret GITHUB_MODELS_TOKEN: a GitHub token with the "Models: read" permission (falls back to GITHUB_TOKEN). Uses the models available to your Copilot/GitHub plan.',
  },
  {
    id: 'gemini', integrationId: 'ai-gemini', name: 'Google Gemini', protocol: 'gemini',
    secretKeys: ['GEMINI_API_KEY'], defaultModel: 'gemini-2.5-pro', defaultEndpoint: 'https://generativelanguage.googleapis.com/v1beta',
    keyHelp: 'Secret GEMINI_API_KEY: a key from Google AI Studio (aistudio.google.com → Get API key).',
  },
  {
    id: 'grok', integrationId: 'ai-grok', name: 'xAI Grok', protocol: 'openai-chat',
    secretKeys: ['XAI_API_KEY'], defaultModel: 'grok-4', defaultEndpoint: 'https://api.x.ai/v1/chat/completions',
    keyHelp: 'Secret XAI_API_KEY: a key from console.x.ai.',
  },
];

export const providerById = (id: string) => PROVIDERS.find((p) => p.id === id);
export const providerByIntegration = (id: string) => PROVIDERS.find((p) => p.integrationId === id);

const ALLOWED_HOSTS = ['models.github.ai', 'models.inference.ai.azure.com', 'api.x.ai', 'generativelanguage.googleapis.com', 'api.anthropic.com'];
/** Endpoints are admin-configurable; keep them on HTTPS and on the providers' own hosts so keys can't be sent elsewhere. */
export function checkEndpoint(url: string, extraHosts: string[] = []) {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error(`Endpoint is not a URL: ${url}`); }
  if (u.protocol !== 'https:') throw new Error('Endpoint must use https://');
  if (![...ALLOWED_HOSTS, ...extraHosts].includes(u.hostname)) throw new Error(`Endpoint host ${u.hostname} is not an allowed AI provider host (${ALLOWED_HOSTS.join(', ')}); add it to TF_AI_EXTRA_HOSTS to allow it`);
  return u.toString();
}

export const MODEL_RE = /^[\w./:@-]{1,100}$/;

export const SYSTEM_PROMPT = [
  'You write Playwright TypeScript spec files for the TestForge framework.',
  'Follow the authoring contract in the user message exactly: framework fixtures and page objects, the required tags, web-first assertions, no hard waits, no hard-coded credentials or absolute URLs.',
  'Reply with the complete contents of ONE .spec.ts file in a single ```ts code block and nothing else.',
].join(' ');

export interface ChatTurn { role: 'user' | 'assistant'; content: string }

export function openAiChatBody(model: string, system: string, turns: ChatTurn[], maxTokens: number) {
  return { model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, ...turns] };
}

export function geminiBody(system: string, turns: ChatTurn[], maxTokens: number) {
  return {
    systemInstruction: { parts: [{ text: system }] },
    contents: turns.map((t) => ({ role: t.role === 'assistant' ? 'model' : 'user', parts: [{ text: t.content }] })),
    generationConfig: { maxOutputTokens: maxTokens },
  };
}

export interface Completion { text: string; model: string; stop?: string; usage?: { input?: number; output?: number } }

export function parseOpenAiChat(json: any, model: string): Completion {
  const choice = json?.choices?.[0];
  if (!choice) throw new Error(`Provider returned no choices${json?.error?.message ? `: ${json.error.message}` : ''}`);
  const content = choice.message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: any) => c?.text ?? '').join('') : '';
  return { text, model: json.model ?? model, stop: choice.finish_reason, usage: { input: json.usage?.prompt_tokens, output: json.usage?.completion_tokens } };
}

export function parseGemini(json: any, model: string): Completion {
  const cand = json?.candidates?.[0];
  if (!cand) {
    const blocked = json?.promptFeedback?.blockReason;
    throw new Error(blocked ? `Gemini blocked the prompt (${blocked})` : 'Gemini returned no candidates');
  }
  const text = (cand.content?.parts ?? []).map((p: any) => (p.thought ? '' : p.text ?? '')).join('');
  return { text, model: json.modelVersion ?? model, stop: cand.finishReason, usage: { input: json.usageMetadata?.promptTokenCount, output: json.usageMetadata?.candidatesTokenCount } };
}

/** Pulls the spec out of a reply: the largest ts/typescript fenced block, else any fenced block, else the raw text. */
export function extractCode(reply: string) {
  const blocks = [...reply.matchAll(/```([\w-]*)\s*\n([\s\S]*?)```/g)].map((m) => ({ lang: m[1].toLowerCase(), code: m[2] }));
  const ts = blocks.filter((b) => ['ts', 'typescript', 'tsx'].includes(b.lang));
  const pick = (ts.length ? ts : blocks).sort((a, b) => b.code.length - a.code.length)[0];
  return (pick ? pick.code : reply).trim() + '\n';
}

/** Feedback for a repair turn, built from validation issues. */
export function repairPrompt(issues: { level: string; rule: string; message: string; line?: number }[]) {
  const errors = issues.filter((i) => i.level === 'error');
  return `The spec was rejected by TestForge validation. Fix every error below and reply with the complete corrected file in one \`\`\`ts block.\n\n${errors.map((i) => `- [${i.rule}]${i.line ? ` line ${i.line}` : ''}: ${i.message}`).join('\n')}`;
}
