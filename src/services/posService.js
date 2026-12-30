import { supabase } from '../lib/supabaseClient';

async function unwrap(request) {
  const { data, error } = await request;
  if (error) throw error;
  return Array.isArray(data) ? data[0] : data;
}

export const savePosOrder = input => unwrap(supabase.rpc('pos_save_order', {
  p_order_type: input.orderType,
  p_table_id: input.tableId || null,
  p_order_id: input.orderId || null,
  p_customer_name: input.customerName || '',
  p_items: input.items,
}));

export const finalizePosOrder = input => unwrap(supabase.rpc(
  input.payments.some(payment => payment.method === 'pix') ? 'pos_finalize_order_with_manual_pix' : 'pos_finalize_order',
  {
    p_order_id: input.orderId,
    p_cash_register_id: input.cashRegisterId,
    p_payments: input.payments,
  },
));

export const paySelectedOrderItems = input => unwrap(supabase.rpc('pos_pay_selected_order_items_mixed', {
  p_order_id: input.orderId,
  p_cash_register_id: input.cashRegisterId,
  p_item_allocations: input.items,
  p_payments: input.payments,
}));

export const openPosCashRegister = openingAmount => unwrap(supabase.rpc('pos_open_cash_register', {
  p_opening_amount: Number(openingAmount || 0),
}));

export const closePosCashRegister = (registerId, closingBreakdown, justification = '') => unwrap(supabase.rpc('close_cash_register_blind', {
  p_cash_register_id: registerId,
  p_counted_breakdown: Object.fromEntries(Object.entries(closingBreakdown).map(([method, amount]) => [method, Number(amount || 0)])),
  p_justification: justification,
}));

export const createPosPix = input => unwrap(supabase.functions.invoke('create-pos-pix', {
  body: { order_id: input.orderId, cash_register_id: input.cashRegisterId },
}));
