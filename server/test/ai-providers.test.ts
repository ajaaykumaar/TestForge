import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEndpoint, extractCode, geminiBody, openAiChatBody, parseGemini, parseOpenAiChat, PROVIDERS, repairPrompt } from '../src/lib/ai-providers';
import { requiredPermission } from '../src/lib/security';
import { parseActions } from '../src/services/assistant';

test('providers: hosted ones need a key, Ollama is keyless', () => {
  assert.deepEqual(PROVIDERS.map((p) => p.id), ['claude', 'copilot', 'gemini', 'grok', 'openai', 'azure-openai', 'mistral', 'openrouter', 'ollama']);
  assert.equal(PROVIDERS[0].defaultModel, 'claude-opus-5-5');
  for (const p of PROVIDERS) assert.ok(p.defaultModel && (p.keyless || (p.secretKeys.length && p.keyHelp)));
});

test('azure, loopback and placeholder endpoints', () => {
  assert.doesNotThrow(() => checkEndpoint('https://acme.openai.azure.com/openai/deployments/gpt/chat/completions?api-version=2024-10-21'));
  assert.throws(() => checkEndpoint('https://YOUR-RESOURCE.openai.azure.com/openai/x'));
  assert.throws(() => checkEndpoint('http://127.0.0.1:11434/v1/chat/completions'), /https/);
  assert.doesNotThrow(() => checkEndpoint('http://127.0.0.1:11434/v1/chat/completions', [], { allowLoopbackHttp: true }));
  assert.throws(() => checkEndpoint('http://10.0.0.5:11434/v1', [], { allowLoopbackHttp: true }));
  assert.throws(() => checkEndpoint('https://user:pw@api.openai.com/v1'));
});

test('assistant actions are parsed, validated and stripped from the text', () => {
  const reply = 'Rerun it.\n```tf-action\n{"type":"run","tcIds":["ACME-TC-0001","nope; rm"],"label":"Rerun"}\n```\n```tf-action\n{"type":"navigate","path":"javascript:alert(1)"}\n```\n```tf-action\n{"type":"heal","runId":"run_abc123","testId":"t1"}\n```\n```tf-action\nnot json\n```';
  const out = parseActions(reply);
  assert.equal(out.text.trim(), 'Rerun it.');
  assert.deepEqual(out.actions.map((a) => a.type), ['run', 'heal']);
  assert.deepEqual((out.actions[0] as { tcIds: string[] }).tcIds, ['ACME-TC-0001']);
});

test('extractCode prefers the largest ts block and falls back to raw text', () => {
  const reply = 'Here you go:\n```json\n{"a":1}\n```\n```ts\nimport { test } from "../../../fixtures";\ntest("x", async () => {});\n```\nDone.';
  assert.match(extractCode(reply), /^import \{ test \}/);
  assert.ok(!extractCode(reply).includes('Done.'));
  assert.equal(extractCode('test("raw", () => {})'), 'test("raw", () => {})\n');
});

test('endpoints must be https on provider hosts', () => {
  assert.equal(checkEndpoint('https://api.x.ai/v1/chat/completions'), 'https://api.x.ai/v1/chat/completions');
  assert.throws(() => checkEndpoint('http://api.x.ai/v1'), /https/);
  assert.throws(() => checkEndpoint('https://evil.example.com/v1'), /not an allowed AI provider host/);
  assert.doesNotThrow(() => checkEndpoint('https://ai.corp.example/v1', ['ai.corp.example']));
});

test('request bodies and response parsing', () => {
  const turns = [{ role: 'user' as const, content: 'hi' }, { role: 'assistant' as const, content: 'yo' }];
  assert.equal(openAiChatBody('grok-4', 'sys', turns, 100).messages[0].role, 'system');
  assert.equal('response_format' in openAiChatBody('grok-4', 'sys', turns, 100), false);
  assert.deepEqual(openAiChatBody('qwen2.5:3b', 'sys', turns, 100, true).response_format, { type: 'json_object' });
  assert.deepEqual(geminiBody('sys', turns, 100).contents.map((c) => c.role), ['user', 'model']);
  const oa = parseOpenAiChat({ model: 'grok-4', choices: [{ message: { content: '```ts\nx\n```' }, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3 } }, 'grok-4');
  assert.equal(oa.stop, 'stop');
  assert.equal(oa.usage?.output, 3);
  assert.throws(() => parseOpenAiChat({ error: { message: 'bad key' } }, 'm'), /bad key/);
  const g = parseGemini({ candidates: [{ content: { parts: [{ text: 'thinking', thought: true }, { text: 'answer' }] }, finishReason: 'STOP' }] }, 'gemini');
  assert.equal(g.text, 'answer');
  assert.throws(() => parseGemini({ promptFeedback: { blockReason: 'SAFETY' } }, 'gemini'), /SAFETY/);
});

test('repair prompt lists only errors', () => {
  const p = repairPrompt([{ level: 'error', rule: 'no-hard-wait', message: 'no waits', line: 7 }, { level: 'warning', rule: 'tc', message: 'add TC' }]);
  assert.match(p, /\[no-hard-wait\] line 7: no waits/);
  assert.ok(!p.includes('add TC'));
});

test('generation needs runner; configuring providers needs admin', () => {
  assert.equal(requiredPermission('GET', '/api/ai/providers'), 'view');
  assert.equal(requiredPermission('GET', '/api/ai/prompt'), 'view');
  assert.equal(requiredPermission('POST', '/api/ai/generate'), 'run');
  assert.equal(requiredPermission('PATCH', '/api/ai/providers/claude'), 'admin');
  assert.equal(requiredPermission('POST', '/api/ai/providers/claude/test'), 'admin');
});
