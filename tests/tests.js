import * as S from '../js/store.js';
import { fromGoogle, reason } from '../js/places.js';

const results = [];
const test = (name, fn) => {
  try { fn(); results.push({ name, ok: true }); }
  catch (e) { results.push({ name, ok: false, error: e.message }); }
};
const eq = (a, b) => {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`got ${x}, expected ${y}`);
};
const throws = (fn) => {
  try { fn(); } catch { return; }
  throw new Error('expected an error');
};
const memory = (initial = {}) => {
  const m = { ...initial };
  return { m, getItem: (k) => m[k] ?? null, setItem: (k, v) => { m[k] = String(v); } };
};
const place = (id, extra = {}) => ({ id, name: id, status: 'rated', score: 7, ...extra });
const build = (...places) => places.reduce((s, p) => S.upsertPlace(s, p), S.emptyState());

test('scores snap to half steps between 0.5 and 10', () => {
  eq([7.3, 7.2, 0, 11, '8.5', null, '', 'x'].map(S.normalizeScore), [7.5, 7, 0.5, 10, 8.5, null, null, null]);
});
test('adding a restaurant never changes another score', () => {
  const s = S.upsertPlace(build(place('a', { score: 9 }), place('b', { score: 9 })), place('c', { score: 10 }));
  eq(S.listRated(s).map((p) => [p.id, p.score]).sort(), [['a', 9], ['b', 9], ['c', 10]]);
});
test('list is ordered by score, high to low', () => {
  eq(S.listRated(build(place('a', { score: 4 }), place('b', { score: 9.5 }), place('c', { score: 6 }))).map((p) => p.id), ['b', 'c', 'a']);
});
test('saving the same place twice updates it', () => {
  const s = S.upsertPlace(build(place('a', { score: 4 })), place('a', { score: 8 }));
  eq([s.places.length, s.places[0].score], [1, 8]);
});
test('want to try stays out of the rated list and has no score', () => {
  const s = build(place('a', { status: 'want', score: 5 }));
  eq([S.listRated(s).length, S.listWant(s).length, s.places[0].score], [0, 1, null]);
});
test('filters by category, score and distance', () => {
  let s = S.saveCategory(S.emptyState(), { id: 'r', name: 'Ramen', emoji: '🍜', color: '#d9480f' });
  s = S.saveCategory(s, { id: 'd', name: 'Date night', emoji: '🕯️', color: '#862e9c' });
  s = S.upsertPlace(s, place('near', { score: 8, categoryIds: ['r', 'd'], lat: 40.73, lon: -73.99 }));
  s = S.upsertPlace(s, place('far', { score: 9, categoryIds: ['r'], lat: 41.73, lon: -73.99 }));
  s = S.upsertPlace(s, place('nopin', { score: 5, categoryIds: ['r'] }));
  const ids = (f) => S.listRated(s, f).map((p) => p.id);
  eq(ids({ categoryIds: ['r', 'd'] }), ['near']);
  eq(ids({ minScore: 8 }), ['far', 'near']);
  eq(ids({ maxKm: 5, origin: { lat: 40.73, lon: -73.98 } }), ['near']);
});
test('deleting a category keeps restaurants and scores', () => {
  let s = S.saveCategory(S.emptyState(), { id: 'r', name: 'Ramen', emoji: '🍜', color: '#d9480f' });
  s = S.deleteCategory(S.upsertPlace(s, place('a', { categoryIds: ['r'], score: 8 })), 'r');
  eq([s.categories.length, s.places[0].categoryIds, s.places[0].score], [0, [], 8]);
});
test('category names must be present and unique', () => {
  const s = S.saveCategory(S.emptyState(), { id: 'r', name: 'Ramen', emoji: '🍜', color: '#d9480f' });
  throws(() => S.saveCategory(s, { id: 'x', name: ' ramen ', emoji: '', color: '#d9480f' }));
  throws(() => S.saveCategory(s, { id: 'x', name: '  ', emoji: '', color: '#d9480f' }));
  eq(S.saveCategory(s, { id: 'r', name: 'RAMEN', emoji: '🍜', color: '#d9480f' }).categories[0].name, 'RAMEN');
});
test('backup round trip keeps everything', () => {
  let s = S.saveCategory(S.emptyState(), { id: 'r', name: 'Ramen', emoji: '🍜', color: '#d9480f' });
  s = S.upsertPlace(s, place('a', { categoryIds: ['r'], notes: 'Great "broth"', ordered: 'Tonkotsu', visited: '2026-12-01', lat: 1, lon: 2 }));
  eq(S.parseBackup(S.makeBackup(s)), s);
});
test('wrong backup files are rejected', () => {
  throws(() => S.parseBackup('not json'));
  throws(() => S.parseBackup('{"hello":1}'));
  throws(() => S.parseBackup('null'));
});
test('bad values in a backup are cleaned', () => {
  const s = S.sanitizeState({
    app: 'savor', categories: [{ id: 'c', name: 'X', color: 'red;background:url(x)' }],
    places: [{ id: 'a', name: 'A', status: 'rated', score: 99, categoryIds: ['c', 'gone'], lat: 'abc' }, { id: 'b' }, null],
  });
  eq([s.places.length, s.places[0].score, s.places[0].categoryIds, s.places[0].lat], [1, 10, ['c'], null]);
  eq(/^#[0-9a-f]{6}$/i.test(s.categories[0].color), true);
});
test('damaged saved data is kept aside', () => {
  const st = memory({ [S.KEY]: '{broken' });
  const r = S.load(st);
  eq([r.damaged, r.state.places.length, st.m[`${S.KEY}.damaged`]], [true, 0, '{broken']);
});
test('save then load gives the same state', () => {
  const st = memory(), s = build(place('a', { score: 8.5 }));
  S.save(s, st);
  eq(S.load(st).state, s);
});
test('distance is about right', () => {
  eq(Math.round(S.distanceKm({ lat: 40, lon: -73 }, { lat: 41, lon: -73 })), 111);
});
const google = (extra = {}) => ({ id: 'abc', displayName: 'Joe’s', formattedAddress: '7 Carmine St', location: { toJSON: () => ({ lat: 40.73, lng: -73.99 }) }, primaryTypeDisplayName: 'Pizza', ...extra });
test('Google results become places', () => {
  const { geoAt, ...p } = fromGoogle(google());
  eq(p, { id: 'g:abc', name: 'Joe’s', address: '7 Carmine St', lat: 40.73, lon: -73.99, kind: 'Pizza', url: '', closed: false });
  eq(fromGoogle(google({ displayName: null })), null);
});
test('Google names, addresses and types are never stored', () => {
  const s = S.upsertPlace(S.emptyState(), { ...fromGoogle(google()), status: 'rated', score: 9, notes: 'Mine' });
  eq([s.places[0].score, s.places[0].notes, s.places[0].lat], [9, 'Mine', 40.73]);
  eq(/Joe|Carmine|Pizza/.test(JSON.stringify(s)), false);
});
test('Google positions expire after 30 days and stay out of backups', () => {
  const at = (days) => S.upsertPlace(S.emptyState(), { ...fromGoogle(google()), status: 'rated', score: 9, geoAt: Date.now() - days * 864e5 });
  eq([at(29).places[0].lat, at(31).places[0].lat, at(31).places[0].score], [40.73, null, 9]);
  const back = S.parseBackup(S.makeBackup(at(1))).places[0];
  eq([back.id, back.score, back.lat], ['g:abc', 9, null]);
});
test('older ratings are recognised in Google results', () => {
  const s = build(place('osm:N1', { name: 'Joes Pizza', lat: 40.7301, lon: -73.99 }), place('own:2', { name: 'No pin' }));
  const find = (name, lat = 40.73) => S.findSaved(s, { id: 'g:x', name, lat, lon: -73.99 })?.id ?? null;
  eq([find('Joe’s Pizza'), find('Joe’s Pizza', 40.75), find('Other Bar'), find('No pin')], ['osm:N1', null, null, null]);
});
test('Google errors are told apart', () => {
  eq([{ code: 'RESOURCE_EXHAUSTED' }, { code: 'PERMISSION_DENIED' }, { message: 'The provided API key is invalid.', code: 'INVALID_ARGUMENT' }, { code: 'NOT_FOUND' }, new Error('timeout')].map(reason), ['limit', 'key', 'key', 'gone', 'network']);
});

const failed = results.filter((r) => !r.ok);
document.body.innerHTML = `<h1>${results.length - failed.length} of ${results.length} passed</h1><ul></ul>`;
for (const r of results) {
  const li = document.createElement('li');
  li.textContent = `${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.error ? `: ${r.error}` : ''}`;
  document.querySelector('ul').append(li);
}
