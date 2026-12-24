// Where restaurants come from. This is the only file that talks to Google (and to Photon,
// which finds cities without using up the Google allowance).
const KEY = 'savor.googleKey'; // kept apart from the ratings so it never ends up in a backup
const FIELDS = ['id', 'displayName', 'formattedAddress', 'location', 'primaryTypeDisplayName', 'googleMapsURI', 'businessStatus'];
const FOOD = ['restaurant', 'cafe', 'coffee_shop', 'bakery', 'bar', 'pub', 'ice_cream_shop', 'dessert_shop', 'tea_house', 'deli', 'sandwich_shop', 'meal_takeaway', 'food_court'];
const NOT_FOOD = ['hotel', 'gas_station', 'convenience_store', 'supermarket', 'grocery_store', 'movie_theater'];

export const getKey = () => localStorage.getItem(KEY) || '';
export const setKey = (key) => (key ? localStorage.setItem(KEY, key) : localStorage.removeItem(KEY));

// ---------- loading Google ----------
let loading;
function loadGoogle() {
  loading ??= new Promise((ok, fail) => {
    if (window.google?.maps?.importLibrary) { ok(); return; }
    window.savorGoogleReady = ok;
    const s = document.createElement('script');
    s.src = `https://maps.googleapis.com/maps/api/js?${new URLSearchParams({ key: getKey(), v: 'weekly', loading: 'async', callback: 'savorGoogleReady' })}`;
    s.onerror = () => { s.remove(); loading = null; fail(new Error('offline')); };
    document.head.append(s);
  });
  return loading;
}
const library = async (name) => { await loadGoogle(); return google.maps.importLibrary(name); };
export const mapLibrary = () => library('maps');

// Why a request failed: 'key', 'limit', 'gone' or 'network'.
export function reason(error) {
  const t = `${error?.code ?? ''} ${error?.name ?? ''} ${error?.message ?? error}`;
  if (/RESOURCE_EXHAUSTED|OVER_QUERY_LIMIT|quota/i.test(t)) return 'limit';
  if (/PERMISSION_DENIED|REQUEST_DENIED|UNAUTHENTICATED|API.?key|referr?er|billing|not authorized|not been used|disabled|blocked/i.test(t)) return 'key';
  if (/NOT_FOUND|INVALID_ARGUMENT|INVALID_REQUEST|not found|no longer valid/i.test(t)) return 'gone';
  return 'network';
}
const within = (promise, ms = 15000) => {
  let timer;
  return Promise.race([promise, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error('timeout')), ms); })])
    .finally(() => clearTimeout(timer));
};

// ---------- restaurants ----------
const seen = new Map(); // names and addresses, in memory only
export const known = (id) => seen.get(id);

export function fromGoogle(p) {
  if (!p.id || !p.displayName || !p.location) return null;
  const { lat, lng } = p.location.toJSON();
  return {
    id: `g:${p.id}`, name: p.displayName, address: p.formattedAddress || '', lat, lon: lng, geoAt: Date.now(),
    kind: p.primaryTypeDisplayName || '', url: p.googleMapsURI || '', closed: p.businessStatus === 'CLOSED_PERMANENTLY',
  };
}
function remember(places) {
  const list = places.map(fromGoogle).filter(Boolean);
  for (const p of list) seen.set(p.id, p);
  return list;
}

// The same search twice in one sitting is answered from memory instead of being billed again.
const answers = new Map();
async function once(key, run) {
  if (!answers.has(key)) answers.set(key, await within(run()));
  return answers.get(key);
}
// Three decimals is about 100 metres: close enough to search, no more exact than needed.
const round = ({ lat, lon }) => ({ lat: Number(lat.toFixed(3)), lng: Number(lon.toFixed(3)) });

export function nearby(origin) {
  const center = round(origin);
  return once(`near ${JSON.stringify(center)}`, async () => {
    const { Place, SearchNearbyRankPreference } = await library('places');
    const { places } = await Place.searchNearby({
      fields: FIELDS,
      locationRestriction: { center, radius: 8000 },
      includedTypes: FOOD,
      excludedPrimaryTypes: NOT_FOOD,
      maxResultCount: 20,
      rankPreference: SearchNearbyRankPreference.DISTANCE,
    });
    return remember(places).filter((p) => !p.closed);
  });
}

export function searchByName(query, origin) {
  const center = origin && round(origin);
  return once(`name ${query.toLowerCase()} ${JSON.stringify(center)}`, async () => {
    const { Place } = await library('places');
    const { places } = await Place.searchByText({
      textQuery: query,
      fields: [...FIELDS, 'types'],
      maxResultCount: 20,
      ...(center ? { locationBias: { center, radius: 10000 } } : {}),
    });
    const has = (p, ...types) => p.types?.some((t) => types.includes(t));
    const food = places.filter((p) => has(p, 'food', ...FOOD));
    return remember(food.length ? food : places.filter((p) => has(p, 'establishment', 'point_of_interest')));
  });
}

export async function lookup(id) {
  const { Place } = await library('places');
  const place = new Place({ id: id.slice(2) });
  await within(place.fetchFields({ fields: FIELDS.filter((f) => f !== 'id') }));
  const found = fromGoogle(place);
  if (!found) throw new Error('NOT_FOUND');
  seen.set(id, { ...found, id }); // Google may answer with a newer ID; keep the saved one
  return seen.get(id);
}

// ---------- cities ----------
export async function searchCities(query, signal) {
  const params = new URLSearchParams([['q', query], ['limit', 8], ['layer', 'city'], ['layer', 'district'], ['layer', 'locality'], ['lang', 'en']]);
  const res = await fetch(`https://photon.komoot.io/api/?${params}`, { signal });
  if (!res.ok) throw new Error(`Search returned ${res.status}`);
  return (await res.json()).features.filter((f) => f.properties.name).map(({ geometry, properties: p }) => ({
    name: p.name,
    detail: [p.city, p.state, p.country].filter((x) => x && x !== p.name).join(', '),
    lat: geometry.coordinates[1],
    lon: geometry.coordinates[0],
  }));
}
