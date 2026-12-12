export interface Customer {
  id: string;
  code: string;
  name: string;
  customer_type?: 'CASH' | 'CREDIT' | string;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  region: string | null;
  credit_limit: number;
  opening_balance: number;
  outstanding?: number;
  outstanding_balance: number;
  advance?: number;
  advance_credit?: number;
  net_balance?: number;
  total_billed?: number;
  total_returned?: number;
  total_paid?: number;
  net_lifetime_volume_kg?: number;
  is_active: boolean;
  notes: string | null;
  ledger_note?: string | null;
  ledgerNote?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateCustomerData {
  name: string;
  customer_type?: 'CASH' | 'CREDIT' | string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  region?: 'Sindh' | 'Punjab' | 'KPK' | 'Balochistan' | 'Other';
  credit_limit?: number;
  opening_balance?: number;
  opening_advance?: number;
  notes?: string;
  ledger_note?: string | null;
  ledgerNote?: string | null;
}

export type UpdateCustomerData = Partial<Omit<CreateCustomerData, 'opening_advance'>> & {
  is_active?: boolean;
};

export interface CustomerFilters {
  page?: number;
  limit?: number;
  search?: string;
  city?: string;
  region?: string;
  customer_type?: string;
  is_active?: boolean;
}
