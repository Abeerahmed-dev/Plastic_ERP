import db from '../../db/knex';
import { parseDateFilter, toDateOnlyString } from '../../shared/dateFilter';
import { WALKIN_CUSTOMER_PHONE } from '../../db/seeds/06_walkin_customer';
import { computeCustomerNetBalance } from '../customers/customers.repository';
import { computeSupplierNetBalance } from '../suppliers/suppliers.repository';
import { getCashDrawerBalance, findAllBankAccounts } from '../bank-accounts/bank-accounts.repository';

// Include estimated overdraft placeholder delta (estimated - actual) on unfulfilled/partially fulfilled non-return rows
// so deferred stock is costed at estimated WAC until retroactive purchase reconciliation overwrites actual_cogs.
const OVERDRAFT_ESTIMATED_DELTA_SQL =
  'CASE WHEN COALESCE(sii.quantity, 0) >= 0 AND COALESCE(sii.actual_cogs, 0) >= 0 AND COALESCE(sii.estimated_cogs, 0) > COALESCE(sii.actual_cogs, 0) THEN (COALESCE(sii.estimated_cogs, 0) - COALESCE(sii.actual_cogs, 0)) ELSE 0 END';

function buildTotalCogsSumSql(actualFallbackUnitCostSql?: string, alias = 'total_cogs'): string {
  const realizedExpr = actualFallbackUnitCostSql
    ? `COALESCE(sii.actual_cogs, CAST(COALESCE(sii.net_kg_processed, sii.quantity) AS NUMERIC) * CAST(${actualFallbackUnitCostSql} AS NUMERIC))`
    : 'COALESCE(sii.actual_cogs, 0)';
  return `COALESCE(SUM(CAST(${realizedExpr} AS NUMERIC)), 0) + COALESCE(SUM(CAST(${OVERDRAFT_ESTIMATED_DELTA_SQL} AS NUMERIC)), 0) as ${alias}`;
}

export async function getDashboardMetrics() {
  const walkin = await db('customers').where({ phone: WALKIN_CUSTOMER_PHONE }).first();
  if (!walkin) return { todaySales: 0, todayTransactions: 0, weeklySales: 0, monthlySales: 0 };

  const walkinId = walkin.id;
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = now.getDay() || 7; 
  const startOfWeek = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day + 1);
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);

  const getMetricsForPeriod = async (startDate: Date) => {
    const result = await db('sales_invoices')
      .where('customer_id', walkinId)
      .whereNotIn('status', ['CANCELLED', 'VOID'])
      .andWhere('created_at', '>=', startDate)
      .sum('total_amount as revenue')
      .count('id as count')
      .first();
      
    return {
      revenue: Number(result?.revenue || 0),
      count: Number(result?.count || 0)
    };
  };

  const [today, week, month] = await Promise.all([
    getMetricsForPeriod(startOfDay),
    getMetricsForPeriod(startOfWeek),
    getMetricsForPeriod(startOfMonth)
  ]);

  return {
    todaySales: today.revenue,
    todayTransactions: today.count,
    weeklySales: week.revenue,
    monthlySales: month.revenue,
  };
}

/**
 * GET /api/reports/inventory
 * Flattened Weighted Average Costing Inventory Ledger with Lifetime Turnover & Profit Aggregation
 */
export async function getInventoryLedgerReport() {
  const products = await db('products as p')
    .join('categories as c', 'p.category_id', 'c.id')
    .where('p.is_active', true)
    .select(
      'p.id as product_id',
      'p.name as product_name',
      'p.code as product_code',
      'p.base_unit',
      'c.name as category',
      'p.total_stock_kg',
      'p.rolling_avg_cost_per_kg',
      'p.cost_price',
      'c.bag_weight_kg'
    )
    .orderBy('p.name', 'asc');

  // 1. Purchase Aggregation Subquery: Sum all-time KG purchased per product
  const purchaseAgg = await db('purchase_invoice_items')
    .groupBy('product_id')
    .select(
      'product_id',
      db.raw('SUM(COALESCE(net_kg_processed, net_kg_added, quantity * 25.0)) as total_kg_purchased')
    );

  // 2. Sales Aggregation Subquery: Sum all-time KG sold, total revenue, and historical COGS per product
  const salesAgg = await db('sales_invoice_items as sii')
    .join('products as p', 'sii.product_id', 'p.id')
    .groupBy('sii.product_id')
    .select(
      'sii.product_id',
      db.raw('SUM(COALESCE(sii.net_kg_processed, sii.quantity)) as total_kg_sold'),
      db.raw('SUM(sii.total_price) as total_revenue'),
      db.raw(buildTotalCogsSumSql('COALESCE(sii.applied_cogs_per_kg, p.rolling_avg_cost_per_kg, p.cost_price, 0)', 'total_cogs'))
    );

  const purchaseMap = new Map<string, number>();
  for (const row of purchaseAgg) {
    purchaseMap.set(row.product_id, Number(row.total_kg_purchased || 0));
  }

  const salesMap = new Map<string, { kgSold: number; revenue: number; cogs: number }>();
  for (const row of salesAgg) {
    salesMap.set(row.product_id, {
      kgSold: Number(row.total_kg_sold || 0),
      revenue: Number(row.total_revenue || 0),
      cogs: Number(row.total_cogs || 0),
    });
  }

  const allBatches = await db('inventory_batches')
    .where('original_qty', '>', 0)
    .andWhere('status', '!=', 'RETURNED')
    .orderBy('created_at', 'asc');

  const batchMap = new Map<string, any[]>();
  for (const b of allBatches) {
    const list = batchMap.get(b.product_id) || [];
    const orig = Math.round(Number(b.original_qty || 0) * 100) / 100;
    const rem = Math.round(Number(b.remaining_qty || 0) * 100) / 100;
    const buyPrice = Math.round(Number(b.batch_buy_price_per_kg || 0) * 100) / 100;
    const sold = Math.max(0, Math.round((orig - rem) * 100) / 100);

    list.push({
      batch_id: b.id,
      batch_number: b.batch_number,
      date: new Date(b.created_at).toISOString().split('T')[0],
      buy_price_per_kg: buyPrice,
      original_qty: orig,
      remaining_qty: rem,
      total_kg_sold: sold,
      status: b.status || (rem > 0 ? 'ACTIVE' : 'DEPLETED'),
    });
    batchMap.set(b.product_id, list);
  }

  const report = [];

  for (const p of products) {
    const total_kg = Math.round(Number(p.total_stock_kg || 0) * 100) / 100;
    const fallbackAvgCost = Math.round(Number(p.rolling_avg_cost_per_kg || p.cost_price || 0) * 100) / 100;

    const pBatches = batchMap.get(p.product_id) || [];
    let fifoAssetValue = 0;
    let totalBatchRem = 0;
    for (const b of pBatches) {
      const rem = Number(b.remaining_qty || 0);
      const buyPrice = Number(b.buy_price_per_kg || 0);
      if (rem > 0) {
        fifoAssetValue += rem * buyPrice;
        totalBatchRem += rem;
      }
    }

    const total_asset_value = totalBatchRem > 0
      ? Math.round(fifoAssetValue * 100) / 100
      : Math.round((total_kg * fallbackAvgCost) * 100) / 100;
    const avg_cost = total_kg > 0
      ? Math.round((total_asset_value / total_kg) * 100) / 100
      : fallbackAvgCost;

    const unit = String(p.base_unit || '').trim().toUpperCase() === 'PCS' ? 'PCS' : 'KG';
    const bagWeight = Number(p.bag_weight_kg || 25.0);
    const approxBags = unit === 'KG' && bagWeight > 0 ? Math.round((total_kg / bagWeight) * 10) / 10 : 0;
    const secondarySummary = unit === 'KG' ? `(approx ${approxBags} Bags @ ${bagWeight} KG/Bag)` : '(Fixed: PCS)';

    const all_time_kg_purchased = Math.round((purchaseMap.get(p.product_id) || 0) * 100) / 100;
    const salesData = salesMap.get(p.product_id) || { kgSold: 0, revenue: 0, cogs: 0 };
    const all_time_kg_sold = Math.round(salesData.kgSold * 100) / 100;
    const all_time_revenue = salesData.revenue;
    const all_time_cogs = salesData.cogs;
    const all_time_profit = Math.round((all_time_revenue - all_time_cogs) * 100) / 100;

    report.push({
      product_id: p.product_id,
      product_name: p.product_name,
      product_code: p.product_code,
      base_unit: unit,
      category: p.category,
      total_kg,
      avg_cost,
      total_asset_value,
      total_exact_boras: approxBags,
      secondary_units_summary: secondarySummary,
      all_time_kg_purchased,
      all_time_kg_sold,
      all_time_profit,
      batches: batchMap.get(p.product_id) || [],
    });
  }

  return report;
}

/**
 * GET /api/reports/liquidity
 */
