// Restaurant search. This is the only file that knows where the data comes from,
// so another provider can replace it by exporting the same three functions.
const BASE = 'https://photon.komoot.io';
const KINDS = {
  'amenity:restaurant': 'Restaurant',
  'amenity:cafe': 'Café',
  'amenity:fast_food': 'Fast food',
  'amenity:bar': 'Bar',
  'amenity:pub': 'Pub',
  'amenity:ice_cream': 'Ice cream',
  'amenity:food_court': 'Food court',
  'shop:bakery': 'Bakery',
  'shop:coffee': 'Coffee shop',
  'shop:tea': 'Tea shop',
  'shop:confectionery': 'Sweets',
  'shop:pastry': 'Pastries',
  'shop:deli': 'Deli',
};
const LABELS = Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k.split(':')[1], v]));

export function fromFeature({ geometry, properties: p }) {
  if (!p.name) return null;
  const street = [p.housenumber, p.street].filter(Boolean).join(' ');
  return {
    id: `osm:${p.osm_type}${p.osm_id}`,
    name: p.name,
    address: [street, p.city || p.locality || p.county, p.state].filter(Boolean).join(', '),
    lat: geometry.coordinates[1],
    lon: geometry.coordinates[0],
    kind: LABELS[p.osm_value] || '',
  };
}

async function request(path, params, signal) {
  const res = await fetch(`${BASE}${path}?${new URLSearchParams([...params, ['lang', 'en']])}`, { signal });
  if (!res.ok) throw new Error(`Search returned ${res.status}`);
  return (await res.json()).features;
}

const foodTags = Object.keys(KINDS).map((k) => ['osm_tag', k]);
// Four decimals is about 10 metres: close enough to search, no more exact than needed.
const near = ({ lat, lon }) => [['lat', lat.toFixed(4)], ['lon', lon.toFixed(4)]];
const toPlaces = (features) => [...new Map(features.map(fromFeature).filter(Boolean).map((p) => [p.id, p])).values()];

export const nearby = async (origin, signal) =>
  toPlaces(await request('/reverse', [...near(origin), ['radius', 8], ['limit', 50], ...foodTags], signal));

export const searchByName = async (query, origin, signal) =>
  toPlaces(await request('/api/', [['q', query], ['limit', 30], ...(origin ? [...near(origin), ['zoom', 14]] : []), ...foodTags], signal));

export async function searchCities(query, signal) {
  const features = await request('/api/', [['q', query], ['limit', 8], ['layer', 'city'], ['layer', 'district'], ['layer', 'locality']], signal);
  return features.filter((f) => f.properties.name).map(({ geometry, properties: p }) => ({
    name: p.name,
    detail: [p.city, p.state, p.country].filter((x) => x && x !== p.name).join(', '),
    lat: geometry.coordinates[1],
    lon: geometry.coordinates[0],
  }));
}
