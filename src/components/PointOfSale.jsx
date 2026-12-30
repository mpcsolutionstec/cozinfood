import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Barcode, Banknote, Check, ChefHat, CircleDollarSign, Clock3, CreditCard, Keyboard, ListChecks, Maximize2, Minimize2, Plus, QrCode, Search, ShoppingCart, Trash2, Truck, Utensils, Wallet, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import { useAuth } from './AuthGate';
import { useTableStatus } from '../hooks/useTableStatus';
import { supabase } from '../lib/supabaseClient';
import { closePosCashRegister, createPosPix, finalizePosOrder, openPosCashRegister, paySelectedOrderItems, savePosOrder } from '../services/posService';
import { usePosStore } from '../stores/usePosStore';
import QuantityControl from './QuantityControl';

const money = value => Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const deliveryAddressText = value => typeof value === 'string' ? value : [value?.street, value?.number, value?.complement, value?.neighborhood, value?.city, value?.state, value?.zip_code].filter(Boolean).join(', ');
const paymentOptions = [
  { key: 'cash', log: 'dinheiro', label: 'Dinheiro', icon: Banknote },
  { key: 'pix', log: 'pix', label: 'Pix', icon: QrCode },
  { key: 'credit_card', log: 'credito', label: 'Crédito', icon: CreditCard },
  { key: 'debit_card', log: 'debito', label: 'Débito', icon: CreditCard },
];
const itemStatus = { pendente: 'Na fila', em_preparo: 'Em preparo', pronto: 'Pronto', entregue: 'Entregue', cancelado: 'Cancelado' };
const publicImage = product => {
  if (product?.image_url?.trim()) return product.image_url.trim();
  return product?.image_path && supabase ? supabase.storage.from('product-images').getPublicUrl(product.image_path).data.publicUrl : '';
};