export async function getLiquidityLedgerReport() {
  const cash_drawer = await getCashDrawerBalance();

  const allBankAccounts = await findAllBankAccounts();
  const bank_balances = allBankAccounts.reduce((sum, acc) => sum + (Number(acc.current_balance) || 0), 0);

  const pdcs = await db('customer_payments')
    .whereIn('payment_method', ['Cheque', 'CHEQUE', 'PDC', 'POST_DATED_CHEQUE'])
    .andWhere('cheque_status', 'PENDING')
    .sum('amount as total')
    .first();

  const post_dated_cheques = Number(pdcs?.total || 0);

  const issuedPdcs = await db('supplier_payments')
    .whereIn('payment_method', ['Cheque', 'CHEQUE', 'PDC', 'POST_DATED_CHEQUE'])
    .andWhere('cheque_status', 'PENDING')
    .sum('amount as total')
    .first();

  const issued_post_dated_cheques = Number(issuedPdcs?.total || 0);

  const hasCustIsDeleted = await db.schema.hasColumn('customers', 'is_deleted');
  const hasSuppIsDeleted = await db.schema.hasColumn('suppliers', 'is_deleted');

  // Customer Market Receivables (Udhaar) & Customer Advance Wallet Liabilities (active only)
  const customers = await db('customers')
    .modify((qb) => {
      if (hasCustIsDeleted) qb.where('is_deleted', false);
    })
    .select('id');
  let market_receivables = 0;
  let customer_advances_liability = 0;
  for (const c of customers) {
    const netDetails = await computeCustomerNetBalance(c.id);
    market_receivables += netDetails.outstanding_balance;
    customer_advances_liability += netDetails.advance_credit;
  }

  // Inventory Asset Value (Unsold Stock Value in warehouse)
  const inventoryReport = await getInventoryLedgerReport();
  const total_inventory_value = inventoryReport.reduce((sum, item) => sum + Number(item.total_asset_value || 0), 0);

  // Accounts Payable (Supplier debt owed to market) & Supplier Advances Asset (active only)
  const suppliers = await db('suppliers')
    .modify((qb) => {
      if (hasSuppIsDeleted) qb.where('is_deleted', false);
    })
    .select('id');
  let total_accounts_payable = 0;
  let supplier_advances_asset = 0;
  for (const s of suppliers) {
    const netDetails = await computeSupplierNetBalance(s.id);
    total_accounts_payable += netDetails.outstanding_payable;
    supplier_advances_asset += netDetails.advance_payable;
  }

  // ── Pending OPEX Liability (Option B: Isolated Unpaid Operational Expenses) ──
  // Check 'expense_records' or 'expenses' for unpaid/pending operational expenses
  const expTable = (await db.schema.hasTable('expense_records'))
    ? 'expense_records'
    : ((await db.schema.hasTable('expenses')) ? 'expenses' : null);

  let pending_expenses_liability = 0;
  if (expTable) {
    const hasStatus = await db.schema.hasColumn(expTable, 'status');
    const hasPaidAmount = await db.schema.hasColumn(expTable, 'paid_amount');
    const hasPurchaseId = await db.schema.hasColumn(expTable, 'purchase_id');

    const pendingExpensesQuery = db(expTable);
    if (hasPurchaseId) {
      if (typeof (pendingExpensesQuery as any).whereNull === 'function') {
        pendingExpensesQuery.whereNull('purchase_id');
      } else {
        pendingExpensesQuery.where('purchase_id', null);
      }
    }
    if (hasStatus) {
      pendingExpensesQuery.whereIn('status', ['PENDING', 'UNPAID', 'pending', 'unpaid']);
    } else {
      pendingExpensesQuery.where('payment_method', 'UNPAID');
    }

    if (hasPaidAmount) {
      const res: any = await pendingExpensesQuery
        .select(db.raw('COALESCE(SUM(GREATEST(0, amount - COALESCE(paid_amount, 0))), 0) as total'))
        .first();
      pending_expenses_liability = Number(res?.total || 0);
    } else {
      const res: any = await pendingExpensesQuery.sum('amount as total').first();
      pending_expenses_liability = Number(res?.total || 0);
    }
  }

  const total_liquid = cash_drawer + bank_balances;
  const total_assets =
    total_liquid +
    market_receivables +
    total_inventory_value +
    supplier_advances_asset +
    post_dated_cheques;
  const total_liabilities =
    total_accounts_payable +
    customer_advances_liability +
    issued_post_dated_cheques +
    pending_expenses_liability;
  const net_business_capital = total_assets - total_liabilities;

  return {
    cash_drawer: Math.round(cash_drawer * 100) / 100,
    bank_balances: Math.round(bank_balances * 100) / 100,
    post_dated_cheques: Math.round(post_dated_cheques * 100) / 100,
    issued_post_dated_cheques: Math.round(issued_post_dated_cheques * 100) / 100,
    market_receivables: Math.round(market_receivables * 100) / 100,
    total_inventory_value: Math.round(total_inventory_value * 100) / 100,
    total_accounts_payable: Math.round(total_accounts_payable * 100) / 100,
    customer_advances_liability: Math.round(customer_advances_liability * 100) / 100,
    supplier_advances_asset: Math.round(supplier_advances_asset * 100) / 100,
    pending_expenses_liability: Math.round(pending_expenses_liability * 100) / 100,
    pending_opex_liability: Math.round(pending_expenses_liability * 100) / 100,
    total_liquid: Math.round(total_liquid * 100) / 100,
    total_assets: Math.round(total_assets * 100) / 100,
    total_liabilities: Math.round(total_liabilities * 100) / 100,
    net_business_capital: Math.round(net_business_capital * 100) / 100,
    total_market_capital: Math.round((total_liquid + post_dated_cheques + market_receivables + supplier_advances_asset) * 100) / 100,
  };
}

/**
 * GET /api/reports/liquidity/receivables
 */
export async function getLiquidityReceivablesDetail() {
  const hasCustIsDeleted = await db.schema.hasColumn('customers', 'is_deleted');
  const customers = await db('customers')
    .modify((qb) => {
      if (hasCustIsDeleted) qb.where('is_deleted', false);
    })
    .select('*');
  const list = [];

  for (const c of customers) {
    const netDetails = await computeCustomerNetBalance(c.id);

    if (netDetails.outstanding_balance > 0 || netDetails.advance_credit > 0) {
      list.push({
        customer_id: c.id,
        name: c.name,
        code: c.code,
        phone: c.phone || 'N/A',
        city: c.city || 'N/A',
        opening_balance: netDetails.opening_balance,
        invoice_balance: Math.round((netDetails.total_billed - netDetails.opening_balance) * 100) / 100,
        total_receivable: netDetails.outstanding_balance,
        advance_credit: netDetails.advance_credit,
        net_balance: netDetails.net_balance,
      });
    }
  }

  return list.sort((a, b) => b.total_receivable - a.total_receivable);
}

/**
 * GET /api/reports/liquidity/customer-advances
 */
export async function getLiquidityCustomerAdvancesDetail() {
  const hasCustIsDeleted = await db.schema.hasColumn('customers', 'is_deleted');
  const customers = await db('customers')
    .modify((qb) => {
      if (hasCustIsDeleted) qb.where('is_deleted', false);
    })
    .select('*');
  const list = [];

  for (const c of customers) {
    const netDetails = await computeCustomerNetBalance(c.id);

    if (netDetails.advance_credit > 0) {
      list.push({
        customer_id: c.id,
        name: c.name,
        code: c.code,
        phone: c.phone || 'N/A',
        city: c.city || 'N/A',
        opening_balance: netDetails.opening_balance,
        total_billed: netDetails.total_billed,
        total_paid: netDetails.total_paid,
        advance_credit: netDetails.advance_credit,
        net_balance: netDetails.net_balance,
      });
    }
  }

  return list.sort((a, b) => b.advance_credit - a.advance_credit);
}

/**
 * GET /api/reports/liquidity/payables
 */
export async function getLiquidityPayablesDetail() {
  const hasSuppIsDeleted = await db.schema.hasColumn('suppliers', 'is_deleted');
  const suppliers = await db('suppliers')
    .modify((qb) => {
      if (hasSuppIsDeleted) qb.where('is_deleted', false);
    })
    .select('*');
  const list = [];

  for (const s of suppliers) {
    const netDetails = await computeSupplierNetBalance(s.id);

    if (netDetails.outstanding_payable > 0 || netDetails.advance_payable > 0) {
      list.push({
        supplier_id: s.id,
        name: s.name,
        code: s.code,
        phone: s.phone || 'N/A',
        city: s.city || 'N/A',
        opening_payable: netDetails.opening_payable,
        invoice_balance: Math.round((netDetails.total_billed - netDetails.opening_payable) * 100) / 100,
        total_payable: netDetails.outstanding_payable,
        advance_payable: netDetails.advance_payable,
        net_balance: netDetails.net_balance,
      });
    }
  }

  return list.sort((a, b) => b.total_payable - a.total_payable);
}

/**
 * GET /api/reports/liquidity/pending-expenses
 */
export async function getLiquidityPendingExpensesDetail() {
  const expTable = (await db.schema.hasTable('expense_records'))
    ? 'expense_records'
    : ((await db.schema.hasTable('expenses')) ? 'expenses' : null);

  if (!expTable) return [];

  const hasStatus = await db.schema.hasColumn(expTable, 'status');
  const hasPaidAmount = await db.schema.hasColumn(expTable, 'paid_amount');
  const hasPurchaseId = await db.schema.hasColumn(expTable, 'purchase_id');

  let query = db(`${expTable} as e`);
  if (hasPurchaseId) {
    if (typeof (query as any).whereNull === 'function') {
      query = query.whereNull('e.purchase_id');
    } else {
      query = query.where('e.purchase_id', null);
    }
  }
  if (hasStatus) {
    query = query.whereIn('e.status', ['PENDING', 'UNPAID', 'pending', 'unpaid']);
  } else {
    query = query.where('e.payment_method', 'UNPAID');
  }

  const rows = await query
    .select(
      'e.id',
      'e.category',
      'e.description',
      'e.expense_date',
      'e.amount',
      hasPaidAmount ? 'e.paid_amount' : db.raw('0 as paid_amount'),
      hasPaidAmount
        ? db.raw('ROUND(CAST(e.amount - COALESCE(e.paid_amount, 0) AS numeric), 2) as remaining_amount')
        : 'e.amount as remaining_amount',
      hasStatus ? 'e.status' : db.raw("'PENDING' as status")
    )
    .orderBy('e.expense_date', 'desc');

  return rows.map((r: any) => ({
    id: r.id,
    category: r.category,
    description: r.description || 'Pending OPEX',
    expense_date: r.expense_date,
    amount: Number(r.amount || 0),
    paid_amount: Number(r.paid_amount || 0),
    remaining_amount: Number(r.remaining_amount !== undefined ? r.remaining_amount : r.amount || 0),
    status: r.status,
  }));
}

/**
 * GET /api/reports/liquidity/supplier-advances
 */
export async function getLiquiditySupplierAdvancesDetail() {
  const hasSuppIsDeleted = await db.schema.hasColumn('suppliers', 'is_deleted');
  const suppliers = await db('suppliers')
    .modify((qb) => {
      if (hasSuppIsDeleted) qb.where('is_deleted', false);
    })
    .select('*');
  const list = [];

  for (const s of suppliers) {
    const netDetails = await computeSupplierNetBalance(s.id);

    if (netDetails.advance_payable > 0) {
      list.push({
        supplier_id: s.id,
        name: s.name,
        code: s.code,
        phone: s.phone || 'N/A',
        city: s.city || 'N/A',
        opening_payable: netDetails.opening_payable,
        total_billed: netDetails.total_billed,
        total_paid: netDetails.total_paid,
        advance_payable: netDetails.advance_payable,
        net_balance: netDetails.net_balance,
      });
    }
  }

  return list.sort((a, b) => b.advance_payable - a.advance_payable);
}

