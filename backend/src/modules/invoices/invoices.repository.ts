import db from '../../db/knex';
import { Knex } from 'knex';
import { CreateInvoiceInput, CreateSalesReturnInput, UpdateInvoiceInput } from './invoices.schemas';
import { estimateOverdraftCogs, getLatestMarketBatchPrice } from '../../shared/overdraftPricing';
import { ValidationError, NotFoundError, ConflictError } from '../../shared/errors';
import { isPcsUnit, isWholeNumberQty, normalizeProductUnit } from '../../shared/productUnit';
import { generateCustomerCode } from '../customers/customers.repository';
import { WALKIN_CUSTOMER_PHONE } from '../../db/seeds/06_walkin_customer';
import { getBankAccountBalance, getCashDrawerBalance } from '../bank-accounts/bank-accounts.repository';
import {
  enrichCustomerContraRows,
  recordDirectToSupplierContraPayment,
  reverseDirectToSupplierContraPayments,
} from '../payments/tripartite-contra.helper';

export function isWalkInCustomer(
  customer?: {
    id?: string;
    name?: string | null;
    code?: string | null;
    phone?: string | null;
    customer_type?: string | null;
    is_walk_in?: boolean | null;
  } | null,
  parentInvoice?: { walk_in_customer_name?: string | null } | null
): boolean {
  if (!customer) return false;
  if (customer.is_walk_in) return true;
  if (parentInvoice?.walk_in_customer_name && String(parentInvoice.walk_in_customer_name).trim() !== '') {
    return true;
  }
  const code = String(customer.code || '').trim().toUpperCase();
  const name = String(customer.name || '').trim().toLowerCase();
  const phone = String(customer.phone || '').trim();
  if (code === 'WALK-IN' || code === 'CUST-WALKIN') return true;
  if (phone === WALKIN_CUSTOMER_PHONE || phone === '0000000000') return true;
  if (name.includes('walk-in') || name.includes('walk in')) return true;
  return false;
}

export interface InvoiceRow {
  id: string;
  customer_id: string;
  walk_in_customer_name?: string | null;
  invoice_number: string;
  date: Date;
  due_date: Date | null;
  subtotal: number;
  discount: number;
  delivery_charge: number;
  slip_charges: number;
  total_amount: number;
  paid_amount: number;
  status: string;
  notes: string | null;
  transport?: string | null;
  created_at: Date;
  updated_at: Date;
}

