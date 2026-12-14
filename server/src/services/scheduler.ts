import { Cron } from 'croner';
import { runs, type RunRequest } from './runs';
import { integrations } from './settings';

let jobs: Cron[] = [];

/** (Re)creates cron jobs for every enabled schedule integration (e.g. Nightly Regression). */
export function reschedule() {
  for (const j of jobs) j.stop();
  jobs = integrations.list()
    .filter((i) => i.kind === 'schedule' && i.enabled && i.cron)
    .map((i) => new Cron(i.cron!, { timezone: 'UTC', protect: true }, () => {
      try {
        runs.start({ ...(i.preset as RunRequest), trigger: `Cron ${i.cron}`, actor: 'scheduler', label: (i.preset as RunRequest)?.label ?? i.name });
      } catch (e) {
        console.error(`[scheduler] ${i.id} failed to start:`, (e as Error).message);
      }
    }));
}
