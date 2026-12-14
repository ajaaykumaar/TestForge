import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { WebSocket } from 'ws';
import { Hub } from '../src/lib/hub';

test('live events reach only connections that can open the project', async () => {
  const hub = new Hub<{ user: string }>();
  const access: Record<string, string[]> = { alice: ['web'], bob: ['android'] };
  hub.setAccess({ canSee: (c, pid) => access[c.user].includes(pid), projectOfRun: (id) => ({ run_web001: 'web', run_and001: 'android' } as Record<string, string>)[id] });
  const server = http.createServer();
  hub.attach(server, (req) => ({ ok: true, ctx: { user: new URL(req.url!, 'http://x').searchParams.get('u')! } }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  const connect = (u: string) => new Promise<{ ws: WebSocket; got: string[] }>((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?u=${u}`);
    const got: string[] = [];
    ws.on('message', (m) => { const e = JSON.parse(String(m)); if (e.event.type !== 'hello') got.push(e.channel === 'run' ? `run:${e.runId}` : `${e.event.type}:${e.event.p ?? '-'}`); });
    ws.on('open', () => { ws.send(JSON.stringify({ type: 'subscribe', runId: '*' })); setTimeout(() => resolve({ ws, got }), 50); });
  });
  const a = await connect('alice');
  const b = await connect('bob');
  hub.global({ type: 'run:summary', p: 'web' }, 'web');
  hub.global({ type: 'run:summary', p: 'android' }, 'android');
  hub.global({ type: 'notification:new' });
  hub.run('run_web001', { type: 'step' });
  hub.run('run_and001', { type: 'step' });
  hub.run('run_unknown', { type: 'step' });
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(a.got, ['run:summary:web', 'notification:new:-', 'run:run_web001']);
  assert.deepEqual(b.got, ['run:summary:android', 'notification:new:-', 'run:run_and001']);
  a.ws.close(); b.ws.close();
  await new Promise((r) => server.close(r));
});
