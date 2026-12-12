import * as paymentsRepo from './payments.repository';
import { CreatePaymentInput, UpdatePaymentInput } from './payments.schemas';
import { NotFoundError } from '../../shared/errors';

export async function createPayment(input: CreatePaymentInput, userId?: string) {
  const paymentNumber = await paymentsRepo.generateNextPaymentNumber();
  const paymentId = await paymentsRepo.createPayment(input, paymentNumber, userId);
  return { id: paymentId, payment_number: paymentNumber };
}

export async function getPayments(query?: { search?: string; customer_id?: string; invoice_id?: string }) {
  return await paymentsRepo.findAllPayments(query);
}

export async function getPaymentById(paymentId: string) {
  const payment = await paymentsRepo.findPaymentById(paymentId);
  if (!payment) throw new NotFoundError('Customer payment');
  return payment;
}

export async function updatePayment(paymentId: string, input: UpdatePaymentInput, userId?: string) {
  return await paymentsRepo.updatePayment(paymentId, input, userId);
}

export async function deletePayment(paymentId: string) {
  return await paymentsRepo.deletePayment(paymentId);
}

export async function clearCheque(paymentId: string) {
  return await paymentsRepo.clearCheque(paymentId);
}

export async function createRefund(data: { customer_id: string; amount: number; source: string; notes?: string; linked_invoice_id?: string | null }, userId?: string) {
  return await paymentsRepo.createRefund(data, userId);
}
