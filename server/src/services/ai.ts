/**
 * Configurable AI providers (Claude, GitHub Copilot via GitHub Models, Gemini, Grok) for generating
 * specs server-side. Configuration lives in integrations (kind 'ai'); keys live in the encrypted
 * secrets vault. Every generated spec goes through the same guardrails as an imported one
 * (saveSpec: static checks → tsc → playwright --list); on rejection the issues are sent back to the
 * model for a bounded number of repair turns. Nothing is saved unless it passes.
 */
import Anthropic from '@anthropic-ai/sdk';
import {
  checkEndpoint, extractCode, geminiBody, MODEL_RE, openAiChatBody, parseGemini, parseOpenAiChat, providerById, PROVIDERS, repairPrompt, SYSTEM_PROMPT,
  type ChatTurn, type Completion, type ProviderDef,
} from '../lib/ai-providers';
import { authoringContext, authoringTask, type AuthoringTask } from './context';
import { saveSpec, STORY_KEY_RE } from './generated';
import { integrations, secrets } from './settings';

const MAX_TOKENS = 32_000;
const TIMEOUT_MS = 10 * 60_000;
const extraHosts = () => (process.env.TF_AI_EXTRA_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
/** Models that accept server-side refusal fallbacks ("default" routing). */
const FALLBACK_MODELS = new Set(['claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5']);

function settingsOf(p: ProviderDef) {
  const i = integrations.get(p.integrationId);
  const model = i?.settings?.model?.trim() || p.defaultModel;
  const endpoint = i?.settings?.endpoint?.trim() || p.defaultEndpoint;
  const secretKey = p.keyless ? '(none)' : p.secretKeys.find((k) => !!secrets.value(k));
  return { enabled: !!i?.enabled, isDefault: i?.settings?.isDefault === 'true', model, endpoint, secretKey };
}

export function listProviders() {
  return PROVIDERS.map((p) => {
    const s = settingsOf(p);
    return {
      id: p.id, name: p.name, integrationId: p.integrationId, enabled: s.enabled, isDefault: s.isDefault, model: s.model,
      endpoint: p.protocol === 'anthropic' ? undefined : s.endpoint, keyConfigured: !!s.secretKey, secretKey: p.keyless ? undefined : s.secretKey ?? p.secretKeys[0], keyless: !!p.keyless,
      keyHelp: p.keyHelp, ready: s.enabled && !!s.secretKey,
    };
  });
}

/** Admin update of one provider; keeps exactly one default among enabled providers. */
export function configureProvider(id: string, patch: { enabled?: boolean; model?: string; endpoint?: string; isDefault?: boolean }) {
  const p = providerById(id);
  if (!p) throw new Error(`Unknown AI provider "${id}"`);
  const settings: Record<string, string> = {};
  if (patch.model !== undefined) {
    const m = String(patch.model).trim();
    if (m && !MODEL_RE.test(m)) throw new Error('Model id may contain letters, digits and . / : @ _ - only');
    settings.model = m;
  }
  if (patch.endpoint !== undefined && p.protocol !== 'anthropic') {
    const e = String(patch.endpoint).trim();
    settings.endpoint = e ? checkEndpoint(e, extraHosts(), { allowLoopbackHttp: !!p.keyless }) : '';
  }
  if (patch.isDefault) {
    for (const other of PROVIDERS) if (other.id !== id) integrations.update(other.integrationId, { settings: { isDefault: 'false' } });
    settings.isDefault = 'true';
  } else if (patch.isDefault === false) settings.isDefault = 'false';
  integrations.update(p.integrationId, { ...(patch.enabled !== undefined ? { enabled: !!patch.enabled } : {}), settings });
  return listProviders().find((x) => x.id === id)!;
}

function resolve(id?: string) {
  const list = listProviders();
  const pick = id ? list.find((p) => p.id === id) : list.find((p) => p.ready && p.isDefault) ?? list.find((p) => p.ready);
  if (!pick) throw new Error(id ? `Unknown AI provider "${id}"` : 'No AI provider is ready. An admin enables one and adds its key under Settings › AI accounts.');
  if (!pick.enabled) throw new Error(`${pick.name} is disabled. An admin can enable it under Settings › AI accounts.`);
  if (!pick.keyConfigured) throw new Error(`${pick.name} has no API key. Add secret ${pick.secretKey} under Secrets.`);
  return providerById(pick.id)!;
}

// ── Provider calls ────────────────────────────────────────────────────
async function callClaude(model: string, key: string, context: string, turns: ChatTurn[], system = SYSTEM_PROMPT): Promise<Completion> {
  const client = new Anthropic({ apiKey: key, timeout: TIMEOUT_MS });
  // The contract + framework API is identical for every request: cache it.
  const messages: Anthropic.Beta.BetaMessageParam[] = turns.map((t, i) => (i === 0 && t.role === 'user' && context
    ? { role: 'user', content: [{ type: 'text', text: context, cache_control: { type: 'ephemeral' } }, { type: 'text', text: t.content }] }
    : { role: t.role, content: t.content }));
  const fallback = FALLBACK_MODELS.has(model);
  const stream = client.beta.messages.stream({
    model,
    max_tokens: MAX_TOKENS,
    system,
    thinking: { type: 'adaptive' },
    output_config: { effort: 'high' },
    messages,
    ...(fallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
  });
  let msg: Anthropic.Beta.BetaMessage;
  try {
    msg = await stream.finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error('Anthropic rejected the API key (ANTHROPIC_API_KEY)');
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error(`Anthropic: this key cannot use ${model}`);
    if (e instanceof Anthropic.NotFoundError) throw new Error(`Anthropic: model "${model}" not found`);
    if (e instanceof Anthropic.RateLimitError) throw new Error('Anthropic rate limit reached; try again shortly');
    if (e instanceof Anthropic.APIError) throw new Error(`Anthropic API error ${e.status ?? ''}: ${e.message}`);
    throw e;
  }
  if (msg.stop_reason === 'refusal') throw new Error(`Claude declined this request${msg.stop_details && 'category' in msg.stop_details && msg.stop_details.category ? ` (${msg.stop_details.category})` : ''}`);
  const text = msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  return { text, model: msg.model, stop: msg.stop_reason ?? undefined, usage: { input: msg.usage.input_tokens, output: msg.usage.output_tokens } };
}

async function httpJson(url: string, headers: Record<string, string>, body: unknown, who: string) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  if (!res.ok) {
    const msg = json?.error?.message ?? json?.message ?? text.slice(0, 300);
    if (res.status === 401 || res.status === 403) throw new Error(`${who} rejected the API key (${res.status}): ${msg}`);
    if (res.status === 404) throw new Error(`${who}: model or endpoint not found (404): ${msg}`);
    if (res.status === 429) throw new Error(`${who} rate limit reached (429); try again shortly`);
    throw new Error(`${who} error ${res.status}: ${msg}`);
  }
  return json;
}

async function complete(p: ProviderDef, context: string, turns: ChatTurn[], system = SYSTEM_PROMPT, json = false): Promise<Completion> {
  const s = settingsOf(p);
  const key = p.keyless ? '' : secrets.value(s.secretKey!);
  if (p.protocol === 'anthropic') return callClaude(s.model, key, context, turns, system);
  const withContext = turns.map((t, i) => (i === 0 && context ? { ...t, content: `${context}\n${t.content}` } : t));
  const endpoint = checkEndpoint(s.endpoint!, extraHosts(), { allowLoopbackHttp: !!p.keyless });
  if (p.protocol === 'gemini') {
    const url = `${endpoint.replace(/\/+$/, '')}/models/${encodeURIComponent(s.model)}:generateContent`;
    return parseGemini(await httpJson(url, { 'x-goog-api-key': key }, geminiBody(system, withContext, MAX_TOKENS), p.name), s.model);
  }
  const headers: Record<string, string> = p.keyless ? {} : p.auth === 'api-key' ? { 'api-key': key } : { authorization: `Bearer ${key}` };
  if (p.id === 'openrouter') { headers['http-referer'] = 'https://testforge.local'; headers['x-title'] = 'TestForge QA'; }
  if (p.id === 'copilot') { headers.accept = 'application/vnd.github+json'; headers['x-github-api-version'] = '2022-11-28'; }
  return parseOpenAiChat(await httpJson(endpoint, headers, openAiChatBody(s.model, system, withContext, MAX_TOKENS, json && !!p.keyless), p.name), s.model);
}

/** One-shot completion with a caller-supplied system prompt. Every caller expects one JSON object back (test cases, test plans, healing); local models are held to that with JSON mode. */
export async function completeWith(providerId: string | undefined, system: string, prompt: string) {
  const p = resolve(providerId);
  const out = await complete(p, '', [{ role: 'user', content: prompt }], system, true);
  if (out.stop === 'max_tokens' || out.stop === 'length' || out.stop === 'MAX_TOKENS') throw new Error(`${p.name} ran out of output tokens`);
  return { ...out, provider: p.id, providerName: p.name };
}

/** Cheap connectivity check used by the integration dialog. */
export async function testProvider(id: string) {
  const p = resolve(id);
  const t0 = Date.now();
  const out = await complete(p, '', [{ role: 'user', content: 'Reply with exactly: OK' }]);
  return { ok: /ok/i.test(out.text), reply: out.text.trim().slice(0, 80), model: out.model, ms: Date.now() - t0 };
}

export interface GenerateInput extends AuthoringTask { provider?: string; name: string; overwrite?: boolean; maxAttempts?: number }

/** Generate → validate → repair loop. Returns the saved result or the last rejection. */
export async function generateSpec(input: GenerateInput, actor: string) {
  const story = String(input.story ?? '').toUpperCase();
  if (!STORY_KEY_RE.test(story)) throw new Error('Story key must look like CHK-101');
  if (!input.criteria || String(input.criteria).trim().length < 10) throw new Error('Describe the acceptance criteria (at least a sentence)');
  if (String(input.criteria).length > 20_000) throw new Error('Acceptance criteria are too long (20,000 characters max)');
  const p = resolve(input.provider);
  const attempts = Math.min(3, Math.max(1, Number(input.maxAttempts ?? 3)));
  const context = authoringContext();
  const turns: ChatTurn[] = [{ role: 'user', content: authoringTask({ ...input, story }) }];
  const log: { attempt: number; ok: boolean; errors: number; model: string; usage?: Completion['usage'] }[] = [];
  let last: Awaited<ReturnType<typeof saveSpec>> | undefined;
  let code = '';
  for (let n = 1; n <= attempts; n++) {
    const out = await complete(p, context, turns);
    if (out.stop === 'max_tokens' || out.stop === 'length' || out.stop === 'MAX_TOKENS') throw new Error(`${p.name} ran out of output tokens; narrow the acceptance criteria`);
    code = extractCode(out.text);
    // A rejected attempt is rolled back, so every attempt sees the same file state as the first.
    last = await saveSpec({ storyKey: story, name: input.name, source: code, overwrite: input.overwrite });
    log.push({ attempt: n, ok: last.ok, errors: last.issues.filter((i) => i.level === 'error').length, model: out.model, usage: out.usage });
    if (last.ok) break;
    turns.push({ role: 'assistant', content: out.text }, { role: 'user', content: repairPrompt(last.issues) });
  }
  return { provider: p.id, providerName: p.name, actor, attempts: log, ...last!, source: last!.ok ? undefined : code };
}

/** Multi-turn chat with a caller-supplied system prompt (the in-app assistant). */
export async function chatWith(providerId: string | undefined, system: string, turns: ChatTurn[]) {
  const p = resolve(providerId);
  const out = await complete(p, '', turns, system);
  return { ...out, provider: p.id, providerName: p.name };
}
