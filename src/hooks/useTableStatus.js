import { useCallback, useEffect, useState } from 'react';
import { supabase } from '../lib/supabaseClient';

const columns = 'id,number,status,current_total,capacity,image_key,qr_token,created_at';
const timeoutMs = 15000;
const readCachedTables = scope => {
  if (!scope) return null;
  try {
    const cached = JSON.parse(window.localStorage.getItem(`cozinfood:table-cache:${scope}`) || 'null');
    return Array.isArray(cached?.tables) ? cached.tables : null;
  } catch { return null; }
};

async function fetchTables() {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const { data, error } = await supabase
      .from('tables')
      .select(columns)
      .order('number')
      .abortSignal(controller.signal);
    if (error) throw error;
    return { data: data || [], error: null };
  } catch (error) {
    return {
      data: null,
      error: timedOut ? new Error('A conexão com o salão demorou mais que 15 segundos. Verifique a internet e tente novamente.') : error,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function useTableStatus(cacheScope = null) {
  const [tables, setTables] = useState(() => readCachedTables(cacheScope) || []);
  const [loading, setLoading] = useState(() => Boolean(supabase) && !readCachedTables(cacheScope));
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    if (!supabase) return { error: new Error('Supabase não está configurado.') };
    setLoading(true);
    const { data, error: queryError } = await fetchTables();
    if (queryError) {
      setError(queryError.message);
      setLoading(false);
      return { error: queryError };
    }
    setTables(data || []);
    if (cacheScope) {
      try { window.localStorage.setItem(`cozinfood:table-cache:${cacheScope}`, JSON.stringify({ tables: data || [], savedAt: Date.now() })); } catch { /* Mantem as mesas em memoria se o armazenamento estiver cheio. */ }
    }
    setError('');
    setLoading(false);
    return { error: null };
  }, [cacheScope]);

  useEffect(() => {
    if (!supabase) return undefined;
    let active = true;
    const load = async () => {
      const { data, error: queryError } = await fetchTables();
      if (!active) return;
      if (queryError) setError(!navigator.onLine && (readCachedTables(cacheScope) || []).length ? '' : queryError.message);
      else {
        setTables(data || []);
        if (cacheScope) {
          try { window.localStorage.setItem(`cozinfood:table-cache:${cacheScope}`, JSON.stringify({ tables: data || [], savedAt: Date.now() })); } catch { /* Mantem as mesas em memoria se o armazenamento estiver cheio. */ }
        }
        setError('');
      }
      setLoading(false);
    };
    load();
    window.addEventListener('online', load);
    const channel = supabase
      .channel('tables-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tables' }, load)
      .subscribe();
    return () => {
      active = false;
      window.removeEventListener('online', load);
      supabase.removeChannel(channel);
    };
  }, [cacheScope]);

  return { tables, live: Boolean(supabase), loading, error, refresh };
}