/**
 * GET /api/reports/liquidity/unsold-stock
 */
export async function getLiquidityUnsoldStockDetail() {
  const inventory = await getInventoryLedgerReport();
  return inventory
    .filter((item) => item.total_kg > 0)
    .map((item) => ({
      product_id: item.product_id,
      name: item.product_name,
      code: item.product_code,
      base_unit: item.base_unit || 'KG',
      category: item.category,
      remaining_kg: item.total_kg,
      avg_cost: item.avg_cost,
      total_asset_value: item.total_asset_value,
      secondary_units_summary: item.secondary_units_summary,
    }))
    .sort((a, b) => b.total_asset_value - a.total_asset_value);
}

/**
 * GET /api/reports/sales-margin?timeFilter=...&productId=...
 * Dynamic Sales & Margin Report (WAC COGS)
 */
export async function getSalesMarginReport(productId?: string, timeFilter?: string) {
  const now = new Date();
  let startDate: Date | null = null;
  const endDate: Date = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

  if (timeFilter === 'today') {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  } else if (timeFilter === 'last_7_days') {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6, 0, 0, 0, 0);
  } else if (timeFilter === 'last_2_days') {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 0, 0, 0, 0);
  } else if (timeFilter === 'this_month') {
    startDate = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0);
  }

  let query = db('sales_invoice_items as sii')
    .innerJoin('sales_invoices as si', 'sii.invoice_id', 'si.id')
    .leftJoin('products as p', 'sii.product_id', 'p.id')
    .whereNotIn('si.status', ['CANCELLED', 'VOID'])
    .select(
      'si.id as invoice_id',
      'si.total_amount',
      'si.paid_amount',
      'sii.product_id',
      'sii.quantity',
      'sii.unit_price',
      'sii.total_price',
      'sii.net_kg_processed',
      'sii.applied_cogs_per_kg',
      'sii.estimated_cogs',
      'sii.actual_cogs',
      'p.rolling_avg_cost_per_kg',
      'p.cost_price as product_cost_price'
    );

  if (startDate) {
    query = query
      .whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [startDate.toISOString().split('T')[0]])
      .andWhereRaw('COALESCE(si.date, si.created_at::date) <= ?', [endDate.toISOString().split('T')[0]]);
  }

  if (productId) {
    query = query.where('sii.product_id', productId);
  }

  const rows = await query;

  let total_sales_value = 0;
  let total_cogs = 0;
  let period_cash_received = 0;

  const processedInvoices = new Set<string>();

  for (const r of rows) {
    const lineVal = Number(r.total_price || 0);
    total_sales_value += lineVal;

    const kg = Number(r.net_kg_processed || r.quantity || 0);
    const appliedCogs = Number(r.applied_cogs_per_kg || r.rolling_avg_cost_per_kg || r.product_cost_price || 0);
    const actualCogsVal = (r.actual_cogs !== null && r.actual_cogs !== undefined) ? Number(r.actual_cogs) : null;
    const estimatedCogsVal = Number(r.estimated_cogs || 0);
    const itemCogs =
      Number(r.quantity || 0) >= 0 &&
      (actualCogsVal ?? 0) >= 0 &&
      estimatedCogsVal > (actualCogsVal ?? 0)
        ? estimatedCogsVal
        : (actualCogsVal !== null ? actualCogsVal : (kg * appliedCogs));
    total_cogs += itemCogs;

    if (!processedInvoices.has(r.invoice_id)) {
      processedInvoices.add(r.invoice_id);
      const invTotal = Number(r.total_amount || 0);
      const invPaid = Number(r.paid_amount || 0);
      if (productId && invTotal > 0) {
        period_cash_received += lineVal * (invPaid / invTotal);
      } else {
        period_cash_received += invPaid;
      }
    }
  }

  total_sales_value = Math.round(total_sales_value * 100) / 100;
  total_cogs = Math.round(total_cogs * 100) / 100;
  const net_margin = Math.round((total_sales_value - total_cogs) * 100) / 100;
  const gross_margin_percent = total_sales_value > 0 ? Math.round((net_margin / total_sales_value) * 10000) / 10000 : 0;
  period_cash_received = Math.round(period_cash_received * 100) / 100;
  const period_udhaar_generated = Math.round(Math.max(0, total_sales_value - period_cash_received) * 100) / 100;

  return {
    time_filter: timeFilter || 'all_time',
    product_id: productId || null,
    total_sales_value,
    total_cogs,
    net_margin,
    gross_margin_percent,
    period_cash_received,
    period_udhaar_generated,
  };
}

export async function getProfitMatrixReport(productId?: string, timeFilter?: string) {
  return getSalesMarginReport(productId, timeFilter);
}

export async function getCashierTallyReport(userId: string) {
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const paymentsResult = await db('customer_payments')
    .where('created_by', userId)
    .where('created_at', '>=', startOfDay)
    .whereIn('payment_method', ['CASH', 'CASH_DRAWER', 'Cash', 'CASH_REFUND'])
    .sum('amount as total')
    .count('id as count')
    .first();

  const customerPaymentsCash = Number(paymentsResult?.total || 0);
  const paymentsCount = Number(paymentsResult?.count || 0);

  const posSalesResult = await db('sales_invoices')
    .where('created_by', userId)
    .whereNotIn('status', ['CANCELLED', 'VOID'])
    .where('created_at', '>=', startOfDay)
    .sum('paid_amount as total')
    .count('id as count')
    .first();

  const posSalesCash = Number(posSalesResult?.total || 0);
  const posSalesCount = Number(posSalesResult?.count || 0);

  const totalCashTally = customerPaymentsCash + posSalesCash;
  const totalCount = paymentsCount + posSalesCount;

  return {
    cashier_id: userId,
    today_date: startOfDay.toISOString().split('T')[0],
    customer_payments_cash: customerPaymentsCash,
    pos_sales_cash: posSalesCash,
    total_cash_tally: totalCashTally,
    transaction_count: totalCount,
  };
}

export async function getPnLReport(startDate?: string, endDate?: string) {
  try {
    const { startDateStr, endDateStr } = parseDateFilter(startDate, endDate);

    let salesQuery = db('sales_invoices as si')
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .select(db.raw('SUM(CAST(si.total_amount AS NUMERIC)) as total'));

    const cogsQuery = db('sales_invoice_items as sii')
      .whereIn('sii.invoice_id', function () {
        this.select('si.id')
          .from('sales_invoices as si')
          .whereNotIn('si.status', ['CANCELLED', 'VOID'])
          .modify((qb: any) => {
            if (startDateStr) {
              qb.whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [startDateStr]);
            }
            if (endDateStr) {
              qb.whereRaw('COALESCE(si.date, si.created_at::date) <= ?', [endDateStr]);
            }
          });
      })
      .select(db.raw(buildTotalCogsSumSql(undefined, 'total_cogs')));

    const hasPurchaseIdCol = await db.schema.hasColumn('expenses', 'purchase_id');
    let expensesQuery = db('expenses as e')
      .select(db.raw('SUM(CAST(e.amount AS NUMERIC)) as total'));

    if (hasPurchaseIdCol) {
      expensesQuery = expensesQuery.whereNull('e.purchase_id');
    }

    if (startDateStr) {
      salesQuery = salesQuery.whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [startDateStr]);
      expensesQuery = expensesQuery.whereRaw('COALESCE(e.expense_date, e.created_at::date) >= ?', [startDateStr]);
    }

    if (endDateStr) {
      salesQuery = salesQuery.whereRaw('COALESCE(si.date, si.created_at::date) <= ?', [endDateStr]);
      expensesQuery = expensesQuery.whereRaw('COALESCE(e.expense_date, e.created_at::date) <= ?', [endDateStr]);
    }

    const [salesRes, cogsRes, expRes] = await Promise.all([
      salesQuery.first(),
      cogsQuery.first(),
      expensesQuery.first(),
    ]);

    const total_sales = Math.round(Number((salesRes as any)?.total || 0) * 100) / 100;
    const total_cogs = Math.round(Number((cogsRes as any)?.total_cogs || 0) * 100) / 100;
    const total_expenses = Math.round(Number((expRes as any)?.total || 0) * 100) / 100;

    const gross_profit = Math.round((total_sales - total_cogs) * 100) / 100;
    const net_profit = Math.round((gross_profit - total_expenses) * 100) / 100;
    const rawMargin = total_sales > 0 ? (net_profit / total_sales) : 0;
    const net_profit_margin_percent = isFinite(rawMargin) ? Math.round(rawMargin * 10000) / 10000 : 0;

    return {
      total_sales,
      total_cogs,
      gross_profit,
      total_expenses,
      net_profit,
      net_profit_margin_percent,
    };
  } catch (err: any) {
    console.error("P&L API CRASH in getPnLReport:", err?.message || err, err?.stack);
    throw err;
  }
}

