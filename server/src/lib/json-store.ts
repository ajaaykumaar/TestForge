import fs from 'node:fs';
import path from 'node:path';
import { storageBackend } from './storage';

/**
 * In-memory JSON document with synchronous reads and updates. Persistence is the storage backend's job
 * (lib/storage.ts): an atomic file in TF_DATA_DIR by default, a row in PostgreSQL when TF_DATABASE_URL is set.
 * Good for a single control-plane node.
 */
export class JsonStore<T> {
  private value: T;

  constructor(private readonly name: string, private readonly defaults: () => T) {
    const stored = storageBackend().read(name) as T | undefined;
    if (stored === undefined || stored === null) {
      this.value = defaults();
      this.flush();
    } else {
      this.value = stored;
    }
  }

  get(): T {
    return this.value;
  }

  update(mutator: (draft: T) => void): T {
    mutator(this.value);
    this.flush();
    return this.value;
  }

  private flush() {
    storageBackend().write(this.name, this.value);
  }
}

export function writeJsonAtomic(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}
