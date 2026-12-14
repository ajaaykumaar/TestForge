/**
 * Global auth setup (project: "setup"). Every browser project depends on it.
 * Logs each role in through the real UI once and saves storageState per environment:
 *   .auth/<TF_ENV_ID>/<role>.json
 * A still-fresh state for the same baseURL is reused unless TF_FORCE_AUTH=1 (the UI's "Refresh Auth").
 * Roles without credentials get an empty state, so dependent projects still run (role tests self-skip).
 */
import { test as setup } from '@playwright/test';
import fs from 'node:fs';
import { authDir, env, hasCredentials, storageStatePath, type Role } from '../../config/env';
import { LoginPage } from '../../pages/LoginPage';

const ROLES: Role[] = ['admin', 'customer'];
const metaPath = (role: Role) => storageStatePath(role).replace(/\.json$/, '.meta.json');

function isFresh(role: Role) {
  try {
    const meta = JSON.parse(fs.readFileSync(metaPath(role), 'utf8'));
    const ageMin = (Date.now() - new Date(meta.createdAt).getTime()) / 60_000;
    return meta.baseURL === env.baseURL && meta.authenticated && ageMin < env.auth.maxAgeMinutes && fs.existsSync(storageStatePath(role));
  } catch {
    return false;
  }
}

for (const role of ROLES) {
  setup(`authenticate as ${role}`, async ({ page }) => {
    fs.mkdirSync(authDir, { recursive: true });
    const writeMeta = (authenticated: boolean) => fs.writeFileSync(metaPath(role), JSON.stringify({
      role, baseURL: env.baseURL, envId: env.envId, authenticated, createdAt: new Date().toISOString(),
      username: env.credentials[role].username || null,
    }, null, 2));

    if (!hasCredentials(role)) {
      fs.writeFileSync(storageStatePath(role), JSON.stringify({ cookies: [], origins: [] }));
      writeMeta(false);
      setup.info().annotations.push({ type: 'auth', description: `${role}: no credentials, anonymous state written` });
      return;
    }
    const login = new LoginPage(page);
    if (!env.auth.force && isFresh(role)) {
      // Age alone is not enough (deploys/restarts invalidate sessions): prove the saved session still works.
      const state = JSON.parse(fs.readFileSync(storageStatePath(role), 'utf8'));
      await page.context().addCookies(state.cookies ?? []);
      await page.goto('/');
      if (await login.header.ui.currentUser.count()) {
        setup.info().annotations.push({ type: 'auth', description: `${role}: reused live storageState` });
        return;
      }
      await page.context().clearCookies();
    }

    await login.open();
    await login.signInSuccessfully(env.credentials[role].username, env.credentials[role].password);
    await page.context().storageState({ path: storageStatePath(role) });
    writeMeta(true);
    setup.info().annotations.push({ type: 'auth', description: `${role}: storageState refreshed` });
  });
}
