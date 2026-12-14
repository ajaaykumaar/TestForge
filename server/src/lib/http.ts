import type { NextFunction, Request, Response } from 'express';
import type { Principal } from './security';

export class HttpError extends Error { constructor(public status: number, message: string) { super(message); } }

type Handler = (req: Request, res: Response) => unknown;
/** Async handler → JSON. Thrown HttpError keeps its status; "not found" → 404; anything else → 400. */
export const h = (fn: Handler) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    const err = e as Error & { status?: number };
    const status = typeof err.status === 'number' ? err.status : /not found/i.test(err.message) ? 404 : 400;
    if (!res.headersSent) res.status(status).json({ error: err.message });
    else next(err);
  }
};

export const principal = (res: Response) => (res.locals.principal as Principal | null) ?? null;
export const actorName = (res: Response) => principal(res)?.name ?? 'local';
