import { render, screen, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { SupplierPickerModal } from '../../src/components/Modals/SupplierPickerModal';
import type { Supplier } from '../../src/types/supplier.types';

const mockSuppliers: Supplier[] = [
  {
    id: 'sup-1',
    code: 'SUP-0001',
    name: 'Al-Rehman Polymers',
    phone: '03001112223',
    email: null,
    address: null,
    city: 'Lahore',
    region: null,
    payment_terms: 0,
    opening_payable: 0,
    outstanding_payable: 75000,
    is_active: true,
    notes: null,
    created_at: '',
    updated_at: '',
  },
  {
    id: 'sup-2',
    code: 'SUP-0002',
    name: 'Karachi Petrochem',
    phone: '03219998877',
    email: null,
    address: null,
    city: 'Karachi',
    region: null,
    payment_terms: 0,
    opening_payable: 0,
    outstanding_payable: 120000,
    is_active: true,
    notes: null,
    created_at: '',
    updated_at: '',
  },
];

describe('SupplierPickerModal', () => {
  it('filters suppliers by name or city and selects highlighted supplier on Enter', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <SupplierPickerModal
        isOpen={true}
        onClose={onClose}
        suppliers={mockSuppliers}
        selectedSupplierId=""
        onSelect={onSelect}
      />
    );

    const searchInput = screen.getByPlaceholderText(/Search supplier by name/i);
    fireEvent.change(searchInput, { target: { value: 'Karachi' } });

    expect(screen.queryByText('Al-Rehman Polymers')).not.toBeInTheDocument();
    expect(screen.getByText('Karachi Petrochem')).toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: 'Enter' });

    expect(onSelect).toHaveBeenCalledWith(mockSuppliers[1]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes on Escape without selecting', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();

    render(
      <SupplierPickerModal
        isOpen={true}
        onClose={onClose}
        suppliers={mockSuppliers}
        selectedSupplierId=""
        onSelect={onSelect}
      />
    );

    const searchInput = screen.getByPlaceholderText(/Search supplier by name/i);
    fireEvent.keyDown(searchInput, { key: 'Escape' });

    expect(onSelect).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
