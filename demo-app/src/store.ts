import { randomBytes, randomUUID } from 'node:crypto';

export type Role = 'admin' | 'customer';
export interface User { id: string; email: string; password: string; name: string; role: Role }
export interface Product { id: string; sku: string; name: string; price: number; stock: number; category: string; blurb: string }
export interface Review { id: string; productId: string; author: string; comment: string; createdAt: string }
export interface CartLine { productId: string; qty: number }
export interface Cart { id: string; lines: CartLine[]; promo?: string }
export type OrderStatus = 'placed' | 'shipped' | 'cancelled';
export interface Order {
  id: string; userId: string; email: string; status: OrderStatus;
  items: { productId: string; name: string; qty: number; price: number }[];
  subtotal: number; discount: number; total: number; promo?: string;
  shipping: { name: string; address: string }; createdAt: string;
}

export const PROMOS: Record<string, { pct: number; expired?: boolean }> = {
  SAVE20: { pct: 20 },
  EXPIRED10: { pct: 10, expired: true },
};

export const users = new Map<string, User>();
export const sessions = new Map<string, string>(); // token -> userId
export const carts = new Map<string, Cart>();
export const orders = new Map<string, Order>();
export const reviews: Review[] = [];

export const products: Product[] = [
  { id: 'p-100', sku: 'PRO-YR', name: 'Pro Annual Plan', price: 99, stock: 999, category: 'plans', blurb: 'Unlimited parallel workers for a year.' },
  { id: 'p-101', sku: 'TEAM-MO', name: 'Team Monthly Plan', price: 49, stock: 999, category: 'plans', blurb: 'Five seats, billed monthly.' },
  { id: 'p-102', sku: 'KB-MECH', name: 'Mechanical Keyboard', price: 129, stock: 42, category: 'hardware', blurb: 'Tactile switches for long debugging sessions.' },
  { id: 'p-103', sku: 'MON-27', name: '27" 4K Monitor', price: 349, stock: 12, category: 'hardware', blurb: 'Enough pixels for a trace viewer and a terminal.' },
  { id: 'p-104', sku: 'HUB-USB', name: 'USB-C Device Hub', price: 59, stock: 80, category: 'hardware', blurb: 'Eight ports for your device lab.' },
  { id: 'p-105', sku: 'MUG-TF', name: 'TestForge Mug', price: 15, stock: 300, category: 'merch', blurb: 'Holds coffee. Passes every assertion.' },
  { id: 'p-106', sku: 'HOOD-TF', name: 'Flaky-Free Hoodie', price: 65, stock: 25, category: 'merch', blurb: 'Warm, deterministic, retry-proof.' },
  { id: 'p-107', sku: 'STK-PACK', name: 'Sticker Pack', price: 6, stock: 0, category: 'merch', blurb: 'Currently out of stock.' },
];

export function seedUsers() {
  addUser({ email: 'admin@testforge.dev', password: 'Admin#2024', name: 'Ada Admin', role: 'admin' });
  addUser({ email: 'customer@testforge.dev', password: 'Customer#2024', name: 'Casey Customer', role: 'customer' });
}

export function addUser(u: Omit<User, 'id'>): User {
  const user = { ...u, email: u.email.toLowerCase(), id: randomUUID() };
  users.set(user.email, user);
  return user;
}

export function findUserById(id: string) {
  for (const u of users.values()) if (u.id === id) return u;
  return undefined;
}

export function createSession(userId: string) {
  const token = randomBytes(24).toString('hex');
  sessions.set(token, userId);
  return token;
}

export function getCart(id: string | undefined): Cart | undefined {
  return id ? carts.get(id) : undefined;
}

export function newCart(): Cart {
  const cart: Cart = { id: randomBytes(12).toString('hex'), lines: [] };
  carts.set(cart.id, cart);
  return cart;
}

export function priceCart(cart: Cart | undefined) {
  const items = (cart?.lines ?? []).map((l) => {
    const p = products.find((x) => x.id === l.productId)!;
    return { productId: p.id, name: p.name, qty: l.qty, price: p.price };
  });
  const subtotal = round(items.reduce((s, i) => s + i.qty * i.price, 0));
  const pct = cart?.promo ? PROMOS[cart.promo]?.pct ?? 0 : 0;
  const discount = round((subtotal * pct) / 100);
  return { items, subtotal, discount, total: round(subtotal - discount), promo: cart?.promo };
}

export function nextOrderId() {
  return 'ORD-' + (9000 + orders.size + 1) + '-' + randomBytes(2).toString('hex').toUpperCase();
}

const round = (n: number) => Math.round(n * 100) / 100;
