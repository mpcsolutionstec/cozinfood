import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Bell, CircleDollarSign, LogOut, Plus, RefreshCw, Search, ShoppingBag, Wifi, WifiOff, X } from 'lucide-react';
import { BRAND_MARK } from '../branding';
import { useAuth } from './AuthGate';
import { supabase } from '../lib/supabaseClient';
import { useTableStatus } from '../hooks/useTableStatus';
import { useWaiterStore } from '../stores/useWaiterStore';
import TableGrid from './TableGrid';
import OrderCart from './OrderCart';
import '../waiter.css';

export default function WaiterApp({ onLogout }) {
  const { profile, session } = useAuth();
  const waiterName = profile?.full_name?.trim() || session?.user?.user_metadata?.full_name?.trim() || session?.user?.email?.split('@')[0] || 'Garçom';
  const { tables, loading, error, refresh } = useTableStatus(profile?.restaurant_id ? `waiter:${profile.restaurant_id}` : null);
  const selectedTable = useWaiterStore(state => state.selectedTable);
  const selectTable = useWaiterStore(state => state.selectTable);
  const pendingByTable = useWaiterStore(state => state.pendingByTable);
  const tablesWithLocalOrders = useMemo(() => tables.map(table => {
    const pendingOrder = pendingByTable[table.id];
    if (!pendingOrder) return table;
    const pendingTotal = (pendingOrder.draft || []).reduce((sum, item) => sum + Number(item.unitPrice || 0) * Number(item.quantity || 1), 0);
    return { ...table, status: 'ocupada', current_total: Math.max(Number(table.current_total || 0), pendingTotal) };
  }), [tables, pendingByTable]);
  const [online, setOnline] = useState(navigator.onLine);
  const [notice, setNotice] = useState('');
  const [noticeIsError, setNoticeIsError] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const pendingCount = Object.keys(useWaiterStore(state => state.pendingByTable)).length;
  const syncingPendingRef = useRef(false);

  const refreshTables = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      const { error: reconcileError } = await supabase.rpc('refresh_waiter_tables');
      if (reconcileError) throw reconcileError;
      const result = await refresh();
      if (result?.error) throw result.error;
      const currentTable = useWaiterStore.getState().selectedTable;
      if (currentTable?.id) {
        const { data: openOrder, error: orderError } = await supabase.from('orders')
          .select('id,status')
          .eq('table_id', currentTable.id)
          .not('status', 'in', '(entregue,cancelado)')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (orderError) throw orderError;
        if (!openOrder) {
          selectTable(null);
          setNoticeIsError(false);
          setNotice(`Mesa ${currentTable.number} liberada após o fechamento da venda.`);
          return;
        }
      }
      setNoticeIsError(false);
      setNotice('Salão e comanda atualizados.');
    } catch (refreshError) {
      setNoticeIsError(true);
      setNotice(`Não foi possível atualizar o salão: ${refreshError.message || 'Tente novamente.'}`);
    } finally {
      setRefreshing(false);
    }
  }, [refresh, refreshing, selectTable]);

  const cacheMenuForOffline = useCallback(async () => {
    if (!supabase || !navigator.onLine || !profile?.restaurant_id) return;
    const restaurantId = profile.restaurant_id;
    let categoryResult, productResult, additionResult, borderResult, restaurantResult;
    try {
      [categoryResult, productResult, additionResult, borderResult, restaurantResult] = await Promise.all([
        supabase.from('categories').select('id,name,slug').eq('restaurant_id', restaurantId).eq('active', true).order('sort_order'),
        supabase.from('products').select('id,name,description,base_price,category_id,destination_sector,image_url,image_path,accepts_fractions,categories(name,slug),product_fractions(id,name,price,serves,active)').eq('restaurant_id', restaurantId).eq('active', true).order('name'),
        supabase.from('product_additions').select('id,name,price').eq('restaurant_id', restaurantId).eq('active', true).order('name'),
        supabase.from('pizza_borders').select('id,name,price').eq('restaurant_id', restaurantId).eq('active', true).order('name'),
        supabase.from('restaurants').select('fraction_pricing').eq('id', restaurantId).single(),
      ]);
    } catch { return; }
    if ([categoryResult, productResult, additionResult, borderResult, restaurantResult].some(result => result.error)) return;
    const products = (productResult.data || []).map(product => ({
      ...product,
      product_fractions: (product.product_fractions || []).filter(fraction => fraction.active).sort((a, b) => a.price - b.price),
    }));
    try {
      window.localStorage.setItem(`cozinfood:waiter-menu:${restaurantId}`, JSON.stringify({
        categories: categoryResult.data || [], products, additions: additionResult.data || [], borders: borderResult.data || [],
        fractionPricing: restaurantResult.data?.fraction_pricing || 'maior_valor', savedAt: Date.now(),
      }));
    } catch { /* O menu carregado em tela continua utilizavel mesmo sem espaco de cache. */ }
  }, [profile?.restaurant_id]);

  useEffect(() => {
    cacheMenuForOffline();
    window.addEventListener('online', cacheMenuForOffline);
    return () => window.removeEventListener('online', cacheMenuForOffline);
  }, [cacheMenuForOffline]);

  useEffect(() => {
    const changed = () => setOnline(navigator.onLine);
    window.addEventListener('online', changed);
    window.addEventListener('offline', changed);
    return () => { window.removeEventListener('online', changed); window.removeEventListener('offline', changed); };
  }, []);

  const syncPending = useCallback(async () => {
    if (!online || !navigator.onLine || !profile?.restaurant_id || !supabase || syncingPendingRef.current) return;
    syncingPendingRef.current = true;
    let didSync = false;
    try {
      const requests = Object.entries(useWaiterStore.getState().pendingByTable);
      for (const [tableId, request] of requests) {
        if (!navigator.onLine) break;
        try {
          const { error: syncError } = await supabase.rpc('submit_waiter_order', {
            p_table_id: tableId, p_customer_name: request.customerName || '', p_guest_count: request.guestCount || 1,
            p_items: request.items, p_request_id: request.requestId,
          });
          if (syncError) {
            const status = Number(syncError.status || 0);
            const rejectedByData = ['22023', 'P0001', '23503', '23514'].includes(String(syncError.code || ''));
            if (rejectedByData || (status >= 400 && status < 500 && ![401, 403, 408, 429].includes(status))) {
              useWaiterStore.getState().restorePendingOrder(tableId);
              setNoticeIsError(true);
              setNotice('O servidor recusou um pedido salvo. Ele voltou ao rascunho para revisao.');
            }
            continue;
          }
          useWaiterStore.getState().clearPendingOrder(tableId);
          didSync = true;
          setNoticeIsError(false);
          setNotice('Pedido pendente sincronizado com a cozinha.');
        } catch { /* A fila permanece no armazenamento local para a proxima tentativa. */ }
      }
      if (didSync) await refresh();
    } finally {
      syncingPendingRef.current = false;
    }
  }, [online, profile?.restaurant_id, refresh]);

  useEffect(() => {
    syncPending();
    if (!online) return undefined;
    const retryTimer = window.setInterval(syncPending, 10000);
    return () => window.clearInterval(retryTimer);
  }, [syncPending, online, pendingCount]);
  const action = async (kind, table, targetId) => {
    if (!supabase) return setNotice('Conexão com o sistema indisponível.');
    try {
      const { error: actionError } = kind === 'transferir'
        ? await supabase.rpc('manage_table_bulk_action', { p_action: 'transferir', p_source_table: table.id, p_target_table: targetId })
        : await supabase.rpc('waiter_table_action', { p_table_id: table.id, p_action: kind });
      if (actionError) throw actionError;
      const target = tables.find(item => item.id === targetId);
      setNotice(kind === 'pedir_conta' ? `Mesa ${table.number}: caixa avisado para fechar a conta.` : kind === 'chamar_gerente' ? `Gerente chamado na Mesa ${table.number}.` : kind === 'dividir_conta' ? `Pedido de divisão da conta da Mesa ${table.number} enviado ao caixa.` : `Comanda transferida da Mesa ${table.number} para a Mesa ${target?.number || ''}.`);
      refresh();
    } catch (actionError) { setNotice(actionError.message || 'Não foi possível enviar a solicitação.'); }
  };

  return <main className="waiter-app">
    <header className="waiter-topbar">
      <div className="waiter-brand"><img className="waiter-brand-logo" src={BRAND_MARK} alt=""/><div><b>Garçom:</b><small title={waiterName}>{waiterName}</small></div></div>
      <div className="waiter-top-actions"><span className={`waiter-connection ${online ? 'online' : 'offline'}`}>{online ? <Wifi size={15}/> : <WifiOff size={15}/>}<span>{online ? 'Conectado' : 'Offline'}</span></span>{pendingCount > 0 && <span className="waiter-pending">{pendingCount} na fila</span>}<button type="button" onClick={refreshTables} disabled={refreshing} className={refreshing ? 'is-refreshing' : ''} aria-label={refreshing ? 'Atualizando mesas' : 'Atualizar mesas'} title="Atualizar salão"><RefreshCw size={17}/></button><button type="button" onClick={onLogout} aria-label="Sair"><LogOut size={17}/></button></div>
    </header>
    {notice && <div className={`waiter-notice ${noticeIsError ? 'is-error' : ''}`} role="status">{notice}<button onClick={() => setNotice('')} aria-label="Fechar"><X size={16}/></button></div>}
    {selectedTable
      ? <OrderCart table={tablesWithLocalOrders.find(table => table.id === selectedTable.id) || selectedTable} tables={tablesWithLocalOrders} profile={profile} onBack={() => selectTable(null)} onNotice={setNotice} onTableChanged={refresh} onAction={(kind, targetId) => action(kind, tablesWithLocalOrders.find(table => table.id === selectedTable.id) || selectedTable, targetId)}/>
      : <TableGrid tables={tablesWithLocalOrders} loading={loading} error={error} onRefresh={refreshTables} onSelect={table => selectTable(table)} onAction={action}/>}
  </main>;
}
