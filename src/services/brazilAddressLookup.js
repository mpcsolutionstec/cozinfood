const VIACEP_URL = 'https://viacep.com.br/ws';
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter';
const CITY_CACHE_KEY = 'cozinfood:brazil-cities:v1';
const CITY_CACHE_TTL = 7 * 24 * 60 * 60 * 1000;
let cityRequest;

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
  const response = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: new URLSearchParams({ data: query }),
  });
  if (!response.ok) {
    if (response.status === 429 || response.status === 504) throw new Error('O mapa esta ocupado no momento. Aguarde um pouco e tente novamente.');
    throw new Error(`Nao foi possivel consultar o mapa (HTTP ${response.status}).`);
  }
  const data = await response.json();
  if (!Array.isArray(data.elements)) throw new Error('O servico de mapas retornou uma resposta invalida.');
  return data.elements;
}

function getState(tags) {
  const state = tags['addr:state'] || tags['is_in:state'] || tags['name:state'];
  if (state) return state.trim();
  const chain = tags['is_in'];
  if (chain) {
    const parts = chain.split(',').map(part => part.trim()).filter(Boolean);
    if (parts.length > 1) return parts.at(-2);
  }
  return '';
}

export async function loadBrazilianCities() {
  if (cityRequest) return cityRequest;
  cityRequest = (async () => {
    try {
      const cached = JSON.parse(sessionStorage.getItem(CITY_CACHE_KEY) || 'null');
      if (cached?.expiresAt > Date.now() && Array.isArray(cached.cities) && cached.cities.length) return cached.cities;
    } catch { /* armazenamento indisponivel ou cache invalido */ }

    const query = '[out:json][timeout:90];area["ISO3166-1"="BR"][admin_level=2]->.br;relation["boundary"="administrative"]["admin_level"="8"](area.br);out tags center;';
    const elements = await overpass(query);
    const byId = new Map();
    for (const element of elements) {
      const tags = element.tags || {};
      const name = (tags['name:pt'] || tags.name || '').trim();
      if (element.type !== 'relation' || !name) continue;
      const state = getState(tags);
      byId.set(String(element.id), { id: String(element.id), name, state, label: state ? `${name} - ${state}` : name });
    }
    const cities = [...byId.values()].sort((a, b) => a.label.localeCompare(b.label, 'pt-BR'));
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
  const cityId = String(city.id).replace(/\D/g, '');
  if (!cityId) throw new Error('Selecione uma cidade valida.');
  const query = `[out:json][timeout:45];relation(${cityId});map_to_area->.city;(nwr["place"~"^(neighbourhood|suburb|quarter|district)$"](area.city);nwr["boundary"="administrative"]["admin_level"~"^(9|10|11)$"](area.city););out tags center;`;
  const elements = await overpass(query);
  const names = new Map();
  for (const element of elements) {
    const tags = element.tags || {};
    const name = (tags['name:pt'] || tags.name || '').trim();
    if (name) names.set(name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR'), name);
  }
  return [...names.values()].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}
