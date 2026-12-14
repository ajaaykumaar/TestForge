/**
 * CI gate: validates AI-generated specs with exactly the same guardrails the control plane uses
 * (static rules → TypeScript → `playwright --list`). Exits 1 if any spec has an error.
 *
 *   npm run validate:generated                 # every story under framework/tests/generated
 *   npm run validate:generated -- CHK-101 CHK-7 # only these stories
 *
 * In GitHub Actions, issues are emitted as file annotations on the PR.
 */
import path from 'node:path';
import { listGenerated, validate } from '../services/generated';

const gha = process.env.GITHUB_ACTIONS === 'true';
const only = process.argv.slice(2).map((s) => s.toUpperCase()).filter(Boolean);

async function main() {
  const stories = listGenerated().filter((s) => !only.length || only.includes(s.storyKey));
  let errors = 0;
  let files = 0;
  for (const s of stories) {
    for (const f of s.files) {
      files++;
      const r = await validate(f.file, s.storyKey);
      const errs = r.issues.filter((i) => i.level === 'error');
      errors += errs.length;
      console.log(`${errs.length ? '✗' : '✓'} ${f.file}  (${r.tests.length} tests, ${errs.length} errors, ${r.issues.length - errs.length} warnings)`);
      for (const i of r.issues) {
        const where = path.posix.join('framework', f.file);
        if (gha) console.log(`::${i.level === 'error' ? 'error' : 'warning'} file=${where}${i.line ? `,line=${i.line}` : ''},title=${i.rule}::${i.message.replace(/\r?\n/g, ' ')}`);
        else console.log(`    ${i.level.padEnd(7)} ${i.rule}${i.line ? ` (line ${i.line})` : ''}: ${i.message}`);
      }
    }
  }
  console.log(`\n${files} generated spec file(s) checked, ${errors} error(s).`);
  process.exit(errors ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
