import { autoClearDueSupplierPdcs } from '../../src/modules/supplier-payments/supplier-payments.repository';
import db from '../../src/db/knex';

jest.mock('../../src/db/knex');

describe('autoClearDueSupplierPdcs', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('clears PENDING supplier cheques on or before asOfDate', async () => {
    const updateMock = jest.fn().mockResolvedValue(2);
    const andWhereRawMock = jest.fn().mockReturnValue({ update: updateMock });
    const andWhereMock = jest.fn().mockReturnValue({ andWhereRaw: andWhereRawMock });
    const whereInMock = jest.fn().mockReturnValue({ andWhere: andWhereMock });

    (db as unknown as jest.Mock).mockReturnValue({
      whereIn: whereInMock,
    });
    (db as any).fn = { now: jest.fn(() => 'NOW()') };

    const clearedCount = await autoClearDueSupplierPdcs('2026-12-05');

    expect(clearedCount).toBe(2);
    expect(whereInMock).toHaveBeenCalledWith('payment_method', [
      'Cheque',
      'CHEQUE',
      'PDC',
      'POST_DATED_CHEQUE',
    ]);
    expect(andWhereMock).toHaveBeenCalledWith('cheque_status', 'PENDING');
    expect(andWhereRawMock).toHaveBeenCalledWith(
      'COALESCE(cheque_due_date, payment_date)::date <= ?::date',
      ['2026-12-05']
    );
    expect(updateMock).toHaveBeenCalledWith({
      cheque_status: 'CLEARED',
      updated_at: 'NOW()',
    });
  });
});
