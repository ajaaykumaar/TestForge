import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkEndpoint, extractCode, geminiBody, openAiChatBody, parseGemini, parseOpenAiChat, PROVIDERS, repairPrompt } from '../src/lib/ai-providers';
import { requiredPermission } from '../src/lib/security';

test('four providers, each with a key and a default model', () => {
  assert.deepEqual(PROVIDERS.map((p) => p.id), ['claude', 'copilot', 'gemini', 'grok']);
  assert.equal(PROVIDERS[0].defaultModel, 'claude-opus-5-5');
  for (const p of PROVIDERS) assert.ok(p.secretKeys.length && p.defaultModel && p.keyHelp);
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