export async function getCashLedgerReport(startDate?: string, endDate?: string) {
  let custQuery = db('customer_payments as cp')
    .leftJoin('customers as c', 'cp.customer_id', 'c.id')
    .leftJoin('sales_invoices as si', 'cp.invoice_id', 'si.id')
    .leftJoin('sales_invoice_items as sii', 'si.id', 'sii.invoice_id')
    .leftJoin('products as p', 'sii.product_id', 'p.id')
    .whereIn('cp.payment_method', ['CASH', 'Cash', 'CASH_DRAWER', 'Cash in Drawer', 'CASH_REFUND', 'cash_refund'])
    .select(
      'cp.id',
      'cp.payment_date as date',
      'cp.created_at',
      'cp.payment_number',
      'si.invoice_number',
      'si.notes as invoice_notes',
      'cp.payment_method',
      'cp.payment_type',
      'cp.notes',
      'c.name as customer_name',
      'cp.amount as amount',
      db.raw(`
        COALESCE(
          json_agg(
            json_build_object(
              'product_name', p.name,
              'qty', sii.quantity,
              'net_kg', COALESCE(sii.net_kg_processed, sii.quantity),
              'price', sii.unit_price,
              'total', sii.total_price
            )
          ) FILTER (WHERE p.id IS NOT NULL),
          '[]'
        ) as order_details
      `)
    )
    .groupBy(
      'cp.id',
      'cp.payment_date',
      'cp.created_at',
      'cp.payment_number',
      'cp.payment_method',
      'cp.payment_type',
      'cp.notes',
      'c.name',
      'si.invoice_number',
      'si.notes',
      'cp.amount'
    )
    .orderBy('cp.created_at', 'desc');

  let suppQuery = db('supplier_payments as sp')
    .leftJoin('suppliers as s', 'sp.supplier_id', 's.id')
    .whereIn('sp.payment_method', ['CASH', 'Cash', 'CASH_DRAWER', 'Cash in Drawer', 'CASH_REFUND'])
    .select(
      'sp.id',
      'sp.payment_date as date',
      'sp.created_at',
      'sp.payment_number',
      'sp.payment_type',
      'sp.notes',
      's.name as supplier_name',
      'sp.amount'
    )
    .orderBy('sp.created_at', 'desc');

  const hasExpPay = await db.schema.hasTable('expense_payments');
  const hasStatus = await db.schema.hasColumn('expenses', 'status');
  let expQueryBuilder = db('expenses as e')
    .whereIn('e.payment_method', ['CASH', 'Cash', 'Cash in Drawer', 'CASH_DRAWER']);
  if (hasStatus) {
    expQueryBuilder = expQueryBuilder.whereIn('e.status', ['PAID', 'PARTIAL']);
  }

  let expQuery = hasExpPay
    ? db('expense_payments as ep')
        .join('expenses as e', 'ep.expense_id', 'e.id')
        .whereIn('ep.payment_method', ['CASH', 'Cash', 'Cash in Drawer', 'CASH_DRAWER'])
        .select(
          'e.id',
          'ep.payment_date as date',
          'ep.created_at',
          'e.category',
          'e.description',
          'ep.amount'
        )
        .orderBy('ep.created_at', 'desc')
    : expQueryBuilder
        .select(
          'e.id',
          'e.expense_date as date',
          'e.created_at',
          'e.category',
          'e.description',
          'e.amount as amount'
        )
        .orderBy('e.created_at', 'desc');

  const hasCdlInflowCat = await db.schema.hasColumn('cash_drawer_ledger', 'inflow_category');
  const hasCdlSourceType = await db.schema.hasColumn('cash_drawer_ledger', 'source_type');
  const hasCdlCreatedByLabel = await db.schema.hasColumn('cash_drawer_ledger', 'created_by_label');

  let transferQuery = db('cash_drawer_ledger as cdl')
    .where(function() {
      this.whereNull('cdl.reference_id')
        .orWhereILike('cdl.description', '%transfer%');
    })
    .select(
      'cdl.id',
      'cdl.transaction_date as date',
      db.raw("TO_CHAR(cdl.transaction_date, 'YYYY-MM-DD') as transaction_date_str"),
      'cdl.created_at',
      'cdl.type',
      'cdl.description',
      'cdl.amount',
      ...(hasCdlSourceType ? ['cdl.source_type as cdl_source_type'] : [db.raw('NULL as cdl_source_type')]),
      ...(hasCdlInflowCat ? ['cdl.inflow_category'] : [db.raw('NULL as inflow_category')]),
      ...(hasCdlCreatedByLabel ? ['cdl.created_by_label'] : [db.raw('NULL as created_by_label')])
    )
    .orderBy('cdl.created_at', 'desc');

  const hasEmpLedger = await db.schema.hasTable('employee_ledger');
  let empCashQuery = hasEmpLedger
    ? db('employee_ledger as el')
        .leftJoin('employees as emp', 'el.employee_id', 'emp.id')
        .where('el.payment_method', 'CASH')
        .whereIn('el.transaction_type', ['ADVANCE', 'PAYMENT'])
        .whereNull('el.expense_id')
        .select(
          'el.id',
          'el.date as date',
          'el.created_at',
          'el.transaction_type',
          'el.description',
          'el.amount',
          'emp.name as employee_name',
          'emp.employee_id as employee_code'
        )
        .orderBy('el.created_at', 'desc')
    : null;

  let bankSalesQuery = db('customer_payments as cp')
    .leftJoin('customers as c', 'cp.customer_id', 'c.id')
    .leftJoin('sales_invoices as si', 'cp.invoice_id', 'si.id')
    .leftJoin('bank_accounts as ba', 'cp.bank_account_id', 'ba.id')
    .leftJoin('sales_invoice_items as sii', 'si.id', 'sii.invoice_id')
    .leftJoin('products as p', 'sii.product_id', 'p.id')
    .whereNotNull('cp.invoice_id')
    .whereIn('cp.payment_method', ['BANK_TRANSFER', 'BANK', 'ONLINE'])
    .select(
      'cp.id',
      'cp.payment_date as date',
      'cp.created_at',
      'cp.payment_number',
      'si.invoice_number',
      'si.notes as invoice_notes',
      'cp.payment_method',
      'cp.payment_type',
      'cp.notes',
      'c.name as customer_name',
      'ba.bank_name as bank_name',
      'cp.amount as amount',
      db.raw(`
        COALESCE(
          json_agg(
            json_build_object(
              'product_name', p.name,
              'qty', sii.quantity,
              'net_kg', COALESCE(sii.net_kg_processed, sii.quantity),
              'price', sii.unit_price,
              'total', sii.total_price
            )
          ) FILTER (WHERE p.id IS NOT NULL),
          '[]'
        ) as order_details
      `)
    )
    .groupBy(
      'cp.id',
      'cp.payment_date',
      'cp.created_at',
      'cp.payment_number',
      'cp.payment_method',
      'cp.payment_type',
      'cp.notes',
      'c.name',
      'ba.bank_name',
      'si.invoice_number',
      'si.notes',
      'cp.amount'
    )
    .orderBy('cp.created_at', 'desc');

  if (startDate) {
    const startDateOnly = startDate.includes('T') ? startDate.split('T')[0] : startDate;
    custQuery = custQuery.where(function () {
      this.where('cp.created_at', '>=', startDate).orWhereRaw('cp.payment_date::text >= ?', [startDateOnly]);
    });
    suppQuery = suppQuery.where(function () {
      this.where('sp.created_at', '>=', startDate).orWhereRaw('sp.payment_date::text >= ?', [startDateOnly]);
    });
    expQuery = expQuery.where(function () {
      this.where('e.created_at', '>=', startDate).orWhereRaw('e.expense_date::text >= ?', [startDateOnly]);
    });
    transferQuery = transferQuery.where(function () {
      this.where('cdl.created_at', '>=', startDate).orWhereRaw('cdl.transaction_date::text >= ?', [startDateOnly]);
    });
    if (empCashQuery) {
      empCashQuery = empCashQuery.where(function () {
        this.where('el.created_at', '>=', startDate).orWhereRaw('el.date::text >= ?', [startDateOnly]);
      });
    }
    bankSalesQuery = bankSalesQuery.where(function () {
      this.where('cp.created_at', '>=', startDate).orWhereRaw('cp.payment_date::text >= ?', [startDateOnly]);
    });
  }

  if (endDate) {
    const endDateOnly = endDate.includes('T') ? endDate.split('T')[0] : endDate;
    const endTimestamp = endDate.includes('T') ? endDate : `${endDate}T23:59:59.999Z`;
    custQuery = custQuery.where(function () {
      this.where('cp.created_at', '<=', endTimestamp).orWhereRaw('cp.payment_date::text <= ?', [endDateOnly]);
    });
    suppQuery = suppQuery.where(function () {
      this.where('sp.created_at', '<=', endTimestamp).orWhereRaw('sp.payment_date::text <= ?', [endDateOnly]);
    });
    expQuery = expQuery.where(function () {
      this.where('e.created_at', '<=', endTimestamp).orWhereRaw('e.expense_date::text <= ?', [endDateOnly]);
    });
    transferQuery = transferQuery.where(function () {
      this.where('cdl.created_at', '<=', endTimestamp).orWhereRaw('cdl.transaction_date::text <= ?', [endDateOnly]);
    });
    if (empCashQuery) {
      empCashQuery = empCashQuery.where(function () {
        this.where('el.created_at', '<=', endTimestamp).orWhereRaw('el.date::text <= ?', [endDateOnly]);
      });
    }
    bankSalesQuery = bankSalesQuery.where(function () {
      this.where('cp.created_at', '<=', endTimestamp).orWhereRaw('cp.payment_date::text <= ?', [endDateOnly]);
    });
  }

  const [custRows, suppRows, expRows, transferRows, empCashRows, bankSalesRows] = await Promise.all([
    custQuery,
    suppQuery,
    expQuery,
    transferQuery.catch(() => []),
    empCashQuery ? empCashQuery.catch(() => []) : Promise.resolve([]),
    bankSalesQuery.catch(() => []),
  ]);

  const results: any[] = [];

  for (const item of custRows) {
    const rawOrderDetails = typeof item.order_details === 'string'
      ? JSON.parse(item.order_details)
      : (Array.isArray(item.order_details) ? item.order_details : []);

    const amt = Number(item.amount || 0);
    const isRefund = amt < 0;

    const isAdvanceDeposit = item.payment_type === 'ADVANCE_DEPOSIT' || item.payment_type === 'ADVANCE';

    const isPos = !isAdvanceDeposit && Boolean(
      (item.payment_number && /\bpos\b/i.test(item.payment_number)) ||
      (item.invoice_number && /^pos\b/i.test(item.invoice_number)) ||
      (item.notes && /\bpos\b/i.test(item.notes)) ||
      (item.invoice_notes && /\bpos\b/i.test(item.invoice_notes))
    );

    if (isRefund) {
      results.push({
        id: item.id,
        date: item.date,
        created_at: item.created_at,
        entry_type: 'CASH REFUND',
        source: 'OUTFLOW',
        source_type: 'OUTFLOW',
        transaction_type: 'WITHDRAWAL',
        description: `Customer Cash Refund: ${item.customer_name || 'Customer'}${item.invoice_number ? ` (Inv #${item.invoice_number})` : ''}`,
        amount: Math.abs(amt),
        cash_out: Math.abs(amt),
        cash_in: 0,
        order_details: Array.isArray(rawOrderDetails) ? rawOrderDetails : [],
      });
    } else {
      const source: 'POS' | 'CUSTOMER_PAYMENT' = isPos ? 'POS' : 'CUSTOMER_PAYMENT';
      results.push({
        id: item.id,
        date: item.date,
        created_at: item.created_at,
        entry_type: isPos ? 'POS SALE' : isAdvanceDeposit ? 'CUSTOMER ADVANCE' : 'CASH PAYMENT',
        source,
        source_type: source,
        transaction_type: 'DEPOSIT',
        description: isPos
          ? `Walk-in POS Sale: ${item.customer_name || 'Counter Customer'}`
          : isAdvanceDeposit
            ? `Advance Deposit (Cash) from ${item.customer_name || 'Customer'}${item.payment_number ? ` (${item.payment_number})` : ''}`
            : `Cash Payment from ${item.customer_name || 'Customer'}${item.invoice_number ? ` (Inv #${item.invoice_number})` : ''}`,
        amount: amt,
        cash_in: amt,
        cash_out: 0,
        order_details: Array.isArray(rawOrderDetails) ? rawOrderDetails : [],
      });
    }
  }

  for (const bItem of bankSalesRows) {
    const rawOrderDetails = typeof bItem.order_details === 'string'
      ? JSON.parse(bItem.order_details)
      : (Array.isArray(bItem.order_details) ? bItem.order_details : []);
    const amt = Math.abs(Number(bItem.amount || 0));
    if (amt <= 0) continue;

    results.push({
      id: `bank-memo-${bItem.id}`,
      date: bItem.date,
      created_at: bItem.created_at,
      entry_type: 'BANK SETTLEMENT',
      is_non_cash_memo: true,
      bank_name: bItem.bank_name || 'Bank',
      source: 'BANK_MEMO',
      source_type: 'BANK_MEMO',
      transaction_type: 'MEMO',
      description: `Bank Transfer (${bItem.bank_name || 'Bank'}): ${bItem.customer_name || 'Customer'}${bItem.invoice_number ? ` (Inv #${bItem.invoice_number})` : ''}`,
      amount: amt,
      cash_in: 0,
      cash_out: 0,
      order_details: Array.isArray(rawOrderDetails) ? rawOrderDetails : [],
    });
  }

  for (const sp of suppRows) {
    const amt = Number(sp.amount || 0);
    const isSupplierAdvance = sp.payment_type === 'ADVANCE_DEPOSIT' || sp.payment_type === 'ADVANCE';
    if (amt >= 0) {
      results.push({
        id: sp.id,
        date: sp.date,
        created_at: sp.created_at,
        entry_type: isSupplierAdvance ? 'SUPPLIER ADVANCE' : 'SUPPLIER PAYMENT',
        source: 'OUTFLOW',
        source_type: 'OUTFLOW',
        transaction_type: 'WITHDRAWAL',
        description: isSupplierAdvance
          ? `Advance Deposit (Cash) to Supplier: ${sp.supplier_name || 'Vendor'}${sp.payment_number ? ` (${sp.payment_number})` : ''}`
          : `Cash Payment to Supplier: ${sp.supplier_name || 'Vendor'}${sp.payment_number ? ` (${sp.payment_number})` : ''}`,
        amount: amt,
        cash_out: amt,
        cash_in: 0,
        order_details: [],
      });
    } else {
      results.push({
        id: sp.id,
        date: sp.date,
        created_at: sp.created_at,
        entry_type: 'SUPPLIER REFUND',
        source: 'CUSTOMER_PAYMENT',
        source_type: 'CUSTOMER_PAYMENT',
        transaction_type: 'DEPOSIT',
        description: `Supplier Cash Refund: ${sp.supplier_name || 'Vendor'}`,
        amount: Math.abs(amt),
        cash_in: Math.abs(amt),
        cash_out: 0,
        order_details: [],
      });
    }
  }

  for (const exp of expRows) {
    const amt = Number(exp.amount || 0);
    results.push({
      id: exp.id,
      date: exp.date,
      created_at: exp.created_at,
      entry_type: 'EXPENSE',
      source: 'OUTFLOW',
      source_type: 'OUTFLOW',
      transaction_type: 'WITHDRAWAL',
      description: `Cash Expense: ${exp.category || 'General'}${exp.description ? ` (${exp.description})` : ''}`,
      amount: amt,
      cash_out: amt,
      cash_in: 0,
      order_details: [],
    });
  }

  for (const t of (transferRows || [])) {
    const amt = Number(t.amount || 0);
    const isInflow = String(t.type || '').toUpperCase() === 'INFLOW' || String(t.type || '').toUpperCase() === 'DEPOSIT';
    const isOwnerCashInflow = String(t.cdl_source_type || '').toUpperCase() === 'OWNER_CASH_INFLOW';

    if (isOwnerCashInflow) {
      const dateStr =
        (typeof t.transaction_date_str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(t.transaction_date_str)
          ? t.transaction_date_str
          : toLocalCalendarDateString(t.date) || toLocalCalendarDateString(t.created_at)) || '';
      const catFromDesc = t.description && String(t.description).includes(' — ')
        ? String(t.description).split(' — ')[0].trim()
        : t.description;
      const catLabel = t.inflow_category || catFromDesc || 'Opening Cash (Galla)';
      let noteText = '';
      if (t.description) {
        const prefix = `${catLabel} — `;
        if (t.description.startsWith(prefix)) {
          noteText = t.description.slice(prefix.length);
        } else if (t.description !== catLabel) {
          noteText = t.description;
        }
      }
      results.push({
        id: t.id,
        date: dateStr,
        created_at: t.created_at,
        entry_type: 'OWNER CASH INFLOW',
        ledger_type: 'cash_inflow',
        isSale: false,
        is_owner_cash_inflow: true,
        inflow_category: catLabel,
        note: noteText,
        created_by_label: t.created_by_label || 'Owner',
        source: 'CUSTOMER_PAYMENT',
        source_type: 'CUSTOMER_PAYMENT',
        transaction_type: 'DEPOSIT',
        description: t.description || catLabel,
        amount: amt,
        cash_in: amt,
        cash_out: 0,
        order_details: [],
      });
      continue;
    }

    const isCapital = t.description && (
      t.description.toLowerCase().includes('capital') ||
      t.description.toLowerCase().includes('float') ||
      t.description.toLowerCase().includes('opening')
    );
    results.push({
      id: t.id,
      date: t.date,
      created_at: t.created_at,
      entry_type: isCapital ? 'OWNER CAPITAL' : 'BANK TRANSFER',
      source: isInflow ? 'CUSTOMER_PAYMENT' : 'OUTFLOW',
      source_type: isInflow ? 'CUSTOMER_PAYMENT' : 'OUTFLOW',
      transaction_type: isInflow ? 'DEPOSIT' : 'WITHDRAWAL',
      description: t.description || (isInflow ? 'Internal Bank Transfer to Drawer' : 'Internal Transfer from Drawer to Bank'),
      amount: amt,
      cash_in: isInflow ? amt : 0,
      cash_out: isInflow ? 0 : amt,
      order_details: [],
    });
  }

  for (const emp of (empCashRows || [])) {
    const amt = Number(emp.amount || 0);
    results.push({
      id: emp.id,
      date: emp.date,
      created_at: emp.created_at,
      entry_type: 'STAFF SALARY / ADVANCE',
      source: 'OUTFLOW',
      source_type: 'OUTFLOW',
      transaction_type: 'WITHDRAWAL',
      description: `Staff Payout: ${emp.employee_name || 'Staff'}${emp.employee_code ? ` (${emp.employee_code})` : ''} - ${emp.description || emp.transaction_type}`,
      amount: amt,
      cash_out: amt,
      cash_in: 0,
      order_details: [],
    });
  }

  results.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  return results;
}

export async function getPdcReport() {
  const customerPdcs = await db('customer_payments as cp')
    .join('customers as c', 'cp.customer_id', 'c.id')
    .leftJoin('sales_invoices as si', 'cp.invoice_id', 'si.id')
    .whereIn('cp.payment_method', ['Cheque', 'CHEQUE', 'PDC', 'POST_DATED_CHEQUE'])
    .andWhere('cp.cheque_status', 'PENDING')
    .select(
      'cp.id',
      'cp.payment_number',
      'cp.payment_date',
      'cp.amount',
      'cp.cheque_number',
      'cp.cheque_bank_name',
      'cp.cheque_due_date',
      'cp.cheque_status',
      'c.id as customer_id',
      'c.name as customer_name',
      'c.code as customer_code',
      'si.invoice_number'
    )
    .orderBy('cp.cheque_due_date', 'asc');

  return customerPdcs.map((item) => ({
    id: item.id,
    payment_number: item.payment_number,
    payment_date: item.payment_date,
    amount: Number(item.amount || 0),
    cheque_number: item.cheque_number || 'N/A',
    cheque_bank_name: item.cheque_bank_name || 'N/A',
    cheque_due_date: item.cheque_due_date || item.payment_date,
    cheque_status: item.cheque_status || 'PENDING',
    customer_id: item.customer_id,
    customer_name: item.customer_name,
    customer_code: item.customer_code,
    invoice_number: item.invoice_number || null,
  }));
}

export async function getIssuedPdcReport() {
  const { autoClearDueSupplierPdcs } = await import('../supplier-payments/supplier-payments.repository');
  await autoClearDueSupplierPdcs();

  const supplierPdcs = await db('supplier_payments as sp')
    .join('suppliers as s', 'sp.supplier_id', 's.id')
    .leftJoin('purchase_invoices as pi', 'sp.purchase_invoice_id', 'pi.id')
    .whereIn('sp.payment_method', ['Cheque', 'CHEQUE', 'PDC', 'POST_DATED_CHEQUE'])
    .andWhere('sp.cheque_status', 'PENDING')
    .select(
      'sp.id',
      'sp.payment_number',
      'sp.payment_date',
      'sp.amount',
      'sp.cheque_number',
      'sp.cheque_bank_name',
      'sp.cheque_due_date',
      'sp.cheque_status',
      's.id as supplier_id',
      's.name as supplier_name',
      's.code as supplier_code',
      'pi.invoice_number'
    )
    .orderBy('sp.cheque_due_date', 'asc');

  return supplierPdcs.map((item) => ({
    id: item.id,
    payment_number: item.payment_number,
    payment_date: item.payment_date,
    amount: Number(item.amount || 0),
    cheque_number: item.cheque_number || 'N/A',
    cheque_bank_name: item.cheque_bank_name || 'N/A',
    cheque_due_date: item.cheque_due_date || item.payment_date,
    cheque_status: item.cheque_status || 'PENDING',
    supplier_id: item.supplier_id,
    supplier_name: item.supplier_name,
    supplier_code: item.supplier_code,
    invoice_number: item.invoice_number || null,
  }));
}

export async function getIncomeStatementReport(startDate?: string, endDate?: string) {
  try {
    const now = new Date();
    const defaultStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0));
    const defaultEnd = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999));

    const filter = parseDateFilter(startDate, endDate);
    const sDateObj = filter.startDate || defaultStart;
    const eDateObj = filter.endDate || defaultEnd;
    const sDateOnly = filter.startDateStr || toDateOnlyString(sDateObj)!;
    const eDateOnly = filter.endDateStr || toDateOnlyString(eDateObj)!;

    // 1. Gross Sales & Delivery Revenue Query
    const salesQuery = db('sales_invoices as si')
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .where(function () {
        this.whereNull('si.invoice_type').orWhere('si.invoice_type', 'SALE');
      })
      .select(
        db.raw('SUM(CAST(COALESCE(si.total_amount, 0) AS NUMERIC) - CAST(COALESCE(si.delivery_charge, 0) AS NUMERIC)) as gross_sales'),
        db.raw('SUM(CAST(COALESCE(si.delivery_charge, 0) AS NUMERIC)) as delivery_revenue')
      )
      .whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [sDateOnly])
      .whereRaw('COALESCE(si.date, si.created_at::date) <= ?', [eDateOnly]);

    // 2. Sales Returns Query
    const returnsQuery = db('sales_invoices as si')
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .where(function () {
        this.where('si.invoice_type', 'CREDIT_NOTE')
          .orWhere('si.invoice_type', 'RETURN')
          .orWhere('si.total_amount', '<', 0);
      })
      .select(db.raw('SUM(ABS(CAST(COALESCE(si.total_amount, 0) AS NUMERIC))) as total_returns'))
      .whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [sDateOnly])
      .whereRaw('COALESCE(si.date, si.created_at::date) <= ?', [eDateOnly]);

    // 3. COGS Query (sums realized actual_cogs plus remaining estimated overdraft COGS placeholders)
    const cogsQuery = db('sales_invoice_items as sii')
      .whereIn('sii.invoice_id', function () {
        this.select('si.id')
          .from('sales_invoices as si')
          .whereNotIn('si.status', ['CANCELLED', 'VOID'])
          .where(function () {
            this.whereNull('si.invoice_type')
              .orWhere('si.invoice_type', 'SALE')
              .orWhere('si.invoice_type', 'CREDIT_NOTE')
              .orWhere('si.invoice_type', 'RETURN');
          })
          .whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [sDateOnly])
          .whereRaw('COALESCE(si.date, si.created_at::date) <= ?', [eDateOnly]);
      })
      .select(
        db.raw(buildTotalCogsSumSql(undefined, 'total_cogs'))
      );

    // 4. Operating Expenses Query (Inbound freight is capitalized into inventory/COGS and excluded from OPEX)
    const hasPurchaseIdCol = await db.schema.hasColumn('expenses', 'purchase_id');

    let expensesQuery = db('expenses as e')
      .select(db.raw('SUM(CAST(COALESCE(e.amount, 0) AS NUMERIC)) as total_expenses'))
      .whereRaw('COALESCE(e.expense_date, e.created_at::date) >= ?', [sDateOnly])
      .whereRaw('COALESCE(e.expense_date, e.created_at::date) <= ?', [eDateOnly]);

    // 5. Expenses Breakdown Query
    let expensesBreakdownQuery = db('expenses as e')
      .select('category', db.raw('SUM(CAST(COALESCE(amount, 0) AS NUMERIC)) as total'))
      .whereRaw('COALESCE(e.expense_date, e.created_at::date) >= ?', [sDateOnly])
      .whereRaw('COALESCE(e.expense_date, e.created_at::date) <= ?', [eDateOnly])
      .groupBy('category')
      .orderBy('total', 'desc');

    if (hasPurchaseIdCol) {
      expensesQuery = expensesQuery.whereNull('e.purchase_id');
      expensesBreakdownQuery = expensesBreakdownQuery.whereNull('e.purchase_id');
    }

    const [salesRes, returnsRes, cogsRes, expRes, breakdownRes] = await Promise.all([
      salesQuery.first(),
      returnsQuery.first(),
      cogsQuery.first(),
      expensesQuery.first(),
      expensesBreakdownQuery,
    ]);

    const gross_sales = Math.round(Number((salesRes as any)?.gross_sales || 0) * 100) / 100;
    const delivery_revenue = Math.round(Number((salesRes as any)?.delivery_revenue || 0) * 100) / 100;
    const sales_returns = Math.round(Number((returnsRes as any)?.total_returns || 0) * 100) / 100;
    const net_revenue = Math.round((gross_sales + delivery_revenue - sales_returns) * 100) / 100;

    const cogs = Math.round(Number((cogsRes as any)?.total_cogs || 0) * 100) / 100;
    const gross_profit = Math.round((net_revenue - cogs) * 100) / 100;
    const gross_margin_pct = net_revenue > 0 ? Math.round(((gross_profit / net_revenue) * 100) * 100) / 100 : 0;

    const operating_expenses = Math.round(Number((expRes as any)?.total_expenses || 0) * 100) / 100;
    const net_profit = Math.round((gross_profit - operating_expenses) * 100) / 100;
    const net_margin_pct = net_revenue > 0 ? Math.round(((net_profit / net_revenue) * 100) * 100) / 100 : 0;

    const expenses_breakdown = (breakdownRes || []).map((row: any) => ({
      category: row.category || 'Other',
      amount: Math.round(Number(row.total || 0) * 100) / 100,
    }));

    return {
      startDate: sDateOnly,
      endDate: eDateOnly,
      gross_sales,
      delivery_revenue,
      sales_returns,
      net_revenue,
      cogs,
      gross_profit,
      gross_margin_pct,
      operating_expenses,
      expenses_breakdown,
      net_profit,
      net_margin_pct,
    };
  } catch (err: any) {
    console.error('Income Statement API Crash:', err?.message || err, err?.stack);
    throw err;
  }
}

