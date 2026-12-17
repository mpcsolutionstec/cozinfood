const VIACEP_URL = 'https://viacep.com.br/ws';
const IBGE_CITIES_URL = 'https://servicodados.ibge.gov.br/api/v1/localidades/municipios';
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const OVERPASS_FALLBACK_URL = 'https://overpass.private.coffee/api/interpreter';
const OVERPASS_BACKUP_URL = 'https://maps.vk.com/osm/tools/overpass/api/interpreter';
const CITY_CACHE_KEY = 'cozinfood:brazil-cities:v2';
const CITY_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
let cityRequest;
const neighborhoodCache = new Map();

export function formatCep(value) {
  const digits = String(value || '').replace(/\D/g, '').slice(0, 8);
  return digits.length > 5 ? `${digits.slice(0, 5)}-${digits.slice(5)}` : digits;
}

export async function lookupCep(value) {
  const cep = String(value || '').replace(/\D/g, '');
  if (cep.length !== 8) throw new Error('Digite um CEP com 8 numeros.');
  const response = await fetch(`${VIACEP_URL}/${cep}/json/`);
  if (!response.ok) throw new Error('Nao foi possivel consultar o CEP agora. Tente novamente.');
  const data = await response.json();
  if (data.erro) throw new Error('CEP nao encontrado. Confira os numeros digitados.');
  return data;
}

async function overpass(query) {
  let receivedInvalidResponse = false;
  for (const endpoint of [OVERPASS_URL, OVERPASS_FALLBACK_URL, OVERPASS_BACKUP_URL]) {
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
        body: new URLSearchParams({ data: query }),
      });
      if (!response.ok) {
        receivedInvalidResponse = true;
        continue;
      }
      const body = await response.text();
      let data;
      try { data = JSON.parse(body); } catch { receivedInvalidResponse = true; continue; }
      if (!Array.isArray(data.elements)) { receivedInvalidResponse = true; continue; }
      return data.elements;
    } catch { receivedInvalidResponse = true; }
  }
  if (receivedInvalidResponse) throw new Error('Os servicos de mapas estao temporariamente indisponiveis. Tente novamente ou digite o bairro manualmente.');
  throw new Error('Nao foi possivel consultar os bairros agora.');
}

async function geoapifyNeighborhoods(city) {
  const apiKey = import.meta.env.VITE_GEOAPIFY_API_KEY;
  if (!apiKey) throw new Error('A chave Geoapify nao esta configurada para a busca alternativa de bairros.');
  const search = new URLSearchParams({ text: `${city.name}, ${city.stateName || city.state}, Brazil`, type: 'city', format: 'json', limit: '1', apiKey });
  const geocodeResponse = await fetch(`https://api.geoapify.com/v1/geocode/search?${search}`);
  if (!geocodeResponse.ok) throw new Error(`Geoapify nao conseguiu localizar a cidade (HTTP ${geocodeResponse.status}).`);
  const placeId = (await geocodeResponse.json()).results?.[0]?.place_id;
  if (!placeId) return [];
  const places = new URLSearchParams({ categories: 'populated_place.neighbourhood,populated_place.suburb,populated_place.quarter,populated_place.district', filter: `place:${placeId}`, limit: '500', lang: 'pt', apiKey });
  const placesResponse = await fetch(`https://api.geoapify.com/v2/places?${places}`);
  if (!placesResponse.ok) throw new Error(`Geoapify nao conseguiu listar bairros (HTTP ${placesResponse.status}).`);
  const data = await placesResponse.json();
  return (data.features || []).map(feature => String(feature.properties?.name || '').trim()).filter(Boolean);
}

export async function loadBrazilianCities() {
  if (cityRequest) return cityRequest;
  cityRequest = (async () => {
    try {
      const cached = JSON.parse(sessionStorage.getItem(CITY_CACHE_KEY) || 'null');
      if (cached?.expiresAt > Date.now() && Array.isArray(cached.cities) && cached.cities.length) return cached.cities;
    } catch { /* armazenamento indisponivel ou cache invalido */ }

    const response = await fetch(IBGE_CITIES_URL);
    if (!response.ok) throw new Error(`Nao foi possivel carregar a lista de municipios do IBGE (HTTP ${response.status}).`);
    const records = await response.json();
    if (!Array.isArray(records)) throw new Error('O IBGE retornou uma lista de municipios invalida.');
    const cities = records.map(record => {
      const uf = record['regiao-imediata']?.['regiao-intermediaria']?.UF || record.microrregiao?.mesorregiao?.UF || {};
      const name = String(record.nome || '').trim();
      const state = String(uf.sigla || uf.nome || '').trim();
      return { id: String(record.id), name, state, stateName: String(uf.nome || state).trim(), label: state ? `${name} - ${state}` : name };
    }).filter(city => city.id && city.name).sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
    if (!cities.length) throw new Error('Nao encontrei municipios no mapa. Tente novamente mais tarde.');
    try { sessionStorage.setItem(CITY_CACHE_KEY, JSON.stringify({ expiresAt: Date.now() + CITY_CACHE_TTL, cities })); } catch { /* o seletor continua funcionando sem cache */ }
    return cities;
  })().catch(error => {
    cityRequest = null;
    throw error;
  });
  return cityRequest;
}

export async function loadCityNeighborhoods(city) {
  if (!city?.id) return [];
  const cacheKey = `${city.id}:${city.stateName || city.state || ''}`;
  if (neighborhoodCache.has(cacheKey)) return neighborhoodCache.get(cacheKey);
  const stateName = String(city.stateName || city.state || '').trim();
  const cityName = String(city.name || '').trim();
  if (!stateName || !cityName) throw new Error('Nao consegui identificar o estado dessa cidade.');
  const q = value => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const query = `[out:json][timeout:45];area["ISO3166-1"="BR"][admin_level=2]->.br;area["boundary"="administrative"]["admin_level"="4"]["name"="${q(stateName)}"](area.br)->.state;area["boundary"="administrative"]["admin_level"="8"]["name"="${q(cityName)}"](area.state)->.city;(nwr["place"~"^(neighbourhood|suburb|quarter|district)$"](area.city);nwr["boundary"="administrative"]["admin_level"~"^(9|10|11)$"](area.city););out tags center;`;
  const names = new Map();
  let overpassFailure = null;
  try {
    const elements = await overpass(query);
    for (const element of elements) {
      const tags = element.tags || {};
      const name = (tags['name:pt'] || tags.name || '').trim();
      if (name) names.set(name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR'), name);
    }
  } catch (error) {
    overpassFailure = error;
  }
  if (!names.size) {
    try {
      const geoapifyNames = await geoapifyNeighborhoods(city);
      for (const name of geoapifyNames) names.set(name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR'), name);
    } catch (error) {
      if (overpassFailure) throw new Error('Overpass e Geoapify estao indisponiveis para esta cidade. Tente novamente ou digite o bairro manualmente.');
      throw error;
    }
  }
  const result = [...names.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  neighborhoodCache.set(cacheKey, result);
  return result;
}
