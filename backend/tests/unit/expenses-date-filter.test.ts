import db from '../../src/db/knex';
import { findExpenses } from '../../src/modules/expenses/expenses.repository';
import { getPnLReport } from '../../src/modules/reports/reports.repository';

jest.mock('../../src/db/knex');

describe('Expenses & P&L Date Filter Query Binding', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('findExpenses binds YYYY-MM-DD date strings instead of timezone-sensitive Date objects', async () => {
    const whereRawCalls: Array<{ sql: string; bindings: any[] }> = [];

    (db as any).schema = {
      hasColumn: jest.fn().mockResolvedValue(true),
    };
    (db as any).raw = jest.fn((sql: string) => sql);
    (db as any).mockImplementation(() => {
      const rows: any[] = [];
      const chain: any = {
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        whereRaw: jest.fn((sql: string, bindings: any[] = []) => {
          whereRawCalls.push({ sql, bindings });
          return chain;
        }),
        then: (resolve: any, reject: any) => Promise.resolve(rows).then(resolve, reject),
      };
      return chain;
    });

    await findExpenses({ startDate: '2026-12-28', endDate: '2026-12-28' });

    const gteCall = whereRawCalls.find((c) => c.sql.includes('expense_date') && c.sql.includes('>='));
    const lteCall = whereRawCalls.find((c) => c.sql.includes('expense_date') && c.sql.includes('<='));

    expect(gteCall?.bindings).toEqual(['2026-12-28']);
    expect(lteCall?.bindings).toEqual(['2026-12-28']);
  });

  it('getPnLReport binds YYYY-MM-DD date strings for expenses and sales', async () => {
    const whereRawCalls: Array<{ sql: string; bindings: any[] }> = [];

    (db as any).schema = {
      hasColumn: jest.fn().mockResolvedValue(true),
    };
    (db as any).raw = jest.fn((sql: string) => sql);
    (db as any).mockImplementation((tableName: string) => {
      const chain: any = {
        whereNotIn: jest.fn().mockReturnThis(),
        whereIn: jest.fn().mockReturnThis(),
        whereNull: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        modify: jest.fn().mockReturnThis(),
        whereRaw: jest.fn((sql: string, bindings: any[] = []) => {
          whereRawCalls.push({ sql, bindings });
          return chain;
        }),
        first: jest.fn().mockResolvedValue(
          tableName.startsWith('expenses')
            ? { total: 5000 }
            : tableName.startsWith('sales_invoice_items')
            ? { total_cogs: 0 }
            : { total: 10000 }
        ),
      };
      return chain;
    });

    await getPnLReport('2026-12-28', '2026-12-28');

    const expenseGte = whereRawCalls.find((c) => c.sql.includes('expense_date') && c.sql.includes('>='));
    const expenseLte = whereRawCalls.find((c) => c.sql.includes('expense_date') && c.sql.includes('<='));
    const salesGte = whereRawCalls.find((c) => c.sql.includes('si.date') && c.sql.includes('>='));
    const salesLte = whereRawCalls.find((c) => c.sql.includes('si.date') && c.sql.includes('<='));

    expect(expenseGte?.bindings).toEqual(['2026-12-28']);
    expect(expenseLte?.bindings).toEqual(['2026-12-28']);
    expect(salesGte?.bindings).toEqual(['2026-12-28']);
    expect(salesLte?.bindings).toEqual(['2026-12-28']);
  });
});
