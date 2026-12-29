import * as repo from './reports.repository';

export const reportsService = {
  getDashboardMetrics: async () => {
    return repo.getDashboardMetrics();
  },
  getInventoryLedgerReport: async () => {
    return repo.getInventoryLedgerReport();
  },
  getLiquidityLedgerReport: async () => {
    return repo.getLiquidityLedgerReport();
  },
  getLiquidityReceivablesDetail: async () => {
    return repo.getLiquidityReceivablesDetail();
  },
  getLiquidityCustomerAdvancesDetail: async () => {
    return repo.getLiquidityCustomerAdvancesDetail();
  },
  getLiquidityPayablesDetail: async () => {
    return repo.getLiquidityPayablesDetail();
  },
  getLiquidityPendingExpensesDetail: async () => {
    return repo.getLiquidityPendingExpensesDetail();
  },
  getLiquiditySupplierAdvancesDetail: async () => {
    return repo.getLiquiditySupplierAdvancesDetail();
  },
  getLiquidityUnsoldStockDetail: async () => {
    return repo.getLiquidityUnsoldStockDetail();
  },
  getProfitMatrixReport: async (productId?: string, timeFilter?: string) => {
    return repo.getProfitMatrixReport(productId, timeFilter);
  },
  getSalesMarginReport: async (productId?: string, timeFilter?: string) => {
    return repo.getSalesMarginReport(productId, timeFilter);
  },
  getCashierTallyReport: async (userId: string) => {
    return repo.getCashierTallyReport(userId);
  },
  getPnLReport: async (startDate?: string, endDate?: string) => {
    return repo.getPnLReport(startDate, endDate);
  },
  getCashLedgerReport: async (startDate?: string, endDate?: string) => {
    return repo.getCashLedgerReport(startDate, endDate);
  },
  getPdcReport: async () => {
    return repo.getPdcReport();
  },
  getIssuedPdcReport: async () => {
    return repo.getIssuedPdcReport();
  },
  getIncomeStatementReport: async (startDate?: string, endDate?: string) => {
    return repo.getIncomeStatementReport(startDate, endDate);
  },
  getIncomeStatementReturnsDetail: async (startDate?: string, endDate?: string) => {
    return repo.getIncomeStatementReturnsDetail(startDate, endDate);
  },
  getMarginAnalyticsReport: async (startDate?: string, endDate?: string) => {
    return repo.getMarginAnalyticsReport(startDate, endDate);
  },
  getInventoryValuationReport: async () => {
    return repo.getInventoryValuationReport();
  },
  createOwnerCashInflow: async (data: repo.OwnerCashInflowInput, userId?: string, actorLabel?: string) => {
    return repo.createOwnerCashInflow(data, userId, actorLabel);
  },
  updateOwnerCashInflow: async (id: string, data: repo.OwnerCashInflowInput, actorLabel?: string) => {
    return repo.updateOwnerCashInflow(id, data, actorLabel);
  },
  deleteOwnerCashInflow: async (id: string) => {
    return repo.deleteOwnerCashInflow(id);
  },
};
