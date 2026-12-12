import { Request, Response, NextFunction } from 'express';
import { ok } from '../../shared/apiResponse';
import {
  createProductSchema,
  updateProductSchema,
  updateProductPriceSchema,
  productQuerySchema,
} from './products.schemas';
import * as productsService from './products.service';
import { ValidationError } from '../../shared/errors';

function sanitizeForCashier(item: any) {
  const unit = item.base_unit || item.uom_abbreviation || 'KG';
  return {
    id: item.id,
    name: item.name,
    name_urdu: item.name_urdu || null,
    product_name: item.name,
    code: item.code,
    product_code: item.code,
    category: item.category || item.category_name,
    category_name: item.category_name || item.category,
    size: item.size || null,
    base_unit: unit,
    uom_abbreviation: unit,
    total_stock_kg: Number(item.total_stock_kg || item.current_stock || 0),
    current_stock: Number(item.total_stock_kg || item.current_stock || 0),
    fixed_retail_price_per_kg: Number(item.fixed_retail_price_per_kg || item.sale_price || 0),
    sale_price: Number(item.fixed_retail_price_per_kg || item.sale_price || 0),
    bag_weight_kg: Number(item.bag_weight_kg || 25),
  };
}

export async function listProductsController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = productQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.errors.map(e => e.message).join(', '));
    }
    const { data, meta } = await productsService.listProducts(parsed.data);

    const isCashier = req.user?.roleName?.toUpperCase() === 'CASHIER';
    const sanitizedData = isCashier ? data.map(sanitizeForCashier) : data;

    res.status(200).json(ok(sanitizedData, meta));
  } catch (err) { next(err); }
}

export async function listPOSAvailableProductsController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const search = req.query.search as string | undefined;
    const data = await productsService.listPOSAvailableProducts(search);

    const isCashier = req.user?.roleName?.toUpperCase() === 'CASHIER';
    const sanitizedData = isCashier ? data.map(sanitizeForCashier) : data;

    res.status(200).json(ok(sanitizedData));
  } catch (err) { next(err); }
}

export async function getProductController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const product = await productsService.getProduct(req.params.id);
    res.status(200).json(ok(product));
  } catch (err) { next(err); }
}

export async function createProductController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const rawSize = req.body?.size;
    if (rawSize === undefined || rawSize === null || String(rawSize).trim() === '') {
      throw new ValidationError('Size/Variant is compulsory');
    }
    const parsed = createProductSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.errors.map(e => e.message).join(', '));
    }
    const userId = req.user?.id || null;
    const product = await productsService.addProduct(parsed.data, userId as string);
    res.status(201).json(ok(product));
  } catch (err) { next(err); }
}


export async function updateProductController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = updateProductSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.errors.map(e => e.message).join(', '));
    }
    const product = await productsService.editProduct(req.params.id, parsed.data);
    res.status(200).json(ok(product));
  } catch (err) { next(err); }
}

export async function updateProductPriceController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const parsed = updateProductPriceSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new ValidationError(parsed.error.errors.map((e) => e.message).join(', '));
    }
    const rawPrice =
      parsed.data.selling_price !== undefined
        ? parsed.data.selling_price
        : parsed.data.sale_price !== undefined
        ? parsed.data.sale_price
        : parsed.data.fixed_retail_price_per_kg;

    if (rawPrice === undefined || rawPrice < 0) {
      throw new ValidationError('A valid non-negative selling price must be provided');
    }

    const product = await productsService.updateProductPrice(req.params.id, rawPrice);
    res.status(200).json(ok(product));
  } catch (err) { next(err); }
}

export async function deleteProductController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await productsService.deactivateProduct(req.params.id);
    res.status(200).json(ok({ message: 'Product deactivated successfully' }));
  } catch (err) { next(err); }
}

export async function getProductBatchesController(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const batches = await productsService.getProductBatches(req.params.id);
    res.status(200).json(ok(batches));
  } catch (err) { next(err); }
}
