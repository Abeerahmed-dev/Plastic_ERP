import { createCustomerController } from '../../src/modules/customers/customers.controller';
import * as customersService from '../../src/modules/customers/customers.service';

jest.mock('../../src/modules/customers/customers.service');

describe('createCustomerController Cashier opening balance & advance', () => {
  afterEach(() => {
    jest.clearAllMocks();
  });

  it('preserves opening_balance and opening_advance for CASHIER while forcing credit_limit to 0', async () => {
    const addCustomerMock = customersService.addCustomer as jest.Mock;
    addCustomerMock.mockResolvedValue({ id: 'cust-1', name: 'Bilal Traders', customer_type: 'CREDIT' });

    const req: any = {
      user: { id: 'cashier-1', roleName: 'CASHIER' },
      body: {
        name: 'Bilal Traders',
        city: 'Lahore',
        customer_type: 'CREDIT',
        credit_limit: 50000,
        opening_balance: 12000,
        opening_advance: 0,
      },
    };
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const res: any = { status };
    const next = jest.fn();

    await createCustomerController(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(addCustomerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Bilal Traders',
        city: 'Lahore',
        customer_type: 'CREDIT',
        credit_limit: 0,
        opening_balance: 12000,
        opening_advance: 0,
      }),
      'cashier-1'
    );
    expect(status).toHaveBeenCalledWith(201);
  });

  it('preserves opening_advance when set by CASHIER', async () => {
    const addCustomerMock = customersService.addCustomer as jest.Mock;
    addCustomerMock.mockResolvedValue({ id: 'cust-2', name: 'Usman Ent', customer_type: 'CREDIT' });

    const req: any = {
      user: { id: 'cashier-1', roleName: 'CASHIER' },
      body: {
        name: 'Usman Ent',
        city: 'Multan',
        customer_type: 'CREDIT',
        opening_balance: 0,
        opening_advance: 8500,
      },
    };
    const json = jest.fn();
    const status = jest.fn(() => ({ json }));
    const res: any = { status };
    const next = jest.fn();

    await createCustomerController(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(addCustomerMock).toHaveBeenCalledWith(
      expect.objectContaining({
        customer_type: 'CREDIT',
        opening_balance: 0,
        opening_advance: 8500,
      }),
      'cashier-1'
    );
    expect(status).toHaveBeenCalledWith(201);
  });
});
