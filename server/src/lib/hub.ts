import type { IncomingMessage, Server } from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';

/**
 * WebSocket fan-out at /ws.
 * Client → server: {"type":"subscribe","runId":"run_x"} | {"type":"subscribe","runId":"*"} | {"type":"unsubscribe","runId":...}
 * Server → client: {"channel":"run","runId":..., "event":{...}} and {"channel":"global","event":{...}}
 *
 * Every connection remembers who opened it. Events that belong to a project (run progress, run summaries,
 * agent executions) only reach connections whose user can open that project, checked per message so a
 * revoked project stops streaming immediately.
 */
export interface HubAccess<C> {
  /** May this connection see events of this project? */
  canSee: (ctx: C, projectId: string) => boolean;
  /** Project a run belongs to (undefined: unknown run, nobody but unscoped connections sees it). */
  projectOfRun: (runId: string) => string | undefined;
}
export class Hub<C = unknown> {
  private wss?: WebSocketServer;
  private subs = new Map<WebSocket, Set<string>>();
  private ctx = new WeakMap<WebSocket, C>();
  private access?: HubAccess<C>;

  setAccess(a: HubAccess<C>) { this.access = a; }

  private allowed(ws: WebSocket, projectId: string | undefined) {
    if (!this.access) return true;
    if (projectId === undefined) return true;
    const c = this.ctx.get(ws);
    return c === undefined ? false : this.access.canSee(c, projectId);
  }

  /** `verify` decides whether a handshake is accepted (host/origin/auth); rejected ones get its status code. */
  attach(server: Server, verify?: (req: IncomingMessage) => { ok: boolean; status?: number; ctx?: C }) {
    const pending = new WeakMap<IncomingMessage, C>();
    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      verifyClient: verify ? (info, cb) => { const v = verify(info.req); if (v.ok && v.ctx !== undefined) pending.set(info.req, v.ctx); cb(v.ok, v.status); } : undefined,
    });
    this.wss.on('connection', (ws, req) => {
      this.subs.set(ws, new Set());
      const c = pending.get(req);
      if (c !== undefined) this.ctx.set(ws, c);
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
    const pid = this.access ? this.access.projectOfRun(runId) ?? '' : undefined;
    for (const [ws, set] of this.subs) {
      if (ws.readyState === WebSocket.OPEN && (set.has(runId) || set.has('*')) && this.allowed(ws, pid)) ws.send(msg);
    }
  }

  /** Broadcast; pass projectId for events that belong to one project. */
  global(event: Record<string, unknown>, projectId?: string) {
    const msg = JSON.stringify({ channel: 'global', event });
    for (const ws of this.subs.keys()) if (ws.readyState === WebSocket.OPEN && this.allowed(ws, projectId)) ws.send(msg);
  }

  /** Global event for the connections `pick` accepts (e.g. the recipients of a notification). */
  where(event: Record<string, unknown>, pick: (ctx: C | undefined) => boolean) {
    const msg = JSON.stringify({ channel: 'global', event });
    for (const ws of this.subs.keys()) {
      if (ws.readyState !== WebSocket.OPEN) continue;
      let ok = false;
      try { ok = pick(this.ctx.get(ws)); } catch { ok = false; }
      if (ok) ws.send(msg);
    }
  }
}

export const hub = new Hub<{ principal: { id?: string; name: string; role: string } | null }>();
