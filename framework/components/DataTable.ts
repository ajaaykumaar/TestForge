import { expect, type Locator } from '@playwright/test';
import { BaseComponent } from './BaseComponent';

/** Generic accessible table: rows addressed by data-testid or visible text. */
export class DataTable extends BaseComponent {
  readonly ui = {
    rows: this.root.locator('tbody tr'),
    headers: this.root.getByRole('columnheader'),
  };

  constructor(root: Locator) {
    super(root);
  }

  row(testIdOrText: string | RegExp) {
    return typeof testIdOrText === 'string' && /^[\w-]+$/.test(testIdOrText)
      ? this.root.getByTestId(testIdOrText)
      : this.ui.rows.filter({ hasText: testIdOrText });
  }

  async expectRowCount(n: number) {
    await expect(this.ui.rows).toHaveCount(n);
  }

  async columnNames(): Promise<string[]> {
    return (await this.ui.headers.allInnerTexts()).map((t) => t.trim());
  }
}
