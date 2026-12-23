import { create } from 'zustand';
import { supabase } from '../lib/supabaseClient';

export const useDeliveryStore = create((set, get) => ({ orders: [], dispatches: [], completedDispatches: [], couriers: [], selectedOrderIds: [], statusFilter: 'all', loading: false, error: '', live: false, setError: error => set({ error }),
  setSelected: id => set(state => ({ selectedOrderIds: state.selectedOrderIds.includes(id) ? state.selectedOrderIds.filter(value => value !== id) : [...state.selectedOrderIds, id] })),
  clearSelected: () => set({ selectedOrderIds: [] }), setStatusFilter: statusFilter => set({ statusFilter }),
  load: async restaurantId => {
    if (!supabase || !restaurantId) return;
    set({ loading: true, error: '' });
    const [orders, dispatches, couriers] = await Promise.all([
      supabase.from('orders').select('id,order_number,customer_name,customer_phone,delivery_address,delivery_fee,total,subtotal,payment_method,payment_state,notes,status,created_at,order_type,table_id,order_items(id,name,quantity,fraction_label,status,notes,ready_at)').eq('restaurant_id', restaurantId).is('table_id', null).in('order_type', ['delivery','balcao']).order('created_at'),
      supabase.from('delivery_dispatches').select('*,couriers(id,name,phone,payment_model,daily_rate,status),orders(id,order_number,customer_name,customer_phone,delivery_address,total,subtotal,delivery_fee,payment_method,payment_state,status,created_at)').eq('restaurant_id', restaurantId).order('dispatched_at'),
      supabase.from('couriers').select('*').eq('restaurant_id', restaurantId).eq('is_active', true).order('name'),
    ]);
    const failure = orders.error || dispatches.error || couriers.error;
    if (failure) { set({ loading: false, error: failure.message }); return; }
    const orderRows = orders.data || [];
    const itemRows = orderRows.flatMap(order => (order.order_items || []).map(item => ({ ...item, order_id: order.id })));
    const grouped = new Map();
    (itemRows || []).forEach(item => grouped.set(item.order_id, [...(grouped.get(item.order_id)||[]), item]));
    const allDispatches = dispatches.data || [];
    const activeDispatches = allDispatches.filter(item => !item.delivered_at);
    const completedDispatches = allDispatches.filter(item => item.delivered_at);
    const dispatchedOrderIds = new Set(allDispatches.map(item => item.order_id));
    const dispatchOrders = orderRows.map(order => {
      if (order.status === 'cancelado' || dispatchedOrderIds.has(order.id)) return null;
      const digitalOrder = order.order_type === 'balcao' && Boolean(order.customer_name?.trim() && order.customer_phone?.trim());
      if (order.order_type !== 'delivery' && !digitalOrder) return null;
      const statuses = grouped.get(order.id) || [];
      if (!statuses.length) return null;
      const dispatchReady = statuses.some(item => item.status === 'pronto' || item.status === 'entregue') && statuses.every(item => ['pronto','entregue','cancelado'].includes(item.status));
      const status = dispatchReady ? 'pronto' : statuses.some(item => item.status === 'em_preparo') ? 'em_preparo' : 'pendente';
      const readyTimes = statuses.filter(item => ['pronto','entregue'].includes(item.status) && item.ready_at).map(item => new Date(item.ready_at).getTime()).filter(Number.isFinite);
      return { ...order, status, dispatch_ready: dispatchReady, dispatch_ready_at: readyTimes.length ? new Date(Math.max(...readyTimes)).toISOString() : order.created_at, digital_order: digitalOrder };
    }).filter(Boolean);
    const readyOrderIds = new Set(dispatchOrders.filter(order => order.dispatch_ready).map(order => order.id));
    set(state => ({ orders: dispatchOrders, dispatches: activeDispatches, completedDispatches, couriers: couriers.data || [], selectedOrderIds: state.selectedOrderIds.filter(id => readyOrderIds.has(id)), loading: false }));
  },
  subscribe: restaurantId => {
    if (!supabase || !restaurantId) return () => {};
    const reload = () => get().load(restaurantId);
    const channel = supabase.channel(`delivery-${restaurantId}`).on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter: `restaurant_id=eq.${restaurantId}` }, reload).on('postgres_changes', { event: '*', schema: 'public', table: 'order_items' }, reload).on('postgres_changes', { event: '*', schema: 'public', table: 'delivery_dispatches', filter: `restaurant_id=eq.${restaurantId}` }, reload).on('postgres_changes', { event: '*', schema: 'public', table: 'couriers', filter: `restaurant_id=eq.${restaurantId}` }, reload).subscribe(state => set({ live: state === 'SUBSCRIBED' }));
    return () => { supabase.removeChannel(channel); set({ live: false }); };
  },
  dispatch: async ({ restaurantId, courierId, orderIds, cashRegisterId, collectionMethods = {} }) => {
    const courier = get().couriers.find(item => item.id === courierId);
    if (!courier || !orderIds?.length) throw new Error('Selecione um entregador e ao menos um pedido.');
    const rows = orderIds.map(id => {
      const order = get().orders.find(item => item.id === id);
      if (!order) throw new Error('Um pedido selecionado nao esta mais pronto. Atualize a fila.');
      if (!order.dispatch_ready) throw new Error('So e possivel despachar pedidos liberados pelo KDS.');
      const rawMethod = String(collectionMethods[id] || order.payment_method || 'dinheiro').toLowerCase();
      const method = ({ cash: 'dinheiro', credit_card: 'credito', debit_card: 'debito' })[rawMethod] || rawMethod;
      const isPaid = order.payment_state === 'pago';
      const isCash = method === 'dinheiro';
      const paidMethod = ({ cash: 'dinheiro', credit_card: 'credito', debit_card: 'debito' })[String(order.payment_method || '').toLowerCase()] || order.payment_method || 'pago_online';
      return { restaurant_id: restaurantId, order_id: id, courier_id: courierId, cash_register_id: cashRegisterId || null, delivery_fee_charged: Number(order.delivery_fee || 0), courier_commission: courier.payment_model === 'fixed_daily' ? 0 : Number(courier.delivery_rate || 0), payment_collection_type: isPaid ? 'pago_online' : isCash ? 'cobrar_dinheiro' : 'cobrar_maquininha', collection_method: isPaid ? paidMethod : method, amount_to_collect: isPaid ? 0 : Number(order.total || 0), change_for: 0 };
    });
    const { error } = await supabase.from('delivery_dispatches').insert(rows);
    if (error) throw error;
    const { error: courierError } = await supabase.from('couriers').update({ status: 'em_rota' }).eq('id', courierId);
    get().clearSelected();
    await get().load(restaurantId);
    if (courierError) throw courierError;
  },
}));
