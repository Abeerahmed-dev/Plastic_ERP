export type ProductBaseUnit = 'KG' | 'PCS';

/**
 * Normalizes any product unit string to one of the two supported fixed units: 'KG' or 'PCS'.
 * Defaults to 'KG' for null/undefined/unknown values to preserve legacy product behavior.
 */
export function normalizeProductUnit(rawUnit?: string | null): ProductBaseUnit {
  const normalized = String(rawUnit || '').trim().toUpperCase();
  if (normalized === 'PCS' || normalized === 'PC' || normalized === 'PIECE' || normalized === 'PIECES') {
    return 'PCS';
  }
  return 'KG';
}

export function isPcsUnit(rawUnit?: string | null): boolean {
  return normalizeProductUnit(rawUnit) === 'PCS';
}

export function isWholeNumberQty(qty: number): boolean {
  return Number.isFinite(qty) && Math.abs(qty - Math.round(qty)) < 1e-6;
}
