// Everything about saved data. No screen code here.
export const KEY = 'savor.data';
export const COLORS = ['#e03131', '#e8590c', '#f08c00', '#5c940d', '#2f9e44', '#0c8599', '#1971c2', '#6741d9', '#c2255c', '#846358'];

const text = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const coord = (v, limit) => (typeof v === 'number' && Math.abs(v) <= limit ? v : null);

// Google allows keeping its place ID for good and coordinates for 30 days, but not names or
// addresses. Those are looked up again when shown (see places.js).
export const isGoogle = (id) => String(id).startsWith('g:');
const COORDS_MAX_AGE = 30 * 24 * 3600 * 1000;

export const emptyState = () => ({ app: 'savor', version: 1, categories: [], places: [] });

export function normalizeScore(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(10, Math.max(0.5, Math.round(n * 2) / 2)) : null;
}

function cleanCategory(c) {
  if (!c || !text(c.id) || !text(c.name)) return null;
  return {
    id: text(c.id),
    name: text(c.name, 40),
    emoji: text(c.emoji, 16),
    color: /^#[0-9a-f]{6}$/i.test(c.color) ? c.color : COLORS[0],
  };
}

function cleanPlace(p, categoryIds) {
  const google = isGoogle(p?.id);
  if (!p || !text(p.id) || (!google && !text(p.name))) return null;
  const score = p.status === 'want' ? null : normalizeScore(p.score);
  const lat = coord(p.lat, 90), lon = coord(p.lon, 180);
  const pinned = lat !== null && lon !== null && (!google || Date.now() - p.geoAt < COORDS_MAX_AGE);
  return {
    id: text(p.id),
    name: google ? '' : text(p.name, 200),
    address: google ? '' : text(p.address, 300),
    lat: pinned ? lat : null,
    lon: pinned ? lon : null,
    ...(google && pinned ? { geoAt: p.geoAt } : {}),
    kind: google ? '' : text(p.kind, 60),
    status: score === null ? 'want' : 'rated',
    score,
    categoryIds: [...new Set(Array.isArray(p.categoryIds) ? p.categoryIds : [])].filter((id) => categoryIds.has(id)),
    notes: text(p.notes, 5000),
    ordered: text(p.ordered, 1000),
    visited: /^\d{4}-\d{2}-\d{2}$/.test(p.visited) ? p.visited : '',
    savedAt: Number.isFinite(p.savedAt) ? p.savedAt : 0,
  };
}

export function sanitizeState(raw) {
  if (!raw || raw.app !== 'savor' || !Array.isArray(raw.places) || !Array.isArray(raw.categories)) {
    throw new Error('This is not a Savor backup.');
  }
  const byId = (list) => [...new Map(list.filter(Boolean).map((x) => [x.id, x])).values()];
  const categories = byId(raw.categories.map(cleanCategory));
  const ids = new Set(categories.map((c) => c.id));
  return { ...emptyState(), categories, places: byId(raw.places.map((p) => cleanPlace(p, ids))) };
}

// Backup files can outlive the 30 days, so Google's coordinates are left out of them.
export const makeBackup = (state) => JSON.stringify({
  ...state, places: state.places.map(({ geoAt, ...p }) => (isGoogle(p.id) ? { ...p, lat: null, lon: null } : p)),
}, null, 2);

export function parseBackup(json) {
  let raw;
  try { raw = JSON.parse(json); } catch { throw new Error('That file could not be read.'); }
  return sanitizeState(raw);
}

export function upsertPlace(state, place) {
  const clean = cleanPlace(place, new Set(state.categories.map((c) => c.id)));
  if (!clean) throw new Error('Give the restaurant a name.');
  const exists = state.places.some((p) => p.id === clean.id);
  return {
    ...state,
    places: exists ? state.places.map((p) => (p.id === clean.id ? clean : p)) : [...state.places, clean],
  };
}

export const setCoords = (state, id, { lat, lon, geoAt }) => ({
  ...state, places: state.places.map((p) => (p.id === id ? { ...p, lat, lon, geoAt } : p)),
});

// The saved copy of a search result. Places saved before the switch to Google, or added by
// hand, have other IDs, so those match on name and position.
const plain = (s) => s.toLowerCase().normalize('NFD').replace(/[^\p{L}\p{N}]/gu, '');
export function findSaved(state, place) {
  const exact = state.places.find((p) => p.id === place.id);
  if (exact || !place.name || typeof place.lat !== 'number') return exact;
  const name = plain(place.name);
  return state.places.find((p) => {
    if (isGoogle(p.id) || p.lat === null || distanceKm(p, place) > 0.15) return false;
    const other = plain(p.name);
    return name === other || (Math.min(name.length, other.length) > 3 && (name.includes(other) || other.includes(name)));
  });
}

export const deletePlace = (state, id) => ({ ...state, places: state.places.filter((p) => p.id !== id) });

export function saveCategory(state, category) {
  const clean = cleanCategory(category);
  if (!clean) throw new Error('Give the category a name.');
  const same = (c) => c.id !== clean.id && c.name.toLowerCase() === clean.name.toLowerCase();
  if (state.categories.some(same)) throw new Error('You already have a category with that name.');
  const exists = state.categories.some((c) => c.id === clean.id);
  return {
    ...state,
    categories: exists ? state.categories.map((c) => (c.id === clean.id ? clean : c)) : [...state.categories, clean],
  };
}

export const deleteCategory = (state, id) => ({
  ...state,
  categories: state.categories.filter((c) => c.id !== id),
  places: state.places.map((p) => ({ ...p, categoryIds: p.categoryIds.filter((c) => c !== id) })),
});

export function distanceKm(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

export function listRated(state, { categoryIds = [], minScore = 0, maxKm = null, origin = null } = {}) {
  return state.places
    .filter((p) => p.status === 'rated'
      && p.score >= minScore
      && categoryIds.every((id) => p.categoryIds.includes(id))
      && (!maxKm || !origin || (p.lat !== null && distanceKm(origin, p) <= maxKm)))
    .sort((a, b) => b.score - a.score || b.savedAt - a.savedAt);
}

export const listWant = (state) => state.places.filter((p) => p.status === 'want').sort((a, b) => b.savedAt - a.savedAt);

export function load(storage = localStorage) {
  const json = storage.getItem(KEY);
  if (!json) return { state: emptyState(), damaged: false };
  try {
    return { state: parseBackup(json), damaged: false };
  } catch {
    storage.setItem(`${KEY}.damaged`, json);
    return { state: emptyState(), damaged: true };
  }
}

export const save = (state, storage = localStorage) => storage.setItem(KEY, JSON.stringify(state));
