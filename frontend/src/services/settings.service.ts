import api from './api';
import { offlineMasterCache } from './offline-master-cache.service';

export interface AdditionalChargesSettings {
  slip_charges: number;
}

export interface CashierFeatureAccess {
  customer_access: boolean;
  party_access: boolean;
}

export const settingsService = {
  async getCashierFeatureAccess(): Promise<CashierFeatureAccess> {
    const res = await api.get('/settings/feature-access');
    return res.data.data;
  },

  async updateCashierFeatureAccess(payload: Partial<CashierFeatureAccess>): Promise<CashierFeatureAccess> {
    const res = await api.put('/settings/feature-access', payload);
    return res.data.data;
  },

  async getAdditionalCharges(): Promise<AdditionalChargesSettings> {
    try {
      return await offlineMasterCache.fetchWithCache('settings:additional-charges', async () => {
        const res = await api.get('/settings/additional-charges');
        return res.data.data;
      });
    } catch {
      return { slip_charges: 2 };
    }
  },

  async updateAdditionalCharges(payload: Partial<AdditionalChargesSettings>): Promise<AdditionalChargesSettings> {
    const res = await api.put('/settings/additional-charges', payload);
    return res.data.data;
  },
};

