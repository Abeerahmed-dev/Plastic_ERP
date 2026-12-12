export type ProductUnit = 'KG' | 'PCS';

/**
 * Normalizes any product or line-item unit value to 'PCS' or 'KG'.
 */
export function normalizeProductUnit(rawUnit?: string | null): ProductUnit {
  const upper = String(rawUnit || '').trim().toUpperCase();
  if (upper === 'PCS' || upper === 'PC' || upper === 'PIECE' || upper === 'PIECES') {
    return 'PCS';
  }
  return 'KG';
}

export function isPcsUnit(rawUnit?: string | null): boolean {
  return normalizeProductUnit(rawUnit) === 'PCS';
}

/**
 * Resolves the fixed selling/inventory unit for a product row or line item.
 */
export function getProductUnit(
  item?: {
    base_unit?: string | null;
    uom_abbreviation?: string | null;
    selected_unit?: string | null;
    unit?: string | null;
  } | null
): ProductUnit {
  return normalizeProductUnit(
    item?.base_unit ?? item?.uom_abbreviation ?? item?.selected_unit ?? item?.unit
  );
}

/**
 * Resolves display unit label for a line item (preserving KG/Bag/PCS distinction where applicable).
 */
export function getLineItemUnitLabel(
  item?: {
    base_unit?: string | null;
    selected_unit?: string | null;
    unit?: string | null;
  } | null
): string {
  if (item?.base_unit && isPcsUnit(item.base_unit)) return 'PCS';
  const raw = String(item?.selected_unit || item?.unit || item?.base_unit || 'KG').trim();
  const upper = raw.toUpperCase();
  if (upper === 'PCS' || upper === 'PC' || upper === 'PIECE' || upper === 'PIECES') return 'PCS';
  if (upper === 'KG') return 'KG';
  return raw || 'KG';
}

export function isWholeNumberQty(qty: number): boolean {
  return Number.isFinite(qty) && Math.abs(qty - Math.round(qty)) < 1e-6;
}

export interface UnitTotalsSummary {
  totalWeightKg: number;
  formattedTotalWeight: string;
  totalPieces: number;
  formattedTotalPieces: string;
  hasKgItems: boolean;
  hasPcsItems: boolean;
}

export interface UnitTotalCandidate {
  qty?: number | string;
  quantity?: number | string;
  net_kg?: number | string;
  net_kg_processed?: number | string;
  unit?: string | null;
  selected_unit?: string | null;
  base_unit?: string | null;
  bag_weight_kg?: number | string;
  actual_weight_per_unit?: number | string;
  isReturn?: boolean;
}

/**
 * Separates KG weight totals and PCS piece counts cleanly so thermal/A4 invoices and forms
 * never mix kilograms and pieces into one combined total.
 */
export function computeUnitTotals(
  items: UnitTotalCandidate[],
  options?: { convertBagsToKg?: boolean; kgPrecision?: number; preserveReturnSign?: boolean }
): UnitTotalsSummary {
  const convertBagsToKg = options?.convertBagsToKg ?? true;
  const kgPrecision = options?.kgPrecision ?? 2;
  const preserveReturnSign = options?.preserveReturnSign ?? false;

  let totalWeightKg = 0;
  let totalPieces = 0;
  let hasKgItems = false;
  let hasPcsItems = false;

  for (const item of items || []) {
    const rawQty = Number(item.qty ?? item.quantity ?? 0);
    const isPcs =
      isPcsUnit(item.base_unit) || isPcsUnit(item.selected_unit) || isPcsUnit(item.unit);

    if (isPcs) {
      hasPcsItems = true;
      const pieceQty = preserveReturnSign
        ? (item.isReturn ? -Math.abs(rawQty) : rawQty)
        : rawQty;
      totalPieces += Number.isFinite(pieceQty) ? pieceQty : 0;
    } else {
      hasKgItems = true;
      let kgQty = rawQty;
      if (convertBagsToKg) {
        const netKg = Number(item.net_kg_processed ?? item.net_kg);
        if (item.net_kg_processed !== undefined && item.net_kg_processed !== null && !isNaN(netKg) && netKg !== 0) {
          kgQty = preserveReturnSign && (item.isReturn || rawQty < 0)
            ? -Math.abs(netKg)
            : Math.abs(netKg);
        } else {
          const selUnit = String(item.selected_unit || item.unit || '').toLowerCase();
          const multiplier =
            selUnit === 'bag' || selUnit === 'bora'
              ? Number(item.bag_weight_kg || 25)
              : Number(item.actual_weight_per_unit) > 0
                ? Number(item.actual_weight_per_unit)
                : 1;
          const absKg = Math.abs(rawQty) * multiplier;
          kgQty = preserveReturnSign
            ? (item.isReturn || rawQty < 0 ? -absKg : absKg)
            : rawQty * multiplier;
        }
      }
      totalWeightKg += Number.isFinite(kgQty) ? kgQty : 0;
    }
  }

  const roundedKg = Number(totalWeightKg.toFixed(kgPrecision));
  const roundedPcs = Math.round(totalPieces * 100) / 100;

  return {
    totalWeightKg: roundedKg,
    formattedTotalWeight: roundedKg.toString(),
    totalPieces: roundedPcs,
    formattedTotalPieces: roundedPcs.toString(),
    hasKgItems,
    hasPcsItems,
  };
}