export async function getIncomeStatementReturnsDetail(startDate?: string, endDate?: string) {
  try {
    const now = new Date();
    const defaultStart = new Date(Date.UTC(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0));
    const defaultEnd = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999));

    const filter = parseDateFilter(startDate, endDate);
    const sDateOnly = filter.startDateStr || toDateOnlyString(defaultStart)!;
    const eDateOnly = filter.endDateStr || toDateOnlyString(defaultEnd)!;

    const query = db('sales_invoices as si')
      .innerJoin('sales_invoice_items as sii', 'sii.invoice_id', 'si.id')
      .leftJoin('customers as c', 'si.customer_id', 'c.id')
      .leftJoin('products as p', 'sii.product_id', 'p.id')
      .leftJoin('sales_invoices as psi', 'si.parent_invoice_id', 'psi.id')
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .where(function () {
        this.where('si.invoice_type', 'CREDIT_NOTE')
          .orWhere('si.invoice_type', 'RETURN')
          .orWhere('si.total_amount', '<', 0);
      })
      .select(
        'si.id as credit_note_id',
        'si.invoice_number as credit_note_number',
        'si.parent_invoice_id',
        'psi.invoice_number as original_invoice_number',
        'si.created_at',
        'si.date',
        'c.name as customer_name',
        'p.name as product_name',
        db.raw('ABS(CAST(COALESCE(sii.net_kg_processed, sii.quantity, 0) AS NUMERIC)) as returned_kg'),
        db.raw('ABS(CAST(COALESCE(sii.total_price, si.total_amount, 0) AS NUMERIC)) as refund_amount')
      )
      .whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [sDateOnly])
      .whereRaw('COALESCE(si.date, si.created_at::date) <= ?', [eDateOnly])
      .orderBy('si.created_at', 'desc');


    const rows = await query;

    return rows.map((r: any) => {
      let dateStr = '';
      if (r.date) {
        dateStr = String(r.date).split('T')[0];
      } else if (r.created_at) {
        dateStr = new Date(r.created_at).toISOString().split('T')[0];
      }

      return {
        date: dateStr,
        credit_note_id: r.credit_note_number || (r.credit_note_id ? `CN-${r.credit_note_id.slice(0, 8)}` : 'CN-N/A'),
        original_invoice_id: r.original_invoice_number || (r.parent_invoice_id ? `INV-${r.parent_invoice_id.slice(0, 8)}` : 'Direct Return'),
        customer_name: r.customer_name || 'Walk-in / Cash Customer',
        product_name: r.product_name || 'Returned Goods',
        returned_kg: Math.round(Number(r.returned_kg || 0) * 100) / 100,
        refund_amount: Math.round(Number(r.refund_amount || 0) * 100) / 100,
      };
    });
  } catch (err: any) {
    console.error('Income Statement Returns Detail Crash:', err?.message || err, err?.stack);
    throw err;
  }
}

