/**
 * Test data steps. TestForge writes the project's data sets for the run's environment to TF_TEST_DATA_FILE
 * ({ env, sets: { name: [{ column: value }] } }). A step loads one row into the scenario variables, so later
 * steps use its columns as <column>. Rows are numbered from 1.
 */
import fs from 'node:fs';
import { Given } from '../../fixtures';

type Sets = Record<string, Record<string, string>[]>;
let cache: { file: string; sets: Sets; env: string } | undefined;

function sets(): { sets: Sets; env: string } {
  const file = process.env.TF_TEST_DATA_FILE ?? '';
  if (!file) throw new Error('No test data for this run: add data sets in TestForge (Test data) and run from TestForge');
  if (cache?.file !== file) {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { env?: string; sets?: Sets };
    cache = { file, sets: raw.sets ?? {}, env: raw.env ?? '' };
  }
  return cache;
}
function rowsOf(name: string) {
  const s = sets();
  const rows = s.sets[name];
  if (!rows) throw new Error(`Unknown test data set "${name}". Known: ${Object.keys(s.sets).join(', ') || 'none'}`);
  if (!rows.length) throw new Error(`Test data set "${name}" has no rows for environment "${s.env}"`);
  return rows;
}
function load(vars: Record<string, string>, row: Record<string, string>) { Object.assign(vars, row); }

Given('I use the test data {string}', async ({ world }, name: string) => {
  load(world.vars, rowsOf(name)[0]);
});
Given('I use row {int} of the test data {string}', async ({ world }, n: number, name: string) => {
  const rows = rowsOf(name);
  if (n < 1 || n > rows.length) throw new Error(`Test data set "${name}" has ${rows.length} row(s); row ${n} does not exist`);
  load(world.vars, rows[n - 1]);
});
Given('I use the test data {string} where {string} is {string}', async ({ world }, name: string, column: string, value: string) => {
  const row = rowsOf(name).find((r) => r[column] === value);
  if (!row) throw new Error(`No row in test data set "${name}" where ${column} is "${value}"`);
  load(world.vars, row);
});
