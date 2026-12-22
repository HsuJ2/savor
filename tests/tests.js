import * as S from '../js/store.js';
import { fromFeature } from '../js/places.js';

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
test('search results become places', () => {
  const p = fromFeature({ geometry: { coordinates: [-73.99, 40.73] }, properties: { osm_type: 'N', osm_id: 5, osm_value: 'fast_food', name: 'Joe', housenumber: '7', street: 'Carmine St', city: 'New York', state: 'NY' } });
  eq(p, { id: 'osm:N5', name: 'Joe', address: '7 Carmine St, New York, NY', lat: 40.73, lon: -73.99, kind: 'Fast food' });
  eq(fromFeature({ geometry: { coordinates: [0, 0] }, properties: { osm_type: 'N', osm_id: 6 } }), null);
});

const failed = results.filter((r) => !r.ok);
document.body.innerHTML = `<h1>${results.length - failed.length} of ${results.length} passed</h1><ul></ul>`;
for (const r of results) {
  const li = document.createElement('li');
  li.textContent = `${r.ok ? 'PASS' : 'FAIL'} ${r.name}${r.error ? `: ${r.error}` : ''}`;
  document.querySelector('ul').append(li);
}