export async function getMarginAnalyticsReport(startDate?: string, endDate?: string) {
  try {
    const { startDateStr, endDateStr } = parseDateFilter(startDate, endDate);

    // 1. Margin by Product
    let pQuery = db('sales_invoice_items as sii')
      .join('sales_invoices as si', 'sii.invoice_id', 'si.id')
      .join('products as p', 'sii.product_id', 'p.id')
      .leftJoin('categories as c', 'p.category_id', 'c.id')
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .where(function () {
        this.whereNull('si.invoice_type')
          .orWhere('si.invoice_type', 'SALE')
          .orWhere('si.invoice_type', 'CREDIT_NOTE')
          .orWhere('si.invoice_type', 'RETURN');
      })
      .groupBy('p.id', 'p.name', 'c.name', 'p.rolling_avg_cost_per_kg', 'p.cost_price')
      .select(
        'p.id as product_id',
        'p.name as product_name',
        db.raw("COALESCE(c.name, 'General') as category_name"),
        db.raw('SUM(CAST(COALESCE(sii.net_kg_processed, sii.quantity) AS NUMERIC)) as total_kg_sold'),
        db.raw('SUM(CAST(COALESCE(sii.total_price, 0) AS NUMERIC)) as total_revenue'),
        db.raw(
          buildTotalCogsSumSql('COALESCE(sii.applied_cogs_per_kg, p.rolling_avg_cost_per_kg, p.cost_price, 0)', 'total_cogs')
        )
      );

    // 2. Margin by Customer
    let cQuery = db('sales_invoices as si')
      .join('customers as cust', 'si.customer_id', 'cust.id')
      .join('sales_invoice_items as sii', 'sii.invoice_id', 'si.id')
      .leftJoin('products as p', 'sii.product_id', 'p.id')
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .where(function () {
        this.whereNull('si.invoice_type')
          .orWhere('si.invoice_type', 'SALE')
          .orWhere('si.invoice_type', 'CREDIT_NOTE')
          .orWhere('si.invoice_type', 'RETURN');
      })
      .groupBy('cust.id', 'cust.name')
      .select(
        'cust.id as customer_id',
        'cust.name as customer_name',
        db.raw('SUM(CAST(COALESCE(sii.net_kg_processed, sii.quantity) AS NUMERIC)) as total_volume_kg'),
        db.raw('SUM(CAST(COALESCE(sii.total_price, 0) AS NUMERIC)) as total_revenue'),
        db.raw(
          buildTotalCogsSumSql('COALESCE(sii.applied_cogs_per_kg, p.rolling_avg_cost_per_kg, p.cost_price, 0)', 'total_cogs')
        )
      );

    // 3. Daily Operational Velocity (Sales vs COGS) Trend Data Query
    let tQuery = db('sales_invoices as si')
      .join('sales_invoice_items as sii', 'sii.invoice_id', 'si.id')
      .leftJoin('products as p', 'sii.product_id', 'p.id')
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .where(function () {
        this.whereNull('si.invoice_type')
          .orWhere('si.invoice_type', 'SALE')
          .orWhere('si.invoice_type', 'CREDIT_NOTE')
          .orWhere('si.invoice_type', 'RETURN');
      })
      .groupByRaw('COALESCE(si.date, si.created_at::date)')
      .select(
        db.raw('COALESCE(si.date, si.created_at::date) as date'),
        db.raw('SUM(CAST(COALESCE(sii.total_price, 0) AS NUMERIC)) as daily_revenue'),
        db.raw(
          buildTotalCogsSumSql('COALESCE(sii.applied_cogs_per_kg, p.rolling_avg_cost_per_kg, p.cost_price, 0)', 'daily_cogs')
        )
      )
      .orderByRaw('COALESCE(si.date, si.created_at::date) ASC');

    if (startDateStr) {
      pQuery = pQuery.whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [startDateStr]);
      cQuery = cQuery.whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [startDateStr]);
      tQuery = tQuery.whereRaw('COALESCE(si.date, si.created_at::date) >= ?', [startDateStr]);
    }

    if (endDateStr) {
      pQuery = pQuery.whereRaw('COALESCE(si.date, si.created_at::date) <= ?', [endDateStr]);
      cQuery = cQuery.whereRaw('COALESCE(si.date, si.created_at::date) <= ?', [endDateStr]);
      tQuery = tQuery.whereRaw('COALESCE(si.date, si.created_at::date) <= ?', [endDateStr]);
    }

    const [productRows, customerRows, trendRows] = await Promise.all([pQuery, cQuery, tQuery]);

    const products = productRows.map((r: any) => {
      const kg = Math.round(Number(r.total_kg_sold || 0) * 100) / 100;
      const rev = Math.round(Number(r.total_revenue || 0) * 100) / 100;
      const cogs = Math.round(Number(r.total_cogs || 0) * 100) / 100;
      const profit = Math.round((rev - cogs) * 100) / 100;

      const avg_sell_price = kg > 0 ? Math.round((rev / kg) * 100) / 100 : 0;
      const avg_wac_cogs = kg > 0 ? Math.round((cogs / kg) * 100) / 100 : 0;
      const rawMargin = avg_sell_price > 0 ? (((avg_sell_price - avg_wac_cogs) / avg_sell_price) * 100) : 0;
      const gross_margin_pct = isFinite(rawMargin) ? Math.round(rawMargin * 10) / 10 : 0;

      return {
        product_id: r.product_id,
        product_name: r.product_name,
        category_name: r.category_name,
        total_kg_sold: kg,
        total_revenue: rev,
        total_cogs: cogs,
        total_profit: profit,
        avg_sell_price,
        avg_wac_cogs,
        gross_margin_pct,
      };
    }).sort((a: any, b: any) => (b.gross_margin_pct || 0) - (a.gross_margin_pct || 0));

    const customers = customerRows.map((r: any) => {
      const kg = Math.round(Number(r.total_volume_kg || 0) * 100) / 100;
      const rev = Math.round(Number(r.total_revenue || 0) * 100) / 100;
      const cogs = Math.round(Number(r.total_cogs || 0) * 100) / 100;
      const profit = Math.round((rev - cogs) * 100) / 100;
      const rawMargin = rev > 0 ? ((profit / rev) * 100) : 0;
      const gross_margin_pct = isFinite(rawMargin) ? Math.round(rawMargin * 10) / 10 : 0;

      return {
        customer_id: r.customer_id,
        customer_name: r.customer_name,
        total_volume_kg: kg,
        total_revenue: rev,
        total_cogs: cogs,
        total_profit: profit,
        gross_margin_pct,
      };
    }).sort((a: any, b: any) => (b.total_revenue || 0) - (a.total_revenue || 0));

    const trend_data = trendRows.map((r: any) => {
      const rev = Math.round(Number(r.daily_revenue || 0) * 100) / 100;
      const cogs = Math.round(Number(r.daily_cogs || 0) * 100) / 100;
      const profit = Math.round((rev - cogs) * 100) / 100;
      const rawMargin = rev > 0 ? ((profit / rev) * 10000) / 100 : 0;
      const margin_pct = isFinite(rawMargin) ? rawMargin : 0;
      let dateStr = '';
      if (r.date) {
        try {
          dateStr = new Date(r.date).toISOString().split('T')[0];
        } catch {
          dateStr = String(r.date);
        }
      }
      return {
        date: dateStr || String(r.date || ''),
        daily_revenue: rev,
        daily_cogs: cogs,
        daily_profit: profit,
        margin_pct,
      };
    }).sort((a: any, b: any) => (a.date > b.date ? 1 : -1));

    return {
      startDate: startDateStr,
      endDate: endDateStr,
      products,
      customers,
      trend_data,
    };
  } catch (err: any) {
    console.error('Margin Analytics API Crash:', err?.message || err, err?.stack);
    throw err;
  }
}

