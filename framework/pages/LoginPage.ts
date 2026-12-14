import { expect } from '@playwright/test';
import { BasePage } from './BasePage';

export class LoginPage extends BasePage {
  readonly path = '/login';

  readonly ui = {
    email: this.page.getByLabel('Email'),
    password: this.page.getByLabel('Password'),
    submit: this.main.getByRole('button', { name: 'Sign in' }),
    error: this.page.getByTestId('login-error'),
  };

  async signIn(username: string, password: string) {
    await this.ui.email.fill(username);
    await this.ui.password.fill(password);
    await this.ui.submit.click();
  }

  /** Signs in and waits until the app has navigated away from /login. */
  async signInSuccessfully(username: string, password: string) {
    await this.signIn(username, password);
    await expect(this.page).not.toHaveURL(/\/login(\?|$)/);
    await this.header.expectSignedInAs(username.toLowerCase());
  }

  async expectError(message: string | RegExp) {
    await expect(this.ui.error).toBeVisible();
    await expect(this.ui.error).toHaveText(message);
  }
}
