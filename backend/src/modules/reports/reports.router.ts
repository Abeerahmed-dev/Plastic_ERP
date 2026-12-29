import { Router } from 'express';
import { requireAuth } from '../../middleware/requireAuth';
import { verifyRole } from '../../middleware/requireRole';
import {
  getDashboardController,
  getInventoryLedgerController,
  getLiquidityLedgerController,
  getLiquidityReceivablesController,
  getLiquidityCustomerAdvancesController,
  getLiquidityPayablesController,
  getLiquidityPendingExpensesController,
  getLiquiditySupplierAdvancesController,
  getLiquidityUnsoldStockController,
  getProfitMatrixController,
  getCashierTallyController,
  getPnLController,
  getIncomeStatementController,
  getIncomeStatementReturnsDetailController,
  getMarginAnalyticsController,
  getInventoryValuationController,
  getCashLedgerController,
  getPdcController,
  getIssuedPdcController,
  createOwnerCashInflowController,
  updateOwnerCashInflowController,
  deleteOwnerCashInflowController,
} from './reports.controller';

const router = Router();

router.use(requireAuth);

router.get('/cashier-tally', verifyRole(['OWNER', 'ADMIN', 'CASHIER']), getCashierTallyController);
router.get('/dashboard', verifyRole(['OWNER', 'ADMIN', 'CASHIER']), getDashboardController);
router.get('/inventory', verifyRole(['OWNER', 'ADMIN', 'CASHIER']), getInventoryLedgerController);

// Restricted reports for OWNER and ADMIN only
router.get('/liquidity/receivables', verifyRole(['OWNER', 'ADMIN']), getLiquidityReceivablesController);
router.get('/liquidity/customer-advances', verifyRole(['OWNER', 'ADMIN']), getLiquidityCustomerAdvancesController);
router.get('/liquidity/payables', verifyRole(['OWNER', 'ADMIN']), getLiquidityPayablesController);
router.get('/liquidity/pending-expenses', verifyRole(['OWNER', 'ADMIN']), getLiquidityPendingExpensesController);
router.get('/liquidity/supplier-advances', verifyRole(['OWNER', 'ADMIN']), getLiquiditySupplierAdvancesController);
router.get('/liquidity/unsold-stock', verifyRole(['OWNER', 'ADMIN']), getLiquidityUnsoldStockController);
router.get('/liquidity', verifyRole(['OWNER', 'ADMIN']), getLiquidityLedgerController);
router.get('/pdc', verifyRole(['OWNER', 'ADMIN', 'CASHIER']), getPdcController);
router.get('/issued-pdc', verifyRole(['OWNER', 'ADMIN', 'CASHIER']), getIssuedPdcController);
router.get('/pnl', verifyRole(['OWNER', 'ADMIN']), getPnLController);
router.get('/income-statement/returns-detail', verifyRole(['OWNER', 'ADMIN']), getIncomeStatementReturnsDetailController);
router.get('/income-statement', verifyRole(['OWNER', 'ADMIN']), getIncomeStatementController);
router.get('/margin-analytics', verifyRole(['OWNER', 'ADMIN']), getMarginAnalyticsController);
router.get('/inventory-valuation', verifyRole(['OWNER', 'ADMIN', 'CASHIER', 'ACCOUNTANT']), getInventoryValuationController);
router.get('/cash-ledger', verifyRole(['OWNER', 'ADMIN', 'ACCOUNTANT']), getCashLedgerController);
router.post('/cash-inflows', verifyRole(['OWNER', 'ADMIN']), createOwnerCashInflowController);
router.put('/cash-inflows/:id', verifyRole(['OWNER', 'ADMIN']), updateOwnerCashInflowController);
router.delete('/cash-inflows/:id', verifyRole(['OWNER', 'ADMIN']), deleteOwnerCashInflowController);
router.get('/profit', verifyRole(['OWNER', 'ADMIN']), getProfitMatrixController);
router.get('/sales-margin', verifyRole(['OWNER', 'ADMIN']), getMarginAnalyticsController);

export { router as reportsRouter };
export default router;

