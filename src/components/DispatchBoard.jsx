import { useEffect, useState } from 'react';
import { Bike, Check, Clock3, MapPin, RefreshCw, Route, UserPlus, Wallet } from 'lucide-react';
import { supabase } from '../lib/supabaseClient';
import { useDeliveryStore } from '../stores/useDeliveryStore';
import './delivery.css';

const money = value => Number(value || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const addressText = value => typeof value === 'string' ? value : [value?.street, value?.number, value?.complement, value?.neighborhood, value?.city, value?.state, value?.zip_code].filter(Boolean).join(', ');
const elapsed = value => `${Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 60000))} min`;
const localDate = value => { const date = new Date(value); return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`; };

export default function DispatchBoard({ profile, onSettlement, onCreateCourier }) {
  const store = useDeliveryStore();
  const [courierId, setCourierId] = useState('');
  const [busy, setBusy] = useState(false);
  const [completingId, setCompletingId] = useState('');
  const [cashRegisterId, setCashRegisterId] = useState(null);
  const [collectionMethods, setCollectionMethods] = useState({});
  const [deliveryFrom, setDeliveryFrom] = useState('');
  const [deliveryTo, setDeliveryTo] = useState('');
  const [readyFrom, setReadyFrom] = useState('');
  const [readyTo, setReadyTo] = useState('');
  const [, setNow] = useState(Date.now());
  const restaurantId = profile?.restaurant_id;

  useEffect(() => {
    store.load(restaurantId);
    const stop = store.subscribe(restaurantId);
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => { stop(); clearInterval(timer); };
  }, [restaurantId]);

  useEffect(() => {
    if (!supabase) return;
    supabase.rpc('get_open_cash_register').then(({ data }) => setCashRegisterId(data?.id || null));
  }, []);

  const filteredOrders = (store.statusFilter === 'all' ? store.orders : store.orders.filter(order => order.status === store.statusFilter)).filter(order => {
    const date = localDate(order.dispatch_ready_at || order.created_at);
    return (!readyFrom || date >= readyFrom) && (!readyTo || date <= readyTo);
  });
  const collectionMethodFor = order => collectionMethods[order.id] || ({ cash: 'dinheiro', credit_card: 'credito', debit_card: 'debito' }[String(order.payment_method || '').toLowerCase()] || order.payment_method || 'dinheiro');
  const paymentMethodLabel = method => ({ dinheiro: 'Dinheiro', cash: 'Dinheiro', pix: 'Pix', credito: 'Cartão de crédito', credit_card: 'Cartão de crédito', debito: 'Cartão de débito', debit_card: 'Cartão de débito', mixed: 'Pagamento misto', pago_online: 'Pago online' }[String(method || '').toLowerCase()] || 'Dinheiro');
  const filteredCompleted = store.completedDispatches.filter(item => {
    if (!item.delivered_at) return false;
    const date = localDate(item.delivered_at);
    return (!deliveryFrom || date >= deliveryFrom) && (!deliveryTo || date <= deliveryTo);
  });

  async function dispatch() {
    setBusy(true);
    try {
      await store.dispatch({ restaurantId, courierId, orderIds: store.selectedOrderIds, cashRegisterId, collectionMethods });
      setCourierId('');
    } catch (failure) {
      store.setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  async function completeDelivery(item, courier) {
    setCompletingId(item.id);
    store.setError('');
    try {
      const { error: dispatchError } = await supabase.from('delivery_dispatches')
        .update({ delivered_at: new Date().toISOString() }).eq('id', item.id).is('delivered_at', null);
      if (dispatchError) throw dispatchError;
      const { error: orderError } = await supabase.from('orders').update({ status: 'entregue' }).eq('id', item.order_id);
      if (orderError) throw orderError;
      const courierHasOtherDeliveries = store.dispatches.some(dispatchItem => dispatchItem.courier_id === courier.id && dispatchItem.id !== item.id);
      if (!courierHasOtherDeliveries) {
        const { error: courierError } = await supabase.from('couriers').update({ status: 'disponivel' }).eq('id', courier.id);
        if (courierError) throw courierError;
      }
      await store.load(restaurantId);
    } catch (failure) {
      store.setError(failure.message || 'Nao foi possivel confirmar a entrega.');
      await store.load(restaurantId);
    } finally {
      setCompletingId('');
    }
  }

  return <div className="delivery-page">
    <header className="delivery-heading">
      <div><span className="delivery-kicker">COZINHA E RUA</span><h1>Painel de despacho</h1><p>Acompanhe pedidos prontos e entregas em andamento.</p></div>
      <div className="delivery-heading-actions"><span className={`delivery-live ${store.live ? 'online' : ''}`}><i/>{store.live ? 'Ao vivo' : 'Conectando'}</span><button className="delivery-secondary" onClick={() => store.load(restaurantId)} disabled={store.loading}><RefreshCw size={15}/>{store.loading ? ' Atualizando...' : ' Atualizar'}</button><button className="delivery-secondary" onClick={() => onSettlement?.()}>Acerto de turno</button></div>
    </header>
    {store.error && <div className="delivery-alert">{store.error}</div>}
    <div className="delivery-dispatch-grid">
      <section className="delivery-panel">
        <div className="delivery-panel-title"><div><h2>Prontos para saida <span className="delivery-count">{filteredOrders.length}</span></h2><p>Pedidos liberados pelo KDS aguardando motoboy.</p></div><div className="delivery-ready-filters"><label>Saída de<input type="date" value={readyFrom} onChange={event => setReadyFrom(event.target.value)}/></label><label>Até<input type="date" value={readyTo} onChange={event => setReadyTo(event.target.value)}/></label><select aria-label="Filtrar pedidos de despacho" value={store.statusFilter} onChange={event => store.setStatusFilter(event.target.value)}><option value="all">Todos os pedidos</option><option value="pronto">Prontos para despacho</option></select><button type="button" className="delivery-secondary" onClick={() => { setReadyFrom(''); setReadyTo(''); store.setStatusFilter('all'); }}>Limpar</button></div></div>
        <div className="delivery-ready-list">
          {filteredOrders.map(order => {
            const address = order.delivery_address || {};
            const selected = store.selectedOrderIds.includes(order.id);
            const payMethod = order.payment_state === 'pago' ? `Pago · ${paymentMethodLabel(order.payment_method || 'pago_online')}` : `Cobrar · ${paymentMethodLabel(collectionMethodFor(order))}`;
            return <article className={`delivery-order-card ${selected ? 'chosen' : ''}`} key={order.id}>
              <label className="delivery-checkbox"><input type="checkbox" checked={selected} disabled={!order.dispatch_ready} onChange={() => store.setSelected(order.id)}/><span/></label>
              <div className="delivery-order-main"><div className="delivery-order-title"><b>Pedido #{order.order_number}</b><span className={order.dispatch_ready ? 'ready' : 'cooking'}>{order.dispatch_ready ? 'Pronto' : order.status === 'em_preparo' ? 'Em preparo' : 'Na fila do KDS'}</span></div><strong>{order.customer_name || 'Cliente'}</strong><p><MapPin size={14}/>{addressText(address) || 'Endereco nao informado'}</p><div className="delivery-order-meta"><span><Clock3 size={13}/>{elapsed(order.created_at)}</span><span><Wallet size={13}/>{payMethod}</span><b>{money(order.total)}</b></div>{order.payment_state !== 'pago' && <label className="delivery-collection-select">Forma para receber<select value={collectionMethodFor(order)} onChange={event => setCollectionMethods(current => ({ ...current, [order.id]: event.target.value }))}><option value="dinheiro">Dinheiro</option><option value="pix">Pix</option><option value="credito">Cartão de crédito</option><option value="debito">Cartão de débito</option></select></label>}{order.digital_order && <small>Pedido recebido pelo cardapio digital</small>}{order.notes && <small>Obs.: {order.notes}</small>}
                <div className="delivery-order-items"><b>Itens do pedido</b>{(order.order_items || []).map(item => <span key={item.id}>{Number(item.quantity)}× {item.name}{item.fraction_label ? ` · ${item.fraction_label}` : ''}</span>)}</div>
              </div>
            </article>;
          })}
          {!filteredOrders.length && <div className="delivery-empty">{store.loading ? 'Carregando pedidos do KDS...' : 'Nenhum pedido aguardando despacho.'}</div>}
        </div>
        <div className="delivery-dispatch-actions"><select value={courierId} onChange={event => setCourierId(event.target.value)}><option value="">Escolha entregador disponivel</option>{store.couriers.filter(courier => courier.status !== 'indisponivel').map(courier => <option key={courier.id} value={courier.id}>{courier.name} {courier.status === 'em_rota' ? '· em rota' : ''}</option>)}</select><button className="delivery-secondary" onClick={onCreateCourier}><UserPlus size={15}/> Cadastrar acesso mobile</button><button className="delivery-primary" onClick={dispatch} disabled={busy || store.selectedOrderIds.length === 0 || !courierId}><Route size={16}/> Despachar rota ({store.selectedOrderIds.length})</button></div>
      </section>

      <section className="delivery-panel">
        <div className="delivery-panel-title"><div><h2>Entregadores e pedidos na rua <span className="delivery-count">{store.dispatches.length}</span></h2><p>Todos os entregadores ativos e as entregas em andamento.</p></div></div>
        <div className="delivery-route-list">
          {store.couriers.map(courier => {
            const courierDispatches = store.dispatches.filter(item => item.courier_id === courier.id);
            return <article className="delivery-route-card" key={courier.id}>
              <header><span className="delivery-courier-avatar"><Bike size={18}/></span><div><b>{courier.name}</b><small>{courier.phone || 'Entregador'} · {courierDispatches.length ? 'Em rota' : courier.status === 'indisponivel' ? 'Indisponivel' : 'Disponivel'}</small></div>{courierDispatches.length > 0 && <button className="delivery-settle-link" onClick={() => onSettlement?.(courier)}>Acertar</button>}</header>
              {courierDispatches.map(item => <div className="delivery-route-order" key={item.id}><b>#{item.orders?.order_number} · {item.orders?.customer_name || 'Cliente'}</b><small><MapPin size={12}/>{addressText(item.orders?.delivery_address) || 'Endereco nao informado'}</small><span><Clock3 size={12}/>Saiu ha {elapsed(item.dispatched_at)} · {money(item.amount_to_collect)} a cobrar</span><button disabled={completingId === item.id} onClick={() => completeDelivery(item, courier)}><Check size={14}/>{completingId === item.id ? 'Confirmando...' : 'Confirmar entrega'}</button></div>)}
              {!courierDispatches.length && <div className="delivery-route-order"><span>Sem pedidos na rua no momento.</span></div>}
            </article>;
          })}
          {!store.couriers.length && <div className="delivery-empty">Nenhum entregador ativo cadastrado.</div>}
        </div>
      </section>
    </div>
    <section className="delivery-panel delivery-history-panel">
      <div className="delivery-panel-title"><div><h2>Entregas realizadas <span className="delivery-count">{filteredCompleted.length}</span></h2><p>Consulte as entregas concluídas e filtre pela data de entrega.</p></div><div className="delivery-history-filters"><label>De<input type="date" value={deliveryFrom} onChange={event => setDeliveryFrom(event.target.value)}/></label><label>Até<input type="date" value={deliveryTo} onChange={event => setDeliveryTo(event.target.value)}/></label><button className="delivery-secondary" onClick={() => { setDeliveryFrom(''); setDeliveryTo(''); }}>Limpar</button></div></div>
      <div className="delivery-history-list">{filteredCompleted.map(item => <article key={item.id}><span><b>Pedido #{item.orders?.order_number}</b><small>{item.orders?.customer_name || 'Cliente'} · {item.couriers?.name || 'Entregador'}</small></span><span><b>{new Date(item.delivered_at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</b><small>{paymentMethodLabel(item.collection_method || item.orders?.payment_method)} · {money(item.orders?.total)}</small></span></article>)}{!filteredCompleted.length && <div className="delivery-empty">Nenhuma entrega concluída neste período.</div>}</div>
    </section>
  </div>;
}
