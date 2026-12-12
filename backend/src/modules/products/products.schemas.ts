import { z } from 'zod';
import { isWholeNumberQty } from '../../shared/productUnit';

const baseUnitSchema = z.preprocess((val) => {
  if (val === undefined || val === null || String(val).trim() === '') return undefined;
  const upper = String(val).trim().toUpperCase();
  if (upper === 'PIECE' || upper === 'PIECES' || upper === 'PC') return 'PCS';
  return upper;
}, z.enum(['KG', 'PCS'], { errorMap: () => ({ message: 'Unit must be KG or PCS' }) }));

export const createProductSchema = z.object({
  code: z.string().optional().nullable(),
  product_code: z.string().optional().nullable(),
  name: z.string().min(1, 'Name is required').max(150),
  name_urdu: z.string().optional().nullable(),
  size: z.string().trim().min(1, 'Size/Variant is compulsory').optional().nullable(),
  base_unit: baseUnitSchema.optional(),
  low_stock_threshold: z.preprocess(
    (val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? 0 : Number(val)),
    z.number().min(0, 'Low stock threshold cannot be negative').default(0)
  ).optional(),
  description: z.string().optional().nullable(),
  category_id: z.string().uuid('Invalid Category ID'),
  cost_price: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? 0 : Number(val)), z.number().min(0).default(0)).optional(),
  historical_wac: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)), z.number().min(0)).optional(),
  sale_price: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? 0 : Number(val)), z.number().min(0).default(0)).optional(),
  fixed_retail_price_per_kg: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? 0 : Number(val)), z.number().min(0).default(0)).optional(),
  opening_stock: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? 0 : Number(val)), z.number().min(0).default(0)).optional(),
  opening_stock_kg: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)), z.number().min(0)).optional(),
  notes: z.string().optional().nullable(),
}).superRefine((data, ctx) => {
  if (data.base_unit === 'PCS') {
    const stock = data.opening_stock_kg ?? data.opening_stock;
    if (stock !== undefined && !isWholeNumberQty(Number(stock))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['opening_stock'],
        message: 'Opening stock must be a whole number for PCS products',
      });
    }
  }
});


export const updateProductSchema = z.object({
  code: z.string().optional().nullable(),
  product_code: z.string().optional().nullable(),
  name: z.string().min(1, 'Name is required').max(150).optional(),
  name_urdu: z.string().optional().nullable(),
  size: z.string().trim().min(1, 'Size/Variant is compulsory').optional().nullable(),
  base_unit: baseUnitSchema.optional(),
  low_stock_threshold: z.preprocess(
    (val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)),
    z.number().min(0, 'Low stock threshold cannot be negative')
  ).optional(),
  description: z.string().optional().nullable(),
  category_id: z.string().uuid('Invalid Category ID').optional(),
  cost_price: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)), z.number().min(0)).optional(),
  historical_wac: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)), z.number().min(0)).optional(),
  sale_price: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)), z.number().min(0)).optional(),
  fixed_retail_price_per_kg: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)), z.number().min(0)).optional(),
  opening_stock: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)), z.number().min(0)).optional(),
  opening_stock_kg: z.preprocess((val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)), z.number().min(0)).optional(),
  notes: z.string().optional().nullable(),
  is_active: z.boolean().optional(),
});

export const updateProductPriceSchema = z.object({
  sale_price: z.preprocess(
    (val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)),
    z.number().min(0, 'Selling price must be a non-negative number')
  ).optional(),
  selling_price: z.preprocess(
    (val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)),
    z.number().min(0, 'Selling price must be a non-negative number')
  ).optional(),
  fixed_retail_price_per_kg: z.preprocess(
    (val) => (val === '' || val === null || val === undefined || isNaN(Number(val)) ? undefined : Number(val)),
    z.number().min(0, 'Selling price must be a non-negative number')
  ).optional(),
}).refine(
  (data) => data.sale_price !== undefined || data.selling_price !== undefined || data.fixed_retail_price_per_kg !== undefined,
  { message: 'A valid selling price must be provided' }
);

export type UpdateProductPriceInput = z.infer<typeof updateProductPriceSchema>;

export const productQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(5000).default(2000),
  search: z.string().optional(),
  category_id: z.string().optional(),
  category: z.string().optional(),
  is_active: z
    .string()
    .optional()
    .transform((v) => {
      if (v === 'false') return false;
      if (v === 'true') return true;
      return undefined;
    }),
});

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;
export type ProductQuery = z.infer<typeof productQuerySchema>;