export async function getInventoryValuationReport() {
  try {
    const rows = await db('products as p')
      .leftJoin('categories as c', 'p.category_id', 'c.id')
      .where('p.is_active', true)
      .select(
        'p.id',
        'p.name as product_name',
        'p.code',
        'p.size',
        'p.base_unit',
        'c.name as category',
        'p.total_stock_kg',
        'p.rolling_avg_cost_per_kg',
        'p.cost_price',
        'p.low_stock_threshold',
        'p.sale_price',
        'p.fixed_retail_price_per_kg'
      )
      .orderBy('p.name', 'asc');

    // Fetch inventory batches / FIFO price buckets (strictly excluding fully returned batches)
    let batchesRaw: any[] = [];
    const hasBatchesTable = await db.schema.hasTable('inventory_batches');
    if (hasBatchesTable) {
      batchesRaw = await db('inventory_batches as ib')
        .leftJoin('purchase_invoices as pi', 'ib.purchase_invoice_id', 'pi.id')
        .where('ib.original_qty', '>', 0)
        .andWhere('ib.status', '!=', 'RETURNED')
        .select(
          'ib.id as bucket_id',
          'ib.product_id',
          'ib.batch_number',
          db.raw('COALESCE(ib.batch_buy_price_per_kg, ib.buy_price_per_kg, 0) as buy_price_per_kg'),
          'ib.original_qty as original_stock',
          'ib.remaining_qty as remaining_stock',
          'ib.status',
          'ib.created_at',
          'pi.date as invoice_date'
        )
        .orderBy('ib.created_at', 'asc');
    }

    const batchMap = new Map<string, any[]>();
    for (const b of batchesRaw) {
      const list = batchMap.get(b.product_id) || [];
      const orig = Math.round(Number(b.original_stock || 0) * 100) / 100;
      const rem = Math.round(Number(b.remaining_stock || 0) * 100) / 100;
      const buyPrice = Math.round(Number(b.buy_price_per_kg || 0) * 100) / 100;
      const dateStr = b.invoice_date
        ? String(b.invoice_date).split('T')[0]
        : b.created_at
        ? new Date(b.created_at).toISOString().split('T')[0]
        : new Date().toISOString().split('T')[0];

      list.push({
        bucket_id: b.bucket_id,
        batch_number: b.batch_number || `LOT-${b.bucket_id.slice(0, 6)}`,
        created_date: dateStr,
        buy_price_per_kg: buyPrice,
        original_stock: orig,
        remaining_stock: rem,
        status: b.status || (rem > 0 ? 'ACTIVE' : 'DEPLETED'),
      });
      batchMap.set(b.product_id, list);
    }

    // Fetch Lifetime Sales per product
    const salesAgg = await db('sales_invoice_items as sii')
      .join('sales_invoices as si', 'sii.invoice_id', 'si.id')
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .groupBy('sii.product_id')
      .select(
        'sii.product_id',
        db.raw('SUM(CAST(COALESCE(sii.net_kg_processed, sii.quantity) AS NUMERIC)) as lifetime_kg_sold'),
        db.raw('SUM(CAST(COALESCE(sii.total_price, 0) AS NUMERIC)) as lifetime_revenue'),
        db.raw(
          buildTotalCogsSumSql('COALESCE(sii.applied_cogs_per_kg, 0)', 'lifetime_cogs')
        )
      );

    const salesMap = new Map<string, { kgSold: number; revenue: number; cogs: number }>();
    for (const s of salesAgg) {
      salesMap.set(s.product_id, {
        kgSold: Math.round(Number(s.lifetime_kg_sold || 0) * 100) / 100,
        revenue: Math.round(Number(s.lifetime_revenue || 0) * 100) / 100,
        cogs: Math.round(Number(s.lifetime_cogs || 0) * 100) / 100,
      });
    }

    // Fetch Lifetime Purchases per product
    const purchasesAgg = await db('purchase_invoice_items as pii')
      .join('purchase_invoices as pi', 'pii.purchase_invoice_id', 'pi.id')
      .whereNotIn('pi.status', ['CANCELLED', 'VOID'])
      .groupBy('pii.product_id')
      .select(
        'pii.product_id',
        db.raw('SUM(CAST(COALESCE(pii.net_kg_added, pii.actual_weight_kg, pii.quantity) AS NUMERIC)) as lifetime_kg_acquired')
      );

    const purchasesMap = new Map<string, number>();
    for (const p of purchasesAgg) {
      purchasesMap.set(p.product_id, Math.round(Number(p.lifetime_kg_acquired || 0) * 100) / 100);
    }

    // Fetch Lifetime Acquired stock strictly from non-returned batches (WHERE original_qty > 0 AND status != 'RETURNED')
    const batchAcquiredMap = new Map<string, number>();
    if (hasBatchesTable) {
      const batchAcquiredAgg = await db('inventory_batches')
        .where('original_qty', '>', 0)
        .andWhere('status', '!=', 'RETURNED')
        .groupBy('product_id')
        .select(
          'product_id',
          db.raw('SUM(CAST(original_qty AS NUMERIC)) as lifetime_batch_acquired')
        );

      for (const b of batchAcquiredAgg) {
        batchAcquiredMap.set(b.product_id, Math.round(Number(b.lifetime_batch_acquired || 0) * 100) / 100);
      }
    }

    let total_warehouse_capital = 0;

    const products = rows.map((r: any) => {
      const stock_on_hand = Math.round(Number(r.total_stock_kg || 0) * 100) / 100;
      const fallbackWac = Math.round(Number(r.rolling_avg_cost_per_kg || r.cost_price || 0) * 100) / 100;

      let buckets = batchMap.get(r.id) || [];
      let fifoValuation = 0;
      let totalBatchRemaining = 0;
      for (const b of buckets) {
        const rem = Number(b.remaining_stock || 0);
        const price = Number(b.buy_price_per_kg || 0);
        if (rem > 0) {
          fifoValuation += rem * price;
          totalBatchRemaining += rem;
        }
      }

      const asset_value = totalBatchRemaining > 0
        ? Math.round(fifoValuation * 100) / 100
        : Math.round(stock_on_hand * fallbackWac * 100) / 100;

      const current_wac = stock_on_hand > 0
        ? Math.round((asset_value / stock_on_hand) * 100) / 100
        : fallbackWac;

      total_warehouse_capital += asset_value;

      if (buckets.length === 0 && stock_on_hand > 0) {
        buckets = [
          {
            bucket_id: `INITIAL-${r.id.slice(0, 8)}`,
            batch_number: 'LOT-INITIAL',
            created_date: new Date().toISOString().split('T')[0],
            buy_price_per_kg: current_wac,
            original_stock: stock_on_hand,
            remaining_stock: stock_on_hand,
            status: 'ACTIVE',
          },
        ];
      }

      const salesData = salesMap.get(r.id) || { kgSold: 0, revenue: 0, cogs: 0 };
      const acquiredFromPurchases = purchasesMap.get(r.id) || 0;
      const acquiredFromBatches = batchAcquiredMap.get(r.id);
      const lifetime_kg_acquired = acquiredFromBatches !== undefined && acquiredFromBatches > 0
        ? acquiredFromBatches
        : (acquiredFromPurchases > 0 ? acquiredFromPurchases : Math.round((stock_on_hand + salesData.kgSold) * 100) / 100);
      const lifetime_kg_sold = salesData.kgSold;

      const profit = salesData.revenue - salesData.cogs;
      const all_time_gross_margin = salesData.revenue > 0 ? Math.round((profit / salesData.revenue) * 10000) / 100 : 0;

      const low_stock_threshold = Math.round(Number(r.low_stock_threshold || 0) * 100) / 100;
      const is_low_stock = low_stock_threshold > 0 ? stock_on_hand <= low_stock_threshold : stock_on_hand <= 0;
      const deficit_kg = low_stock_threshold > 0 && stock_on_hand < low_stock_threshold
        ? Math.max(0, Math.round((low_stock_threshold - stock_on_hand) * 100) / 100)
        : 0;

      const activeSellingPrice = Math.round(Number(r.fixed_retail_price_per_kg || r.sale_price || 0) * 100) / 100;
      const base_unit = String(r.base_unit || '').trim().toUpperCase() === 'PCS' ? 'PCS' : 'KG';

      return {
        id: r.id,
        product_name: r.product_name || 'Unnamed Product',
        code: r.code || '',
        size: r.size || '',
        base_unit,
        category: r.category || 'General',
        current_stock_kg: stock_on_hand,
        stock_on_hand,
        current_wac,
        asset_value,
        total_asset_value: asset_value,
        low_stock_threshold,
        is_low_stock,
        deficit_kg,
        buckets,
        lifetime_kg_sold,
        lifetime_kg_acquired,
        all_time_gross_margin,
        sale_price: activeSellingPrice,
        selling_price: activeSellingPrice,
      };
    });

    return {
      total_warehouse_capital: Math.round(total_warehouse_capital * 100) / 100,
      products,
    };
  } catch (err: any) {
    console.error('Inventory Valuation Report Crash:', err?.message || err, err?.stack);
    throw err;
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_YYYY_MM_DD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

function toLocalCalendarDateString(value: Date | string | undefined | null): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
    const d = new Date(trimmed);
    if (!Number.isNaN(d.getTime())) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
    return trimmed.slice(0, 10);
  }
  if (Number.isNaN(value.getTime())) return undefined;
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`;
}

export interface OwnerCashInflowInput {
  amount: number;
  date: string;
  category: string;
  note?: string;
}

function normalizeOwnerCashInflowInput(data: OwnerCashInflowInput) {
  const amt = Math.round(Number(data.amount) * 100) / 100;
  if (!Number.isFinite(amt) || amt <= 0) {
    throw Object.assign(new Error('Amount must be a positive number greater than 0'), { statusCode: 400 });
  }
  const dateStr = String(data.date || '').trim();
  if (!DATE_YYYY_MM_DD_REGEX.test(dateStr)) {
    throw Object.assign(new Error('Date must be in YYYY-MM-DD format'), { statusCode: 400 });
  }
  const category = String(data.category || 'Opening Cash (Galla)').trim().slice(0, 100);
  if (!category) {
    throw Object.assign(new Error('Category / Type is required'), { statusCode: 400 });
  }
  const note = String(data.note || '').trim().slice(0, 400);
  const description = note ? `${category} — ${note}` : category;
  return { amt, dateStr, category, note, description };
}

export async function createOwnerCashInflow(
  data: OwnerCashInflowInput,
  userId?: string,
  actorLabel = 'Owner',
) {
  const { amt, dateStr, category, note, description } = normalizeOwnerCashInflowInput(data);

  return db.transaction(async (trx) => {
    const hasSourceType = await trx.schema.hasColumn('cash_drawer_ledger', 'source_type');
    const hasInflowCat = await trx.schema.hasColumn('cash_drawer_ledger', 'inflow_category');
    const hasCreatedByLabel = await trx.schema.hasColumn('cash_drawer_ledger', 'created_by_label');

    const payload: Record<string, any> = {
      type: 'INFLOW',
      amount: amt,
      description,
      reference_id: null,
      transaction_date: dateStr,
      created_by: userId && UUID_REGEX.test(userId) ? userId : null,
    };

    if (hasSourceType) payload.source_type = 'OWNER_CASH_INFLOW';
    if (hasInflowCat) payload.inflow_category = category;
    if (hasCreatedByLabel) payload.created_by_label = String(actorLabel || 'Owner').slice(0, 150);

    const [created] = await trx('cash_drawer_ledger').insert(payload).returning('*');
    return {
      ...created,
      date: dateStr,
      inflow_category: category,
      note,
      isSale: false,
      ledger_type: 'cash_inflow',
      is_owner_cash_inflow: true,
      created_by_label: payload.created_by_label || 'Owner',
    };
  });
}

export async function updateOwnerCashInflow(
  id: string,
  data: OwnerCashInflowInput,
  actorLabel = 'Owner',
) {
  if (!UUID_REGEX.test(String(id || ''))) {
    throw Object.assign(new Error('Invalid cash inflow ID'), { statusCode: 400 });
  }
  const { amt, dateStr, category, note, description } = normalizeOwnerCashInflowInput(data);

  return db.transaction(async (trx) => {
    const hasSourceType = await trx.schema.hasColumn('cash_drawer_ledger', 'source_type');
    const hasInflowCat = await trx.schema.hasColumn('cash_drawer_ledger', 'inflow_category');
    const hasUpdatedBy = await trx.schema.hasColumn('cash_drawer_ledger', 'updated_by');

    let query = trx('cash_drawer_ledger').where({ id }).whereNull('reference_id');
    if (hasSourceType) {
      query = query.andWhere('source_type', 'OWNER_CASH_INFLOW');
    }
    const existing = await query.first();
    if (!existing) {
      throw Object.assign(new Error('Owner cash inflow entry not found'), { statusCode: 404 });
    }

    const updatePayload: Record<string, any> = {
      amount: amt,
      transaction_date: dateStr,
      description,
      updated_at: trx.fn.now(),
    };
    if (hasInflowCat) updatePayload.inflow_category = category;
    if (hasUpdatedBy) updatePayload.updated_by = String(actorLabel || 'Owner').slice(0, 150);

    const [updated] = await trx('cash_drawer_ledger')
      .where({ id })
      .update(updatePayload)
      .returning('*');

    return {
      ...updated,
      date: dateStr,
      inflow_category: category,
      note,
      isSale: false,
      ledger_type: 'cash_inflow',
      is_owner_cash_inflow: true,
    };
  });
}

export async function deleteOwnerCashInflow(id: string) {
  if (!UUID_REGEX.test(String(id || ''))) {
    throw Object.assign(new Error('Invalid cash inflow ID'), { statusCode: 400 });
  }

  return db.transaction(async (trx) => {
    const hasSourceType = await trx.schema.hasColumn('cash_drawer_ledger', 'source_type');
    let query = trx('cash_drawer_ledger').where({ id }).whereNull('reference_id');
    if (hasSourceType) {
      query = query.andWhere('source_type', 'OWNER_CASH_INFLOW');
    }
    const existing = await query.first();
    if (!existing) {
      throw Object.assign(new Error('Owner cash inflow entry not found'), { statusCode: 404 });
    }

    await trx('cash_drawer_ledger').where({ id }).del();
    return { deleted: true, id };
  });
}


