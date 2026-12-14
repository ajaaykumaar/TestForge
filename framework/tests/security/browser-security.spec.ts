import { env } from '../../config/env';
import { expect, test } from '../../fixtures';
import { XSS_PAYLOADS } from '../../utils/data/factories';
import { REQUIRED_SECURITY_HEADERS, auditCsp, parseCsp, setCookiesFrom } from '../../utils/security';

/**
 * @security — browser-side security posture: cookie flags, security headers / CSP,
 * and XSS sanitisation of user input rendered back into the DOM.
 */
test.describe('Browser security', { tag: ['@security'] }, () => {
  test('session cookie is HttpOnly + SameSite (+ Secure on HTTPS) and hidden from JS', { annotation: { type: 'TC', description: 'TC-7001' } }, async ({ page, context, pm }) => {
    test.skip(!env.credentials.customer.username, 'customer credentials not configured');
    await pm.login.open();
    const loginResponse = page.waitForResponse((r) => r.url().endsWith('/api/auth/login'));
    await pm.login.signIn(env.credentials.customer.username, env.credentials.customer.password);
    const res = await loginResponse;
    expect(res.status()).toBe(200);

    const session = setCookiesFrom(await res.headersArray()).find((c) => c.name === 'tf_session');
    expect(session, 'Set-Cookie: tf_session').toBeDefined();
    expect(session!.httpOnly, 'HttpOnly').toBe(true);
    expect(['Strict', 'Lax'], 'SameSite').toContain(session!.sameSite);
    if (new URL(env.baseURL).protocol === 'https:') expect(session!.secure, 'Secure on HTTPS').toBe(true);
    else test.info().annotations.push({ type: 'security', description: 'Secure flag not asserted: target is plain HTTP' });

    await pm.home.header.expectSignedInAs(env.credentials.customer.username);
    const stored = (await context.cookies()).find((c) => c.name === 'tf_session');
    expect(stored?.httpOnly).toBe(true);
    expect(await page.evaluate(() => document.cookie)).not.toContain('tf_session');
  });

  test('security headers and CSP meet the baseline', { annotation: { type: 'TC', description: 'TC-7002' } }, async ({ page }) => {
    const res = await page.goto('/');
    const headers = res!.headers();
    for (const h of REQUIRED_SECURITY_HEADERS) expect.soft(headers[h], `${h} header`).toBeTruthy();
    expect.soft(headers['x-content-type-options']).toBe('nosniff');
    expect.soft(headers['x-powered-by'], 'technology disclosure').toBeUndefined();
    expect(auditCsp(parseCsp(headers['content-security-policy']))).toEqual([]);
  });

  test('CSP blocks injected inline script at runtime', { annotation: { type: 'TC', description: 'TC-7003' } }, async ({ page }) => {
    await page.goto('/');
    const executed = await page.evaluate(() => {
      const s = document.createElement('script');
      s.textContent = 'window.__cspBypass = true';
      document.body.appendChild(s);
      return (window as unknown as { __cspBypass?: boolean }).__cspBypass === true;
    });
    expect(executed, 'inline script executed despite CSP').toBe(false);
  });

  test('review form renders XSS payloads as inert text', { tag: ['@destructive'], annotation: { type: 'TC', description: 'TC-7004' } }, async ({ pm, page }) => {
    let dialogs = 0;
    page.on('dialog', async (d) => { dialogs++; await d.dismiss(); });
    const product = pm.product('p-105');
    await product.open();
    for (const payload of XSS_PAYLOADS) {
      const review = await product.postReview('xss-probe', payload);
      await expect(review.locator('.review-body')).toHaveText(payload);
      await expect(review.locator('img, script, svg, a')).toHaveCount(0);
    }
    await page.reload();
    await expect(product.ui.reviews.filter({ hasText: XSS_PAYLOADS[0] }).first()).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    expect(dialogs).toBe(0);
  });
});
