import { z } from 'zod';

/** Contract schemas: the single source of truth for response shapes asserted by @api specs. */
export const ProductSchema = z.object({
  id: z.string().regex(/^p-\d+$/),
  sku: z.string().min(1),
  name: z.string().min(1),
  price: z.number().nonnegative(),
  stock: z.number().int().nonnegative(),
  category: z.enum(['plans', 'hardware', 'merch']),
  blurb: z.string(),
}).strict();

export const ProductListSchema = z.object({
  items: z.array(ProductSchema),
  total: z.number().int().nonnegative(),
}).strict().refine((v) => v.items.length === v.total, { message: 'total must equal items.length' });

export const ErrorSchema = z.object({ error: z.string().min(1) }).strict();

export const UserSchema = z.object({
  id: z.string().uuid(),
  email: z.string().email(),
  name: z.string(),
  role: z.enum(['admin', 'customer']),
}).strict();

export const CartSchema = z.object({
  items: z.array(z.object({ productId: z.string(), name: z.string(), qty: z.number().int().positive(), price: z.number() })),
  subtotal: z.number(),
  discount: z.number(),
  total: z.number(),
  promo: z.string().optional(),
});

export const OrderSchema = z.object({
  id: z.string().regex(/^ORD-\d+-[0-9A-F]{4}$/),
  userId: z.string().uuid(),
  email: z.string().email(),
  status: z.enum(['placed', 'shipped', 'cancelled']),
  items: CartSchema.shape.items.min(1),
  subtotal: z.number(),
  discount: z.number(),
  total: z.number(),
  promo: z.string().optional(),
  shipping: z.object({ name: z.string().min(1), address: z.string().min(1) }),
  createdAt: z.string().datetime(),
});

export const GraphQLProductsSchema = z.object({
  data: z.object({
    products: z.array(z.object({ id: z.string(), name: z.string(), price: z.number() }).strict()),
  }),
  errors: z.undefined(),
});

export type Product = z.infer<typeof ProductSchema>;
export type Order = z.infer<typeof OrderSchema>;
export type Cart = z.infer<typeof CartSchema>;

/** Throws a readable error listing every schema violation (path → message). */
export function assertSchema<T>(schema: z.ZodType<T>, data: unknown, label = 'response'): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  • ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`${label} violates contract:\n${issues}`);
  }
  return parsed.data;
}
