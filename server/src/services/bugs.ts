/** Bugs filed from exploratory findings (one record per run + finding + tracker, so nothing is filed twice). */
import { JsonStore } from '../lib/json-store';
import type { TrackerId } from '../lib/trackers';

export interface FiledBug { runId: string; findingId: string; tracker: TrackerId; key: string; url: string; severity: string; by: string; at: string }
const store = new JsonStore<{ bugs: FiledBug[] }>('filed-bugs.json', () => ({ bugs: [] }));

export const bugs = {
  forRun: (runId: string) => store.get().bugs.filter((b) => b.runId === runId),
  find: (runId: string, findingId: string, tracker: TrackerId) => store.get().bugs.find((b) => b.runId === runId && b.findingId === findingId && b.tracker === tracker),
  since: (ts: number) => store.get().bugs.filter((b) => Date.parse(b.at) >= ts),
  add(b: FiledBug) { store.update((d) => { d.bugs.push(b); d.bugs = d.bugs.slice(-2000); }); },
};