export default function PointOfSale({ fullscreen = false, onToggleFullscreen = () => {} }) {
  const { profile } = useAuth();
  const { tables, loading: tablesLoading, refresh: refreshTables } = useTableStatus();
  const mode = usePosStore(state => state.mode);
  const cart = usePosStore(state => state.cart);
  const selectedTable = usePosStore(state => state.selectedTable);
  const activeOrder = usePosStore(state => state.activeOrder);
  const setMode = usePosStore(state => state.setMode);
  const setSelectedTable = usePosStore(state => state.setSelectedTable);
  const setActiveOrder = usePosStore(state => state.setActiveOrder);
  const addItem = usePosStore(state => state.addItem);
  const setProductQuantity = usePosStore(state => state.setProductQuantity);
  const setQuantity = usePosStore(state => state.setQuantity);
  const setNote = usePosStore(state => state.setNote);
  const removeItem = usePosStore(state => state.removeItem);
  const clearCart = usePosStore(state => state.clearCart);
  const clearSession = usePosStore(state => state.clearSession);
  const [categories, setCategories] = useState([]);
  const [products, setProducts] = useState([]);
  const [availableAdditions, setAvailableAdditions] = useState([]);
  const [fractionPricing, setFractionPricing] = useState('maior_valor');
  const [orderItems, setOrderItems] = useState([]);
  const [deliveryOrders, setDeliveryOrders] = useState([]);
  const [deliveryOrdersLoading, setDeliveryOrdersLoading] = useState(false);
  const [register, setRegister] = useState(null);
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('all');
  const [dialog, setDialog] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [openingAmount, setOpeningAmount] = useState('0');
  const [closingBreakdown, setClosingBreakdown] = useState({ dinheiro: '', pix: '', credito: '', debito: '', voucher: '' });
  const [closingJustification, setClosingJustification] = useState('');
  const countedTotal = Object.values(closingBreakdown).reduce((total, amount) => total + Number(amount || 0), 0);
  const [paymentRows, setPaymentRows] = useState([]);
  const [selectedPaymentItems, setSelectedPaymentItems] = useState({});
  const [partialCheckout, setPartialCheckout] = useState(null);
  const cashChange = paymentRows.reduce((sum, row) => row.method === 'cash'
    ? sum + Math.max(0, Number(row.cash_received || 0) - Number(row.amount || 0))
    : sum, 0);
  const [pix, setPix] = useState(null);
  const [pixStatus, setPixStatus] = useState('');
  const [copyDone, setCopyDone] = useState(false);
  const [noticeItemId, setNoticeItemId] = useState('');
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const [customProduct, setCustomProduct] = useState(null);
  const [customFraction, setCustomFraction] = useState(null);
  const [customSizeName, setCustomSizeName] = useState('');
  const [customFlavorCount, setCustomFlavorCount] = useState(1);
  const [customFlavorIds, setCustomFlavorIds] = useState([]);
  const [customAdditions, setCustomAdditions] = useState([]);
  const searchRef = useRef(null);
  const can = permission => profile?.role === 'admin' || (profile?.permissions || []).includes(permission);
  const isCashier = profile?.role === 'admin' || can('pdv.access') || can('finance.cash.access');
  const canSell = can('pdv.sell');
  const canOpenRegister = can('finance.cash.open');
  const canCloseRegister = can('finance.cash.close');

  const loadRegister = useCallback(async () => {
    if (!supabase || !profile?.restaurant_id || !isCashier) return;
    const { data, error: queryError } = await supabase.rpc('get_open_cash_register');
    if (!queryError) setRegister(data || null);
    else setError(`Falha ao consultar o caixa: ${queryError.message}`);
  }, [profile?.restaurant_id, isCashier]);

  const loadCatalog = useCallback(async () => {
    if (!supabase || !profile?.restaurant_id) return;
    const [categoryResult, productResult, additionResult, restaurantResult] = await Promise.all([
      supabase.from('categories').select('id,name,sort_order').eq('restaurant_id', profile.restaurant_id).eq('active', true).order('sort_order'),
      supabase.from('products').select('id,name,description,base_price,prep_minutes,destination_sector,image_url,image_path,barcode,category_id,categories(name,slug),product_fractions(id,name,price,serves,active)')
        .eq('restaurant_id', profile.restaurant_id).eq('active', true).order('name'),
      supabase.from('product_additions').select('id,name,price').eq('restaurant_id', profile.restaurant_id).eq('active', true).order('name'),
      supabase.from('restaurants').select('fraction_pricing').eq('id', profile.restaurant_id).single(),
    ]);
    if (categoryResult.error || productResult.error || additionResult.error || restaurantResult.error) {
      setError(`Falha ao carregar o cardapio: ${(categoryResult.error || productResult.error || additionResult.error || restaurantResult.error).message}`);
      return;
    }
    setCategories(categoryResult.data || []);
    setProducts((productResult.data || []).map(product => ({ ...product, product_fractions: (product.product_fractions || []).filter(fraction => fraction.active) })));
    setAvailableAdditions(additionResult.data || []);
    setFractionPricing(restaurantResult.data?.fraction_pricing || 'maior_valor');
    usePosStore.getState().hydrateCatalog(
      (productResult.data || []).map(product => ({ ...product, product_fractions: (product.product_fractions || []).filter(fraction => fraction.active) })),
      additionResult.data || [],
    );
  }, [profile?.restaurant_id]);

  const loadActiveOrder = useCallback(async table => {
    if (!table || !supabase) return null;
    const { data, error: orderError } = await supabase.from('orders')
      .select('id,order_number,status,total,payment_state,created_at')
      .eq('table_id', table.id).not('status', 'in', '(entregue,cancelado)')
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (orderError) throw orderError;
    if (!data) {
      setActiveOrder(null);
      setOrderItems([]);
      return null;
    }
    const [{ data: itemData, error: itemError }, { data: paymentsData, error: paymentsError }, { data: splitsData, error: splitsError }] = await Promise.all([
      supabase.from('order_items').select('id,name,quantity,unit_price,line_total,fraction_label,status,notes,created_at')
        .eq('order_id', data.id).order('created_at'),
      supabase.from('payments').select('amount').eq('order_id', data.id).eq('status', 'pago'),
      supabase.from('order_splits').select('status,order_split_items(order_item_id,quantity)').eq('order_id', data.id),
    ]);
    if (itemError || paymentsError || splitsError) throw itemError || paymentsError || splitsError;
    const paidAmount = (paymentsData || []).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
    const allocatedQuantities = {};
    (splitsData || []).filter(split => !['falhou','cancelado','estornado'].includes(split.status)).forEach(split => {
      (split.order_split_items || []).forEach(allocation => {
        allocatedQuantities[allocation.order_item_id] = (allocatedQuantities[allocation.order_item_id] || 0) + Number(allocation.quantity || 0);
      });
    });
    const order = { ...data, paid_amount: paidAmount };
    setActiveOrder(order);
    setOrderItems((itemData || []).map(item => ({ ...item, allocated_quantity: allocatedQuantities[item.id] || 0 })));
    return order;
  }, [setActiveOrder]);

  const loadDeliveryOrders = useCallback(async () => {
    if (!supabase || !profile?.restaurant_id) return;
    setDeliveryOrdersLoading(true);
    const { data, error: queryError } = await supabase.from('orders')
      .select('id,order_number,order_type,customer_name,customer_phone,delivery_address,delivery_fee,total,payment_method,payment_state,status,notes,created_at,order_items(id,name,quantity,line_total,status,notes)')
      .eq('restaurant_id', profile.restaurant_id).is('table_id', null).in('order_type', ['delivery','balcao'])
      .order('created_at', { ascending: false });
    if (queryError) setError(`Falha ao carregar pedidos de delivery: ${queryError.message}`);
    else setDeliveryOrders((data || []).filter(order => {
      const isDigitalMenuOrder = order.order_type === 'balcao' && Boolean(order.customer_name?.trim() && order.customer_phone?.trim());
      const isDeliveryOrder = order.order_type === 'delivery' || isDigitalMenuOrder;
      return isDeliveryOrder && order.status !== 'cancelado' && (order.payment_state !== 'pago' || order.status !== 'entregue');
    }));
    setDeliveryOrdersLoading(false);
  }, [profile?.restaurant_id]);

  useEffect(() => { loadCatalog(); loadRegister(); }, [loadCatalog, loadRegister]);
  useEffect(() => { if (mode === 'delivery') loadDeliveryOrders(); }, [mode, loadDeliveryOrders]);
  useEffect(() => {
    if (!supabase || !profile?.restaurant_id) return undefined;
    const refreshOrders = () => {
      if (selectedTable) loadActiveOrder(selectedTable).catch(() => {});
      if (mode === 'delivery') loadDeliveryOrders();
    };
    const channel = supabase.channel(`pos-${profile.restaurant_id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tables', filter: `restaurant_id=eq.${profile.restaurant_id}` }, refreshTables)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'orders', filter: `restaurant_id=eq.${profile.restaurant_id}` }, refreshOrders)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'order_items' }, refreshOrders)
      .subscribe(status => setRealtimeConnected(status === 'SUBSCRIBED'));
    return () => { setRealtimeConnected(false); supabase.removeChannel(channel); };
  }, [profile?.restaurant_id, selectedTable, mode, refreshTables, loadActiveOrder, loadDeliveryOrders]);

  useEffect(() => {
    if (!isCashier) return undefined;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') loadRegister();
    }, 15000);
    const onFocus = () => loadRegister();
    window.addEventListener('focus', onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', onFocus); };
  }, [isCashier, loadRegister]);

  useEffect(() => {
    if (!pix?.payment_id || !supabase) return undefined;
    let active = true;
    const checkPayment = async () => {
      const { data } = await supabase.from('payments').select('status').eq('id', pix.payment_id).maybeSingle();
      if (active && data?.status === 'pago') {
        setPixStatus('Pix confirmado. Pagamento registrado no caixa.');
        if (selectedTable) await loadActiveOrder(selectedTable).catch(() => {});
        setTimeout(() => { if (active) { setDialog(''); setPix(null); setPixStatus(''); } }, 1800);
      }
    };
    checkPayment();
    const timer = window.setInterval(checkPayment, 5000);
    return () => { active = false; window.clearInterval(timer); };
  }, [pix?.payment_id, selectedTable, loadActiveOrder]);

  const filteredProducts = useMemo(() => products.filter(product => {
    const matchesCategory = categoryId === 'all' || product.category_id === categoryId;
    const needle = search.trim().toLocaleLowerCase('pt-BR');
    const matchesSearch = !needle || [product.name, product.description, product.barcode, product.categories?.name]
      .some(value => String(value || '').toLocaleLowerCase('pt-BR').includes(needle));
    return matchesCategory && matchesSearch;
  }), [products, categoryId, search]);
  const cartTotal = useMemo(() => cart.reduce((sum, item) => sum + (Number(item.unitPrice ?? item.fraction?.price ?? item.product.base_price) + (item.additions || []).reduce((total, addition) => total + Number(addition.price || 0) * Number(addition.quantity || 1), 0)) * item.quantity, 0), [cart]);
  const activeOrderTotal = Number(activeOrder?.total || 0);
  const totalDue = Math.max(0, activeOrderTotal + cartTotal - Number(activeOrder?.paid_amount || 0));
  const itemCount = cart.reduce((sum, item) => sum + item.quantity, 0);
  const tableOrdersTotal = orderItems.filter(item => item.status !== 'cancelado').reduce((sum, item) => sum + Number(item.line_total || 0), 0);
  const selectableOrderItems = orderItems.filter(item => item.status !== 'cancelado' && Number(item.quantity || 0) - Number(item.allocated_quantity || 0) > 0.001);
  const selectedOrderAllocations = selectableOrderItems.filter(item => Number(selectedPaymentItems[item.id] || 0) > 0).map(item => ({
    item_id: item.id,
    quantity: Math.min(Number(selectedPaymentItems[item.id]), Number(item.quantity) - Number(item.allocated_quantity || 0)),
  }));
  const selectedOrderItemsTotal = selectedOrderAllocations.reduce((sum, allocation) => {
    const item = orderItems.find(row => row.id === allocation.item_id);
    return sum + Math.round(Number(item?.line_total || 0) * allocation.quantity / Number(item?.quantity || 1) * 100) / 100;
  }, 0);
  const selectedItemsRemainder = Math.max(0, totalDue - selectedOrderItemsTotal);

  const selectMode = nextMode => {
    if (nextMode === mode) return;
    if (cart.length) { setError('Envie ou remova os itens do carrinho antes de trocar o modo.'); return; }
    setError(''); setMessage(''); setMode(nextMode);
    setSelectedTable(null); setActiveOrder(null); setOrderItems([]);
  };

  const selectTable = async table => {
    if (cart.length && selectedTable?.id !== table.id) { setError('Envie os itens atuais antes de mudar de mesa.'); return; }
    setError(''); setMessage(''); setSelectedTable(table);
    try { await loadActiveOrder(table); }
    catch (loadError) { setError(`Não foi possível abrir a comanda: ${loadError.message}`); }
  };

  const saveCart = async () => {
    if (!cart.length) return activeOrder;
    if (mode === 'salao' && !selectedTable) throw new Error('Selecione uma mesa antes de enviar o pedido.');
    const saved = await savePosOrder({
      orderType: mode === 'salao' ? 'salao' : 'balcao',
      tableId: mode === 'salao' ? selectedTable.id : null,
      orderId: activeOrder?.id,
      customerName: '',
      items: cart.map(item => ({ product_id: item.product.id, fraction_id: item.fraction?.id || null, quantity: item.quantity, notes: item.notes, additions: (item.additions || []).map(addition => ({ id: addition.id, quantity: addition.quantity || 1 })), flavors: (item.flavors || []).map(flavor => ({ product_id: flavor.product.id, product_fraction_id: flavor.fraction?.id || null, fraction: flavor.share })) })),
    });
    setActiveOrder({ ...saved, paid_amount: activeOrder?.paid_amount || 0 });
    clearCart();
    if (mode === 'salao') await loadActiveOrder(selectedTable);
    return saved;
  };

  const sendToKitchen = async () => {
    if (!cart.length) { setError('Adicione ao menos um item antes de enviar.'); return; }
    setBusy(true); setError(''); setMessage('');
    try {
      const saved = await saveCart();
      setMessage(mode === 'salao' ? `Itens enviados para a cozinha · Comanda #${saved.order_number}.` : `Venda #${saved.order_number} enviada para a produção.`);
      if (mode === 'balcao') { setActiveOrder(null); }
    } catch (saveError) { setError(`Não foi possível enviar o pedido: ${saveError.message}`); }
    finally { setBusy(false); }
  };

  const openPayment = () => {
    if (!isCashier) { setError('O recebimento no PDV é liberado para os perfis administrador e caixa.'); return; }
    if (!register) { setError('Abra o caixa antes de finalizar o pagamento.'); if (canOpenRegister) setDialog('register-open'); return; }
    if (!cart.length && !activeOrder) { setError('Adicione itens ou abra uma comanda antes de finalizar.'); return; }
    setError(''); setPartialCheckout(null); setPaymentRows([{ method: 'cash', amount: totalDue.toFixed(2), cash_received: totalDue.toFixed(2) }]);
    setPix(null); setPixStatus(''); setDialog('payment');
  };

  const openSelectedItemPayment = () => {
    if (!isCashier || !canSell) { setError('Seu usuario nao tem permissao para receber pagamentos no PDV.'); return; }
    if (!register) { setError('Abra o caixa antes de receber os itens.'); if (canOpenRegister) setDialog('register-open'); return; }
    if (!activeOrder?.id) { setError('Envie os itens para a comanda antes de receber uma parte da conta.'); return; }
    if (cart.length) { setError('Envie os novos itens para a cozinha antes de dividir o pagamento da comanda.'); return; }
    if (!selectableOrderItems.length) { setError('Nao ha itens disponiveis para um novo pagamento parcial.'); return; }
    setError(''); setSelectedPaymentItems({}); setPartialCheckout(null); setDialog('item-payment');
  };

  const continueSelectedItemPayment = () => {
    if (!selectedOrderAllocations.length || selectedOrderItemsTotal <= 0) {
      setError('Selecione os itens que este cliente vai pagar.');
      return;
    }
    if (selectedOrderItemsTotal > totalDue + 0.01) {
      setError('O valor dos itens selecionados ultrapassa o saldo em aberto da comanda.');
      return;
    }
    const checkout = { orderId: activeOrder.id, items: selectedOrderAllocations, amount: Number(selectedOrderItemsTotal.toFixed(2)) };
    setPartialCheckout(checkout);
    setPaymentRows([{ method: 'cash', amount: checkout.amount.toFixed(2), cash_received: checkout.amount.toFixed(2) }]);
    setPix(null); setPixStatus(''); setError(''); setDialog('payment');
  };

  const openDeliveryPayment = async order => {
    if (!isCashier || !canSell) { setError('Seu usuario nao tem permissao para receber este pedido no PDV.'); return; }
    if (!register) { setError('Abra o caixa antes de receber o pedido.'); if (canOpenRegister) setDialog('register-open'); return; }
    setBusy(true); setError('');
    try {
      const { data, error: paymentError } = await supabase.from('payments').select('amount').eq('order_id', order.id).eq('status', 'pago');
      if (paymentError) throw paymentError;
      const paidAmount = (data || []).reduce((sum, payment) => sum + Number(payment.amount || 0), 0);
      const due = Math.max(0, Number(order.total || 0) - paidAmount);
      if (due <= 0) { setMessage(`Pedido #${order.order_number} ja esta pago.`); await loadDeliveryOrders(); return; }
      setActiveOrder({ ...order, paid_amount: paidAmount });
      setPaymentRows([{ method: 'cash', amount: due.toFixed(2), cash_received: due.toFixed(2) }]);
      setPix(null); setPixStatus(''); setDialog('payment');
    } catch (paymentError) { setError(`Nao foi possivel abrir o recebimento: ${paymentError.message}`); }
    finally { setBusy(false); }
  };

  useEffect(() => {
    const onKeyDown = event => {
      const key = String(event.key || '').toLowerCase();
      const code = String(event.code || '');
      const isF2 = key === 'f2' || code === 'F2';
      const isF3 = key === 'f3' || code === 'F3';
      const isF4 = key === 'f4' || code === 'F4';
      const isEscape = key === 'escape' || code === 'Escape';
      const isDelete = key === 'delete' || code === 'Delete';
      if (dialog) {
        if (isEscape) { event.preventDefault(); event.stopPropagation(); setDialog(''); setPix(null); if (mode === 'delivery') setActiveOrder(null); }
        return;
      }
      if (isF2) { event.preventDefault(); event.stopPropagation(); searchRef.current?.focus(); }
      if (isF3) { event.preventDefault(); event.stopPropagation(); selectMode(mode === 'salao' ? 'balcao' : 'salao'); }
      if (isF4) { event.preventDefault(); event.stopPropagation(); openPayment(); }
      if (isDelete && cart.length) {
        const target = event.target;
        if (target instanceof HTMLElement && ['INPUT','TEXTAREA','SELECT'].includes(target.tagName)) return;
        event.preventDefault(); event.stopPropagation(); removeItem(cart[cart.length - 1].key);
        setMessage('Último item removido do carrinho.');
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [mode, cart, dialog, selectMode, openPayment, removeItem, setDialog, setPix, setActiveOrder, setMessage]);

  const openCashClose = async () => {
    if (!canCloseRegister || !register) return;
    setClosingBreakdown({ dinheiro: '', pix: '', credito: '', debito: '', voucher: '' });
    setClosingJustification(''); setDialog('register-close'); setError('');
  };

  const submitOpenRegister = async event => {
    event.preventDefault();
    if (!canOpenRegister) { setError('Seu usuario nao tem permissao para abrir o caixa.'); return; } setBusy(true); setError('');
    try { setRegister(await openPosCashRegister(openingAmount)); setDialog(''); setMessage('Caixa aberto para este turno.'); }
    catch (openError) { setError(openError.message); }
    setBusy(false);
  };

  const submitCloseRegister = async event => {
    event.preventDefault();
    if (!canCloseRegister) { setError('Seu usuario nao tem permissao para fechar o caixa.'); return; } setBusy(true); setError('');
    try {
      const audit = await closePosCashRegister(register.id, closingBreakdown, closingJustification);
      setRegister(null); setDialog(''); setMessage(`Caixa fechado. Diferen?a apurada: ${money(audit.difference)}.`);
    } catch (closeError) { setError(closeError.message); }
    setBusy(false);
  };

  const updatePaymentRow = (index, field, value) => setPaymentRows(rows => rows.map((row, rowIndex) => rowIndex === index ? { ...row, [field]: value } : row));
  const addPaymentRow = () => setPaymentRows(rows => [...rows, { method: 'credit_card', amount: '', cash_received: '' }]);
  const removePaymentRow = index => setPaymentRows(rows => rows.filter((_, rowIndex) => rowIndex !== index));

  const ensureOrderForCheckout = async () => {
    const saved = await saveCart();
    if (!saved?.id) throw new Error('Não foi possível abrir a venda para pagamento.');
    const { data: paidRows } = await supabase.from('payments').select('amount').eq('order_id', saved.id).eq('status', 'pago');
    const paid = (paidRows || []).reduce((sum, row) => sum + Number(row.amount || 0), 0);
    return { ...saved, paid_amount: paid };
  };

  const submitPayment = async event => {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const targetOrder = await ensureOrderForCheckout();
      const payments = paymentRows.map(row => ({ method: row.method, amount: Number(row.amount || 0), cash_received: Number(row.cash_received || row.amount || 0) }));
      const sum = payments.reduce((total, row) => total + row.amount, 0);
      const due = partialCheckout?.orderId === targetOrder.id
        ? Number(partialCheckout.amount || 0)
        : Math.max(0, Number(targetOrder.total || 0) - Number(targetOrder.paid_amount || 0));
      if (Math.abs(sum - due) > 0.01) throw new Error(`Os pagamentos somam ${money(sum)}; o saldo é ${money(due)}.`);
      if (partialCheckout?.orderId === targetOrder.id) {
        const partialResult = await paySelectedOrderItems({
          orderId: targetOrder.id,
          cashRegisterId: register.id,
          items: partialCheckout.items,
          payments,
        });
        setDialog(''); setPaymentRows([]); setPix(null); setPartialCheckout(null); setSelectedPaymentItems({});
        setMessage(`Pagamento dos itens registrado. Saldo restante da mesa: ${money(partialResult?.remaining || 0)}.`);
        if (mode === 'salao' && selectedTable) await loadActiveOrder(selectedTable);
        return;
      }
      const result = await finalizePosOrder({
        orderId: targetOrder.id, cashRegisterId: register.id, payments,
      });
      setDialog(''); setPaymentRows([]); setPix(null); setMessage(`Venda paga. Troco: ${money(result?.change || 0)}.`);
      if (mode === 'salao' && selectedTable) await loadActiveOrder(selectedTable);
      else { clearSession(); if (mode === 'delivery') await loadDeliveryOrders(); }
    } catch (paymentError) { setError(`Não foi possível concluir o pagamento: ${paymentError.message}`); }
    finally { setBusy(false); }
  };

  const createPix = async () => {
    setBusy(true); setError(''); setPixStatus('');
    try {
      const targetOrder = await ensureOrderForCheckout();
      const data = await createPosPix({
        orderId: targetOrder.id, cashRegisterId: register.id,
      });
      if (!data?.qr_code) throw new Error(data?.error || 'A cobrança não retornou um QR Code.');
      setActiveOrder({ ...targetOrder, paid_amount: targetOrder.paid_amount });
      setPix(data); setPixStatus('Aguardando pagamento Pix. Esta tela atualiza quando o banco confirmar.');
      setPaymentRows([]);
    } catch (pixError) { setError(`Não foi possível gerar o Pix: ${pixError.message}`); }
    finally { setBusy(false); }
  };

  const cancelOrderItem = async item => {
    if (Number(item.allocated_quantity || 0) > 0) { setError('Este item ja esta reservado ou pago em uma divisao. Nao e possivel cancela-lo pela comanda.'); return; }
    if (item.status !== 'pendente') { setError('Um item que já entrou em preparo não pode ser cancelado pelo PDV.'); return; }
    if (noticeItemId !== item.id) { setNoticeItemId(item.id); return; }
    setBusy(true); setError('');
    const { error: cancelError } = await supabase.from('order_items').update({ status: 'cancelado' }).eq('id', item.id).eq('order_id', activeOrder.id).eq('status', 'pendente');
    if (cancelError) setError(`Não foi possível cancelar o item: ${cancelError.message}`);
    else { setMessage(`${item.name} cancelado antes do preparo.`); setNoticeItemId(''); await loadActiveOrder(selectedTable); }
    setBusy(false);
  };

  const catalogQuantity = (product, fraction = null) => cart.find(item => item.key === `${product.id}:${fraction?.id || 'base'}::`)?.quantity || 0;
  const setCatalogQuantity = (product, fraction, quantity) => {
    setProductQuantity(product, fraction, quantity);
    setError('');
  };

  const customizeProduct = (product, fraction = null) => {
    const initialSize = fraction?.name || product.product_fractions?.[0]?.name || '';
    setCustomProduct(product); setCustomFraction(fraction); setCustomSizeName(initialSize);
    setCustomFlavorCount(1); setCustomFlavorIds([product.id]); setCustomAdditions([]); setError(''); setDialog('customize');
  };
  const addCustomizedProduct = () => {
    if (!customProduct) return;
    const isPizza = customProduct.categories?.slug === 'pizzas';
    const selectedFlavors = isPizza ? customFlavorIds.slice(0, customFlavorCount).map(id => {
      const product = products.find(option => option.id === id);
      const fraction = product?.product_fractions?.find(option => option.name === customSizeName);
      return product && fraction ? { product, fraction, share: 1 / customFlavorCount } : null;
    }).filter(Boolean) : [];
    if (isPizza && selectedFlavors.length !== customFlavorCount) { setError('Escolha todos os sabores e confirme o tamanho da pizza.'); return; }
    const primaryProduct = selectedFlavors[0]?.product || customProduct;
    const primaryFraction = selectedFlavors[0]?.fraction || customFraction;
    const prices = selectedFlavors.map(flavor => Number(flavor.fraction.price));
    const basePrice = selectedFlavors.length
      ? fractionPricing === 'media_ponderada' ? prices.reduce((sum, price) => sum + price / prices.length, 0) : Math.max(...prices)
      : Number(primaryFraction?.price ?? primaryProduct.base_price);
    addItem(primaryProduct, primaryFraction, customAdditions, selectedFlavors, basePrice);
    setDialog(''); setCustomProduct(null); setCustomFraction(null); setCustomAdditions([]);
  };
  const customSelectedFlavors = customProduct?.categories?.slug === 'pizzas' ? customFlavorIds.slice(0, customFlavorCount).map(id => {
    const product = products.find(option => option.id === id);
    return product ? { product, fraction: product.product_fractions?.find(option => option.name === customSizeName) } : null;
  }).filter(Boolean) : [];
  const customBasePrice = customSelectedFlavors.length
    ? fractionPricing === 'media_ponderada'
      ? customSelectedFlavors.reduce((sum, flavor) => sum + Number(flavor.fraction?.price || 0) / customSelectedFlavors.length, 0)
      : Math.max(...customSelectedFlavors.map(flavor => Number(flavor.fraction?.price || 0)))
    : Number(customFraction?.price ?? customProduct?.base_price ?? 0);
  const customPrice = customBasePrice
    + customAdditions.reduce((sum, addition) => sum + Number(addition.price || 0), 0);

  return <section className="pos-page" aria-label="Ponto de venda">
    <header className="pos-header">
      <div><span className="pos-eyebrow">PONTO DE VENDA</span><h1>PDV híbrido</h1><p>Atenda no balcão ou lance itens diretamente na mesa.</p></div>
      <div className="pos-header-actions">
        <div className="pos-modes" role="group" aria-label="Modo de venda">
          <button className={mode === 'balcao' ? 'active' : ''} onClick={() => selectMode('balcao')}><ShoppingCart size={17}/> Balcão</button>
          <button className={mode === 'salao' ? 'active' : ''} onClick={() => selectMode('salao')}><Utensils size={17}/> Salão / Mesas</button>
          <button className={mode === 'delivery' ? 'active' : ''} onClick={() => selectMode('delivery')}><Truck size={17}/> Delivery</button>
        </div>
        <button className="pos-fullscreen-toggle" type="button" onClick={onToggleFullscreen} aria-pressed={fullscreen} title={fullscreen ? 'Voltar ao menu lateral' : 'Ocultar menu lateral'}>{fullscreen ? <Minimize2 size={17}/> : <Maximize2 size={17}/>}<span>{fullscreen ? 'Tela normal' : 'Tela cheia'}</span></button>
        <div className={`pos-register ${register ? 'open' : ''}`}>
          <span className="pos-register-dot"/><span>Caixa {register ? 'aberto' : 'fechado'}</span>
          {isCashier && register && canCloseRegister && <button onClick={openCashClose}>Fechar caixa</button>}{isCashier && !register && canOpenRegister && <button onClick={() => { setError(''); setDialog('register-open'); }}>Abrir caixa</button>}
        </div>
      </div>
    </header>

    {error && <div className="pos-alert error" role="alert"><X size={17}/><span>{error}</span><button onClick={() => setError('')} aria-label="Fechar mensagem"><X size={15}/></button></div>}
    {message && <div className="pos-alert success" role="status"><Check size={17}/><span>{message}</span><button onClick={() => setMessage('')} aria-label="Fechar mensagem"><X size={15}/></button></div>}

    {mode === 'delivery' ? <section className="pos-delivery-inbox">
      <div className="pos-section-heading"><div><h2>Pedidos de Delivery <span className="pos-ticket-count">{deliveryOrders.length}</span></h2><p>Pedidos recebidos pelo delivery e pelo cardápio digital.</p></div><button className="pos-refresh" onClick={loadDeliveryOrders} disabled={deliveryOrdersLoading} title="Atualizar pedidos"><Clock3 size={16}/>{deliveryOrdersLoading ? ' Atualizando...' : ' Atualizar'}</button></div>
      {deliveryOrdersLoading && !deliveryOrders.length ? <div className="pos-skeleton">Carregando pedidos...</div> : deliveryOrders.length === 0 ? <div className="pos-empty">Nenhum pedido de delivery aguardando atendimento.</div> : <div className="pos-delivery-order-grid">{deliveryOrders.map(order => <article className="pos-delivery-order" key={order.id}>
        <header><div><span>{order.order_type === 'balcao' ? 'Cardápio digital' : 'Delivery'}</span><h3>Pedido #{order.order_number}</h3></div><b className={`pos-delivery-status ${order.status}`}>{itemStatus[order.status] || order.status}</b></header>
        <div className="pos-delivery-customer"><strong>{order.customer_name || 'Cliente'}</strong>{order.customer_phone && <a href={`tel:${order.customer_phone}`}>{order.customer_phone}</a>}</div>
        <p className="pos-delivery-address">{deliveryAddressText(order.delivery_address) || 'Endereço não informado'}</p>
        <div className="pos-delivery-items">{(order.order_items || []).map(item => <div key={item.id}><span>{Number(item.quantity)}× {item.name}{item.fraction_label ? ` · ${item.fraction_label}` : ''}</span><b>{money(item.line_total)}</b>{item.notes && <small>{item.notes}</small>}</div>)}</div>
        {order.notes && <p className="pos-delivery-notes">Obs.: {order.notes}</p>}
        <footer><span>{order.payment_state === 'pago' ? `Pago · ${order.payment_method || 'forma registrada'}` : 'Pagamento pendente'} · {new Date(order.created_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</span><strong>{money(order.total)}</strong></footer>
        {order.payment_state !== 'pago' && <button className="pos-delivery-pay" onClick={() => openDeliveryPayment(order)} disabled={busy || !isCashier || !canSell}><Wallet size={16}/>{busy ? 'Abrindo recebimento...' : 'Receber pagamento no PDV'}</button>}
      </article>)}</div>}
    </section> : <div className="pos-workspace">
      <section className="pos-catalog-panel">
        {mode === 'salao' && <section className="pos-tables-panel">
          <div className="pos-section-heading"><div><h2>Mesas</h2><p>Selecione a mesa para abrir ou continuar a comanda.</p></div><button className="pos-refresh" onClick={refreshTables} title="Atualizar mesas"><Clock3 size={16}/></button></div>
          {tablesLoading ? <div className="pos-skeleton">Carregando mesas…</div> : tables.length === 0 ? <div className="pos-empty">Cadastre as mesas na página Salão e mesas para começar.</div> : <div className="pos-table-grid">{tables.map(table => <button key={table.id} className={`pos-table ${table.status} ${selectedTable?.id === table.id ? 'selected' : ''}`} onClick={() => selectTable(table)}>
            <span className="pos-table-icon"><Utensils size={18}/></span><b>Mesa {table.number}</b><small>{table.status === 'livre' ? 'Livre' : table.status === 'aguardando_conta' ? 'Aguardando conta' : table.status === 'reservada' ? 'Reservada' : 'Ocupada'}</small>{Number(table.current_total) > 0 && <strong>{money(table.current_total)}</strong>}
          </button>)}</div>}
        </section>}

        <div className="pos-section-heading pos-catalog-heading"><div><h2>Produtos</h2><p>Toque em um produto para adicioná-lo à venda.</p></div><span className={`pos-online ${realtimeConnected ? 'connected' : ''}`}><i/>{realtimeConnected ? 'Realtime ativo' : 'Reconectando'}</span></div>
        <label className="pos-search"><span className="sr-only">Buscar produto por nome ou código de barras</span><Search size={19}/><input ref={searchRef} value={search} onChange={event => setSearch(event.target.value)} placeholder="Buscar produto ou ler código de barras · F2"/><Barcode size={19}/></label>
        <nav className="pos-category-list"><button className={categoryId === 'all' ? 'active' : ''} onClick={() => setCategoryId('all')}>Todos</button>{categories.map(category => <button key={category.id} className={categoryId === category.id ? 'active' : ''} onClick={() => setCategoryId(category.id)}>{category.name}</button>)}</nav>
        {filteredProducts.length === 0 ? <div className="pos-empty">Nenhum produto encontrado.</div> : <div className="pos-product-grid">{filteredProducts.map(product => {
          const image = publicImage(product);
          const fractions = product.product_fractions || [];
          return <article className="pos-product" key={product.id}>
            {image ? <img src={image} alt="" onError={event => { event.currentTarget.style.display = 'none'; }}/> : <span className="pos-product-placeholder"><ChefHat size={23}/></span>}
            <div className="pos-product-info"><span>{product.categories?.name || 'Cardápio'}</span><b>{product.name}</b>{product.description && <small>{product.description}</small>}</div>
            {fractions.length ? <div className="pos-product-fractions">{fractions.map(fraction => <div className="pos-product-fraction-option" key={fraction.id}><span>{fraction.name}</span><b>{money(fraction.price)}</b><QuantityControl compact label={`${product.name} ${fraction.name}`} value={catalogQuantity(product, fraction)} onChange={quantity => setCatalogQuantity(product, fraction, quantity)}/></div>)}</div> : <div className="pos-product-add"><b>{money(product.base_price)}</b><QuantityControl compact label={product.name} value={catalogQuantity(product)} onChange={quantity => setCatalogQuantity(product, null, quantity)}/></div>}
            {(availableAdditions.length > 0 || product.categories?.slug === 'pizzas') && <button className="pos-customize-product" onClick={() => customizeProduct(product)}><Plus size={13}/> {product.categories?.slug === 'pizzas' ? 'Montar pizza / adicionais' : 'Personalizar / adicionais'}</button>}
          </article>;
        })}</div>}
      </section>

      <aside className="pos-ticket">
        <header className="pos-ticket-header"><div><h2>{mode === 'salao' ? selectedTable ? `Mesa ${selectedTable.number}` : 'Comanda da mesa' : 'Venda de balcão'}</h2><p>{activeOrder ? `Comanda #${activeOrder.order_number} · ${itemStatus[activeOrder.status] || activeOrder.status}` : 'Novo pedido'}</p></div><span className="pos-ticket-count">{itemCount} {itemCount === 1 ? 'item' : 'itens'}</span></header>
        {mode === 'salao' && !selectedTable && <div className="pos-ticket-empty"><Utensils size={28}/><b>Escolha uma mesa</b><span>O pedido será associado a ela.</span></div>}
        {mode === 'salao' && selectedTable && orderItems.length > 0 && <section className="pos-existing-items"><div className="pos-subheading"><b>Itens da comanda</b><small>{activeOrder ? `#${activeOrder.order_number}` : ''}</small></div>{orderItems.filter(item => item.status !== 'cancelado').map(item => <div className="pos-existing-item" key={item.id}><span className="pos-item-qty">{Number(item.quantity)}×</span><div className="pos-item-description"><b>{item.name}</b><small>{item.fraction_label || itemStatus[item.status] || item.status}{Number(item.allocated_quantity || 0) > 0 ? ` · Reservado/pago: ${Number(item.allocated_quantity)} de ${Number(item.quantity)}` : ''}</small></div><strong>{money(item.line_total)}</strong>{item.status === 'pendente' && <button className="pos-cancel-item" onClick={() => cancelOrderItem(item)} disabled={busy} aria-label={`Cancelar ${item.name}`} title={noticeItemId === item.id ? 'Clique novamente para confirmar' : 'Cancelar item'}>{noticeItemId === item.id ? <Check size={15}/> : <Trash2 size={15}/>}</button>}</div>)}</section>}
        {cart.length > 0 && <section className="pos-cart-items"><div className="pos-subheading"><b>{mode === 'salao' ? 'Novos itens' : 'Itens da venda'}</b><small>{itemCount}</small></div>{cart.map(item => {
          const price = Number(item.unitPrice ?? item.fraction?.price ?? item.product.base_price) + (item.additions || []).reduce((sum, addition) => sum + Number(addition.price || 0) * Number(addition.quantity || 1), 0);
          const image = publicImage(item.product);
          return <article className="pos-cart-line" key={item.key}>
            {image ? <img src={image} alt="" onError={event => { event.currentTarget.style.display = 'none'; }}/> : <span className="pos-cart-placeholder"><ShoppingCart size={15}/></span>}
            <div className="pos-cart-line-main"><b>{item.flavors?.length > 1 ? `Pizza · ${item.flavors.length} sabores` : item.product.name}</b>{item.fraction && <small>{item.fraction.name}</small>}{item.flavors?.length > 1 && <small>{item.flavors.map(flavor => `${Math.round(flavor.share * 100)}% ${flavor.product.name}`).join(' · ')}</small>}{item.additions?.length > 0 && <small>Adicionais: {item.additions.map(addition => addition.name).join(', ')}</small>}<input value={item.notes} onChange={event => setNote(item.key, event.target.value)} placeholder="Observação (opcional)" aria-label={`Observação para ${item.product.name}`}/><QuantityControl label={item.product.name} value={item.quantity} onChange={quantity => setQuantity(item.key, quantity)}/></div>
            <div className="pos-cart-line-total"><b>{money(price * item.quantity)}</b><small>{money(price)} cada</small><button onClick={() => removeItem(item.key)} aria-label="Remover do carrinho"><Trash2 size={15}/></button></div>
          </article>;
        })}</section>}
        {mode === 'balcao' && cart.length === 0 && <div className="pos-ticket-empty"><ShoppingCart size={28}/><b>Carrinho vazio</b><span>Busque e selecione produtos para começar.</span></div>}
        {mode === 'salao' && selectedTable && !orderItems.length && !cart.length && <div className="pos-ticket-empty"><Utensils size={28}/><b>Mesa pronta para atendimento</b><span>Adicione produtos para iniciar a comanda.</span></div>}
        <div className="pos-ticket-summary">
          {mode === 'salao' && activeOrder && <div><span>Comanda atual</span><b>{money(tableOrdersTotal)}</b></div>}
          {cart.length > 0 && <div><span>{mode === 'salao' ? 'Novos itens' : 'Subtotal'}</span><b>{money(cartTotal)}</b></div>}
          <div className="pos-ticket-total"><span>Total {mode === 'salao' ? 'da comanda' : 'da venda'}</span><strong>{money(mode === 'salao' ? tableOrdersTotal + cartTotal : cartTotal)}</strong></div>
          {mode === 'balcao' ? <button className="pos-primary" onClick={openPayment} disabled={!cart.length || busy || !canSell}><CircleDollarSign size={18}/> Finalizar pagamento <kbd>F4</kbd></button> : <div className="pos-salon-actions"><button className="pos-primary" onClick={sendToKitchen} disabled={!cart.length || !selectedTable || busy}><ChefHat size={18}/> Enviar à produção</button><button className="pos-secondary" onClick={openPayment} disabled={!activeOrder && !cart.length || busy || !canSell}><Wallet size={17}/> Fechar conta</button>{activeOrder && <button className="pos-secondary pos-select-items-action" onClick={openSelectedItemPayment} disabled={busy || !canSell || cart.length > 0 || !selectableOrderItems.length}><ListChecks size={17}/> Selecionar itens</button>}</div>}
          <section className="pos-shortcuts" aria-label="Atalhos do PDV">
            <div className="pos-shortcuts-heading"><Keyboard size={17}/><b>Atalhos rápidos</b><span>Teclado ou clique</span></div>
            <div className="pos-shortcuts-grid">
              <button type="button" className="pos-shortcut" onClick={() => searchRef.current?.focus()}><kbd>F2</kbd><span>Buscar produto</span></button>
              <button type="button" className="pos-shortcut" onClick={() => selectMode(mode === 'salao' ? 'balcao' : 'salao')}><kbd>F3</kbd><span>Alternar modo</span></button>
              <button type="button" className="pos-shortcut" onClick={openPayment}><kbd>F4</kbd><span>Pagamento</span></button>
              <button type="button" className="pos-shortcut" disabled={!cart.length} onClick={() => { removeItem(cart[cart.length - 1].key); setMessage('Último item removido do carrinho.'); }}><kbd>Delete</kbd><span>Remover último item</span></button>
            </div>
          </section>
        </div>
      </aside>
    </div>}

    {dialog && <div className="pos-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) { setDialog(''); if (dialog === 'payment') setPartialCheckout(null); } }}>
      {dialog === 'item-payment' && <section className="pos-modal pos-item-payment-modal" role="dialog" aria-modal="true" aria-labelledby="pos-item-payment-title">
        <button type="button" className="pos-modal-close" onClick={() => setDialog('')} aria-label="Fechar"><X size={19}/></button><span className="pos-modal-icon"><ListChecks size={23}/></span><h2 id="pos-item-payment-title">Selecionar itens para pagar</h2><p>Mesa {selectedTable?.number} · Comanda #{activeOrder?.order_number}. Os outros itens permanecem em aberto.</p>
        <div className="pos-item-payment-list">{selectableOrderItems.map(item => {
          const available = Math.max(0, Number(item.quantity || 0) - Number(item.allocated_quantity || 0));
          const quantity = Number(selectedPaymentItems[item.id] || 0);
          const lineAmount = Math.round(Number(item.line_total || 0) * quantity / Number(item.quantity || 1) * 100) / 100;
          return <article className={`pos-item-payment-row ${quantity > 0 ? 'selected' : ''}`} key={item.id}>
            <label className="pos-item-payment-check"><input type="checkbox" checked={quantity > 0} onChange={event => setSelectedPaymentItems(current => ({ ...current, [item.id]: event.target.checked ? available : 0 }))}/><span><b>{Number(item.quantity)}× {item.name}</b><small>{money(item.line_total)} · {item.fraction_label || 'item'}{Number(item.allocated_quantity || 0) > 0 ? ` · ${Number(item.allocated_quantity)} reservado/pago` : ''}</small></span></label>
            {quantity > 0 && available > 1 && <label className="pos-item-payment-quantity">Qtd.<input type="number" min="0.01" max={available} step="0.01" value={quantity} onChange={event => setSelectedPaymentItems(current => ({ ...current, [item.id]: Math.min(available, Math.max(0.01, Number(event.target.value) || 0.01)) }))}/></label>}
            {quantity > 0 && <strong>{money(lineAmount)}</strong>}
          </article>;
        })}</div>
        <div className="pos-item-payment-summary"><div><span>Total selecionado</span><b>{money(selectedOrderItemsTotal)}</b></div><div><span>Saldo depois deste pagamento</span><b>{money(selectedItemsRemainder)}</b></div></div>
        {error && <p className="pos-modal-error">{error}</p>}
        <button type="button" className="pos-primary" onClick={continueSelectedItemPayment} disabled={!selectedOrderAllocations.length || selectedOrderItemsTotal <= 0}><Wallet size={17}/> Receber {money(selectedOrderItemsTotal)}</button>
      </section>}
      {dialog === 'register-open' && <form className="pos-modal" onSubmit={submitOpenRegister}>
        <button type="button" className="pos-modal-close" onClick={() => setDialog('')} aria-label="Fechar"><X size={19}/></button><span className="pos-modal-icon"><Wallet size={23}/></span><h2>Abrir caixa</h2><p>Informe o valor inicial que ficará disponível para troco.</p><label>Fundo de caixa<input autoFocus type="number" min="0" step="0.01" value={openingAmount} onChange={event => setOpeningAmount(event.target.value)} required/></label>{error && <p className="pos-modal-error">{error}</p>}<button className="pos-primary" disabled={busy}>{busy ? 'Abrindo…' : 'Abrir caixa'}</button>
      </form>}
      {dialog === 'register-close' && <form className="pos-modal pos-blind-close-modal" onSubmit={submitCloseRegister}>
        <button type="button" className="pos-modal-close" onClick={() => setDialog('')} aria-label="Fechar"><X size={19}/></button><span className="pos-modal-icon"><Wallet size={23}/></span><h2>Fechamento cego</h2><p>Conte o dinheiro e os comprovantes. O saldo esperado ficará oculto até confirmar.</p><div className="pos-blind-count-grid">{[['dinheiro','Dinheiro'],['pix','Pix'],['credito','Crédito'],['debito','Débito'],['voucher','Voucher']].map(([key,label])=><label key={key}>{label}<input autoFocus={key==='dinheiro'} type="number" min="0" step="0.01" value={closingBreakdown[key]} onChange={event => setClosingBreakdown(current => ({ ...current, [key]: event.target.value }))} required/></label>)}</div><p className="pos-blind-count-total">Total contado <b>{money(countedTotal)}</b></p><label>Justificativa, se houver diferença<textarea value={closingJustification} onChange={event => setClosingJustification(event.target.value)} maxLength={500} placeholder="Será necessária se a diferença ultrapassar a tolerância."/></label>{error && <p className="pos-modal-error">{error}</p>}<button className="pos-primary" disabled={busy}>{busy ? 'Fechando…' : 'Confirmar contagem'}</button>
      </form>}
      {dialog === 'customize' && customProduct && <section className="pos-modal pos-customize-modal" role="dialog" aria-modal="true" aria-labelledby="pos-customize-title">
        <button type="button" className="pos-modal-close" onClick={() => setDialog('')} aria-label="Fechar"><X size={19}/></button><span className="pos-modal-icon"><ChefHat size={23}/></span><h2 id="pos-customize-title">Personalizar item</h2><p>{customProduct.name}</p>
        {(customProduct.product_fractions || []).length > 0 && <label>Tamanho<select value={customSizeName} onChange={event => { const size = event.target.value; setCustomSizeName(size); setCustomFraction(customProduct.product_fractions.find(fraction => fraction.name === size) || null); }}><option value="">Selecione um tamanho</option>{customProduct.product_fractions.map(fraction => <option key={fraction.id} value={fraction.name}>{fraction.name} · {money(fraction.price)}</option>)}</select></label>}
        {customProduct.categories?.slug === 'pizzas' && <div className="pos-pizza-flavors"><label>Quantidade de sabores<select value={customFlavorCount} onChange={event => { const count = Number(event.target.value); setCustomFlavorCount(count); setCustomFlavorIds(current => Array.from({ length: count }, (_, index) => current[index] || customProduct.id)); }}>{[1,2,3,4].map(count => <option key={count} value={count}>{count} {count === 1 ? 'sabor' : 'sabores'}</option>)}</select></label>{Array.from({ length: customFlavorCount }, (_, index) => <label key={index}>{customFlavorCount === 1 ? 'Sabor' : `Sabor da fração ${index + 1}`}<select value={customFlavorIds[index] || ''} onChange={event => setCustomFlavorIds(current => current.map((id, slot) => slot === index ? event.target.value : id))}><option value="">Selecione um sabor</option>{products.filter(option => option.categories?.slug === 'pizzas' && option.product_fractions?.some(fraction => fraction.name === customSizeName)).map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>)}<small>Preço automático: {fractionPricing === 'maior_valor' ? 'maior valor entre os sabores' : 'média ponderada dos sabores'}.</small></div>}
        <div className="pos-addition-options"><b>Adicionais</b>{availableAdditions.map(addition => <label key={addition.id}><span><input type="checkbox" checked={customAdditions.some(item => item.id === addition.id)} onChange={event => setCustomAdditions(current => event.target.checked ? [...current, addition] : current.filter(item => item.id !== addition.id))}/>{addition.name}</span><strong>{Number(addition.price) > 0 ? `+ ${money(addition.price)}` : 'Grátis'}</strong></label>)}</div>
        {error && <p className="pos-modal-error">{error}</p>}<div className="pos-customize-total"><span>Preço do item</span><b>{money(customPrice)}</b></div><button type="button" className="pos-primary" onClick={addCustomizedProduct} disabled={Boolean(customProduct.accepts_fractions && customProduct.product_fractions?.length && !customFraction) || Boolean(customProduct.categories?.slug === 'pizzas' && (customSelectedFlavors.length !== customFlavorCount || customSelectedFlavors.some(flavor => !flavor.fraction)))}><Plus size={17}/> Adicionar ao pedido</button>
      </section>}
      {dialog === 'payment' && <form className="pos-modal pos-payment-modal" onSubmit={submitPayment}>
        <button type="button" className="pos-modal-close" onClick={() => { setDialog(''); setPix(null); setPartialCheckout(null); if (mode === 'delivery') setActiveOrder(null); }} aria-label="Fechar"><X size={19}/></button><span className="pos-modal-icon"><CircleDollarSign size={23}/></span><h2>{partialCheckout ? 'Receber itens selecionados' : mode === 'delivery' ? 'Receber pedido delivery' : 'Finalizar venda'}</h2><p>{activeOrder ? `Pedido #${activeOrder.order_number}` : mode === 'salao' ? `Mesa ${selectedTable?.number || ''}` : 'Venda rápida no balcão'}</p><div className="pos-payment-total"><span>{partialCheckout ? 'Valor dos itens selecionados' : 'Saldo a pagar'}</span><b>{money(partialCheckout?.amount ?? totalDue)}</b></div>
        {pix ? <div className="pos-pix-panel"><div className="pos-pix-code"><QRCodeSVG value={pix.qr_code} size={196} level="M" includeMargin/></div><strong>{pixStatus}</strong><small>Escaneie o QR Code no aplicativo do banco.</small><button type="button" className="pos-pix-copy" onClick={async () => { await navigator.clipboard.writeText(pix.qr_code); setCopyDone(true); setTimeout(() => setCopyDone(false), 2000); }}>{copyDone ? <Check size={16}/> : <QrCode size={16}/>} {copyDone ? 'Código copiado' : 'Copiar código Pix'}</button></div> : <>
          <div className="pos-payment-rows">{paymentRows.map((row,index) => <div className="pos-payment-row" key={index}><label>Forma de pagamento<select value={row.method} onChange={event => updatePaymentRow(index,'method',event.target.value)}>{paymentOptions.map(option => <option value={option.key} key={option.key}>{option.label}</option>)}</select></label><label>Valor<input type="number" min="0.01" step="0.01" value={row.amount} onChange={event => updatePaymentRow(index,'amount',event.target.value)} required/></label>{row.method === 'cash' && <label>Recebido<input type="number" min={row.amount || '0'} step="0.01" value={row.cash_received} onChange={event => updatePaymentRow(index,'cash_received',event.target.value)} required/></label>}{paymentRows.length > 1 && <button type="button" className="pos-remove-payment" onClick={() => removePaymentRow(index)} aria-label="Remover forma de pagamento"><Trash2 size={16}/></button>}</div>)}</div>
          <div className="pos-payment-actions"><button type="button" className="pos-add-payment" onClick={addPaymentRow}><Plus size={15}/> Adicionar pagamento misto</button>{!partialCheckout && <button type="button" className="pos-add-payment pix" onClick={createPix} disabled={busy}><QrCode size={16}/> Gerar Pix dinâmico</button>}</div>
          <div className="pos-payment-sum"><span>Soma informada</span><b>{money(paymentRows.reduce((sum,row) => sum + Number(row.amount || 0),0))}</b></div>
          {paymentRows.some(row => row.method === 'cash') && <div className="pos-payment-sum pos-payment-change" role="status"><span>Troco</span><b>{money(cashChange)}</b></div>}
          </>}
        {error && <p className="pos-modal-error">{error}</p>}
        {pix ? <button className="pos-secondary" type="button" onClick={() => { setPix(null); setPixStatus(''); }}>Voltar aos pagamentos</button> : <button className="pos-primary" disabled={busy || !register}>{busy ? 'Processando…' : 'Confirmar pagamento'}</button>}
      </form>}
    </div>}
  </section>;
}
