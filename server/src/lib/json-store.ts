import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../config';

/** Tiny JSON document store with atomic writes (write temp + rename). Good enough for a single control-plane node. */
export class JsonStore<T> {
  private value: T;
  private readonly file: string;

  constructor(name: string, private readonly defaults: () => T) {
    this.file = path.join(DATA_DIR, name);
    try {
      this.value = JSON.parse(fs.readFileSync(this.file, 'utf8')) as T;
    } catch {
      this.value = defaults();
      this.flush();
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
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.value, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

export function writeJsonAtomic(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}