export async function generateNextInvoiceNumber(trx?: Knex.Transaction | Knex): Promise<string> {
  const query = trx || db;
  if (trx) {
    await trx.raw('SELECT pg_advisory_xact_lock(90001)');
  }
  const rows = await query('sales_invoices')
    .where('invoice_number', 'like', 'INV-%')
    .select('invoice_number');

  let maxNum = 0;
  for (const r of rows) {
    if (r.invoice_number && !r.invoice_number.startsWith('POS-')) {
      const numPart = r.invoice_number.replace('INV-', '');
      const num = parseInt(numPart, 10);
      if (!isNaN(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }

  return `INV-${(maxNum + 1).toString().padStart(5, '0')}`;
}

export async function createInvoiceWithItems(
  input: CreateInvoiceInput,
  invoiceNumber?: string,
  userId?: string
): Promise<string> {
  return await db.transaction(async (trx) => {
    const offlineId = (input as any).offline_id ? String((input as any).offline_id).trim() : '';
    if (offlineId) {
      const existing = await trx('sales_invoices')
        .where({ offline_id: offlineId })
        .first();
      if (existing) {
        return existing.id;
      }
    }

    if (!invoiceNumber) {
      invoiceNumber = await generateNextInvoiceNumber(trx);
    }
    // Force truncation to 2 decimal places before inserting into sales_invoice_items
    const sanitizedItems = (input.items || []).map((item: any) => {
      const quantity = Number(item.quantity) || 0;
      const unit_price = Math.round(Number(item.unit_price) * 100) / 100;
      if (unit_price < 0) {
        throw new Error('Unit price cannot be negative');
      }
      const total_price = item.total_price !== undefined || item.total !== undefined
        ? Math.round(Number(item.total_price ?? item.total) * 100) / 100
        : Math.round(quantity * unit_price * 100) / 100;

      return {
        ...item,
        quantity,
        unit_price,
        total_price,
      };
    });

    let subtotal = 0;
    const itemsToInsert = [];

    for (const item of sanitizedItems) {
      const total_price = item.total_price;
      subtotal += total_price;

      const product = await trx('products as p')
        .join('categories as c', 'p.category_id', 'c.id')
        .where('p.id', item.product_id)
        .select(
          'p.id',
          'p.name',
          'p.name_urdu',
          'p.size',
          'p.base_unit',
          'p.total_stock_kg',
          'p.rolling_avg_cost_per_kg',
          'p.min_markup_percent',
          'c.bag_weight_kg'
        )
        .first();

      if (!product) {
        throw new Error(`Product ${item.product_id} not found.`);
      }

      const productBaseUnit = normalizeProductUnit(product.base_unit);
      const rawSelectedUnit = String((item as any).selected_unit || '').trim();
      if (productBaseUnit === 'PCS') {
        if (!isWholeNumberQty(Number(item.quantity))) {
          throw new ValidationError(`"${product.name}" is sold in Pieces (PCS), so quantity must be a whole number.`);
        }
      } else if (rawSelectedUnit.toUpperCase() === 'PCS') {
        throw new ValidationError(`"${product.name}" is sold in KG and cannot be billed in Pieces (PCS).`);
      }

      const selected_unit = productBaseUnit === 'PCS' ? 'PCS' : (rawSelectedUnit || 'KG');

      const itemSize = (item.size && String(item.size).trim().length > 0)
        ? String(item.size).trim()
        : (product.size && String(product.size).trim().length > 0 ? String(product.size).trim() : '');

      if (!itemSize) {
        throw new Error('Size/Variant is compulsory');
      }

      const bagWeight = Number(product.bag_weight_kg || 25.0);
      const unitMultiplier = productBaseUnit === 'PCS'
        ? 1.0
        : (selected_unit.toLowerCase() === 'bag' || selected_unit.toLowerCase() === 'bora')
          ? bagWeight
          : 1.0;

      const sold_kg = Number(item.quantity) * unitMultiplier;

      if (sold_kg < 0) {
        // ── RETURN LINE ITEM: Add Stock Back ──
        const abs_kg = Math.abs(sold_kg);
        const avgCost = Number(product.rolling_avg_cost_per_kg || 0);

        await trx('products')
          .where({ id: product.id })
          .update({
            total_stock_kg: trx.raw('total_stock_kg + ?', [abs_kg]),
            updated_at: new Date(),
          });

        itemsToInsert.push({
          product_id: item.product_id,
          variant_id: (item as any).variant_id || null,
          size: itemSize,
          batch_id: null,
          quantity: item.quantity,
          selected_unit,
          actual_weight_per_unit: unitMultiplier,
          net_kg_processed: sold_kg,
          applied_cogs_per_kg: avgCost,
          unit_price: item.unit_price,
          total_price,
          is_deferred: false,
          estimated_cogs: Math.round(abs_kg * avgCost * 100) / 100,
          actual_cogs: Math.round(abs_kg * avgCost * 100) / 100,
          missing_qty: 0,
          name_urdu: product.name_urdu || null,
        });


        // Record RETURN inventory transaction
        await trx('inventory_transactions').insert({
          product_id: item.product_id,
          transaction_type: 'RETURN',
          quantity_kg: abs_kg,
          unit_cost: avgCost,
          total_asset_value: Math.round(abs_kg * avgCost * 100) / 100,
          capital_equity_value: 0,
          notes: `Sales Return Invoice ${invoiceNumber}`,
          created_by: userId,
        });
      } else {
        // ── SALE LINE ITEM: Backorder Sales Engine & Deferred Fulfillment ──
        // Concurrency Safety Wall: Lock row and query live inventory bucket in real-time
        const liveProduct = await trx('products')
          .where({ id: item.product_id })
          .forUpdate()
          .select('id', 'name', 'total_stock_kg', 'rolling_avg_cost_per_kg', 'cost_price', 'min_markup_percent')
          .first();

        const live_stock = Math.max(0, Number(liveProduct?.total_stock_kg ?? product.total_stock_kg ?? 0));
        const requested_qty = sold_kg;
        const available_qty = Math.min(live_stock, requested_qty);
        const missing_qty = Math.max(0, requested_qty - available_qty);
        const is_deferred = missing_qty > 0;

        let kgToDeduct = available_qty;
        let totalAvailableCogs = 0;
        let primaryBatchId: string | null = null;
        const itemBatchDepletions: {
          batch_id: string;
          qty_deducted: number;
          cogs_per_kg: number;
        }[] = [];

        if (available_qty > 0) {
          // ── Auto-FIFO Price-Bucket Stock Deduction for available stock ──
          const activeBuckets = await trx('inventory_batches')
            .where('product_id', item.product_id)
            .andWhere('remaining_qty', '>', 0)
            .orderBy('created_at', 'asc'); // Oldest first

          for (const bucket of activeBuckets) {
            if (kgToDeduct <= 0) break;
            if (!primaryBatchId) primaryBatchId = bucket.id;

            const available = Number(bucket.remaining_qty || 0);
            const buyPrice = Number(bucket.batch_buy_price_per_kg ?? bucket.buy_price_per_kg ?? 0);

            if (available >= kgToDeduct) {
              const qtyToTake = kgToDeduct;
              const newRemaining = available - qtyToTake;
              const newStatus = newRemaining <= 0 ? 'DEPLETED' : 'ACTIVE';

              await trx('inventory_batches')
                .where('id', bucket.id)
                .update({
                  remaining_qty: newRemaining,
                  status: newStatus,
                  updated_at: new Date(),
                });

              totalAvailableCogs += qtyToTake * buyPrice;
              itemBatchDepletions.push({
                batch_id: bucket.id,
                qty_deducted: qtyToTake,
                cogs_per_kg: buyPrice,
              });
              kgToDeduct = 0;
              break;
            } else {
              // Empty this bucket to 0
              const qtyToTake = available;
              await trx('inventory_batches')
                .where('id', bucket.id)
                .update({
                  remaining_qty: 0,
                  status: 'DEPLETED',
                  updated_at: new Date(),
                });

              totalAvailableCogs += qtyToTake * buyPrice;
              itemBatchDepletions.push({
                batch_id: bucket.id,
                qty_deducted: qtyToTake,
                cogs_per_kg: buyPrice,
              });
              kgToDeduct -= qtyToTake;
            }
          }

          // Deduct physically available stock from product
          await trx('products')
            .where({ id: product.id })
            .update({
              total_stock_kg: trx.raw('total_stock_kg - ?', [available_qty]),
              updated_at: new Date(),
            });

          // Record inventory transaction for physical dispatch
          await trx('inventory_transactions').insert({
            product_id: item.product_id,
            transaction_type: 'SALE',
            quantity_kg: available_qty,
            unit_cost: available_qty > 0 ? (totalAvailableCogs / available_qty) : 0,
            total_asset_value: Math.round(totalAvailableCogs * 100) / 100,
            capital_equity_value: 0,
            notes: `Sales Invoice ${invoiceNumber} (Dispatched ${available_qty} KG${missing_qty > 0 ? `, Deferred ${missing_qty} KG` : ''})`,
            created_by: userId,
          });
        }

        // ── Shared Overdraft Split Engine: latest market batch price (with product base/cost fallback) ──
        const { unitPrice: latestBatchPrice, estimatedCogs: missingEstimatedCogs } =
          await estimateOverdraftCogs(trx, item.product_id, missing_qty, product);

        const estimated_cogs = Math.round((totalAvailableCogs + missingEstimatedCogs) * 100) / 100;
        const actual_cogs = Math.round(totalAvailableCogs * 100) / 100;

        const appliedCogsPerKg = sold_kg > 0
          ? Math.round((estimated_cogs / sold_kg) * 10000) / 10000
          : (latestBatchPrice || Number(product.rolling_avg_cost_per_kg || product.cost_price || 0));

        itemsToInsert.push({
          product_id: item.product_id,
          variant_id: (item as any).variant_id || null,
          size: itemSize,
          batch_id: primaryBatchId,
          quantity: item.quantity,
          selected_unit,
          actual_weight_per_unit: unitMultiplier,
          net_kg_processed: sold_kg,
          applied_cogs_per_kg: appliedCogsPerKg,
          unit_price: item.unit_price,
          total_price,
          is_deferred,
          estimated_cogs,
          actual_cogs,
          missing_qty,
          name_urdu: product.name_urdu || null,
          batchDepletions: itemBatchDepletions,
        });
      }
    }

    subtotal = Math.round(subtotal * 100) / 100;
    const discount = Math.round(Number(input.discount || 0) * 100) / 100;
    const deliveryCharge = Math.round(Number((input as any).delivery_charge || 0) * 100) / 100;
    const isAllReturns = sanitizedItems.length > 0 && sanitizedItems.every((item: any) => Number(item.quantity) < 0);
    const slipCharges = isAllReturns && (input as any).slip_charges === undefined
      ? 0
      : Math.round(Number((input as any).slip_charges !== undefined ? (input as any).slip_charges : 0) * 100) / 100;
    const total_amount = Math.round((Math.max(0, subtotal - discount) + deliveryCharge + slipCharges) * 100) / 100;

    // ── Customer & Account Validation ──
    let customerId = input.customer_id ? String(input.customer_id).trim() : '';
    const walkInCustomerName = input.walk_in_customer_name ? String(input.walk_in_customer_name).trim() : null;

    if (!customerId && walkInCustomerName) {
      let walkInCust = await trx('customers')
        .where({ name: 'Walk-in Cash Customer', customer_type: 'CASH' })
        .first();

      if (!walkInCust) {
        const hasWalkinCode = await trx('customers').where({ code: 'CUST-WALKIN' }).first();
        const code = hasWalkinCode ? await generateCustomerCode(trx) : 'CUST-WALKIN';
        const [inserted] = await trx('customers')
          .insert({
            code,
            name: 'Walk-in Cash Customer',
            customer_type: 'CASH',
            is_active: true,
            credit_limit: 0,
            opening_balance: 0,
            created_by: userId || null,
            created_at: new Date(),
            updated_at: new Date(),
          })
          .returning('*');
        walkInCust = inserted;
      }
      customerId = walkInCust.id;
    }

    if (!customerId) {
      throw new ValidationError('Customer or Walk-in Customer Name is required');
    }

    const customer = await trx('customers').where({ id: customerId }).first();
    if (!customer) {
      throw new NotFoundError('Customer');
    }
    const isCashCustomer = customer.customer_type === 'CASH';

    const resolvedSplits: Array<{
      payment_account_id: string;
      amount: number;
      isCashDrawer: boolean;
      isDirectToSupplier: boolean;
      targetBankId: string | null;
      targetBankName: string;
      targetSupplierId: string | null;
      targetSupplierName: string;
      targetSupplierCity: string | null;
      effectivePaymentMethod: string;
    }> = [];

    if (isCashCustomer) {
      const inputPaymentMethod = String(input.payment_method || '').toUpperCase();
      const inputAccountId = String(input.payment_account_id || '').trim();
      const isSingleDirectToSupplier =
        !(Array.isArray(input.payment_splits) && input.payment_splits.length > 0) &&
        (inputPaymentMethod === 'DIRECT_TO_SUPPLIER' || inputAccountId === 'DIRECT_TO_SUPPLIER');

      if (isSingleDirectToSupplier) {
        const supplierId = String((input as any).supplier_id || '').trim();
        if (!supplierId) {
          throw new ValidationError('Target supplier is required for Direct to Supplier payment');
        }
        const supplier = await trx('suppliers').where({ id: supplierId }).first();
        if (!supplier) {
          throw new ValidationError('Selected target supplier not found');
        }
        resolvedSplits.push({
          payment_account_id: 'DIRECT_TO_SUPPLIER',
          amount: total_amount,
          isCashDrawer: false,
          isDirectToSupplier: true,
          targetBankId: null,
          targetBankName: '',
          targetSupplierId: supplier.id,
          targetSupplierName: supplier.name || '',
          targetSupplierCity: supplier.city || null,
          effectivePaymentMethod: 'DIRECT_TO_SUPPLIER',
        });
      } else {
        // Normalize payment_splits array or fallback to single payment_account_id
        let rawSplits: Array<{ payment_account_id: string | number; amount: number }> = [];
        if (Array.isArray(input.payment_splits) && input.payment_splits.length > 0) {
          rawSplits = input.payment_splits;
        } else if (inputAccountId !== '') {
          rawSplits = [{
            payment_account_id: inputAccountId,
            amount: total_amount,
          }];
        }

        if (rawSplits.length === 0) {
          throw new ValidationError('Payment account is required for Cash customer');
        }

        let splitSum = 0;
        for (const split of rawSplits) {
          const rawAccountId = String(split.payment_account_id || '').trim();
          const splitAmt = Math.round(Number(split.amount || 0) * 100) / 100;

          if (!rawAccountId) {
            throw new ValidationError('Valid payment account is required for each split entry');
          }
          if (splitAmt <= 0 || isNaN(splitAmt)) {
            throw new ValidationError('Split amount must be greater than 0');
          }

          splitSum = Math.round((splitSum + splitAmt) * 100) / 100;

          const isCashDrawer =
            rawAccountId === 'CASH_DRAWER' ||
            rawAccountId === 'cash-drawer' ||
            rawAccountId.toUpperCase() === 'CASH' ||
            (rawSplits.length === 1 && inputPaymentMethod === 'CASH');

          let targetBankId: string | null = null;
          let targetBankName = '';
          let effectivePaymentMethod = 'CASH';

          if (isCashDrawer) {
            effectivePaymentMethod = 'CASH';
            targetBankId = null;
          } else {
            const bankAcc = await trx('bank_accounts').where({ id: rawAccountId }).first();
            if (!bankAcc) {
              throw new ValidationError(`Selected payment account '${rawAccountId}' not found`);
            }
            targetBankId = bankAcc.id;
            targetBankName = bankAcc.bank_name || '';
            effectivePaymentMethod = 'BANK_TRANSFER';
          }

          resolvedSplits.push({
            payment_account_id: rawAccountId,
            amount: splitAmt,
            isCashDrawer,
            isDirectToSupplier: false,
            targetBankId,
            targetBankName,
            targetSupplierId: null,
            targetSupplierName: '',
            targetSupplierCity: null,
            effectivePaymentMethod,
          });
        }

        if (Math.abs(splitSum - total_amount) > 0.01) {
          throw new ValidationError('Split payment total must equal the invoice Grand Total.');
        }
      }
    }

    // ── Credit Limit Check (Only for Credit customers) ──
    if (!isCashCustomer && !(input as any).skip_credit_limit_check && customer && Number(customer.credit_limit || 0) > 0) {
      const balanceDue = total_amount - Number((input as any).paid_amount || 0);
      if (balanceDue > 0) {
        const existingSum = await trx('sales_invoices')
          .where({ customer_id: customer.id })
          .select(trx.raw('SUM(total_amount - paid_amount) as total_unpaid'))
          .first();

        const currentUnpaid = Number(existingSum?.total_unpaid || 0);
        const openingBal = Number(customer.opening_balance || 0);
        const newTotalPending = openingBal + currentUnpaid + balanceDue;

        if (newTotalPending > Number(customer.credit_limit)) {
          throw new Error("Credit limit exceeded. Owner approval required.");
        }
      }
    }

    let advanceApplied = 0;
    let directPaid = 0;
    let initialPaidAmount = 0;
    let invoiceStatus = 'UNPAID';

    if (isCashCustomer) {
      initialPaidAmount = total_amount;
      invoiceStatus = 'PAID';
    } else {
      advanceApplied = Math.round(Number((input as any).advance_applied_amount || 0) * 100) / 100;
      directPaid = Math.round(Number((input as any).paid_amount || (input as any).amount_paid || 0) * 100) / 100;
      initialPaidAmount = Math.round((directPaid + advanceApplied) * 100) / 100;
      invoiceStatus = initialPaidAmount >= total_amount ? 'PAID' : (initialPaidAmount > 0 ? 'PARTIAL' : 'UNPAID');
    }

    // Insert Invoice (Financial Lock: Total amount locked in at full selling price)
    const [invoice] = await trx('sales_invoices')
      .insert({
        customer_id: customerId,
        walk_in_customer_name: walkInCustomerName,
        invoice_number: invoiceNumber,
        invoice_type: 'SALE',
        date: input.date,
        due_date: input.due_date || null,
        subtotal,
        discount,
        delivery_charge: deliveryCharge,
        slip_charges: slipCharges,
        total_amount,
        paid_amount: initialPaidAmount,
        cash_tendered: isCashCustomer ? total_amount : 0,
        change_returned: 0,
        status: invoiceStatus,
        notes: input.notes,
        offline_id: (input as any).offline_id || null,
        offline_timestamp: (input as any).offline_timestamp ? Number((input as any).offline_timestamp) : null,
        created_by: userId,
        transport: input.transport || null,
      })
      .returning('*');

    const invoiceId = invoice.id;

    // Insert Items with invoice_id into sales_invoice_items
    const finalItems = itemsToInsert.map(item => ({
      invoice_id: invoiceId,
      product_id: item.product_id,
      size: item.size || 'Standard',
      batch_id: item.batch_id,
      quantity: item.quantity,
      selected_unit: item.selected_unit,
      actual_weight_per_unit: item.actual_weight_per_unit,
      net_kg_processed: item.net_kg_processed,
      applied_cogs_per_kg: item.applied_cogs_per_kg,
      unit_price: item.unit_price,
      total_price: item.total_price,
      is_deferred: item.is_deferred,
      estimated_cogs: item.estimated_cogs,
      actual_cogs: item.actual_cogs,
      name_urdu: item.name_urdu || null,
    }));


    const insertedDbItems = await trx('sales_invoice_items')
      .insert(finalItems)
      .returning('*');

    // Record Strict Batch Lineage for all fulfilled stock
    const lineageRecordsToInsert: any[] = [];
    for (let i = 0; i < itemsToInsert.length; i++) {
      const insertedItem = insertedDbItems[i];
      const depletions = (itemsToInsert[i] as any).batchDepletions || [];
      for (const dep of depletions) {
        lineageRecordsToInsert.push({
          sales_invoice_item_id: insertedItem.id,
          inventory_batch_id: dep.batch_id,
          qty_deducted: dep.qty_deducted,
          cogs_per_kg: dep.cogs_per_kg,
        });
      }
    }

    if (lineageRecordsToInsert.length > 0) {
      await trx('sales_invoice_item_batches').insert(lineageRecordsToInsert);
    }

    // Insert shortfall (missing_qty) into pending_deliveries queue
    for (let i = 0; i < itemsToInsert.length; i++) {
      const itemMeta = itemsToInsert[i];
      if (itemMeta.missing_qty > 0) {
        const insertedItem = insertedDbItems[i];
        await trx('pending_deliveries').insert({
          sales_invoice_id: invoiceId,
          sales_invoice_item_id: insertedItem.id,
          product_id: itemMeta.product_id,
          variant_id: itemMeta.variant_id || null,
          pending_qty: itemMeta.missing_qty,
          fulfilled_qty: 0,
          status: 'PENDING',
        });
      }
    }

    // ── Payment Settlement ──
    if (isCashCustomer) {
      if (total_amount > 0 && resolvedSplits.length > 0) {
        for (let i = 0; i < resolvedSplits.length; i++) {
          const split = resolvedSplits[i];
          const splitSuffix = resolvedSplits.length > 1 ? `-${i + 1}` : '';
          const paymentNumber = `RCV-${invoiceNumber}${splitSuffix}`;

          const custPmtPayload: Record<string, any> = {
            customer_id: customerId,
            invoice_id: invoiceId,
            payment_number: paymentNumber,
            payment_date: input.date || new Date().toISOString().split('T')[0],
            amount: split.amount,
            payment_method: split.effectivePaymentMethod,
            payment_type: 'INVOICE_SETTLEMENT',
            bank_account_id: split.targetBankId,
            notes: split.isDirectToSupplier
              ? `Direct to Supplier - ${split.targetSupplierName}${split.targetSupplierCity ? ` (${split.targetSupplierCity})` : ''} (Invoice #${invoiceNumber})`
              : split.isCashDrawer
                ? (resolvedSplits.length > 1 ? `Cash Split Settlement (Invoice #${invoiceNumber})` : `Cash Settlement (Invoice #${invoiceNumber})`)
                : (resolvedSplits.length > 1 ? `Bank Split Settlement - ${split.targetBankName} (Invoice #${invoiceNumber})` : `Bank Settlement - ${split.targetBankName} (Invoice #${invoiceNumber})`),
            cheque_status: 'CLEARED',
            created_by: userId || null,
          };
          if (split.isDirectToSupplier && split.targetSupplierId) {
            const hasCustContraCols = await trx.schema.hasColumn('customer_payments', 'contra_supplier_id');
            if (hasCustContraCols) {
              custPmtPayload.contra_supplier_id = split.targetSupplierId;
              custPmtPayload.counterparty_name = split.targetSupplierName || null;
              custPmtPayload.counterparty_city = split.targetSupplierCity || null;
            }
          }

          const [pmt] = await trx('customer_payments').insert(custPmtPayload).returning('*');

          const hasAllocations = await trx.schema.hasTable('payment_allocations');
          if (hasAllocations && pmt?.id) {
            await trx('payment_allocations').insert({
              payment_id: pmt.id,
              invoice_id: invoiceId,
              allocated_amount: split.amount,
            });
          }

          if (split.isDirectToSupplier && split.targetSupplierId) {
            // Mirror directly to supplier_payments; do NOT touch cash_drawer_ledger or bank_accounts
            const customerLabel = walkInCustomerName || customer.name || 'Customer';
            const customerCityStr = !walkInCustomerName ? (customer.city || null) : null;
            const contraLabel = customerCityStr ? `${customerLabel} (${customerCityStr})` : customerLabel;
            await recordDirectToSupplierContraPayment(trx, {
              supplierId: split.targetSupplierId,
              amount: split.amount,
              paymentDate: input.date || new Date().toISOString().split('T')[0],
              notes: `Direct settlement from ${contraLabel} (Invoice #${invoiceNumber})`,
              userId: userId || null,
              customerId: customerId,
              customerName: customerLabel,
              customerCity: customerCityStr,
            });
          } else if (!split.isCashDrawer && split.targetBankId) {
            // Increment bank account balance
            await trx('bank_accounts')
              .where('id', split.targetBankId)
              .increment('current_balance', split.amount);

            // Record Bank Transaction inflow
            const hasBankTx = await trx.schema.hasTable('bank_transactions');
            if (hasBankTx) {
              await trx('bank_transactions').insert({
                bank_account_id: split.targetBankId,
                transaction_type: 'DEPOSIT',
                type: 'INFLOW',
                amount: split.amount,
                source_type: 'SALES',
                source: 'SALES',
                reference_id: invoiceId,
                description: resolvedSplits.length > 1
                  ? `Sales Invoice Split Payment: Invoice #${invoiceNumber}`
                  : `Sales Invoice Cash Settlement: Invoice #${invoiceNumber}`,
                transaction_date: input.date || new Date().toISOString().split('T')[0],
                category: 'SALES',
                created_by: userId || null,
              });
            }
          } else {
            // Inflow to Cash Drawer ledger
            const hasCdl = await trx.schema.hasTable('cash_drawer_ledger');
            if (hasCdl) {
              await trx('cash_drawer_ledger').insert({
                type: 'INFLOW',
                amount: split.amount,
                reference_id: invoiceId,
                description: resolvedSplits.length > 1
                  ? `Sales Invoice Split Cash Payment: Invoice #${invoiceNumber}`
                  : `Sales Invoice Cash Settlement: Invoice #${invoiceNumber}`,
                transaction_date: input.date || new Date().toISOString().split('T')[0],
                created_by: userId || null,
              });
            }
          }
        }
      }
    } else {
      // CREDIT Customer (Existing behavior 100% untouched)
      // Record direct customer payment if directPaid > 0
      if (directPaid > 0) {
        const [pmt] = await trx('customer_payments').insert({
          customer_id: customerId,
          invoice_id: invoiceId,
          payment_number: `RCV-${invoiceNumber}`,
          payment_date: input.date || new Date().toISOString().split('T')[0],
          amount: directPaid,
          payment_method: (input as any).payment_method || 'CASH',
          bank_account_id: (input as any).bank_account_id || null,
          notes: `Payment for Invoice ${invoiceNumber}`,
          created_by: userId,
        }).returning('*');

        await trx('payment_allocations').insert({
          payment_id: pmt.id,
          invoice_id: invoiceId,
          allocated_amount: directPaid,
        });
      }

      // Record Virtual Payment from Advance Wallet if advanceApplied > 0
      if (advanceApplied > 0) {
        const rows = await trx('customer_payments')
          .where('payment_number', 'like', 'RCV-%')
          .select('payment_number');

        let maxNum = 0;
        for (const r of rows) {
          if (r.payment_number && !r.payment_number.startsWith('RCV-POS-')) {
            const numPart = r.payment_number.replace('RCV-', '');
            const num = parseInt(numPart, 10);
            if (!isNaN(num) && num > maxNum) {
              maxNum = num;
            }
          }
        }
        const paymentNumber = `RCV-${(maxNum + 1).toString().padStart(5, '0')}`;

        const [virtualPayment] = await trx('customer_payments').insert({
          customer_id: customerId,
          invoice_id: invoiceId,
          payment_number: paymentNumber,
          payment_date: input.date || new Date().toISOString().split('T')[0],
          amount: advanceApplied,
          payment_method: 'WALLET_ADVANCE',
          cheque_status: 'CLEARED',
          notes: 'Manually applied from advance balance',
          created_by: userId,
        }).returning('*');

        await trx('payment_allocations').insert({
          payment_id: virtualPayment.id,
          invoice_id: invoiceId,
          allocated_amount: advanceApplied,
        });
      }
    }

    return invoiceId;
  });
}

export async function generateNextCreditNoteNumber(trx?: Knex.Transaction | Knex): Promise<string> {
  const query = trx || db;
  if (trx) {
    await trx.raw('SELECT pg_advisory_xact_lock(90002)');
  }
  const rows = await query('sales_invoices')
    .where('invoice_number', 'like', 'CN-%')
    .select('invoice_number');

  let maxNum = 0;
  for (const r of rows) {
    if (r.invoice_number) {
      const numPart = r.invoice_number.replace('CN-', '');
      const num = parseInt(numPart, 10);
      if (!isNaN(num) && num > maxNum) {
        maxNum = num;
      }
    }
  }

  return `CN-${(maxNum + 1).toString().padStart(5, '0')}`;
}

export async function getInvoiceReturnSummary(parentInvoiceId: string) {
  const parentInvoice = await db('sales_invoices as si')
    .leftJoin('customers as c', 'si.customer_id', 'c.id')
    .where('si.id', parentInvoiceId)
    .select(
      'si.*',
      'c.name as customer_name',
      'c.code as customer_code',
      'c.phone as customer_phone',
      'c.customer_type as customer_type'
    )
    .first();
  if (!parentInvoice) {
    throw new NotFoundError('Parent sales invoice');
  }

  parentInvoice.is_walk_in = isWalkInCustomer(
    {
      name: parentInvoice.customer_name,
      code: parentInvoice.customer_code,
      phone: parentInvoice.customer_phone,
      customer_type: parentInvoice.customer_type,
    },
    parentInvoice
  );

  const parentItems = await db('sales_invoice_items as sii')
    .join('products as p', 'sii.product_id', 'p.id')
    .where('sii.invoice_id', parentInvoiceId)
    .select(
      'sii.id',
      'sii.product_id',
      'sii.quantity',
      'sii.selected_unit',
      'sii.actual_weight_per_unit',
      'sii.net_kg_processed',
      'sii.unit_price',
      'sii.total_price',
      'p.name as product_name',
      'p.code as product_code',
      'p.size as product_size',
      'p.size as size_variant',
      'p.base_unit as base_unit'
    );

  // Find all previous returns against this parent invoice
  const existingReturns = await db('sales_invoices as si')
    .join('sales_invoice_items as sii', 'si.id', 'sii.invoice_id')
    .where('si.parent_invoice_id', parentInvoiceId)
    .select(
      'sii.product_id',
      db.raw('SUM(ABS(sii.quantity)) as total_returned_qty'),
      db.raw('SUM(ABS(sii.net_kg_processed)) as total_returned_kg')
    )
    .groupBy('sii.product_id');

  const returnMap = new Map<string, { returned_qty: number; returned_kg: number }>();
  for (const ret of existingReturns) {
    returnMap.set(ret.product_id, {
      returned_qty: Number(ret.total_returned_qty || 0),
      returned_kg: Number(ret.total_returned_kg || 0),
    });
  }

  const itemsWithReturnStatus = parentItems.map((item) => {
    const prev = returnMap.get(item.product_id) || { returned_qty: 0, returned_kg: 0 };
    const originalQty = Math.abs(Number(item.quantity || 0));
    const returnedQty = prev.returned_qty;
    const remainingQty = Math.max(0, originalQty - returnedQty);

    return {
      ...item,
      base_unit: normalizeProductUnit(item.base_unit),
      selected_unit: isPcsUnit(item.base_unit) ? 'PCS' : (item.selected_unit || 'KG'),
      original_quantity: originalQty,
      previously_returned_quantity: returnedQty,
      remaining_quantity: remainingQty,
    };
  });

  return {
    parentInvoice,
    items: itemsWithReturnStatus,
  };
}

function ensureTxAdapter(tx: any) {
  if (tx && tx.inventory_batch && typeof tx.inventory_batch.update === 'function') {
    return tx;
  }
  const knexClient = (tx && typeof tx === 'function') || (tx && tx.raw) ? tx : db;
  return {
    ...tx,
    inventory_batch: {
      fields: {
        original_qty: 'original_qty',
        remaining_qty: 'remaining_qty',
      },
      findMany: async ({ where, orderBy }: any = {}) => {
        let q = knexClient('inventory_batches');
        if (where?.product_id) {
          q = q.where('product_id', where.product_id);
        }
        if (where?.remaining_qty?.lt !== undefined) {
          q = q.whereRaw('remaining_qty < original_qty');
        }
        if (orderBy) {
          if (Array.isArray(orderBy)) {
            for (const ob of orderBy) {
              const [col, dir] = Object.entries(ob)[0];
              const safeCol = col === 'created_date' ? 'created_at' : col;
              q = q.orderBy(safeCol, dir);
            }
          } else {
            const [col, dir] = Object.entries(orderBy)[0];
            const safeCol = col === 'created_date' ? 'created_at' : col;
            q = q.orderBy(safeCol, dir);
          }
        }
        return await q;
      },
      update: async ({ where, data }: any = {}) => {
        let q = knexClient('inventory_batches');
        if (where?.id) {
          q = q.where('id', where.id);
        }
        const results = await q.update({
          ...data,
          updated_at: new Date(),
        }).returning('*');
        return results && results[0] ? results[0] : results;
      },
    },
  };
}

/**
 * Strict Lineage Restoration Engine (Targeted Reversal)
 * Replaces generic LIFO guessing. Queries sales_invoice_item_batches for the returned
 * sales_invoice_item_id, ordered by highest cogs_per_kg first (or created_at DESC to return newest stock first).
 * Restores min(Returned Qty, qty_deducted) directly into that specific inventory_batch_id's remaining_qty.
 * Reverses the COGS using the exact cogs_per_kg locked in the junction table.
 * If a batch was DEPLETED, flips its status back to ACTIVE.
 */
export async function restoreInventoryBucketsLifo(
  arg1: any,
  arg2: any,
  arg3?: any,
  arg4?: any
): Promise<{ totalRestoredCogs: number; remainingUnallocated: number; primaryBatchId: string | null }> {
  let rawTx: any;
  let identifier: any;
  let returnedQuantity: number = 0;
  let extraOptions: any = {};

  if (
    typeof arg1 === 'string' ||
    (typeof arg1 === 'object' &&
      arg1 !== null &&
      !arg1.raw &&
      typeof arg1 !== 'function' &&
      !Array.isArray(arg1) &&
      !arg1.inventory_batch)
  ) {
    identifier = arg1;
    returnedQuantity = Number(arg2 || 0);
    rawTx = arg3;
    extraOptions = arg4 || {};
  } else if (Array.isArray(arg1)) {
    extraOptions = { eligibleBuckets: arg1 };
    returnedQuantity = Number(arg2 || 0);
    rawTx = arg3;
    extraOptions = arg4 || {};
  } else {
    rawTx = arg1;
    identifier = arg2;
    returnedQuantity = Number(arg3 || 0);
    extraOptions = arg4 || {};
  }

  const knexClient = (rawTx && typeof rawTx === 'function') || (rawTx && rawTx.raw) ? rawTx : db;

  let salesInvoiceItemId: string | undefined;
  let returnedProductId: string | undefined;
  let previouslyReturned: number = 0;

  if (typeof identifier === 'object' && identifier !== null && !Array.isArray(identifier)) {
    salesInvoiceItemId = identifier.salesInvoiceItemId || identifier.sales_invoice_item_id || identifier.id;
    returnedProductId = identifier.productId || identifier.product_id;
    previouslyReturned = Number(identifier.previouslyReturned || identifier.previously_returned || 0);
  } else if (typeof identifier === 'string') {
    salesInvoiceItemId = identifier;
  }

  if (extraOptions.productId || extraOptions.product_id) {
    returnedProductId = extraOptions.productId || extraOptions.product_id;
  }
  if (extraOptions.previouslyReturned !== undefined) {
    previouslyReturned = Number(extraOptions.previouslyReturned || 0);
  }

  let qtyToRestore = Number(returnedQuantity);
  let totalRestoredCogs = 0;
  let primaryBatchId: string | null = null;

  // 1. Query sales_invoice_item_batches for the returned sales_invoice_item_id
  let lineageRecords: any[] = [];
  if (salesInvoiceItemId) {
    const hasJunctionTable = await knexClient.schema.hasTable('sales_invoice_item_batches');
    if (hasJunctionTable) {
      lineageRecords = await knexClient('sales_invoice_item_batches as siib')
        .join('inventory_batches as ib', 'siib.inventory_batch_id', 'ib.id')
        .where('siib.sales_invoice_item_id', salesInvoiceItemId)
        .orderBy('siib.cogs_per_kg', 'desc')
        .orderBy('siib.created_at', 'desc')
        .select(
          'siib.id as lineage_id',
          'siib.sales_invoice_item_id',
          'siib.inventory_batch_id',
          'siib.qty_deducted',
          'siib.cogs_per_kg',
          'ib.id as batch_id',
          'ib.original_qty',
          'ib.remaining_qty',
          'ib.status',
          'ib.product_id'
        );
    }

    // Direct Batch Link fallback if junction records do not exist
    if ((!lineageRecords || lineageRecords.length === 0)) {
      const itemRow = await knexClient('sales_invoice_items')
        .where('id', salesInvoiceItemId)
        .first();
      if (itemRow) {
        if (!returnedProductId) returnedProductId = itemRow.product_id;
        const targetBatchId = itemRow.batch_id || extraOptions.batchId;
        if (targetBatchId) {
          const directBatch = await knexClient('inventory_batches')
            .where('id', targetBatchId)
            .first();
          if (directBatch) {
            lineageRecords = [{
              lineage_id: null,
              sales_invoice_item_id: salesInvoiceItemId,
              inventory_batch_id: directBatch.id,
              qty_deducted: Math.abs(Number(itemRow.quantity || 0)),
              cogs_per_kg: Number(
                directBatch.batch_buy_price_per_kg ??
                directBatch.buy_price_per_kg ??
                itemRow.applied_cogs_per_kg ??
                0
              ),
              batch_id: directBatch.id,
              original_qty: directBatch.original_qty,
              remaining_qty: directBatch.remaining_qty,
              status: directBatch.status,
              product_id: directBatch.product_id,
            }];
          }
        }
      }
    }
  }

  if (lineageRecords && lineageRecords.length > 0) {
    // ── Targeted Restoration Engine (Strict Batch Lineage) ──
    let prevRemaining = previouslyReturned;

    for (const record of lineageRecords) {
      if (qtyToRestore <= 0) break;
      if (!primaryBatchId) primaryBatchId = record.inventory_batch_id;

      const qtyDeducted = Number(record.qty_deducted || 0);
      if (qtyDeducted <= 0) continue;

      // Handle prior partial returns if any
      const priorForThis = Math.min(prevRemaining, qtyDeducted);
      prevRemaining = Math.max(0, prevRemaining - priorForThis);

      const availableToRestore = qtyDeducted - priorForThis;
      if (availableToRestore <= 0) continue;

      const restoreAmount = Math.min(qtyToRestore, availableToRestore);
      if (restoreAmount <= 0) continue;

      const currentRemaining = Number(record.remaining_qty || 0);
      const newRemaining = currentRemaining + restoreAmount;
      const cogsPerKg = Number(record.cogs_per_kg || 0);

      // Restore directly into that specific inventory_batch_id's remaining_qty
      // If a batch was DEPLETED, flip its status back to ACTIVE
      await knexClient('inventory_batches')
        .where('id', record.inventory_batch_id)
        .update({
          remaining_qty: newRemaining,
          status: 'ACTIVE',
          updated_at: new Date(),
        });

      // Reverse COGS using the exact cogs_per_kg locked in the junction table
      totalRestoredCogs += restoreAmount * cogsPerKg;
      qtyToRestore -= restoreAmount;
    }

    return {
      totalRestoredCogs: Math.round(totalRestoredCogs * 100) / 100,
      remainingUnallocated: Math.round(qtyToRestore * 10000) / 10000,
      primaryBatchId,
    };
  }

  // ── Fallback for Legacy Invoices or Standalone Returns without Lineage Ledger ──
  if (!returnedProductId && salesInvoiceItemId) {
    const itemRow = await knexClient('sales_invoice_items')
      .where('id', salesInvoiceItemId)
      .first();
    if (itemRow) {
      returnedProductId = itemRow.product_id;
    }
  }

  const tx = ensureTxAdapter(rawTx);
  let eligibleBuckets: any[] = extraOptions.eligibleBuckets;

  if (!eligibleBuckets && returnedProductId) {
    eligibleBuckets = await tx.inventory_batch.findMany({
      where: {
        product_id: returnedProductId,
        remaining_qty: { lt: tx.inventory_batch.fields.original_qty },
      },
      orderBy: { created_at: 'desc' },
    });
  }

  eligibleBuckets = eligibleBuckets || [];
  const updatedRemainingMap = new Map<string, number>();

  for (const bucket of eligibleBuckets) {
    if (qtyToRestore <= 0) break;
    if (!primaryBatchId) primaryBatchId = bucket.id;

    const original = Number(bucket.original_qty);
    const remaining = Number(bucket.remaining_qty);
    const spaceAvailable = original - remaining;

    if (spaceAvailable <= 0) continue;

    const restoreAmount = Math.min(qtyToRestore, spaceAvailable);
    qtyToRestore -= restoreAmount;
    totalRestoredCogs += restoreAmount * Number(bucket.buy_price_per_kg ?? bucket.batch_buy_price_per_kg ?? 0);

    const newRemaining = remaining + restoreAmount;
    const newStatus = newRemaining > 0 ? 'ACTIVE' : bucket.status;

    updatedRemainingMap.set(bucket.id, newRemaining);

    await tx.inventory_batch.update({
      where: { id: bucket.id },
      data: {
        remaining_qty: newRemaining,
        status: newStatus,
      },
    });
  }

  // Handle Unallocated Overflow for legacy fallback
  if (qtyToRestore > 0) {
    let targetBucket = eligibleBuckets[0];
    if (!targetBucket && returnedProductId) {
      const allBuckets = await tx.inventory_batch.findMany({
        where: { product_id: returnedProductId },
        orderBy: { created_at: 'desc' },
      });
      targetBucket = allBuckets[0];
    }

    if (targetBucket) {
      if (!primaryBatchId) primaryBatchId = targetBucket.id;
      const currentRem = updatedRemainingMap.get(targetBucket.id) ?? Number(targetBucket.remaining_qty);
      const overflowRemaining = currentRem + qtyToRestore;
      const buyPrice = Number(targetBucket.buy_price_per_kg ?? targetBucket.batch_buy_price_per_kg ?? 0);
      totalRestoredCogs += qtyToRestore * buyPrice;

      await tx.inventory_batch.update({
        where: { id: targetBucket.id },
        data: {
          remaining_qty: overflowRemaining,
          status: 'ACTIVE',
        },
      });
      qtyToRestore = 0;
    }
  }

  return {
    totalRestoredCogs: Math.round(totalRestoredCogs * 100) / 100,
    remainingUnallocated: Math.round(qtyToRestore * 10000) / 10000,
    primaryBatchId,
  };
}

export async function processSalesReturn(
  parentInvoiceId: string,
  input: Pick<CreateSalesReturnInput, 'return_reason' | 'items' | 'refund_mode' | 'bank_account_id'>,
  userId?: string
) {
  const round2 = (n: number) => Math.round(n * 100) / 100;

  return await db.transaction(async (trx) => {
    const parentInvoice = await trx('sales_invoices')
      .where('id', parentInvoiceId)
      .forUpdate()
      .first();
    if (!parentInvoice) {
      throw new NotFoundError('Parent sales invoice');
    }
    if (parentInvoice.invoice_type === 'CREDIT_NOTE') {
      throw new ValidationError('Cannot process return against a Credit Note.');
    }

    const customer = await trx('customers').where('id', parentInvoice.customer_id).first();
    const isWalkIn = isWalkInCustomer(customer, parentInvoice);

    let effectiveRefundMode: 'LEDGER_ADJUSTMENT' | 'CASH' | 'BANK';
    let targetBankAccount: any = null;

    if (isWalkIn) {
      const requestedMode = input.refund_mode || 'CASH';
      if (requestedMode === 'LEDGER_ADJUSTMENT') {
        throw new ValidationError(
          'Walk-in customers cannot use LEDGER_ADJUSTMENT. Refund must be issued immediately via CASH or BANK.'
        );
      }
      effectiveRefundMode = requestedMode;

      if (effectiveRefundMode === 'BANK') {
        const rawBankId = input.bank_account_id ? String(input.bank_account_id).trim() : '';
        if (!rawBankId) {
          throw new ValidationError('bank_account_id is required when refund_mode is BANK.');
        }
        targetBankAccount = await trx('bank_accounts')
          .where('id', rawBankId)
          .forUpdate()
          .first();
        if (!targetBankAccount || targetBankAccount.is_active === false) {
          throw new ValidationError('Selected bank account not found or inactive.');
        }
      }
    } else {
      // Named / Credit Customer: preserve existing LEDGER_ADJUSTMENT behavior
      effectiveRefundMode = 'LEDGER_ADJUSTMENT';
    }

    const parentItems = await trx('sales_invoice_items as sii')
      .join('products as p', 'sii.product_id', 'p.id')
      .where('sii.invoice_id', parentInvoiceId)
      .select('sii.*', 'p.name as product_name', 'p.size as product_size', 'p.rolling_avg_cost_per_kg', 'p.base_unit');

    const existingReturns = await trx('sales_invoices as si')
      .join('sales_invoice_items as sii', 'si.id', 'sii.invoice_id')
      .where('si.parent_invoice_id', parentInvoiceId)
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .select('sii.product_id', trx.raw('SUM(ABS(sii.quantity)) as total_returned_qty'))
      .groupBy('sii.product_id');

    const returnMap = new Map<string, number>();
    for (const ret of existingReturns) {
      returnMap.set(ret.product_id, Number(ret.total_returned_qty || 0));
    }

    let totalCreditAmount = 0;
    const itemsToInsert: any[] = [];
    const effectiveReturnReason = (input.return_reason && input.return_reason.trim()) || 'Sales Return';

    for (const itemInput of input.items) {
      if (itemInput.return_quantity <= 0) continue;

      const parentItem = parentItems.find((p) => p.product_id === itemInput.product_id);
      if (!parentItem) {
        throw new ValidationError(`Product ${itemInput.product_id} was not billed on the parent invoice.`);
      }

      if (isPcsUnit(parentItem.base_unit) && !isWholeNumberQty(Number(itemInput.return_quantity))) {
        throw new ValidationError(`"${parentItem.product_name}" is sold in Pieces (PCS), so return quantity must be a whole number.`);
      }

      const originalQty = Math.abs(Number(parentItem.quantity || 0));
      const previouslyReturned = returnMap.get(itemInput.product_id) || 0;
      const remainingQty = originalQty - previouslyReturned;

      if (itemInput.return_quantity > remainingQty + 0.0001) {
        throw new ValidationError(
          `Return quantity for ${parentItem.product_name} exceeds remaining returnable quantity (Requested: ${itemInput.return_quantity}, Available: ${remainingQty}).`
        );
      }

      const unitMultiplier = Number(parentItem.actual_weight_per_unit || 1.0);
      const returnKg = itemInput.return_quantity * unitMultiplier;
      const unitPrice = round2(Number(parentItem.unit_price || 0));
      const lineTotal = round2(itemInput.return_quantity * unitPrice);

      totalCreditAmount = round2(totalCreditAmount + lineTotal);

      // Restock the product in inventory total
      await trx('products')
        .where({ id: itemInput.product_id })
        .update({
          total_stock_kg: trx.raw('total_stock_kg + ?', [returnKg]),
          updated_at: new Date(),
        });

      // ── Targeted Lineage Restoration Engine (Sales Return / Credit Note) ──
      const { totalRestoredCogs, primaryBatchId } = await restoreInventoryBucketsLifo(
        trx,
        parentItem.id,
        returnKg,
        {
          productId: itemInput.product_id,
          previouslyReturned: previouslyReturned * unitMultiplier,
        }
      );

      // Unit COGS strictly derived from the restored buckets sum (NOT rolling WAC)
      const restoredUnitCost = returnKg > 0
        ? Math.round((totalRestoredCogs / returnKg) * 10000) / 10000
        : 0;

      // Record RETURN inventory transaction with exact restored COGS
      await trx('inventory_transactions').insert({
        product_id: itemInput.product_id,
        transaction_type: 'RETURN',
        quantity_kg: returnKg,
        unit_cost: restoredUnitCost,
        total_asset_value: round2(totalRestoredCogs),
        capital_equity_value: 0,
        notes: `Sales Return Credit Note (Parent: ${parentInvoice.invoice_number}) - Reason: ${effectiveReturnReason}`,
        created_by: userId,
      });

      itemsToInsert.push({
        product_id: itemInput.product_id,
        size: (parentItem.product_size && String(parentItem.product_size).trim()) || parentItem.size || 'Standard',
        batch_id: primaryBatchId,
        quantity: -Math.abs(itemInput.return_quantity),
        selected_unit: parentItem.selected_unit || 'KG',
        actual_weight_per_unit: unitMultiplier,
        net_kg_processed: -Math.abs(returnKg),
        applied_cogs_per_kg: restoredUnitCost,
        unit_price: unitPrice,
        total_price: -Math.abs(lineTotal),
        actual_cogs: -round2(Math.abs(totalRestoredCogs)),
      });
    }

    if (itemsToInsert.length === 0) {
      throw new ValidationError('At least one item must have a return quantity greater than 0.');
    }

    // Enforce liquidity sufficiency before posting Walk-in immediate refund
    if (isWalkIn && totalCreditAmount > 0) {
      if (effectiveRefundMode === 'CASH') {
        const cashBal = await getCashDrawerBalance(trx);
        if (cashBal < totalCreditAmount - 0.001) {
          throw new ValidationError(
            `Insufficient Cash in Drawer balance for refund (Available: Rs. ${cashBal.toFixed(2)}, Required: Rs. ${totalCreditAmount.toFixed(2)}).`
          );
        }
      } else if (effectiveRefundMode === 'BANK' && targetBankAccount) {
        const bankBal = await getBankAccountBalance(targetBankAccount.id, trx);
        if (bankBal < totalCreditAmount - 0.001) {
          throw new ValidationError(
            `Insufficient bank account balance for refund (Available: Rs. ${bankBal.toFixed(2)}, Required: Rs. ${totalCreditAmount.toFixed(2)}).`
          );
        }
      }
    }

    const creditNoteNumber = await generateNextCreditNoteNumber(trx);
    const txDate = new Date().toISOString().split('T')[0];

    // Insert Credit Note Invoice (for credit customers paid_amount = 0 reduces receivable / creates advance;
    // for walk-in customers, an immediate Cash/Bank refund payment row offsets the credit note so advance stays 0)
    const [creditNote] = await trx('sales_invoices')
      .insert({
        customer_id: parentInvoice.customer_id,
        invoice_number: creditNoteNumber,
        parent_invoice_id: parentInvoiceId,
        invoice_type: 'CREDIT_NOTE',
        return_reason: effectiveReturnReason,
        date: txDate,
        due_date: null,
        subtotal: -round2(Math.abs(totalCreditAmount)),
        discount: 0,
        slip_charges: 0,
        total_amount: -round2(Math.abs(totalCreditAmount)),
        paid_amount: 0,
        status: isWalkIn ? 'PAID' : 'UNPAID',
        notes: isWalkIn
          ? `Credit Note against ${parentInvoice.invoice_number} (Immediate ${effectiveRefundMode} Refund) — Reason: ${effectiveReturnReason}`
          : `Credit Note against ${parentInvoice.invoice_number} — Reason: ${effectiveReturnReason}`,
        created_by: userId,
      })
      .returning('*');

    const finalItems = itemsToInsert.map((item) => ({
      ...item,
      invoice_id: creditNote.id,
    }));

    await trx('sales_invoice_items').insert(finalItems);

    let refundPaymentId: string | null = null;
    let updatedParentPaidAmount = round2(Number(parentInvoice.paid_amount || 0));

    // Walk-in Customer Immediate Cash or Bank Refund (never leaves phantom advance balance)
    if (isWalkIn && totalCreditAmount > 0) {
      const refundAmount = round2(Math.abs(totalCreditAmount));
      const refundDescription = `Sales Return Refund - Inv #${parentInvoice.invoice_number}`;
      const refundPaymentNumber = `RFD-${creditNoteNumber}`;

      const hasLinkedInvoiceId = await trx.schema.hasColumn('customer_payments', 'linked_invoice_id');
      const hasPaymentType = await trx.schema.hasColumn('customer_payments', 'payment_type');

      const refundPmtPayload: Record<string, any> = {
        customer_id: parentInvoice.customer_id,
        invoice_id: null,
        payment_number: refundPaymentNumber,
        payment_date: txDate,
        amount: -refundAmount,
        payment_method: effectiveRefundMode === 'BANK' ? 'BANK_TRANSFER' : 'CASH_REFUND',
        bank_account_id: effectiveRefundMode === 'BANK' ? targetBankAccount.id : null,
        notes: refundDescription,
        cheque_status: 'CLEARED',
        created_by: userId || null,
      };
      if (hasLinkedInvoiceId) {
        refundPmtPayload.linked_invoice_id = parentInvoiceId;
      }
      if (hasPaymentType) {
        refundPmtPayload.payment_type = 'CASH_REFUND';
      }

      const [refundPmt] = await trx('customer_payments')
        .insert(refundPmtPayload)
        .returning('*');
      refundPaymentId = refundPmt?.id || null;

      if (effectiveRefundMode === 'CASH') {
        const hasCdl = await trx.schema.hasTable('cash_drawer_ledger');
        if (hasCdl) {
          const hasSourceType = await trx.schema.hasColumn('cash_drawer_ledger', 'source_type');
          const cdlPayload: Record<string, any> = {
            type: 'OUTFLOW',
            amount: refundAmount,
            reference_id: creditNote.id,
            description: refundDescription,
            transaction_date: txDate,
            created_by: userId || null,
          };
          if (hasSourceType) {
            cdlPayload.source_type = 'SALES_RETURN';
          }
          await trx('cash_drawer_ledger').insert(cdlPayload);
        }
      } else if (effectiveRefundMode === 'BANK' && targetBankAccount) {
        await trx('bank_accounts')
          .where('id', targetBankAccount.id)
          .decrement('current_balance', refundAmount);

        const hasBankTx = await trx.schema.hasTable('bank_transactions');
        if (hasBankTx) {
          const hasTxType = await trx.schema.hasColumn('bank_transactions', 'transaction_type');
          const hasSource = await trx.schema.hasColumn('bank_transactions', 'source');
          const hasSourceType = await trx.schema.hasColumn('bank_transactions', 'source_type');
          const hasRefId = await trx.schema.hasColumn('bank_transactions', 'reference_id');

          const bankTxPayload: Record<string, any> = {
            bank_account_id: targetBankAccount.id,
            type: 'OUTFLOW',
            amount: refundAmount,
            description: refundDescription,
            transaction_date: txDate,
            category: 'SALES_RETURN',
            created_by: userId || null,
          };
          if (hasTxType) bankTxPayload.transaction_type = 'WITHDRAWAL';
          if (hasSource) bankTxPayload.source = 'SALES_RETURN';
          if (hasSourceType) bankTxPayload.source_type = 'SALES_RETURN';
          if (hasRefId) bankTxPayload.reference_id = creditNote.id;

          await trx('bank_transactions').insert(bankTxPayload);
        }
      }

      // Reduce parent invoice retained paid_amount by the immediately refunded amount
      updatedParentPaidAmount = Math.max(0, round2(updatedParentPaidAmount - refundAmount));
    }

    // Ensure balance_due and has_returns columns exist on sales_invoices
    const hasBalanceDue = await trx.schema.hasColumn('sales_invoices', 'balance_due');
    if (!hasBalanceDue) {
      await trx.schema.alterTable('sales_invoices', (table) => {
        table.decimal('balance_due', 14, 2).nullable();
      });
      await trx.raw('UPDATE sales_invoices SET balance_due = GREATEST(0, total_amount - paid_amount)');
    }

    const hasReturnsCol = await trx.schema.hasColumn('sales_invoices', 'has_returns');
    if (!hasReturnsCol) {
      await trx.schema.alterTable('sales_invoices', (table) => {
        table.boolean('has_returns').notNullable().defaultTo(false);
      });
    }

    // Compute updated total returned & net final total without mutating parent total_amount
    const allReturnsSumRow = await trx('sales_invoices')
      .where('parent_invoice_id', parentInvoiceId)
      .where(function () {
        this.where('invoice_type', 'CREDIT_NOTE')
          .orWhere('invoice_type', 'RETURN')
          .orWhere('invoice_number', 'like', 'CN-%');
      })
      .whereNotIn('status', ['CANCELLED', 'VOID'])
      .select(trx.raw('COALESCE(SUM(ABS(CAST(total_amount AS NUMERIC))), 0) as total_returned'))
      .first();

    const cumulativeReturned = round2(Number((allReturnsSumRow as any)?.total_returned || totalCreditAmount));
    const parentOriginalTotal = round2(Number(parentInvoice.total_amount || 0));
    const newNetFinalTotal = round2(Math.max(0, parentOriginalTotal - cumulativeReturned));
    const newParentBalanceDue = round2(newNetFinalTotal - updatedParentPaidAmount);

    // Flag parent invoice that it has returns without mutating total_amount
    const parentUpdatePayload: Record<string, any> = {
      updated_at: new Date(),
    };
    if (hasReturnsCol) {
      parentUpdatePayload.has_returns = true;
    }
    if (hasBalanceDue) {
      parentUpdatePayload.balance_due = newParentBalanceDue;
    }
    if (isWalkIn) {
      parentUpdatePayload.paid_amount = updatedParentPaidAmount;
    }
    await trx('sales_invoices')
      .where('id', parentInvoiceId)
      .update(parentUpdatePayload);

    return {
      ...creditNote,
      refund_mode: effectiveRefundMode,
      bank_account_id: targetBankAccount ? targetBankAccount.id : null,
      refund_payment_id: refundPaymentId,
    };
  });
}

export async function findAllInvoices(filter?: { created_by?: string; is_pos_only?: boolean; include_voided?: boolean }) {
  const query = db('sales_invoices as si')
    .leftJoin('customers as c', 'si.customer_id', 'c.id')
    .leftJoin('users as u', 'si.created_by', 'u.id')
    .leftJoin('roles as r', 'u.role_id', 'r.id')
    .where(function() {
      this.whereNull('si.invoice_type')
        .orWhereNotIn('si.invoice_type', ['CREDIT_NOTE', 'DEBIT_NOTE', 'RETURN']);
    })
    .whereNull('si.parent_invoice_id');

  if (!filter?.include_voided) {
    query.whereNot('si.status', 'VOID');
  }

  if (filter?.is_pos_only) {
    query.where('si.invoice_number', 'like', 'POS-%');
  } else if (filter?.created_by) {
    query.where('si.created_by', filter.created_by);
  }

  const hasBalanceDue = await db.schema.hasColumn('sales_invoices', 'balance_due');
  const hasReturnsCol = await db.schema.hasColumn('sales_invoices', 'has_returns');
  const hasOfflineIdCol = await db.schema.hasColumn('sales_invoices', 'offline_id');
  const hasCustSnap = await db.schema.hasColumn('sales_invoices', 'customer_name_snapshot');
  const hasCustIsDeleted = await db.schema.hasColumn('customers', 'is_deleted');

  const selectColumns = [
    'si.id',
    'si.invoice_number',
    'si.date',
    'si.due_date',
    'si.subtotal',
    'si.discount',
    'si.delivery_charge',
    'si.slip_charges',
    'si.total_amount',
    'si.paid_amount',
    'si.transport',
    'si.walk_in_customer_name',
    'si.status',
    'si.invoice_type',
    'si.parent_invoice_id',
    'si.return_reason',
    'si.created_by',
    'si.customer_id',
    hasCustSnap
      ? db.raw("COALESCE(c.name, si.customer_name_snapshot, 'Deleted Customer') as customer_name")
      : 'c.name as customer_name',
    hasCustSnap
      ? db.raw("COALESCE(c.code, si.customer_code_snapshot, '—') as customer_code")
      : 'c.code as customer_code',
    hasCustSnap
      ? db.raw('COALESCE(c.city, si.customer_city_snapshot) as city')
      : 'c.city as city',
    hasCustSnap
      ? db.raw('COALESCE(c.city, si.customer_city_snapshot) as customer_city')
      : 'c.city as customer_city',
    hasCustIsDeleted && hasCustSnap
      ? db.raw('COALESCE(c.is_deleted, si.customer_deleted_permanent, false) as customer_is_deleted')
      : hasCustIsDeleted
        ? db.raw('COALESCE(c.is_deleted, false) as customer_is_deleted')
        : db.raw('false as customer_is_deleted'),
    'u.name as created_by_name',
    'r.name as created_by_role',
  ];
  const hasUpdatedByCol = await db.schema.hasColumn('sales_invoices', 'updated_by');
  selectColumns.push('c.customer_type as customer_type', 'si.updated_at');
  if (hasBalanceDue) selectColumns.push('si.balance_due');
  if (hasReturnsCol) selectColumns.push('si.has_returns');
  if (hasOfflineIdCol) selectColumns.push('si.offline_id');
  if (hasUpdatedByCol) selectColumns.push('si.updated_by');

  const rows = await query
    .select(selectColumns)
    .orderBy('si.date', 'desc')
    .orderBy('si.created_at', 'desc');

  const invoiceIds = rows.map((r: any) => r.id);
  const paymentsByInvoice = new Map<string, any[]>();
  const creditNotesByInvoice = new Map<string, any[]>();
  const creditNotesTotalByInvoice = new Map<string, number>();

  if (invoiceIds.length > 0) {
    const hasAllocationsTable = await db.schema.hasTable('payment_allocations');
    const hasCustContraCols = await db.schema.hasColumn('customer_payments', 'contra_supplier_id');

    const allocatedPaymentsRaw = hasAllocationsTable
      ? await db('payment_allocations as pa')
          .join('customer_payments as cp', 'pa.payment_id', 'cp.id')
          .modify((qb) => {
            if (hasCustContraCols) qb.leftJoin('suppliers as cs', 'cp.contra_supplier_id', 'cs.id');
          })
          .whereIn('pa.invoice_id', invoiceIds)
          .select(
            'cp.id',
            'pa.invoice_id',
            'cp.payment_number',
            'cp.payment_date',
            'pa.allocated_amount as amount',
            'cp.payment_method',
            'cp.notes',
            'cp.cheque_number',
            'cp.created_at',
            ...(hasCustContraCols
              ? [
                  'cp.contra_supplier_id',
                  'cp.counterparty_name',
                  'cp.counterparty_city',
                  'cs.name as cs_name',
                  'cs.city as cs_city',
                ]
              : [])
          )
          .orderBy('cp.payment_date', 'asc')
          .orderBy('cp.created_at', 'asc')
      : [];

    const directPaymentsRaw = await db('customer_payments as cp')
      .modify((qb) => {
        if (hasCustContraCols) qb.leftJoin('suppliers as cs', 'cp.contra_supplier_id', 'cs.id');
      })
      .whereIn('cp.invoice_id', invoiceIds)
      .select(
        'cp.id',
        'cp.invoice_id',
        'cp.payment_number',
        'cp.payment_date',
        'cp.amount',
        'cp.payment_method',
        'cp.notes',
        'cp.cheque_number',
        'cp.created_at',
        ...(hasCustContraCols
          ? [
              'cp.contra_supplier_id',
              'cp.counterparty_name',
              'cp.counterparty_city',
              'cs.name as cs_name',
              'cs.city as cs_city',
            ]
          : [])
      )
      .orderBy('cp.payment_date', 'asc')
      .orderBy('cp.created_at', 'asc');

    const allocatedPayments = await enrichCustomerContraRows(allocatedPaymentsRaw, db);
    const directPayments = await enrichCustomerContraRows(directPaymentsRaw, db);

    const seenKeys = new Set<string>();

    for (const p of allocatedPayments) {
      const key = `${p.invoice_id}_${p.id}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        const list = paymentsByInvoice.get(p.invoice_id) || [];
        list.push({
          id: p.id,
          payment_date: p.payment_date,
          amount: Number(p.amount || 0),
          payment_method: p.payment_method,
          payment_number: p.payment_number,
          reference_number: p.payment_number || p.cheque_number || p.notes || '',
          reference_notes: p.notes || '',
          notes: p.notes || '',
          contra_supplier_id: p.contra_supplier_id || null,
          counterparty_name: p.counterparty_name || null,
          counterparty_city: p.counterparty_city || null,
          supplier_name: p.supplier_name || null,
          supplier_city: p.supplier_city || null,
          cheque_number: p.cheque_number || null,
        });
        paymentsByInvoice.set(p.invoice_id, list);
      }
    }

    for (const p of directPayments) {
      const key = `${p.invoice_id}_${p.id}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        const list = paymentsByInvoice.get(p.invoice_id) || [];
        list.push({
          id: p.id,
          payment_date: p.payment_date,
          amount: Number(p.amount || 0),
          payment_method: p.payment_method,
          payment_number: p.payment_number,
          reference_number: p.payment_number || p.cheque_number || p.notes || '',
          reference_notes: p.notes || '',
          notes: p.notes || '',
          contra_supplier_id: p.contra_supplier_id || null,
          counterparty_name: p.counterparty_name || null,
          counterparty_city: p.counterparty_city || null,
          supplier_name: p.supplier_name || null,
          supplier_city: p.supplier_city || null,
          cheque_number: p.cheque_number || null,
        });
        paymentsByInvoice.set(p.invoice_id, list);
      }
    }

    // Eagerly load child returns (Credit Notes) linked to parent sales invoices
    const linkedCreditNotes = await db('sales_invoices as si')
      .whereIn('si.parent_invoice_id', invoiceIds)
      .where(function() {
        this.where('si.invoice_type', 'CREDIT_NOTE')
          .orWhere('si.invoice_type', 'RETURN')
          .orWhere('si.invoice_number', 'like', 'CN-%');
      })
      .whereNotIn('si.status', ['CANCELLED', 'VOID'])
      .select('si.*')
      .orderBy('si.created_at', 'asc');

    for (const cn of linkedCreditNotes) {
      const pid = cn.parent_invoice_id;
      if (!pid) continue;
      const list = creditNotesByInvoice.get(pid) || [];
      list.push(cn);
      creditNotesByInvoice.set(pid, list);
      const curSum = creditNotesTotalByInvoice.get(pid) || 0;
      creditNotesTotalByInvoice.set(pid, curSum + Math.abs(Number(cn.total_amount || 0)));
    }
  }

  return rows.map((r) => {
    const round2 = (n: number) => Math.round(n * 100) / 100;
    const hasReturnsFlag = Boolean((r as any).has_returns);
    const original_grand_total = round2(Number(r.total_amount || 0));
    const total_returned_amount = round2(creditNotesTotalByInvoice.get(r.id) || 0);
    const net_final_total = round2(Math.max(0, original_grand_total - total_returned_amount));
    const amount_paid = round2(Number(r.paid_amount || r.amount_paid || 0));
    // CRITICAL: True net balance without Math.max(0, ...). Allow negative numbers for OVERPAID state.
    const balance_due = round2(net_final_total - amount_paid);
    const payments = paymentsByInvoice.get(r.id) || [];
    const credit_notes = creditNotesByInvoice.get(r.id) || [];

    const dynamicStatus = r.status === 'CANCELLED'
      ? 'CANCELLED'
      : (balance_due <= 0 ? 'PAID' : (amount_paid > 0 ? 'PARTIAL' : 'UNPAID'));

    const directContraPmt = payments.find((p: any) => String(p.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER');

    return {
      ...r,
      has_returns: hasReturnsFlag || total_returned_amount > 0,
      status: dynamicStatus,
      total_amount: net_final_total,
      grand_total: original_grand_total,
      original_grand_total,
      original_total: original_grand_total,
      total_returned_amount,
      linked_returns_total: total_returned_amount,
      net_final_total,
      net_total: net_final_total,
      net_invoice_total: net_final_total,
      paid_amount: amount_paid,
      amount_paid: amount_paid,
      balance_due,
      payments,
      customer_payments: payments,
      ...(directContraPmt
        ? {
            payment_method: r.payment_method || 'DIRECT_TO_SUPPLIER',
            supplier_name: directContraPmt.supplier_name || directContraPmt.counterparty_name || null,
            supplier_city: directContraPmt.supplier_city || directContraPmt.counterparty_city || null,
            counterparty_name: directContraPmt.counterparty_name || null,
            counterparty_city: directContraPmt.counterparty_city || null,
          }
        : {}),
      credit_notes,
      linked_credit_notes: credit_notes,
      created_by_name: r.created_by_name || 'System',
      created_by_role: r.created_by_role || 'ADMIN',
      creator: {
        name: r.created_by_name || 'System',
        role: r.created_by_role || 'ADMIN',
      },
    };
  });
}

export async function findInvoiceById(id: string) {
  const hasCustSnap = await db.schema.hasColumn('sales_invoices', 'customer_name_snapshot');
  const hasCustIsDeleted = await db.schema.hasColumn('customers', 'is_deleted');
  const invoice = await db('sales_invoices as si')
    .leftJoin('customers as c', 'si.customer_id', 'c.id')
    .leftJoin('users as u', 'si.created_by', 'u.id')
    .leftJoin('roles as r', 'u.role_id', 'r.id')
    .where('si.id', id)
    .select(
      'si.*',
      hasCustSnap
        ? db.raw("COALESCE(c.name, si.customer_name_snapshot, 'Deleted Customer') as customer_name")
        : 'c.name as customer_name',
      hasCustSnap
        ? db.raw("COALESCE(c.code, si.customer_code_snapshot, '—') as customer_code")
        : 'c.code as customer_code',
      'c.phone as customer_phone',
      hasCustSnap
        ? db.raw('COALESCE(c.city, si.customer_city_snapshot) as customer_city')
        : 'c.city as customer_city',
      'c.customer_type as customer_type',
      hasCustIsDeleted && hasCustSnap
        ? db.raw('COALESCE(c.is_deleted, si.customer_deleted_permanent, false) as customer_is_deleted')
        : hasCustIsDeleted
          ? db.raw('COALESCE(c.is_deleted, false) as customer_is_deleted')
          : db.raw('false as customer_is_deleted'),
      'u.name as created_by_name',
      'r.name as created_by_role'
    )
    .first();

  if (!invoice) return null;

  invoice.is_walk_in = isWalkInCustomer(
    {
      name: invoice.customer_name,
      code: invoice.customer_code,
      phone: invoice.customer_phone,
      customer_type: invoice.customer_type,
    },
    invoice
  );

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const rawDbTotalAmount = round2(Number(invoice.total_amount || 0));
  const amount_paid = Number(invoice.paid_amount || invoice.amount_paid || 0);

  // Fetch child credit notes if any exist against this parent invoice
  const creditNotesRows = await db('sales_invoices as si')
    .leftJoin('customers as c', 'si.customer_id', 'c.id')
    .where('si.parent_invoice_id', id)
    .where(function() {
      this.where('si.invoice_type', 'CREDIT_NOTE')
        .orWhere('si.invoice_type', 'RETURN')
        .orWhere('si.invoice_number', 'like', 'CN-%');
    })
    .whereNotIn('si.status', ['CANCELLED', 'VOID'])
    .select(
      'si.*',
      hasCustSnap
        ? db.raw("COALESCE(c.name, si.customer_name_snapshot, 'Deleted Customer') as customer_name")
        : 'c.name as customer_name',
      hasCustSnap
        ? db.raw("COALESCE(c.code, si.customer_code_snapshot, '—') as customer_code")
        : 'c.code as customer_code'
    )
    .orderBy('si.created_at', 'asc');

  const credit_notes = await Promise.all(
    creditNotesRows.map(async (cn) => {
      const cnItemsRaw = await db('sales_invoice_items as sii')
        .join('products as p', 'sii.product_id', 'p.id')
        .leftJoin('categories as c', 'p.category_id', 'c.id')
        .where('sii.invoice_id', cn.id)
        .select(
          'sii.*',
          'p.name as product_name',
          'p.name_urdu as product_name_urdu',
          'p.code as product_code',
          'p.size as product_size',
          'p.size as size_variant',
          'p.base_unit as base_unit',
          'c.name as category'
        );
      const cnItems = cnItemsRaw.map((ci: any) => {
        const resolvedSize =
          (ci.product_size && String(ci.product_size).trim()) ||
          (ci.size_variant && String(ci.size_variant).trim()) ||
          (ci.size && String(ci.size).trim()) ||
          'Standard';
        return {
          ...ci,
          size: resolvedSize,
          product_size: resolvedSize,
          size_variant: resolvedSize,
          base_unit: normalizeProductUnit(ci.base_unit),
          selected_unit: isPcsUnit(ci.base_unit) ? 'PCS' : (ci.selected_unit || 'KG'),
        };
      });
      return { ...cn, items: cnItems };
    })
  );

  // Build read-only returns_summary payload for POS / invoice receipt display
  const returned_items = (credit_notes || []).flatMap((cn: any) =>
    (cn.items || []).map((ci: any) => {
      const returnedQty = round2(Math.abs(Number(ci.quantity || 0)));
      const unitPrice = round2(Math.abs(Number(ci.unit_price || 0)));
      const rawReturnAmount =
        ci.total_price !== undefined && ci.total_price !== null
          ? Math.abs(Number(ci.total_price))
          : returnedQty * unitPrice;
      const returnAmount = round2(rawReturnAmount);
      const resolvedSize =
        (ci.size_variant && String(ci.size_variant).trim()) ||
        (ci.product_size && String(ci.product_size).trim()) ||
        (ci.size && String(ci.size).trim()) ||
        'Standard';
      return {
        product_id: ci.product_id,
        product_name: ci.product_name || 'Item',
        name_urdu: ci.product_name_urdu || ci.name_urdu || null,
        category: ci.category || null,
        size_variant: resolvedSize,
        size: resolvedSize,
        base_unit: normalizeProductUnit(ci.base_unit),
        selected_unit: isPcsUnit(ci.base_unit) ? 'PCS' : (ci.selected_unit || 'KG'),
        returned_qty: returnedQty,
        unit_price: unitPrice,
        return_amount: returnAmount,
        credit_note_number: cn.invoice_number || null,
      };
    })
  );
  const total_returned_amount = round2(
    (credit_notes || []).reduce(
      (sum: number, cn: any) => sum + Math.abs(Number(cn.total_amount || 0)),
      0
    )
  );
  const original_grand_total = rawDbTotalAmount;
  const isCreditNoteSelf = invoice.invoice_type === 'CREDIT_NOTE' || original_grand_total < 0;
  const net_final_total = isCreditNoteSelf
    ? original_grand_total
    : round2(Math.max(0, original_grand_total - total_returned_amount));
  const returns_summary = {
    has_returns: returned_items.length > 0 || total_returned_amount > 0,
    returned_items,
    gross_total: original_grand_total,
    original_grand_total,
    total_returned_amount,
    net_total_after_return: net_final_total,
    net_final_total,
  };

  const hasReturnsFlag = Boolean((invoice as any).has_returns);
  // CRITICAL: Do NOT use Math.max(0, ...). Allow negative numbers for OVERPAID state.
  const balance_due = round2(net_final_total - amount_paid);

  invoice.has_returns = hasReturnsFlag || total_returned_amount > 0;
  invoice.total_amount = net_final_total;
  invoice.original_grand_total = original_grand_total;
  invoice.original_total = original_grand_total;
  invoice.total_returned_amount = total_returned_amount;
  invoice.linked_returns_total = total_returned_amount;
  invoice.net_final_total = net_final_total;
  invoice.net_total = net_final_total;
  invoice.net_invoice_total = net_final_total;
  invoice.paid_amount = amount_paid;
  invoice.amount_paid = amount_paid;
  invoice.balance_due = balance_due;
  invoice.status = invoice.status === 'CANCELLED'
    ? 'CANCELLED'
    : (balance_due <= 0 ? 'PAID' : (amount_paid > 0 ? 'PARTIAL' : 'UNPAID'));

  const hasAllocationsTable = await db.schema.hasTable('payment_allocations');
  const hasCustContraCols = await db.schema.hasColumn('customer_payments', 'contra_supplier_id');

  const allocatedPaymentsRaw = hasAllocationsTable
    ? await db('payment_allocations as pa')
        .join('customer_payments as cp', 'pa.payment_id', 'cp.id')
        .modify((qb) => {
          if (hasCustContraCols) qb.leftJoin('suppliers as cs', 'cp.contra_supplier_id', 'cs.id');
        })
        .where('pa.invoice_id', id)
        .select(
          'cp.id',
          'pa.invoice_id',
          'cp.payment_number',
          'cp.payment_date',
          'pa.allocated_amount as amount',
          'cp.payment_method',
          'cp.bank_account_id',
          'cp.notes',
          'cp.cheque_number',
          'cp.created_at',
          ...(hasCustContraCols
            ? [
                'cp.contra_supplier_id',
                'cp.counterparty_name',
                'cp.counterparty_city',
                'cs.name as cs_name',
                'cs.city as cs_city',
              ]
            : [])
        )
        .orderBy('cp.payment_date', 'asc')
        .orderBy('cp.created_at', 'asc')
    : [];

  const directPaymentsRaw = await db('customer_payments as cp')
    .modify((qb) => {
      if (hasCustContraCols) qb.leftJoin('suppliers as cs', 'cp.contra_supplier_id', 'cs.id');
    })
    .where('cp.invoice_id', id)
    .select(
      'cp.id',
      'cp.invoice_id',
      'cp.payment_number',
      'cp.payment_date',
      'cp.amount',
      'cp.payment_method',
      'cp.bank_account_id',
      'cp.notes',
      'cp.cheque_number',
      'cp.created_at',
      ...(hasCustContraCols
        ? [
            'cp.contra_supplier_id',
            'cp.counterparty_name',
            'cp.counterparty_city',
            'cs.name as cs_name',
            'cs.city as cs_city',
          ]
        : [])
    )
    .orderBy('cp.payment_date', 'asc')
    .orderBy('cp.created_at', 'asc');

  const allocatedPayments = await enrichCustomerContraRows(allocatedPaymentsRaw, db);
  const directPayments = await enrichCustomerContraRows(directPaymentsRaw, db);

  const payments: any[] = [];
  const seenPaymentIds = new Set<string>();
  for (const p of [...allocatedPayments, ...directPayments]) {
    if (!seenPaymentIds.has(p.id)) {
      seenPaymentIds.add(p.id);
      payments.push({
        id: p.id,
        payment_date: p.payment_date,
        amount: Number(p.amount || 0),
        payment_method: p.payment_method,
        payment_number: p.payment_number,
        bank_account_id: p.bank_account_id || null,
        reference_number: p.payment_number || p.cheque_number || p.notes || '',
        reference_notes: p.notes || '',
        notes: p.notes || '',
        contra_supplier_id: p.contra_supplier_id || null,
        counterparty_name: p.counterparty_name || null,
        counterparty_city: p.counterparty_city || null,
        supplier_name: p.supplier_name || null,
        supplier_city: p.supplier_city || null,
        cheque_number: p.cheque_number || null,
      });
    }
  }

  const cashPayments = payments.filter((p: any) => ['CASH', 'Cash', 'CASH_DRAWER'].includes(p.payment_method));
  const bankPayments = payments.filter((p: any) => ['BANK', 'BANK_TRANSFER', 'Bank Transfer', 'Online'].includes(p.payment_method));
  const directContraPmt = payments.find((p: any) => String(p.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER');
  if (cashPayments.length > 0 && bankPayments.length > 0) {
    invoice.payment_method = 'SPLIT';
    invoice.split_cash_amount = cashPayments.reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
    invoice.split_bank_amount = bankPayments.reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
    const bankP = bankPayments.find((p: any) => p.bank_account_id);
    if (bankP?.bank_account_id) {
      const bRow = await db('bank_accounts').where('id', bankP.bank_account_id).first();
      if (bRow) invoice.bank_name = bRow.bank_name;
    }
  } else if (directContraPmt) {
    invoice.payment_method = 'DIRECT_TO_SUPPLIER';
    invoice.supplier_name = directContraPmt.supplier_name || directContraPmt.counterparty_name || null;
    invoice.supplier_city = directContraPmt.supplier_city || directContraPmt.counterparty_city || null;
    invoice.counterparty_name = directContraPmt.counterparty_name || null;
    invoice.counterparty_city = directContraPmt.counterparty_city || null;
  }

  invoice.payments = payments;
  invoice.customer_payments = payments;

  invoice.creator = {
    name: invoice.created_by_name || 'System',
    role: invoice.created_by_role || 'ADMIN',
  };

  const items = await db('sales_invoice_items as sii')
    .join('products as p', 'sii.product_id', 'p.id')
    .leftJoin('categories as c', 'p.category_id', 'c.id')
    .where('sii.invoice_id', id)
    .select(
      'sii.*',
      'p.name as product_name',
      'p.name_urdu as product_name_urdu',
      'p.code as product_code',
      'p.size as product_size',
      'p.size as size_variant',
      'p.base_unit as base_unit',
      'c.name as category',
      'c.bag_weight_kg as category_bag_weight_kg'
    );

  const normalizedItems = items.map((item: any) => {
    const resolvedSize =
      (item.product_size && String(item.product_size).trim()) ||
      (item.size_variant && String(item.size_variant).trim()) ||
      (item.size && String(item.size).trim()) ||
      'Standard';
    return {
      ...item,
      size: resolvedSize,
      product_size: resolvedSize,
      size_variant: resolvedSize,
      base_unit: normalizeProductUnit(item.base_unit),
      selected_unit: isPcsUnit(item.base_unit) ? 'PCS' : (item.selected_unit || 'KG'),
    };
  });

  const pending_deliveries = await db('pending_deliveries as pd')
    .join('products as p', 'pd.product_id', 'p.id')
    .where('pd.sales_invoice_id', id)
    .select(
      'pd.*',
      'p.name as product_name',
      'p.code as product_code'
    )
    .orderBy('pd.created_at', 'asc');

  return {
    ...invoice,
    grand_total: original_grand_total,
    original_grand_total,
    total_returned_amount,
    net_final_total,
    returns_summary,
    items: normalizedItems,
    credit_notes,
    pending_deliveries,
  };
}

export async function getPendingDeliveries(query?: { status?: string; product_id?: string }) {
  let q = db('pending_deliveries as pd')
    .join('sales_invoices as si', 'pd.sales_invoice_id', 'si.id')
    .join('customers as c', 'si.customer_id', 'c.id')
    .join('products as p', 'pd.product_id', 'p.id')
    .select(
      'pd.*',
      'si.invoice_number',
      'si.date as invoice_date',
      'c.id as customer_id',
      'c.name as customer_name',
      'c.code as customer_code',
      'p.name as product_name',
      'p.code as product_code'
    )
    .orderBy('pd.created_at', 'asc');

  if (query?.status) {
    q = q.where('pd.status', query.status);
  } else {
    q = q.whereIn('pd.status', ['PENDING', 'PARTIAL']);
  }

  if (query?.product_id) {
    q = q.where('pd.product_id', query.product_id);
  }

  return await q;
}

/**
 * Offline Sync & Overdraft Split Engine:
 * Ingests chronologically ordered offline sales invoices, computes live physical stock,
 * splits items into fulfilled vs deferred quantities, depletes FIFO batches for fulfilled stock,
 * records liabilities in pending_deliveries, and calculates estimated/actual COGS.
 */
export async function processOfflineSyncInvoices(
  rawInvoices: any[],
  userId?: string
): Promise<any[]> {
  const invoicesList = Array.isArray(rawInvoices) ? rawInvoices : (rawInvoices as any)?.invoices || [rawInvoices];

  // 1. Strict Chronological Ordering by Unix timestamp / created_at
  const sortedInvoices = [...invoicesList].sort((a, b) => {
    const tA = Number(a.timestamp || a.offline_timestamp || (a.date ? new Date(a.date).getTime() : 0));
    const tB = Number(b.timestamp || b.offline_timestamp || (b.date ? new Date(b.date).getTime() : 0));
    return tA - tB;
  });

  const results: any[] = [];
  let successCount = 0;

  for (const invPayload of sortedInvoices) {
    const offlineId = invPayload.offline_id || invPayload.id || null;
    const recordType = String(invPayload.record_type || 'POS').toUpperCase();

    try {
      if (recordType === 'SALE_INVOICE') {
        const savedId = await createInvoiceWithItems(
          {
            ...invPayload,
            offline_id: offlineId,
            offline_timestamp: Number(invPayload.timestamp || invPayload.offline_timestamp || Date.now()),
            skip_credit_limit_check: true,
          } as any,
          undefined,
          userId
        );
        const fullInvoice = await findInvoiceById(savedId);
        successCount++;
        results.push({
          ...fullInvoice,
          offline_id: offlineId,
        });
        continue;
      }

      // POS / Legacy Offline Sync Path (atomic per-record transaction with idempotency)
      const syncedPosRecord = await db.transaction(async (trx) => {
        if (offlineId) {
          const existing = await trx('sales_invoices')
            .where({ offline_id: offlineId })
            .first();

          if (existing) {
            const existingItems = await trx('sales_invoice_items')
              .where({ invoice_id: existing.id });
            return {
              ...existing,
              offline_id: offlineId,
              items: existingItems,
              idempotent_duplicate: true,
            };
          }
        }

        // Ensure customer (Walk-In fallback for anonymous retail sales)
        let customerId = invPayload.customer_id;
        if (!customerId) {
          const walkIn = await trx('customers').whereILike('name', '%Walk-In%').first();
          const defaultCust = walkIn || await trx('customers').first();
          customerId = defaultCust?.id;
        }

        let invoiceNumber = invPayload.invoice_number;
        if (!invoiceNumber) {
          await trx.raw('SELECT pg_advisory_xact_lock(90003)');
          const posRows = await trx('sales_invoices')
            .where('invoice_number', 'like', 'POS-%')
            .select('invoice_number');

          let maxBillNum = 0;
          for (const r of posRows) {
            if (!r.invoice_number) continue;
            const numPart = r.invoice_number.replace(/^POS-/i, '');
            const num = parseInt(numPart, 10);
            if (!isNaN(num) && num < 1000000000 && num > maxBillNum) {
              maxBillNum = num;
            }
          }
          invoiceNumber = `POS-${maxBillNum + 1}`;
        }

        const syncTimestamp = Number(invPayload.timestamp || invPayload.offline_timestamp || Date.now());
        const invoiceDate = invPayload.date
          ? new Date(invPayload.date)
          : (isNaN(syncTimestamp) ? new Date() : new Date(syncTimestamp));

        let invoiceTotal = 0;
        let invoiceSubtotal = 0;
        let invoiceRequestedTotal = 0;
        let invoiceFulfilledTotal = 0;
        let invoiceDeferredTotal = 0;

        const processedItems: any[] = [];
        const lineageRecords: any[] = [];

        for (const item of (invPayload.items || [])) {
          // Lock product row to prevent concurrent race conditions
          const liveProduct = await trx('products')
            .where({ id: item.product_id })
            .forUpdate()
            .first();

          if (!liveProduct) {
            throw new Error(`Product ${item.product_id} not found during offline sync`);
          }

          let bagWeight = 25.0;
          if (liveProduct.category_id) {
            const category = await trx('categories')
              .where({ id: liveProduct.category_id })
              .select('bag_weight_kg')
              .first();
            bagWeight = Number(category?.bag_weight_kg || 25.0);
          }

          const offlineBaseUnit = normalizeProductUnit(liveProduct.base_unit);
          const selectedUnit = offlineBaseUnit === 'PCS' ? 'PCS' : (item.selected_unit || 'KG');
          const unitMultiplier = offlineBaseUnit === 'PCS'
            ? 1.0
            : (selectedUnit.toLowerCase() === 'bag' || selectedUnit.toLowerCase() === 'bora')
              ? bagWeight
              : 1.0;

          const liveStock = Math.max(0, Number(liveProduct.total_stock_kg || 0));
          const requested_qty = Number(item.quantity ?? item.requested_qty ?? 0);
          const requested_kg = requested_qty * unitMultiplier;
          const fulfilled_kg = Math.min(liveStock, Math.max(0, requested_kg));
          const deferred_kg = Math.max(0, requested_kg - fulfilled_kg);
          const fulfilled_qty = unitMultiplier > 0 ? Math.min(Math.max(0, requested_qty), fulfilled_kg / unitMultiplier) : Math.min(liveStock, requested_qty);
          const deferred_qty = Math.max(0, requested_qty - fulfilled_qty);
          const is_deferred = deferred_qty > 0;

          const previousWAC = Number(liveProduct.rolling_avg_cost_per_kg || liveProduct.cost_price || 0);

          let kgToDeduct = fulfilled_kg;
          let actual_cogs = 0;
          let primaryBatchId: string | null = null;
          const itemDepletions: { batch_id: string; qty: number; cost: number }[] = [];

          // FIFO Depletion for physically available stock
          if (fulfilled_kg > 0) {
            const activeBatches = await trx('inventory_batches')
              .where('product_id', item.product_id)
              .andWhere('remaining_qty', '>', 0)
              .orderBy('created_at', 'asc');

            for (const batch of activeBatches) {
              if (kgToDeduct <= 0) break;
              if (!primaryBatchId) primaryBatchId = batch.id;

              const remainingInBatch = Number(batch.remaining_qty || 0);
              const batchCost = Number(batch.batch_buy_price_per_kg ?? batch.buy_price_per_kg ?? previousWAC);

              if (remainingInBatch >= kgToDeduct) {
                const qtyTaken = kgToDeduct;
                const newRem = remainingInBatch - qtyTaken;
                await trx('inventory_batches')
                  .where('id', batch.id)
                  .update({
                    remaining_qty: newRem,
                    status: newRem <= 0 ? 'DEPLETED' : 'ACTIVE',
                    updated_at: new Date(),
                  });

                actual_cogs += qtyTaken * batchCost;
                itemDepletions.push({ batch_id: batch.id, qty: qtyTaken, cost: batchCost });
                kgToDeduct = 0;
                break;
              } else {
                const qtyTaken = remainingInBatch;
                await trx('inventory_batches')
                  .where('id', batch.id)
                  .update({
                    remaining_qty: 0,
                    status: 'DEPLETED',
                    updated_at: new Date(),
                  });

                actual_cogs += qtyTaken * batchCost;
                itemDepletions.push({ batch_id: batch.id, qty: qtyTaken, cost: batchCost });
                kgToDeduct -= qtyTaken;
              }
            }

            // Fallback if stock was in product total_stock_kg but no active batch was found
            if (kgToDeduct > 0) {
              const { unitPrice: latestFallbackPrice } = await getLatestMarketBatchPrice(
                trx,
                item.product_id,
                liveProduct
              );
              actual_cogs += kgToDeduct * latestFallbackPrice;
            }

            // Decrement physical stock on product
            await trx('products')
              .where({ id: item.product_id })
              .update({
                total_stock_kg: trx.raw('GREATEST(0, total_stock_kg - ?)', [fulfilled_kg]),
                updated_at: new Date(),
              });

            // Log physical inventory dispatch
            await trx('inventory_transactions').insert({
              product_id: item.product_id,
              transaction_type: 'SALE',
              quantity_kg: fulfilled_kg,
              unit_cost: fulfilled_kg > 0 ? (actual_cogs / fulfilled_kg) : previousWAC,
              total_asset_value: Math.round(actual_cogs * 100) / 100,
              capital_equity_value: 0,
              notes: `Offline Sync Sale ${invoiceNumber} (Fulfilled ${fulfilled_kg} KG${deferred_kg > 0 ? `, Deferred ${deferred_kg} KG` : ''})`,
              created_by: userId || null,
            });
          }

          // True Financial Costing via Shared Overdraft Split Engine
          const { unitPrice: latestBatchPrice, estimatedCogs: missingEstimatedCost } =
            await estimateOverdraftCogs(trx, item.product_id, deferred_kg, liveProduct);
          const estimated_cogs = Math.round((actual_cogs + missingEstimatedCost) * 100) / 100;
          const applied_cogs_per_kg = requested_kg > 0
            ? Math.round((estimated_cogs / requested_kg) * 10000) / 10000
            : (latestBatchPrice || previousWAC);

          const rawPrice = item.unit_price !== undefined && item.unit_price !== null
            ? item.unit_price
            : (item.price !== undefined && item.price !== null ? item.price : (liveProduct.sale_price || 0));
          const unit_price = Number(rawPrice);
          if (unit_price < 0) {
            throw new Error('Unit price cannot be negative');
          }
          const lineTotal = Math.round(requested_qty * unit_price * 100) / 100;

          invoiceSubtotal += lineTotal;
          invoiceRequestedTotal += requested_qty;
          invoiceFulfilledTotal += fulfilled_qty;
          invoiceDeferredTotal += deferred_qty;

          processedItems.push({
            product_id: item.product_id,
            size: item.size || liveProduct.size || 'Standard',
            batch_id: primaryBatchId,
            quantity: requested_qty,
            requested_qty,
            fulfilled_qty,
            deferred_qty,
            selected_unit: selectedUnit,
            actual_weight_per_unit: unitMultiplier,
            net_kg_processed: requested_kg,
            unit_price,
            total_price: lineTotal,
            is_deferred,
            estimated_cogs,
            actual_cogs: Math.round(actual_cogs * 100) / 100,
            applied_cogs_per_kg,
            name_urdu: liveProduct.name_urdu || null,
            depletions: itemDepletions,
          });
        }

        const discount = Number(invPayload.discount || 0);
        const deliveryCharge = Number(invPayload.delivery_charges ?? invPayload.delivery_charge ?? 0);
        const isOfflineAllReturns = processedItems.length > 0 && processedItems.every((item: any) => Number(item.quantity) < 0);
        const slipCharges = isOfflineAllReturns && invPayload.slip_charges === undefined
          ? 0
          : Number(invPayload.slip_charges ?? 0);
        invoiceTotal = Math.max(0, invoiceSubtotal - discount) + deliveryCharge + slipCharges;

        const rawMethod = String(invPayload.payment_method || 'CASH').toUpperCase();
        const isSplit = rawMethod === 'SPLIT';
        const isBank = rawMethod === 'BANK' || rawMethod === 'BANK_TRANSFER';
        const isDirectToSupplier = rawMethod === 'DIRECT_TO_SUPPLIER';
        const targetBankId: string | null = (isBank || isSplit) ? (invPayload.bank_account_id || null) : null;
        const targetSupplierId: string | null = isDirectToSupplier ? (invPayload.supplier_id ? String(invPayload.supplier_id).trim() : null) : null;

        let paidAmount = Number(invPayload.paid_amount ?? invPayload.amount_paid ?? invoiceTotal);
        if (paidAmount > invoiceTotal && invoiceTotal >= 0) {
          paidAmount = invoiceTotal;
        }

        // Save Invoice Header
        const [savedInvoice] = await trx('sales_invoices')
          .insert({
            customer_id: customerId,
            walk_in_customer_name: invPayload.walk_in_customer_name || null,
            invoice_number: invoiceNumber,
            invoice_type: 'SALE',
            date: invoiceDate,
            due_date: invoiceDate,
            subtotal: invoiceSubtotal,
            discount,
            delivery_charge: deliveryCharge,
            slip_charges: slipCharges,
            total_amount: invoiceTotal,
            paid_amount: paidAmount,
            cash_tendered: paidAmount,
            change_returned: 0,
            requested_qty: invoiceRequestedTotal,
            fulfilled_qty: invoiceFulfilledTotal,
            deferred_qty: invoiceDeferredTotal,
            status: paidAmount >= invoiceTotal ? 'PAID' : (paidAmount > 0 ? 'PARTIAL' : 'UNPAID'),
            notes: invPayload.notes || `POS Sale (${customerId ? 'Offline Sync' : 'Walk-in Customer'})`,
            offline_id: offlineId,
            offline_timestamp: Number(invPayload.timestamp || invPayload.offline_timestamp || Date.now()),
            created_by: userId || null,
            transport: invPayload.transport || null,
          })
          .returning('*');

        const savedItems: any[] = [];

        for (const itemData of processedItems) {
          const [savedItem] = await trx('sales_invoice_items')
            .insert({
              invoice_id: savedInvoice.id,
              product_id: itemData.product_id,
              size: itemData.size,
              batch_id: itemData.batch_id,
              quantity: itemData.requested_qty,
              requested_qty: itemData.requested_qty,
              fulfilled_qty: itemData.fulfilled_qty,
              deferred_qty: itemData.deferred_qty,
              selected_unit: itemData.selected_unit,
              actual_weight_per_unit: itemData.actual_weight_per_unit,
              net_kg_processed: itemData.net_kg_processed,
              unit_price: itemData.unit_price,
              total_price: itemData.total_price,
              is_deferred: itemData.is_deferred,
              estimated_cogs: itemData.estimated_cogs,
              actual_cogs: itemData.actual_cogs,
              applied_cogs_per_kg: itemData.applied_cogs_per_kg,
              name_urdu: itemData.name_urdu,
            })
            .returning('*');

          savedItems.push(savedItem);

          for (const dep of itemData.depletions) {
            lineageRecords.push({
              sales_invoice_item_id: savedItem.id,
              inventory_batch_id: dep.batch_id,
              qty_deducted: dep.qty,
              cogs_per_kg: dep.cost,
            });
          }

          if (itemData.deferred_qty > 0) {
            await trx('pending_deliveries').insert({
              sales_invoice_id: savedInvoice.id,
              sales_invoice_item_id: savedItem.id,
              product_id: itemData.product_id,
              pending_qty: itemData.deferred_qty,
              fulfilled_qty: 0,
              status: 'PENDING',
            });
          }
        }

        if (lineageRecords.length > 0) {
          await trx('sales_invoice_item_batches').insert(lineageRecords);
        }

        // Record Customer Payment & Liquidity Inflows (Cash Drawer & Bank Balance)
        if (paidAmount > 0) {
          if (isSplit) {
            const rawCash = Math.max(0, Number(invPayload.split_cash_amount || 0));
            const rawBank = Math.max(0, Number(invPayload.split_bank_amount || 0));
            const bankAmt = Math.min(paidAmount, rawBank);
            const cashAmt = Math.max(0, Math.round((paidAmount - bankAmt) * 100) / 100 || Math.min(paidAmount, rawCash));

            if (cashAmt > 0) {
              await trx('customer_payments').insert({
                customer_id: customerId,
                invoice_id: savedInvoice.id,
                payment_number: `RCV-${invoiceNumber}-CASH`,
                payment_date: invoiceDate,
                amount: cashAmt,
                payment_method: 'CASH',
                cheque_status: 'CLEARED',
                created_by: userId || null,
              });
              const hasCdl = await trx.schema.hasTable('cash_drawer_ledger');
              if (hasCdl) {
                await trx('cash_drawer_ledger').insert({
                  type: 'INFLOW',
                  amount: cashAmt,
                  reference_id: savedInvoice.id,
                  description: `Offline Sync POS Split Cash: ${invoiceNumber}`,
                  created_by: userId || null,
                });
              }
            }

            if (bankAmt > 0 && targetBankId) {
              await trx('customer_payments').insert({
                customer_id: customerId,
                invoice_id: savedInvoice.id,
                payment_number: `RCV-${invoiceNumber}-BANK`,
                payment_date: invoiceDate,
                amount: bankAmt,
                payment_method: 'BANK_TRANSFER',
                bank_account_id: targetBankId,
                cheque_status: 'CLEARED',
                created_by: userId || null,
              });
              await trx('bank_accounts').where('id', targetBankId).increment('current_balance', bankAmt);
              const hasBankTx = await trx.schema.hasTable('bank_transactions');
              if (hasBankTx) {
                await trx('bank_transactions').insert({
                  bank_account_id: targetBankId,
                  transaction_type: 'DEPOSIT',
                  type: 'INFLOW',
                  amount: bankAmt,
                  source_type: 'POS',
                  source: 'POS',
                  reference_id: savedInvoice.id,
                  description: `Offline Sync POS Split Bank: ${invoiceNumber}`,
                  transaction_date: new Date(),
                  category: 'SALES',
                  created_by: userId || null,
                });
              }
            }
          } else if (isDirectToSupplier) {
            const supplierRow = targetSupplierId
              ? await trx('suppliers').where({ id: targetSupplierId }).first()
              : null;
            if (!supplierRow) {
              throw new ValidationError('Valid target supplier is required for offline Direct to Supplier payment');
            }
            const offlineCustRow = await trx('customers').where({ id: customerId }).select('id', 'name', 'city').first();
            const offlineCustName = invPayload.walk_in_customer_name || offlineCustRow?.name || 'Customer';
            const offlineCustCity = !invPayload.walk_in_customer_name ? (offlineCustRow?.city || null) : null;
            const offlineCustLabel = offlineCustCity ? `${offlineCustName} (${offlineCustCity})` : offlineCustName;
            const suppCityStr = supplierRow.city ? ` (${supplierRow.city})` : '';

            const offlineCustPmtPayload: Record<string, any> = {
              customer_id: customerId,
              invoice_id: savedInvoice.id,
              payment_number: `RCV-${invoiceNumber}`,
              payment_date: invoiceDate,
              amount: paidAmount,
              payment_method: 'DIRECT_TO_SUPPLIER',
              payment_type: 'INVOICE_SETTLEMENT',
              bank_account_id: null,
              notes: `Direct to Supplier - ${supplierRow.name}${suppCityStr} (Invoice #${invoiceNumber})`,
              cheque_status: 'CLEARED',
              created_by: userId || null,
            };
            const hasCustContraCols = await trx.schema.hasColumn('customer_payments', 'contra_supplier_id');
            if (hasCustContraCols) {
              offlineCustPmtPayload.contra_supplier_id = supplierRow.id;
              offlineCustPmtPayload.counterparty_name = supplierRow.name || null;
              offlineCustPmtPayload.counterparty_city = supplierRow.city || null;
            }

            const [pmt] = await trx('customer_payments').insert(offlineCustPmtPayload).returning('*');

            const hasAllocations = await trx.schema.hasTable('payment_allocations');
            if (hasAllocations && pmt?.id) {
              await trx('payment_allocations').insert({
                payment_id: pmt.id,
                invoice_id: savedInvoice.id,
                allocated_amount: paidAmount,
              });
            }

            await recordDirectToSupplierContraPayment(trx, {
              supplierId: supplierRow.id,
              amount: paidAmount,
              paymentDate: invoiceDate,
              notes: `Direct settlement from ${offlineCustLabel} (Invoice #${invoiceNumber})`,
              userId: userId || null,
              customerId: customerId,
              customerName: offlineCustName,
              customerCity: offlineCustCity,
            });
          } else {
            await trx('customer_payments').insert({
              customer_id: customerId,
              invoice_id: savedInvoice.id,
              payment_number: `RCV-${invoiceNumber}`,
              payment_date: invoiceDate,
              amount: paidAmount,
              payment_method: isBank && targetBankId ? 'BANK_TRANSFER' : rawMethod,
              bank_account_id: isBank ? targetBankId : null,
              cheque_status: 'CLEARED',
              created_by: userId || null,
            });

            if (isBank && targetBankId) {
              await trx('bank_accounts').where('id', targetBankId).increment('current_balance', paidAmount);
              const hasBankTx = await trx.schema.hasTable('bank_transactions');
              if (hasBankTx) {
                await trx('bank_transactions').insert({
                  bank_account_id: targetBankId,
                  transaction_type: 'DEPOSIT',
                  type: 'INFLOW',
                  amount: paidAmount,
                  source_type: 'POS',
                  source: 'POS',
                  reference_id: savedInvoice.id,
                  description: `Offline Sync POS Bank Sale: ${invoiceNumber}`,
                  transaction_date: new Date(),
                  category: 'SALES',
                  created_by: userId || null,
                });
              }
            } else {
              const hasCdl = await trx.schema.hasTable('cash_drawer_ledger');
              if (hasCdl) {
                await trx('cash_drawer_ledger').insert({
                  type: 'INFLOW',
                  amount: paidAmount,
                  reference_id: savedInvoice.id,
                  description: `Offline Sync POS Cash Sale: ${invoiceNumber}`,
                  created_by: userId || null,
                });
              }
            }
          }
        }

        return {
          ...savedInvoice,
          offline_id: offlineId,
          requested_qty: invoiceRequestedTotal,
          fulfilled_qty: invoiceFulfilledTotal,
          deferred_qty: invoiceDeferredTotal,
          items: savedItems,
        };
      });

      successCount++;
      results.push(syncedPosRecord);
    } catch (err: any) {
      if (sortedInvoices.length === 1) {
        throw err;
      }
      results.push({
        offline_id: offlineId,
        id: null,
        failed: true,
        error: err?.message || 'Failed to sync offline invoice',
      });
    }
  }

  if (sortedInvoices.length > 0 && successCount === 0 && results.length > 0 && results[0]?.failed) {
    throw new Error(results[0].error || 'Failed to sync offline invoices');
  }

  return results;
}

/**
 * Unwinds the financial and physical state of a sales invoice without hard-deleting the row.
 * Strictly executes within an atomic Knex transaction:
 * 1. Lock & Verify: SELECT * FROM sales_invoices WHERE id = ? FOR UPDATE. Throws if missing or already VOID.
 * 2. Restore Product Stock: Increments products.total_stock_kg by fulfilled_qty for each item (does not restore deferred_qty).
 * 3. Revive FIFO Batches: Increments inventory_batches.remaining_qty by qty_deducted and sets status to 'ACTIVE'.
 * 4. Cancel Overdrafts: Updates pending_deliveries for this invoice with status 'PENDING' to 'CANCELLED'.
 * 5. Convert Payments to Surplus: Sets sales_invoice_id/invoice_id = null and is_advance = true/payment_type = 'ADVANCE'.
 * 6. Mark Void: Sets sales_invoices status = 'VOID', void_reason = voidReason, voided_at = trx.fn.now(), voided_by_user_id = userId.
 */
export async function voidInvoice(
  invoiceId: string,
  voidReason?: string,
  userId?: string
): Promise<any> {
  return await db.transaction(async (trx) => {
    // 1. Lock & Verify
    const invoice = await trx('sales_invoices')
      .where('id', invoiceId)
      .forUpdate()
      .first();

    if (!invoice) {
      throw new Error(`Invoice with ID ${invoiceId} not found`);
    }

    if (invoice.status === 'VOID') {
      throw new ConflictError(`Invoice with ID ${invoiceId} is already VOID`);
    }

    // 2. Stock Restoration: Fetch all sales_invoice_items tied to this invoice.
    // Loop through them and explicitly increment products.total_stock_kg by the item's quantity.
    const items = await trx('sales_invoice_items')
      .where('invoice_id', invoiceId);

    for (const item of items) {
      const fulfilledKg = Number(item.fulfilled_qty || 0);
      const netKg = Number(item.net_kg_processed || 0);
      const unitMultiplier = Number(item.actual_weight_per_unit || 1);
      const rawQty = Number(item.quantity || 0);

      const kgToRestore = fulfilledKg > 0
        ? fulfilledKg
        : (netKg > 0 ? netKg : (rawQty * unitMultiplier));

      if (kgToRestore > 0 && item.product_id) {
        await trx('products')
          .where('id', item.product_id)
          .update({
            total_stock_kg: trx.raw('COALESCE(total_stock_kg, 0) + ?', [kgToRestore]),
            updated_at: new Date(),
          });

        await trx('inventory_transactions').insert({
          product_id: item.product_id,
          transaction_type: 'RETURN',
          quantity_kg: kgToRestore,
          unit_cost: Number(item.applied_cogs_per_kg || 0),
          total_asset_value: Number(item.actual_cogs || 0),
          capital_equity_value: 0,
          notes: `Invoice Void / Rollback (${invoice.invoice_number})`,
          created_by: userId || null,
        });
      }
    }

    // 3. Batch Restoration: Find specific inventory_batches deducted for these items,
    // and increment their remaining_qty back to their previous state and set status to 'ACTIVE'.
    const itemIds = items.map((i: any) => i.id);
    if (itemIds.length > 0) {
      const hasJunctionTable = await trx.schema.hasTable('sales_invoice_item_batches');
      let revivedFromJunction = false;
      if (hasJunctionTable) {
        const itemBatches = await trx('sales_invoice_item_batches')
          .whereIn('sales_invoice_item_id', itemIds);

        if (itemBatches.length > 0) {
          revivedFromJunction = true;
          for (const ib of itemBatches) {
            const qtyDeducted = Number(ib.qty_deducted || 0);
            if (qtyDeducted > 0 && ib.inventory_batch_id) {
              await trx('inventory_batches')
                .where('id', ib.inventory_batch_id)
                .update({
                  remaining_qty: trx.raw('COALESCE(remaining_qty, 0) + ?', [qtyDeducted]),
                  status: 'ACTIVE',
                  updated_at: new Date(),
                });
            }
          }
        }
      }

      // Fallback: If not tracked via junction table, check direct batch_id or product batch
      if (!revivedFromJunction) {
        for (const item of items) {
          if (item.batch_id) {
            const qty = Number(item.quantity || 0);
            if (qty > 0) {
              await trx('inventory_batches')
                .where('id', item.batch_id)
                .update({
                  remaining_qty: trx.raw('COALESCE(remaining_qty, 0) + ?', [qty]),
                  status: 'ACTIVE',
                  updated_at: new Date(),
                });
            }
          } else if (item.product_id) {
            const latestBatch = await trx('inventory_batches')
              .where('product_id', item.product_id)
              .orderBy('created_at', 'desc')
              .first();
            if (latestBatch) {
              const qty = Number(item.quantity || 0);
              if (qty > 0) {
                await trx('inventory_batches')
                  .where('id', latestBatch.id)
                  .update({
                    remaining_qty: trx.raw('COALESCE(remaining_qty, 0) + ?', [qty]),
                    status: 'ACTIVE',
                    updated_at: new Date(),
                  });
              }
            }
          }
        }
      }
    }

    // Cancel pending overdrafts in pending_deliveries
    const hasPendingDeliveries = await trx.schema.hasTable('pending_deliveries');
    if (hasPendingDeliveries) {
      await trx('pending_deliveries')
        .where('sales_invoice_id', invoiceId)
        .where('status', 'PENDING')
        .update({
          status: 'CANCELLED',
          updated_at: new Date(),
        });
    }

    // 4. Payment Settlement Handling:
    // Check whether the invoice belongs to a Cash Customer vs Credit Customer
    const customer = invoice.customer_id
      ? await trx('customers').where('id', invoice.customer_id).first()
      : null;
    const isCashCustomer =
      (customer && (customer.customer_type === 'CASH' || Boolean(customer.is_cash_customer))) ||
      invoice.payment_type === 'CASH';

    const hasCustomerPayments = await trx.schema.hasTable('customer_payments');
    const paymentTableName = hasCustomerPayments ? 'customer_payments' : 'payments';

    const hasIsAdvance = await trx.schema.hasColumn(paymentTableName, 'is_advance');
    if (!hasIsAdvance) {
      await trx.schema.alterTable(paymentTableName, (t) => {
        t.boolean('is_advance').defaultTo(false);
      });
    }

    const hasSalesInvoiceId = await trx.schema.hasColumn(paymentTableName, 'sales_invoice_id');
    const hasInvoiceId = await trx.schema.hasColumn(paymentTableName, 'invoice_id');
    const hasLinkedInvoiceId = await trx.schema.hasColumn(paymentTableName, 'linked_invoice_id');
    const hasPaymentType = await trx.schema.hasColumn(paymentTableName, 'payment_type');

    // Remove payment allocations for this invoice so paid amounts route to advance credit (for credit customers)
    const hasAllocationsTable = await trx.schema.hasTable('payment_allocations');
    const allocatedPaymentIds: string[] = [];
    if (hasAllocationsTable) {
      const allocations = await trx('payment_allocations')
        .where('invoice_id', invoiceId)
        .select('payment_id');
      allocations.forEach((a: any) => {
        if (a.payment_id) allocatedPaymentIds.push(a.payment_id);
      });

      await trx('payment_allocations')
        .where('invoice_id', invoiceId)
        .delete();
    }

    const pmtQuery = trx(paymentTableName);
    pmtQuery.where((qb) => {
      let hasCondition = false;
      if (hasSalesInvoiceId) {
        qb.where('sales_invoice_id', invoiceId);
        hasCondition = true;
      }
      if (hasInvoiceId) {
        if (hasCondition) qb.orWhere('invoice_id', invoiceId);
        else { qb.where('invoice_id', invoiceId); hasCondition = true; }
      }
      if (hasLinkedInvoiceId) {
        if (hasCondition) qb.orWhere('linked_invoice_id', invoiceId);
        else { qb.where('linked_invoice_id', invoiceId); hasCondition = true; }
      }
      if (allocatedPaymentIds.length > 0) {
        if (hasCondition) qb.orWhereIn('id', allocatedPaymentIds);
        else { qb.whereIn('id', allocatedPaymentIds); hasCondition = true; }
      }
      if (!hasCondition) {
        qb.whereRaw('1 = 0');
      }
    });

    const linkedPayments: any[] = await pmtQuery.clone().select('*');

    if (isCashCustomer) {
      // True Atomic Liquidity Reversal on Cash Customer Void:
      // 1. Decrement bank account current_balance for any linked bank splits
      for (const pmt of linkedPayments) {
        if (pmt.bank_account_id) {
          const amt = Number(pmt.amount || 0);
          if (amt > 0) {
            await trx('bank_accounts')
              .where('id', pmt.bank_account_id)
              .decrement('current_balance', amt);
          }
        }
      }

      // 2. Reverse/delete linked bank_transactions for this invoice
      const hasBankTx = await trx.schema.hasTable('bank_transactions');
      if (hasBankTx) {
        await trx('bank_transactions')
          .where('reference_id', invoiceId)
          .where((qb) => {
            qb.whereIn('source', ['SALES', 'POS', 'SALES_INVOICE'])
              .orWhereIn('source_type', ['SALES', 'POS', 'SALES_INVOICE'])
              .orWhereIn('category', ['SALES', 'POS']);
          })
          .delete();
      }

      // 3. Reverse any mirrored CONTRA_CUSTOMER entries in supplier_payments for Direct to Supplier settlements
      if (linkedPayments.some((p) => String(p.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER')) {
        await reverseDirectToSupplierContraPayments(trx, invoice.invoice_number);
      }

      // 4. Delete linked customer_payments so Cash Drawer & Bank balances drop back by the exact split amounts
      const linkedPaymentIds = linkedPayments.map((p) => p.id).filter(Boolean);
      if (linkedPaymentIds.length > 0) {
        if (hasAllocationsTable) {
          await trx('payment_allocations')
            .whereIn('payment_id', linkedPaymentIds)
            .delete();
        }
        await trx(paymentTableName)
          .whereIn('id', linkedPaymentIds)
          .delete();
      }
    } else {
      // Credit customer: Keep existing behavior (converting linked payments to advance credits)
      const paymentUpdatePayload: Record<string, any> = {
        is_advance: true,
        updated_at: new Date(),
      };
      if (hasPaymentType) paymentUpdatePayload.payment_type = 'ADVANCE';
      if (hasSalesInvoiceId) paymentUpdatePayload.sales_invoice_id = null;
      if (hasInvoiceId) paymentUpdatePayload.invoice_id = null;
      if (hasLinkedInvoiceId) paymentUpdatePayload.linked_invoice_id = null;

      await pmtQuery.update(paymentUpdatePayload);
    }

    // 5. Status Update: Update sales_invoices row to status = 'VOID'
    const cleanedReason = (typeof voidReason === 'string' && voidReason.trim().length > 0)
      ? voidReason.trim()
      : null;

    const hasVoidReasonCol = await trx.schema.hasColumn('sales_invoices', 'void_reason');
    const hasVoidedAtCol = await trx.schema.hasColumn('sales_invoices', 'voided_at');
    const hasVoidedByCol = await trx.schema.hasColumn('sales_invoices', 'voided_by_user_id');

    const invoiceUpdatePayload: Record<string, any> = {
      status: 'VOID',
      updated_at: new Date(),
    };
    if (hasVoidReasonCol) invoiceUpdatePayload.void_reason = cleanedReason;
    if (hasVoidedAtCol) invoiceUpdatePayload.voided_at = trx.fn.now();
    if (hasVoidedByCol && userId) invoiceUpdatePayload.voided_by_user_id = userId;
    if (!hasVoidReasonCol && cleanedReason) {
      invoiceUpdatePayload.notes = invoice.notes ? `${invoice.notes} | VOID: ${cleanedReason}` : `VOID: ${cleanedReason}`;
    }

    await trx('sales_invoices')
      .where('id', invoiceId)
      .update(invoiceUpdatePayload);

    const [voidedInvoice] = await trx('sales_invoices')
      .where('id', invoiceId)
      .select('*');

    return voidedInvoice;
  });
}

export const voidSalesInvoice = voidInvoice;

/**
 * Atomic Sales Invoice Edit with full stock, FIFO batch, customer ledger, and payment reconciliation.
 */
export async function updateInvoiceWithItems(
  invoiceId: string,
  input: UpdateInvoiceInput,
  userId?: string,
  actorLabel = 'System',
): Promise<string> {
  return await db.transaction(async (trx) => {
    const existing = await trx('sales_invoices').where({ id: invoiceId }).forUpdate().first();
    if (!existing) {
      throw new NotFoundError('Invoice not found');
    }

    if (
      existing.invoice_type === 'CREDIT_NOTE' ||
      existing.invoice_type === 'RETURN' ||
      String(existing.invoice_number || '').startsWith('CN-')
    ) {
      throw new ValidationError('Credit Notes / Returns cannot be edited');
    }

    if (existing.status === 'VOID' || existing.status === 'CANCELLED') {
      throw new ValidationError('Voided or cancelled invoices cannot be edited');
    }

    const childCreditNotes = await trx('sales_invoices')
      .where('parent_invoice_id', invoiceId)
      .whereNotIn('status', ['CANCELLED', 'VOID'])
      .select('id');
    if (Boolean(existing.has_returns) || childCreditNotes.length > 0) {
      throw new ValidationError('Returned invoices cannot be edited');
    }

    const sanitizedItems = (input.items || []).filter((item: any) => Number(item.quantity || 0) > 0);
    if (sanitizedItems.length === 0) {
      throw new ValidationError('At least one item with positive quantity is required');
    }

    // Resolve customer
    let customerId = input.customer_id ? String(input.customer_id).trim() : '';
    const walkInCustomerName = input.walk_in_customer_name ? String(input.walk_in_customer_name).trim() : null;

    if (!customerId && walkInCustomerName) {
      let walkInCust = await trx('customers')
        .where({ name: 'Walk-in Cash Customer', customer_type: 'CASH' })
        .first();
      if (!walkInCust) {
        walkInCust = await trx('customers').whereILike('name', '%Walk-In%').first();
      }
      if (!walkInCust) {
        throw new NotFoundError('Walk-in Cash Customer account');
      }
      customerId = walkInCust.id;
    }

    if (!customerId) {
      throw new ValidationError('Customer or Walk-in Customer Name is required');
    }

    const targetCustomer = await trx('customers').where({ id: customerId }).first();
    if (!targetCustomer) {
      throw new NotFoundError('Customer');
    }
    const isPosBill = String(existing.invoice_number || '').toUpperCase().startsWith('POS-');
    const isCashCustomer =
      targetCustomer.customer_type === 'CASH' ||
      isWalkInCustomer(targetCustomer, { walk_in_customer_name: walkInCustomerName }) ||
      (isPosBill && Boolean(walkInCustomerName || (input as any).payment_method || (input as any).payment_account_id));

    // Calculate new invoice subtotal & grand total
    let subtotal = 0;
    const preparedItems: Array<{
      product: any;
      product_id: string;
      size: string;
      quantity: number;
      selected_unit: string;
      unitMultiplier: number;
      sold_kg: number;
      unit_price: number;
      total_price: number;
    }> = [];

    for (const item of sanitizedItems) {
      const qty = Number(item.quantity);
      const unitPrice = Number(item.unit_price || 0);
      const lineTotal =
        item.total !== undefined && item.total !== null
          ? Number(item.total)
          : item.total_price !== undefined && item.total_price !== null
            ? Number(item.total_price)
            : Math.round(qty * unitPrice * 100) / 100;

      subtotal = Math.round((subtotal + lineTotal) * 100) / 100;

      const product = await trx('products as p')
        .leftJoin('categories as c', 'p.category_id', 'c.id')
        .where('p.id', item.product_id)
        .select(
          'p.id',
          'p.name',
          'p.name_urdu',
          'p.size',
          'p.base_unit',
          'p.total_stock_kg',
          'p.rolling_avg_cost_per_kg',
          'p.cost_price',
          'p.min_markup_percent',
          'c.bag_weight_kg',
        )
        .first();

      if (!product) {
        throw new NotFoundError(`Product ${item.product_id}`);
      }

      const productBaseUnit = normalizeProductUnit(product.base_unit);
      const rawSelectedUnit = String(item.selected_unit || '').trim();
      if (productBaseUnit === 'PCS' && !isWholeNumberQty(qty)) {
        throw new ValidationError(`"${product.name}" is sold in Pieces (PCS), so quantity must be a whole number.`);
      }
      const selected_unit = productBaseUnit === 'PCS' ? 'PCS' : (rawSelectedUnit || 'KG');
      const itemSize =
        item.size && String(item.size).trim().length > 0
          ? String(item.size).trim()
          : (product.size && String(product.size).trim().length > 0 ? String(product.size).trim() : 'Standard');
      const bagWeight = Number(product.bag_weight_kg || 25.0);
      const unitMultiplier =
        productBaseUnit === 'PCS'
          ? 1.0
          : selected_unit.toLowerCase() === 'bag' || selected_unit.toLowerCase() === 'bora'
            ? bagWeight
            : 1.0;

      preparedItems.push({
        product,
        product_id: product.id,
        size: itemSize,
        quantity: qty,
        selected_unit,
        unitMultiplier,
        sold_kg: qty * unitMultiplier,
        unit_price: unitPrice,
        total_price: lineTotal,
      });
    }

    const discount = Math.round(Number(input.discount || 0) * 100) / 100;
    const deliveryCharge = Math.round(Number(input.delivery_charge || 0) * 100) / 100;
    const slipCharges = Math.round(Number(input.slip_charges ?? existing.slip_charges ?? 0) * 100) / 100;
    const newGrandTotal = Math.round((Math.max(0, subtotal - discount) + deliveryCharge + slipCharges) * 100) / 100;

    const alreadyPaid = Math.round(Number(existing.paid_amount || 0) * 100) / 100;
    const customerChanged = existing.customer_id !== customerId;

    if (!isCashCustomer && !customerChanged && newGrandTotal + 0.001 < alreadyPaid) {
      throw new ValidationError(
        `New Grand Total (Rs. ${newGrandTotal.toLocaleString()}) cannot be less than Already Paid Amount (Rs. ${alreadyPaid.toLocaleString()}).`,
      );
    }

    // ── Step 1: Reverse Old Stock, Batches & Pending Deliveries ──
    const oldItems = await trx('sales_invoice_items').where('invoice_id', invoiceId).select('*');
    const oldItemIds = oldItems.map((i: any) => i.id).filter(Boolean);

    const hasPendingTable = await trx.schema.hasTable('pending_deliveries');
    const pendingByItemId = new Map<string, number>();
    if (hasPendingTable && oldItemIds.length > 0) {
      const pendingRows = await trx('pending_deliveries')
        .where('sales_invoice_id', invoiceId)
        .select('sales_invoice_item_id', 'pending_qty', 'fulfilled_qty');
      for (const pr of pendingRows) {
        if (pr.sales_invoice_item_id) {
          const unfulfilled = Math.max(0, Number(pr.pending_qty || 0) - Number(pr.fulfilled_qty || 0));
          pendingByItemId.set(
            pr.sales_invoice_item_id,
            (pendingByItemId.get(pr.sales_invoice_item_id) || 0) + unfulfilled,
          );
        }
      }
      await trx('pending_deliveries').where('sales_invoice_id', invoiceId).del();
    }

    for (const oldItem of oldItems) {
      const netKg = Number(oldItem.net_kg_processed || 0);
      if (oldItem.product_id && netKg > 0) {
        const unfulfilledPending = pendingByItemId.get(oldItem.id) || 0;
        const physicalDeductedKg = Math.max(0, netKg - unfulfilledPending);
        if (physicalDeductedKg > 0) {
          await trx('products')
            .where('id', oldItem.product_id)
            .update({
              total_stock_kg: trx.raw('COALESCE(total_stock_kg, 0) + ?', [physicalDeductedKg]),
              updated_at: new Date(),
            });
          await trx('inventory_transactions').insert({
            product_id: oldItem.product_id,
            transaction_type: 'RETURN',
            quantity_kg: physicalDeductedKg,
            unit_cost: Number(oldItem.applied_cogs_per_kg || 0),
            total_asset_value: Math.round(physicalDeductedKg * Number(oldItem.applied_cogs_per_kg || 0) * 100) / 100,
            capital_equity_value: 0,
            notes: `Invoice Edit Reversal (${existing.invoice_number})`,
            created_by: userId || null,
          });
        }
      }
    }

    if (oldItemIds.length > 0) {
      const hasJunction = await trx.schema.hasTable('sales_invoice_item_batches');
      let restoredViaJunction = false;
      if (hasJunction) {
        const itemBatches = await trx('sales_invoice_item_batches').whereIn('sales_invoice_item_id', oldItemIds);
        if (itemBatches.length > 0) {
          restoredViaJunction = true;
          for (const ib of itemBatches) {
            const q = Number(ib.qty_deducted || 0);
            if (q > 0 && ib.inventory_batch_id) {
              await trx('inventory_batches')
                .where('id', ib.inventory_batch_id)
                .update({
                  remaining_qty: trx.raw('COALESCE(remaining_qty, 0) + ?', [q]),
                  status: 'ACTIVE',
                  updated_at: new Date(),
                });
            }
          }
          await trx('sales_invoice_item_batches').whereIn('sales_invoice_item_id', oldItemIds).del();
        }
      }

      if (!restoredViaJunction) {
        for (const oldItem of oldItems) {
          const q = Number(oldItem.quantity || 0);
          if (oldItem.batch_id && q > 0) {
            await trx('inventory_batches')
              .where('id', oldItem.batch_id)
              .update({
                remaining_qty: trx.raw('COALESCE(remaining_qty, 0) + ?', [q]),
                status: 'ACTIVE',
                updated_at: new Date(),
              });
          }
        }
      }

      await trx('sales_invoice_items').where('invoice_id', invoiceId).del();
    }

    // ── Step 2: Apply New Items & FIFO Stock Deduction ──
    const newDbItems: any[] = [];
    const newBatchDepletions: Array<{ itemIndex: number; depletions: Array<{ batch_id: string; qty_deducted: number; cogs_per_kg: number }> }> = [];
    const newShortfalls: Array<{ itemIndex: number; product_id: string; missing_qty: number }> = [];

    for (let idx = 0; idx < preparedItems.length; idx++) {
      const pItem = preparedItems[idx];
      const liveProduct = await trx('products')
        .where({ id: pItem.product_id })
        .forUpdate()
        .select('id', 'name', 'total_stock_kg', 'rolling_avg_cost_per_kg', 'cost_price', 'min_markup_percent')
        .first();

      const liveStock = Math.max(0, Number(liveProduct?.total_stock_kg ?? 0));
      const availableQty = Math.min(liveStock, pItem.sold_kg);
      const missingQty = Math.max(0, pItem.sold_kg - availableQty);
      const isDeferred = missingQty > 0;

      let kgToDeduct = availableQty;
      let totalAvailableCogs = 0;
      let primaryBatchId: string | null = null;
      const depletions: Array<{ batch_id: string; qty_deducted: number; cogs_per_kg: number }> = [];

      if (availableQty > 0) {
        const activeBuckets = await trx('inventory_batches')
          .where('product_id', pItem.product_id)
          .andWhere('remaining_qty', '>', 0)
          .orderBy('created_at', 'asc');

        for (const bucket of activeBuckets) {
          if (kgToDeduct <= 0) break;
          if (!primaryBatchId) primaryBatchId = bucket.id;

          const available = Number(bucket.remaining_qty || 0);
          const buyPrice = Number(bucket.batch_buy_price_per_kg ?? bucket.buy_price_per_kg ?? 0);
          const qtyToTake = Math.min(available, kgToDeduct);
          const newRemaining = available - qtyToTake;

          await trx('inventory_batches')
            .where('id', bucket.id)
            .update({
              remaining_qty: newRemaining,
              status: newRemaining <= 0 ? 'DEPLETED' : 'ACTIVE',
              updated_at: new Date(),
            });

          totalAvailableCogs += qtyToTake * buyPrice;
          depletions.push({ batch_id: bucket.id, qty_deducted: qtyToTake, cogs_per_kg: buyPrice });
          kgToDeduct -= qtyToTake;
        }

        await trx('products')
          .where('id', pItem.product_id)
          .update({
            total_stock_kg: trx.raw('total_stock_kg - ?', [availableQty]),
            updated_at: new Date(),
          });

        await trx('inventory_transactions').insert({
          product_id: pItem.product_id,
          transaction_type: 'SALE',
          quantity_kg: availableQty,
          unit_cost: availableQty > 0 ? totalAvailableCogs / availableQty : 0,
          total_asset_value: Math.round(totalAvailableCogs * 100) / 100,
          capital_equity_value: 0,
          notes: `Invoice Edit Dispatch (${existing.invoice_number})`,
          created_by: userId || null,
        });
      }

      const { unitPrice: latestBatchPrice, estimatedCogs: missingEstimatedCogs } =
        await estimateOverdraftCogs(trx, pItem.product_id, missingQty, pItem.product);
      const estimatedCogs = Math.round((totalAvailableCogs + missingEstimatedCogs) * 100) / 100;
      const actualCogs = Math.round(totalAvailableCogs * 100) / 100;
      const appliedCogsPerKg =
        pItem.sold_kg > 0
          ? Math.round((estimatedCogs / pItem.sold_kg) * 10000) / 10000
          : (latestBatchPrice || Number(pItem.product.rolling_avg_cost_per_kg || pItem.product.cost_price || 0));

      newDbItems.push({
        invoice_id: invoiceId,
        product_id: pItem.product_id,
        size: pItem.size,
        batch_id: primaryBatchId,
        quantity: pItem.quantity,
        selected_unit: pItem.selected_unit,
        actual_weight_per_unit: pItem.unitMultiplier,
        net_kg_processed: pItem.sold_kg,
        applied_cogs_per_kg: appliedCogsPerKg,
        unit_price: pItem.unit_price,
        total_price: pItem.total_price,
        is_deferred: isDeferred,
        estimated_cogs: estimatedCogs,
        actual_cogs: actualCogs,
        name_urdu: pItem.product.name_urdu || null,
      });

      if (depletions.length > 0) {
        newBatchDepletions.push({ itemIndex: idx, depletions });
      }
      if (missingQty > 0) {
        newShortfalls.push({ itemIndex: idx, product_id: pItem.product_id, missing_qty: missingQty });
      }
    }

    const insertedItems = await trx('sales_invoice_items').insert(newDbItems).returning('*');

    const hasJunction = await trx.schema.hasTable('sales_invoice_item_batches');
    if (hasJunction && newBatchDepletions.length > 0) {
      const lineageRows: any[] = [];
      for (const bd of newBatchDepletions) {
        const itemRow = insertedItems[bd.itemIndex];
        if (!itemRow) continue;
        for (const dep of bd.depletions) {
          lineageRows.push({
            sales_invoice_item_id: itemRow.id,
            inventory_batch_id: dep.batch_id,
            qty_deducted: dep.qty_deducted,
            cogs_per_kg: dep.cogs_per_kg,
          });
        }
      }
      if (lineageRows.length > 0) {
        await trx('sales_invoice_item_batches').insert(lineageRows);
      }
    }

    if (hasPendingTable && newShortfalls.length > 0) {
      for (const sf of newShortfalls) {
        const itemRow = insertedItems[sf.itemIndex];
        if (!itemRow) continue;
        await trx('pending_deliveries').insert({
          sales_invoice_id: invoiceId,
          sales_invoice_item_id: itemRow.id,
          product_id: sf.product_id,
          pending_qty: sf.missing_qty,
          fulfilled_qty: 0,
          status: 'PENDING',
        });
      }
    }

    // ── Step 3: Reconcile Customer Ledger, Allocations & Cash/Bank/Contra Settlements ──
    let finalPaidAmount = alreadyPaid;
    const hasAllocations = await trx.schema.hasTable('payment_allocations');
    const hasBankTxTable = await trx.schema.hasTable('bank_transactions');
    const hasCdlTable = await trx.schema.hasTable('cash_drawer_ledger');

    // Helper: Reverse every cash, bank, allocation, and contra payment tied directly to this invoice
    const reverseExistingInvoiceSettlements = async () => {
      const oldLinkedPmts = await trx('customer_payments').where('invoice_id', invoiceId).select('*');
      if (oldLinkedPmts.length > 0) {
        for (const pmt of oldLinkedPmts) {
          if (pmt.bank_account_id) {
            const amt = Number(pmt.amount || 0);
            if (amt > 0) {
              await trx('bank_accounts').where('id', pmt.bank_account_id).decrement('current_balance', amt);
            }
          }
        }
        if (oldLinkedPmts.some((p: any) => String(p.payment_method || '').toUpperCase() === 'DIRECT_TO_SUPPLIER')) {
          await reverseDirectToSupplierContraPayments(trx, existing.invoice_number);
        }
        if (hasBankTxTable) {
          await trx('bank_transactions')
            .where('reference_id', invoiceId)
            .where((qb) => {
              qb.whereIn('source', ['SALES', 'POS', 'SALES_INVOICE'])
                .orWhereIn('source_type', ['SALES', 'POS', 'SALES_INVOICE'])
                .orWhereIn('category', ['SALES', 'POS']);
            })
            .del();
        }
        if (hasCdlTable) {
          await trx('cash_drawer_ledger').where('reference_id', invoiceId).del();
        }
        const linkedIds = oldLinkedPmts.map((p: any) => p.id).filter(Boolean);
        if (hasAllocations && linkedIds.length > 0) {
          await trx('payment_allocations').whereIn('payment_id', linkedIds).del();
        }
        await trx('customer_payments').where('invoice_id', invoiceId).del();
      } else if (hasBankTxTable || hasCdlTable) {
        if (hasCdlTable) await trx('cash_drawer_ledger').where('reference_id', invoiceId).del();
      }
    };

    // Helper: Apply new Cash Invoice settlement splits (Cash Drawer / Bank Transfer / Direct to Supplier)
    const applyNewCashSettlements = async () => {
      const inputPaymentMethod = String((input as any).payment_method || '').toUpperCase();
      const inputAccountId = String((input as any).payment_account_id || '').trim();
      const hasInputSplits = Array.isArray((input as any).payment_splits) && (input as any).payment_splits.length > 0;
      const isSingleDirectToSupplier =
        !hasInputSplits &&
        (inputPaymentMethod === 'DIRECT_TO_SUPPLIER' || inputAccountId === 'DIRECT_TO_SUPPLIER');

      const resolvedSplits: Array<{
        payment_account_id: string;
        amount: number;
        isCashDrawer: boolean;
        isDirectToSupplier: boolean;
        targetBankId: string | null;
        targetBankName: string;
        targetSupplierId: string | null;
        targetSupplierName: string;
        targetSupplierCity: string | null;
        effectivePaymentMethod: string;
      }> = [];

      if (isSingleDirectToSupplier) {
        const supplierId = String((input as any).supplier_id || '').trim();
        if (!supplierId) {
          throw new ValidationError('Target supplier is required for Direct to Supplier payment');
        }
        const supplier = await trx('suppliers').where({ id: supplierId }).first();
        if (!supplier) {
          throw new ValidationError('Selected target supplier not found');
        }
        resolvedSplits.push({
          payment_account_id: 'DIRECT_TO_SUPPLIER',
          amount: newGrandTotal,
          isCashDrawer: false,
          isDirectToSupplier: true,
          targetBankId: null,
          targetBankName: '',
          targetSupplierId: supplier.id,
          targetSupplierName: supplier.name || '',
          targetSupplierCity: supplier.city || null,
          effectivePaymentMethod: 'DIRECT_TO_SUPPLIER',
        });
      } else {
        let rawSplits: Array<{ payment_account_id: string | number; amount: number }> = [];
        if (hasInputSplits) {
          rawSplits = (input as any).payment_splits;
        } else {
          rawSplits = [{
            payment_account_id: inputAccountId || 'CASH_DRAWER',
            amount: newGrandTotal,
          }];
        }

        let splitSum = 0;
        for (const split of rawSplits) {
          const rawAcc = String(split.payment_account_id || '').trim() || 'CASH_DRAWER';
          const splitAmt = Math.round(Number(split.amount || 0) * 100) / 100;
          if (splitAmt <= 0 || isNaN(splitAmt)) {
            throw new ValidationError('Split amount must be greater than 0');
          }
          splitSum = Math.round((splitSum + splitAmt) * 100) / 100;

          const isCashDrawer =
            rawAcc === 'CASH_DRAWER' ||
            rawAcc === 'cash-drawer' ||
            rawAcc.toUpperCase() === 'CASH' ||
            (rawSplits.length === 1 && inputPaymentMethod === 'CASH' && rawAcc === '');

          let targetBankId: string | null = null;
          let targetBankName = '';
          let effectivePaymentMethod = 'CASH';

          if (!isCashDrawer) {
            const bankAcc = await trx('bank_accounts').where({ id: rawAcc }).first();
            if (!bankAcc) {
              throw new ValidationError(`Selected payment account '${rawAcc}' not found`);
            }
            targetBankId = bankAcc.id;
            targetBankName = bankAcc.bank_name || '';
            effectivePaymentMethod = 'BANK_TRANSFER';
          }

          resolvedSplits.push({
            payment_account_id: rawAcc,
            amount: splitAmt,
            isCashDrawer,
            isDirectToSupplier: false,
            targetBankId,
            targetBankName,
            targetSupplierId: null,
            targetSupplierName: '',
            targetSupplierCity: null,
            effectivePaymentMethod,
          });
        }

        if (hasInputSplits && Math.abs(splitSum - newGrandTotal) > 0.01) {
          throw new ValidationError('Split payment total must equal the invoice Grand Total.');
        }
      }

      if (newGrandTotal > 0 && resolvedSplits.length > 0) {
        const hasCustContraCols = await trx.schema.hasColumn('customer_payments', 'contra_supplier_id');
        for (let i = 0; i < resolvedSplits.length; i++) {
          const split = resolvedSplits[i];
          const splitSuffix = resolvedSplits.length > 1 ? `-${i + 1}` : '';
          const paymentNumber = `RCV-${existing.invoice_number}${splitSuffix}`;

          const custPmtPayload: Record<string, any> = {
            customer_id: customerId,
            invoice_id: invoiceId,
            payment_number: paymentNumber,
            payment_date: input.date || new Date().toISOString().split('T')[0],
            amount: split.amount,
            payment_method: split.effectivePaymentMethod,
            payment_type: 'INVOICE_SETTLEMENT',
            bank_account_id: split.targetBankId,
            notes: split.isDirectToSupplier
              ? `Direct to Supplier - ${split.targetSupplierName}${split.targetSupplierCity ? ` (${split.targetSupplierCity})` : ''} (Invoice #${existing.invoice_number})`
              : split.isCashDrawer
                ? (resolvedSplits.length > 1 ? `Cash Split Settlement (Invoice #${existing.invoice_number})` : `Cash Settlement (Invoice #${existing.invoice_number})`)
                : (resolvedSplits.length > 1 ? `Bank Split Settlement - ${split.targetBankName} (Invoice #${existing.invoice_number})` : `Bank Settlement - ${split.targetBankName} (Invoice #${existing.invoice_number})`),
            cheque_status: 'CLEARED',
            created_by: userId || existing.created_by || null,
          };
          if (split.isDirectToSupplier && split.targetSupplierId && hasCustContraCols) {
            custPmtPayload.contra_supplier_id = split.targetSupplierId;
            custPmtPayload.counterparty_name = split.targetSupplierName || null;
            custPmtPayload.counterparty_city = split.targetSupplierCity || null;
          }

          const [pmt] = await trx('customer_payments').insert(custPmtPayload).returning('*');
          if (hasAllocations && pmt?.id) {
            await trx('payment_allocations').insert({
              payment_id: pmt.id,
              invoice_id: invoiceId,
              allocated_amount: split.amount,
            });
          }

          if (split.isDirectToSupplier && split.targetSupplierId) {
            const customerLabel = walkInCustomerName || targetCustomer.name || 'Customer';
            const customerCityStr = !walkInCustomerName ? (targetCustomer.city || null) : null;
            const contraLabel = customerCityStr ? `${customerLabel} (${customerCityStr})` : customerLabel;
            await recordDirectToSupplierContraPayment(trx, {
              supplierId: split.targetSupplierId,
              amount: split.amount,
              paymentDate: input.date || new Date().toISOString().split('T')[0],
              notes: `Direct settlement from ${contraLabel} (Invoice #${existing.invoice_number})`,
              userId: userId || existing.created_by || null,
              customerId,
              customerName: customerLabel,
              customerCity: customerCityStr,
            });
          } else if (!split.isCashDrawer && split.targetBankId) {
            await trx('bank_accounts').where('id', split.targetBankId).increment('current_balance', split.amount);
            if (hasBankTxTable) {
              await trx('bank_transactions').insert({
                bank_account_id: split.targetBankId,
                transaction_type: 'DEPOSIT',
                type: 'INFLOW',
                amount: split.amount,
                source_type: 'SALES',
                source: 'SALES',
                reference_id: invoiceId,
                description: resolvedSplits.length > 1
                  ? `Sales Invoice Split Payment: Invoice #${existing.invoice_number}`
                  : `Sales Invoice Cash Settlement: Invoice #${existing.invoice_number}`,
                transaction_date: input.date || new Date().toISOString().split('T')[0],
                category: 'SALES',
                created_by: userId || existing.created_by || null,
              });
            }
          } else if (hasCdlTable) {
            await trx('cash_drawer_ledger').insert({
              type: 'INFLOW',
              amount: split.amount,
              reference_id: invoiceId,
              description: resolvedSplits.length > 1
                ? `Sales Invoice Split Cash Payment: Invoice #${existing.invoice_number}`
                : `Sales Invoice Cash Settlement: Invoice #${existing.invoice_number}`,
              transaction_date: input.date || new Date().toISOString().split('T')[0],
              created_by: userId || existing.created_by || null,
            });
          }
        }
      }
    };

    const hasSettlementPayload =
      Boolean((input as any).payment_account_id) ||
      Boolean((input as any).payment_method) ||
      (Array.isArray((input as any).payment_splits) && (input as any).payment_splits.length > 0);

    if (customerChanged) {
      if (hasAllocations) {
        await trx('payment_allocations').where('invoice_id', invoiceId).del();
      }
      const oldCustomerRow = existing.customer_id
        ? await trx('customers').where('id', existing.customer_id).first()
        : null;
      const wasOldCash =
        oldCustomerRow?.customer_type === 'CASH' ||
        isWalkInCustomer(oldCustomerRow, existing) ||
        isPosBill;

      if (wasOldCash) {
        await reverseExistingInvoiceSettlements();
      } else {
        await trx('customer_payments').where('invoice_id', invoiceId).update({ invoice_id: null, updated_at: new Date() });
      }

      if (isCashCustomer) {
        finalPaidAmount = newGrandTotal;
        await applyNewCashSettlements();
      } else {
        finalPaidAmount = 0;
      }
    } else if (isCashCustomer) {
      finalPaidAmount = newGrandTotal;
      if (hasSettlementPayload) {
        // Payment method / account / splits or amount updated: reverse all old cash/bank/contra entries and recreate clean settlements
        await reverseExistingInvoiceSettlements();
        await applyNewCashSettlements();
      } else {
        // Amount-only fallback adjustment
        const linkedCashPmts = await trx('customer_payments').where('invoice_id', invoiceId).orderBy('created_at', 'asc').select('*');
        if (linkedCashPmts.length > 0) {
          const primaryPmt = linkedCashPmts[0];
          const otherSum = linkedCashPmts.slice(1).reduce((s: number, p: any) => s + Number(p.amount || 0), 0);
          const newPrimaryAmt = Math.max(0, Math.round((newGrandTotal - otherSum) * 100) / 100);
          const delta = Math.round((newPrimaryAmt - Number(primaryPmt.amount || 0)) * 100) / 100;

          await trx('customer_payments')
            .where('id', primaryPmt.id)
            .update({ amount: newPrimaryAmt, payment_date: input.date, updated_at: new Date() });

          if (primaryPmt.bank_account_id && Math.abs(delta) > 0.001) {
            await trx('bank_accounts').where('id', primaryPmt.bank_account_id).increment('current_balance', delta);
          }
          if (hasAllocations) {
            await trx('payment_allocations')
              .where({ invoice_id: invoiceId, payment_id: primaryPmt.id })
              .update({ allocated_amount: newPrimaryAmt });
          }
        }
      }
    } else {
      // Same credit customer: reverse cash settlement if it somehow existed previously, otherwise preserve alreadyPaid
      const oldLinked = await trx('customer_payments').where('invoice_id', invoiceId).select('id');
      if (oldLinked.length > 0 && alreadyPaid === 0) {
        await reverseExistingInvoiceSettlements();
      }
      finalPaidAmount = alreadyPaid;
    }

    const newBalanceDue = Math.max(0, Math.round((newGrandTotal - finalPaidAmount) * 100) / 100);
    const newStatus = newBalanceDue <= 0 ? 'PAID' : finalPaidAmount > 0 ? 'PARTIAL' : 'UNPAID';

    const updatePayload: Record<string, any> = {
      customer_id: customerId,
      walk_in_customer_name: walkInCustomerName,
      date: input.date,
      due_date: input.due_date ?? existing.due_date ?? null,
      subtotal,
      discount,
      delivery_charge: deliveryCharge,
      slip_charges: slipCharges,
      total_amount: newGrandTotal,
      paid_amount: finalPaidAmount,
      status: newStatus,
      notes: input.notes ?? null,
      transport: input.transport ?? null,
      updated_at: new Date(),
    };

    const hasBalanceDueCol = await trx.schema.hasColumn('sales_invoices', 'balance_due');
    if (hasBalanceDueCol) {
      updatePayload.balance_due = newBalanceDue;
    }
    const hasUpdatedByCol = await trx.schema.hasColumn('sales_invoices', 'updated_by');
    if (hasUpdatedByCol) {
      updatePayload.updated_by = actorLabel;
    }

    await trx('sales_invoices').where('id', invoiceId).update(updatePayload);
    return invoiceId;
  });
}


