import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

/**
 * WebSocket fan-out at /ws.
 * Client → server: {"type":"subscribe","runId":"run_x"} | {"type":"subscribe","runId":"*"} | {"type":"unsubscribe","runId":...}
 * Server → client: {"channel":"run","runId":..., "event":{...}} and {"channel":"global","event":{...}}
 */
class Hub {
  private wss?: WebSocketServer;
  private subs = new Map<WebSocket, Set<string>>();

  /** `verify` decides whether a handshake is accepted (host/origin/auth); rejected ones get its status code. */
  attach(server: Server, verify?: (req: IncomingMessage) => { ok: boolean; status?: number }) {
    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      verifyClient: verify ? (info, cb) => { const v = verify(info.req); cb(v.ok, v.status); } : undefined,
    });
    this.wss.on('connection', (ws) => {
      this.subs.set(ws, new Set());
      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          const set = this.subs.get(ws)!;
          if (msg.type === 'subscribe' && typeof msg.runId === 'string') set.add(msg.runId);
          if (msg.type === 'unsubscribe' && typeof msg.runId === 'string') set.delete(msg.runId);
        } catch { /* ignore malformed */ }
      });
      ws.on('close', () => this.subs.delete(ws));
      ws.send(JSON.stringify({ channel: 'global', event: { type: 'hello', ts: Date.now() } }));
    });
  }

  run(runId: string, event: Record<string, unknown>) {
    const msg = JSON.stringify({ channel: 'run', runId, event });
    for (const [ws, set] of this.subs) {
      if (ws.readyState === WebSocket.OPEN && (set.has(runId) || set.has('*'))) ws.send(msg);
    }
  }

  global(event: Record<string, unknown>) {
    const msg = JSON.stringify({ channel: 'global', event });
    for (const ws of this.subs.keys()) if (ws.readyState === WebSocket.OPEN) ws.send(msg);
  }
}

export const hub = new Hub();
