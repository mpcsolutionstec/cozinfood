const radians = degrees => degrees * Math.PI / 180;
export async function geocodeWithGeoapify(address, apiKey = import.meta.env.VITE_GEOAPIFY_API_KEY) {
  if (!apiKey) throw new Error('Configure a chave da API Geoapify para buscar as coordenadas.');
  if (!address?.trim()) throw new Error('Informe o endereco da loja para buscar as coordenadas.');
  const params = new URLSearchParams({ text: address.trim(), format: 'json', limit: '1', filter: 'countrycode:br', apiKey });
  const response = await fetch(`https://api.geoapify.com/v1/geocode/search?${params}`);
  if (!response.ok) throw new Error(`Geoapify retornou erro (${response.status}). Confira a chave e os limites da API.`);
  const result = await response.json();
  const place = result.results?.[0];
  if (!place || !Number.isFinite(Number(place.lat)) || !Number.isFinite(Number(place.lon))) throw new Error('Nao encontrei coordenadas para esse endereco. Inclua rua, numero, bairro e cidade.');
  return { lat: Number(place.lat), lng: Number(place.lon), formatted: place.formatted };
}

export function haversineKm(origin, destination) {
  const dLat = radians(Number(destination.lat) - Number(origin.lat));
  const dLng = radians(Number(destination.lng) - Number(origin.lng));
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(Number(origin.lat))) * Math.cos(radians(Number(destination.lat))) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
export async function geocodeAddress(address, apiKey) {
  if (!apiKey) throw new Error('Configure VITE_GOOGLE_MAPS_API_KEY para geocodificar enderecos.');
  const response = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address)}&key=${encodeURIComponent(apiKey)}`);
  const result = await response.json();
  if (!response.ok || result.status !== 'OK') throw new Error(result.error_message || 'Endereco nao localizado pelo Google Maps.');
  return result.results[0].geometry.location;
}
export async function routeDistanceKm(origin, destination, apiKey) {
  const response = await fetch(`https://routes.googleapis.com/directions/v2:computeRoutes?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-FieldMask': 'routes.distanceMeters' },
    body: JSON.stringify({ origin: { location: { latLng: { latitude: Number(origin.lat), longitude: Number(origin.lng) } } }, destination: { location: { latLng: { latitude: Number(destination.lat), longitude: Number(destination.lng) } } }, travelMode: 'DRIVE', routingPreference: 'TRAFFIC_AWARE' }),
  });
  const result = await response.json();
  if (!response.ok || !result.routes?.[0]) throw new Error(result.error?.message || 'Rota indisponivel.');
  return Number(result.routes[0].distanceMeters) / 1000;
}
export async function calculateDeliveryFee({ address, neighborhood, city, orderValue = 0, settings, tiers = [], neighborhoods = [], apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY, geocode = geocodeAddress }) {
  if (!settings) throw new Error('Configure as taxas de entrega primeiro.');
  if (Number(orderValue) < Number(settings.min_order_value || 0)) throw new Error(`Pedido minimo para entrega: R$ ${Number(settings.min_order_value).toFixed(2)}.`);
  if (settings.free_delivery_above != null && Number(orderValue) >= Number(settings.free_delivery_above)) return { fee: 0, estimatedMinutes: 0, distanceKm: null, source: 'free' };
  const mode = settings.pricing_mode;
  let zone = null;
  if (mode !== 'km_range') zone = neighborhoods.find(item => item.is_active && item.neighborhood_name.trim().toLocaleLowerCase('pt-BR') === String(neighborhood || '').trim().toLocaleLowerCase('pt-BR') && (!city || !item.city || item.city.trim().toLocaleLowerCase('pt-BR') === city.trim().toLocaleLowerCase('pt-BR')));
  if (zone && mode === 'neighborhood') return { fee: Number(zone.fee_amount), estimatedMinutes: zone.estimated_minutes, distanceKm: null, source: 'neighborhood' };
  if (mode === 'neighborhood' && !zone) throw new Error('Bairro fora da area de entrega ou sem taxa cadastrada.');
  let distanceKm;
  if (address && ((settings.store_lat != null && settings.store_lng != null) || settings.store_address)) {
    const destination = await geocode(address, apiKey);
    const origin = settings.store_lat != null && settings.store_lng != null
      ? { lat: settings.store_lat, lng: settings.store_lng }
      : await geocode(settings.store_address, apiKey);
    try { distanceKm = await routeDistanceKm(origin, destination, apiKey); }
    catch { distanceKm = haversineKm(origin, destination); }
  } else if (zone) return { fee: Number(zone.fee_amount), estimatedMinutes: zone.estimated_minutes, distanceKm: null, source: 'neighborhood-fallback' };
  else throw new Error('Informe endereco e configure a localizacao da loja ou cadastre o bairro.');
  if (distanceKm > Number(settings.max_radius_km)) throw new Error(`Endereco fora do raio maximo (${settings.max_radius_km} km).`);
  const tier = tiers.find(item => distanceKm >= Number(item.min_km) && distanceKm <= Number(item.max_km));
  if (!tier) {
    if (zone && mode === 'hybrid') return { fee: Number(zone.fee_amount), estimatedMinutes: zone.estimated_minutes, distanceKm, source: 'neighborhood-fallback' };
    throw new Error('Nao ha faixa de preco cadastrada para essa distancia.');
  }
  if (mode === 'hybrid' && zone) return { fee: Number(zone.fee_amount), estimatedMinutes: zone.estimated_minutes, distanceKm, source: 'hybrid' };
  return { fee: Number(tier.fee_amount), estimatedMinutes: tier.estimated_minutes, distanceKm, source: 'km_range' };
}
