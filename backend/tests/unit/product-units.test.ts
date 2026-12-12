import { createProductSchema, updateProductSchema } from '../../src/modules/products/products.schemas';
import { isPcsUnit, isWholeNumberQty, normalizeProductUnit } from '../../src/shared/productUnit';

describe('Product Fixed Units (KG & PCS only)', () => {
  const validCategoryId = '11111111-1111-4111-8111-111111111111';

  it('normalizes KG and PCS case-insensitively and defaults unknown/empty to KG', () => {
    expect(normalizeProductUnit(undefined)).toBe('KG');
    expect(normalizeProductUnit(null)).toBe('KG');
    expect(normalizeProductUnit('kg')).toBe('KG');
    expect(normalizeProductUnit('pcs')).toBe('PCS');
    expect(normalizeProductUnit('Pieces')).toBe('PCS');
    expect(isPcsUnit('PCS')).toBe(true);
    expect(isPcsUnit('KG')).toBe(false);
  });

  it('validates whole numbers for PCS quantities', () => {
    expect(isWholeNumberQty(5)).toBe(true);
    expect(isWholeNumberQty(0)).toBe(true);
    expect(isWholeNumberQty(2.5)).toBe(false);
  });

  it('accepts PCS and KG in createProductSchema and rejects GRAM', () => {
    const kgResult = createProductSchema.safeParse({
      name: 'Poly Roll',
      category_id: validCategoryId,
      base_unit: 'KG',
      opening_stock: 12.5,
    });
    expect(kgResult.success).toBe(true);

    const pcsValid = createProductSchema.safeParse({
      name: 'Plastic Chair',
      category_id: validCategoryId,
      base_unit: 'pcs',
      opening_stock: 10,
    });
    expect(pcsValid.success).toBe(true);
    if (pcsValid.success) {
      expect(pcsValid.data.base_unit).toBe('PCS');
    }

    const pcsFractionalStock = createProductSchema.safeParse({
      name: 'Plastic Chair',
      category_id: validCategoryId,
      base_unit: 'PCS',
      opening_stock: 2.5,
    });
    expect(pcsFractionalStock.success).toBe(false);

    const gramRejected = createProductSchema.safeParse({
      name: 'Small Packet',
      category_id: validCategoryId,
      base_unit: 'GRAM',
    });
    expect(gramRejected.success).toBe(false);
  });

  it('does not inject default base_unit on partial updateProductSchema payloads', () => {
    const partialUpdate = updateProductSchema.safeParse({
      low_stock_threshold: 15,
    });
    expect(partialUpdate.success).toBe(true);
    if (partialUpdate.success) {
      expect(partialUpdate.data.base_unit).toBeUndefined();
    }
  });
});
