import { expect } from '@playwright/test';
import { DataTable } from '../components/DataTable';
import { BasePage } from './BasePage';

export type OrderStatusLabel = 'Placed' | 'Shipped' | 'Cancelled';

/** Customer view: /orders */
export class OrdersPage extends BasePage {
  readonly path: string = '/orders';

  readonly ui = {
    table: new DataTable(this.main.getByRole('table')),
  };

  orderRow(orderId: string) {
    return this.ui.table.row(`order-row-${orderId}`);
  }

  async expectOrderStatus(orderId: string, status: OrderStatusLabel) {
    await expect(this.orderRow(orderId).getByTestId('order-status')).toHaveText(status);
  }
}

/** Admin view: /admin/orders (same table plus fulfilment actions). */
export class AdminOrdersPage extends OrdersPage {
  readonly path = '/admin/orders';

  async markShipped(orderId: string) {
    const row = this.orderRow(orderId);
    await row.getByRole('button', { name: `Mark ${orderId} shipped` }).click();
    await this.expectOrderStatus(orderId, 'Shipped');
  }
}
