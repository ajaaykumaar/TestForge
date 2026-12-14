/**
 * Worker → reporter → server live channel.
 *
 * Workers write marker-prefixed JSON lines to stdout; Playwright forwards worker stdout to the
 * reporter's onStdOut(chunk, test), where stream-reporter re-emits them with test identity.
 * Disabled (no-op) unless the run was started by the control plane (TF_STREAM=1), so CLI output stays clean.
 */
import { env } from '../config/env';

export const TF_MARKER = '@@tf@@';

export type ChannelEvent =
  | { type: 'console'; level: string; text: string; location?: string; ts: number }
  | { type: 'network'; method: string; url: string; status: number | null; ms: number | null; resourceType: string; failure?: string; ts: number }
  | { type: 'pageerror'; text: string; ts: number }
  | { type: 'frame'; data: string; width: number; height: number; url: string; ts: number }
  | { type: 'metric'; name: string; value: unknown; ts: number };

export function tfEmit(event: ChannelEvent) {
  if (!env.stream) return;
  process.stdout.write(TF_MARKER + JSON.stringify(event) + '\n');
}
