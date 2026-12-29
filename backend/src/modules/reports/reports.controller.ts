import { Request, Response, NextFunction } from 'express';
import { reportsService } from './reports.service';
import { ok } from '../../shared/apiResponse';

export async function getDashboardController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const metrics = await reportsService.getDashboardMetrics();
    res.status(200).json(ok(metrics));
  } catch (err) {
    next(err);
  }
}

export async function getInventoryLedgerController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getInventoryLedgerReport();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getLiquidityLedgerController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getLiquidityLedgerReport();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getLiquidityReceivablesController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getLiquidityReceivablesDetail();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getLiquidityCustomerAdvancesController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getLiquidityCustomerAdvancesDetail();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getLiquidityPayablesController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getLiquidityPayablesDetail();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getLiquidityPendingExpensesController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getLiquidityPendingExpensesDetail();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getLiquiditySupplierAdvancesController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getLiquiditySupplierAdvancesDetail();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getLiquidityUnsoldStockController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getLiquidityUnsoldStockDetail();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getProfitMatrixController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const productId = req.query.productId ? String(req.query.productId) : undefined;
    const timeFilter = req.query.timeFilter ? String(req.query.timeFilter) : undefined;
    const data = await reportsService.getProfitMatrixReport(productId, timeFilter);
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getSalesMarginController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const productId = req.query.productId ? String(req.query.productId) : undefined;
    const timeFilter = req.query.timeFilter ? String(req.query.timeFilter) : undefined;
    const data = await reportsService.getSalesMarginReport(productId, timeFilter);
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getCashierTallyController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = req.user?.id;
    if (!userId) {
      res.status(401).json({ success: false, error: 'Unauthorized' });
      return;
    }
    const data = await reportsService.getCashierTallyReport(userId);
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getPnLController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const data = await reportsService.getPnLReport(startDate, endDate);
    res.status(200).json(ok(data));
  } catch (err: any) {
    next(err);
  }
}

export async function getCashLedgerController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const data = await reportsService.getCashLedgerReport(startDate, endDate);
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getPdcController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getPdcReport();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getIssuedPdcController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getIssuedPdcReport();
    res.status(200).json(ok(data));
  } catch (err) {
    next(err);
  }
}

export async function getIncomeStatementController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const data = await reportsService.getIncomeStatementReport(startDate, endDate);
    res.status(200).json(ok(data));
  } catch (err: any) {
    next(err);
  }
}

export async function getIncomeStatementReturnsDetailController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const data = await reportsService.getIncomeStatementReturnsDetail(startDate, endDate);
    res.status(200).json(ok(data));
  } catch (err: any) {
    next(err);
  }
}

export async function getMarginAnalyticsController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
    const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
    const data = await reportsService.getMarginAnalyticsReport(startDate, endDate);
    res.status(200).json(ok(data));
  } catch (err: any) {
    next(err);
  }
}

export async function getInventoryValuationController(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.getInventoryValuationReport();
    res.status(200).json(ok(data));
  } catch (err: any) {
    next(err);
  }
}

export async function createOwnerCashInflowController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const actorLabel = req.user?.name ? `${req.user.name} (Owner)` : 'Owner';
    const data = await reportsService.createOwnerCashInflow(
      {
        amount: Number(req.body?.amount),
        date: String(req.body?.date || ''),
        category: String(req.body?.category || 'Opening Cash (Galla)'),
        note: req.body?.note !== undefined ? String(req.body.note) : '',
      },
      req.user?.id,
      actorLabel,
    );
    res.status(201).json(ok(data));
  } catch (err: any) {
    if (err?.statusCode) {
      res.status(err.statusCode).json({ success: false, error: err.message });
      return;
    }
    next(err);
  }
}

export async function updateOwnerCashInflowController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const actorLabel = req.user?.name ? `${req.user.name} (Owner)` : 'Owner';
    const data = await reportsService.updateOwnerCashInflow(
      String(req.params.id || ''),
      {
        amount: Number(req.body?.amount),
        date: String(req.body?.date || ''),
        category: String(req.body?.category || 'Opening Cash (Galla)'),
        note: req.body?.note !== undefined ? String(req.body.note) : '',
      },
      actorLabel,
    );
    res.status(200).json(ok(data));
  } catch (err: any) {
    if (err?.statusCode) {
      res.status(err.statusCode).json({ success: false, error: err.message });
      return;
    }
    next(err);
  }
}

export async function deleteOwnerCashInflowController(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const data = await reportsService.deleteOwnerCashInflow(String(req.params.id || ''));
    res.status(200).json(ok(data));
  } catch (err: any) {
    if (err?.statusCode) {
      res.status(err.statusCode).json({ success: false, error: err.message });
      return;
    }
    next(err);
  }
}

