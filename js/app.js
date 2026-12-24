import * as S from './store.js';
import { getKey, setKey, mapLibrary, reason, known, nearby, searchByName, lookup, searchCities } from './places.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const icon = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const EMOJI = ['🍽️', '🍜', '🍣', '🍕', '🍔', '🌮', '🥟', '🍛', '🥩', '🍗', '🥗', '🍝', '🥞', '🥐', '🍰', '🍦', '☕', '🧋', '🍷', '🍸', '🕯️', '💸', '👨‍👩‍👧', '🌙'];
const usesMiles = /-(US|GB|LR|MM)$/i.test(navigator.language);
const KM_PER_MILE = 1.609344;

let { state, damaged } = S.load();
let tab = 'list';
let me = null; // latest live position
const filter = { categoryIds: [], minScore: 0, maxKm: null };
const search = { origin: null, label: 'Current location', live: true, results: [], status: 'idle', error: '', run: null };

// ---------- saving ----------
function commit(next, message, undoable = false) {
  const before = state;
  try { S.save(next); } catch {
    toast('Your phone would not save that. Free up some storage and try again.');
    return false;
  }
  state = next;
  filter.categoryIds = filter.categoryIds.filter((id) => state.categories.some((c) => c.id === id));
  navigator.storage?.persist?.();
  render();
  if (message) toast(message, undoable ? () => commit(before, 'Restored') : null);
  else hideToast();
  return true;
}

let toastTimer;
function hideToast() {
  clearTimeout(toastTimer);
  const el = $('#toast');
  if (el.matches(':popover-open')) el.hidePopover();
}
function toast(message, undo) {
  hideToast();
  const el = $('#toast');
  el.innerHTML = `<span>${esc(message)}</span>${undo ? '<button>Undo</button>' : ''}`;
  if (undo) $('button', el).onclick = undo;
  el.showPopover?.();
  toastTimer = setTimeout(hideToast, undo ? 7000 : 3500);
}

// ---------- small pieces ----------
const fmtScore = (n) => (n === 10 ? '10' : n.toFixed(1));
const scoreBadge = (n, small = '') => `<span class="score ${small} ${n >= 8 ? 'high' : n >= 5 ? 'mid' : ''}"><span class="sr">Score </span>${fmtScore(n)}</span>`;
function fmtDistance(place) {
  if (!me || place.lat === null) return '';
  const d = S.distanceKm(me, place) / (usesMiles ? KM_PER_MILE : 1);
  return `${d < 0.1 ? '<0.1' : d < 10 ? d.toFixed(1) : Math.round(d).toLocaleString()} ${usesMiles ? 'mi' : 'km'}`;
}
const catsOf = (place) => state.categories.filter((c) => place.categoryIds.includes(c.id));
const catTags = (place) => {
  const cats = catsOf(place);
  return cats.length ? `<span class="tags">${cats.map((c) => `<span class="tag" style="--c:${c.color}">${esc(c.emoji)} ${esc(c.name)}</span>`).join('')}</span>` : '';
};
const meta = (parts) => { const t = parts.filter(Boolean).join(' · '); return t ? `<span class="meta">${esc(t)}</span>` : ''; };
const saved = (id) => state.places.find((p) => p.id === id);
const savedFor = (place) => S.findSaved(state, place);

// ---------- names from Google ----------
// Google's names can't be stored, so saved places are filled in as they come on screen.
const view = (p) => ({ ...p, ...known(p.id) });
const asking = new Set();
const problems = new Map(); // place id -> why its name didn't load
let blocked = ''; // set when Google refuses everything, so the app stops asking
const NO_NAME = { key: 'Name needs your Google key', limit: 'Name is back after the daily limit resets', gone: 'No longer on Google', network: 'Name needs a connection' };
const nameOf = (p) => esc(p.name) || NO_NAME[getKey() ? blocked || problems.get(p.id) : 'key'] || 'Loading name…';
const nameLine = (p) => `<span class="name ${p.name ? '' : 'waiting'}" ${S.isGoogle(p.id) && !known(p.id) ? `data-lookup="${esc(p.id)}"` : ''}>${nameOf(p)}</span>`;

let redraw;
const renderSoon = () => { clearTimeout(redraw); redraw = setTimeout(() => { if (tab !== 'search') render(); }, 60); };
async function fill(id) {
  if (known(id) || asking.has(id) || problems.has(id) || blocked || !getKey()) return;
  asking.add(id);
  try {
    const found = await lookup(id);
    if (saved(id)) {
      state = S.setCoords(state, id, found);
      try { S.save(state); } catch { /* only the position, which can be asked for again */ }
    }
  } catch (e) {
    const why = reason(e);
    if (why === 'key' || why === 'limit') blocked = why; else problems.set(id, why);
  }
  asking.delete(id);
  renderSoon();
}
const onScreen = new IntersectionObserver((entries) => {
  for (const e of entries) if (e.isIntersecting) fill(e.target.dataset.lookup);
}, { rootMargin: '150px' });
function fillVisible(root) {
  onScreen.disconnect();
  $$('[data-lookup]', root).forEach((el) => onScreen.observe(el));
}
function retryNames() { problems.clear(); blocked = ''; render(); }
window.addEventListener('online', retryNames);
window.gm_authFailure = () => {
  blocked = 'key';
  search.status = 'key';
  render();
};
const GMAPS = '<span class="gmaps" translate="no">Google Maps</span>';
function listCredit(rows) {
  if (!rows.some((p) => S.isGoogle(p.id))) return '';
  const stuck = !getKey() || blocked === 'key' ? '<button data-act="key">Set up Google</button>'
    : blocked || rows.some((p) => problems.get(p.id) === 'network') ? '<button data-act="names">Load names again</button>' : '';
  return `<p class="credit">${GMAPS} ${stuck}</p>`;
}
const empty = (title, body, button = '') => `<div class="empty"><h2>${title}</h2><p>${body}</p>${button}</div>`;

// ---------- screens ----------
function render() {
  $$('.view').forEach((v) => { v.hidden = v.id !== `view-${tab}`; });
  $$('.tabs button').forEach((b) => (b.dataset.tab === tab ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current')));
  ({ list: renderList, search: renderSearch, want: renderWant, cats: renderCats })[tab]();
}

function renderList() {
  const total = S.listRated(state).length;
  const rows = S.listRated(state, { ...filter, origin: me }).map(view);
  const extra = [filter.minScore ? `${fmtScore(filter.minScore)}+` : '', filter.maxKm ? `Within ${distanceLabel(filter.maxKm)}` : ''].filter(Boolean).join(', ');
  $('#list-filters').innerHTML = total ? `<button class="chip plain" data-act="filter" aria-pressed="${!!extra}">${icon('filter')}${extra || 'Filter'}</button>${state.categories.map((c) =>
    `<button class="chip" style="--c:${c.color}" data-filter-cat="${esc(c.id)}" aria-pressed="${filter.categoryIds.includes(c.id)}">${esc(c.emoji)} ${esc(c.name)}</button>`).join('')}` : '';
  let html = installTip();
  if (!total) html += empty('Nothing rated yet', 'Find a place you’ve been to and give it your own score out of 10.', '<button class="btn main" data-go="search">Find a restaurant</button>');
  else if (!rows.length) html += empty('No matches', 'None of your restaurants fit these filters.', '<button class="btn" data-act="clear-filters">Clear filters</button>');
  else {
    html += `<ul class="rows">${rows.map((p) => `<li><button class="row" data-open="${esc(p.id)}">${scoreBadge(p.score)}<span class="row-text">${nameLine(p)}${meta([fmtDistance(p), p.address])}${catTags(p)}</span></button></li>`).join('')}</ul>${listCredit(rows)}`;
  }
  $('#list-body').innerHTML = html;
  fillVisible($('#list-body'));
}

function installTip() {
  const iphone = /iPhone|iPad/.test(navigator.userAgent);
  const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  if (!iphone || installed || sessionStorage.getItem('savor.tip')) return '';
  return `<div class="tip"><span><strong>Add Savor to your Home Screen first.</strong> In Safari, tap Share, then Add to Home Screen. Ratings you make here in the browser won’t carry over to the icon.</span><button data-act="hide-tip" aria-label="Dismiss">${icon('close')}</button></div>`;
}

function renderWant() {
  const rows = S.listWant(state).map(view);
  $('#want-body').innerHTML = rows.length
    ? `<ul class="rows">${rows.map((p) => `<li><button class="row" data-open="${esc(p.id)}"><span class="row-text">${nameLine(p)}${meta([fmtDistance(p), p.address])}${p.notes ? `<span class="meta">${esc(p.notes)}</span>` : ''}${catTags(p)}</span></button><button class="rate" data-rate="${esc(p.id)}" aria-label="Rate ${nameOf(p)}">Rate</button></li>`).join('')}</ul>${listCredit(rows)}`
    : empty('No places saved', 'Tap the bookmark next to a search result to save it for later.', '<button class="btn main" data-go="search">Find a restaurant</button>');
  fillVisible($('#want-body'));
}

function renderCats() {
  $('#cats-body').innerHTML = state.categories.length
    ? `<ul class="rows">${state.categories.map((c) => {
      const n = state.places.filter((p) => p.categoryIds.includes(c.id)).length;
      return `<li><button class="row" data-cat="${esc(c.id)}"><span class="emoji" style="--c:${c.color}">${esc(c.emoji)}</span><span class="row-text"><span class="name">${esc(c.name)}</span><span class="meta">${n} ${n === 1 ? 'place' : 'places'}</span></span>${icon('next')}</button></li>`;
    }).join('')}</ul>`
    : empty('Make your own categories', 'Go as specific as you like: late-night ramen, patio brunch, worth the drive.', '<button class="btn main" data-act="new-cat">New category</button>');
}

// ---------- search ----------
let map, mapStarted = false, Pin, pins = [], meDot;
async function setupMap() {
  if (mapStarted) return;
  mapStarted = true;
  try {
    const { Map: GoogleMap, OverlayView } = await mapLibrary();
    // An HTML pin, so it can show your score in the app's own style.
    Pin = class extends OverlayView {
      constructor(place, el) { super(); this.place = place; this.el = el; this.setMap(map); }
      onAdd() { OverlayView.preventMapHitsFrom(this.el); this.getPanes().overlayMouseTarget.append(this.el); }
      draw() {
        const at = this.getProjection()?.fromLatLngToDivPixel(new google.maps.LatLng(this.place.lat, this.place.lon));
        if (at) { this.el.style.left = at.x + 'px'; this.el.style.top = at.y + 'px'; }
      }
      onRemove() { this.el.remove(); }
    };
    map = new GoogleMap($('#map'), {
      center: { lat: 39.8, lng: -98.6 }, zoom: 3, disableDefaultUI: true, clickableIcons: false,
      gestureHandling: 'greedy', colorScheme: 'FOLLOW_SYSTEM',
    });
    map.addListener('dragend', () => { $('#search-area').hidden = false; });
    drawPins();
    aim();
  } catch (e) { mapStarted = false; console.warn('Map failed:', e); } // the search reports the problem
}
// Point the map at what was just searched.
function aim() {
  if (!map) return;
  const close = $('#q').value.trim().length >= 2 ? search.results.filter(isClose) : [];
  if (close.length > 1) {
    const lats = close.map((p) => p.lat), lons = close.map((p) => p.lon);
    map.fitBounds({ north: Math.max(...lats), south: Math.min(...lats), east: Math.max(...lons), west: Math.min(...lons) }, 30);
    return;
  }
  const c = close[0] || search.origin;
  if (c) { map.setCenter({ lat: c.lat, lng: c.lon }); map.setZoom(16); }
}

function drawPins() {
  if (!map) return;
  pins.forEach((p) => p.setMap(null));
  pins = search.results.map((p) => {
    const s = savedFor(p);
    const rated = s?.status === 'rated';
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'pin' + (rated ? ' scored' : s ? ' want' : '');
    el.title = p.name;
    el.setAttribute('aria-label', p.name);
    el.append(document.createElement('span'));
    if (rated) el.firstChild.textContent = fmtScore(s.score);
    el.addEventListener('click', () => openPlace(p));
    return new Pin(p, el);
  });
  drawMe();
}
function drawMe() {
  if (!map || !me) return;
  if (meDot) { meDot.place = me; meDot.draw(); return; }
  const el = document.createElement('div');
  el.className = 'pin me';
  el.append(document.createElement('span'));
  meDot = new Pin(me, el);
}

function renderSearch() {
  const refused = ['setup', 'key'].includes(search.status);
  $('#map-wrap').hidden = refused;
  if (!refused) setupMap();
  $('#near').innerHTML = `${icon('pin')}<span>Near: ${esc(search.label)}</span>`;
  const query = $('#q').value.trim();
  const addOwn = '<button class="btn wide" data-act="manual">Add a place myself</button>';
  let html;
  if (search.status === 'setup') html = empty('Connect Google Maps', 'Search uses Google, which needs a key of your own. You only set it up once.', '<button class="btn main" data-act="key">Set up Google</button>');
  else if (search.status === 'key') html = empty('Google didn’t accept your key', 'Check that the key is complete, billing is on, and both APIs are turned on. New keys can take a few minutes to work.', '<button class="btn main" data-act="key">Check the key</button><button class="btn" data-act="reload">Try again</button>');
  else if (search.status === 'limit') html = empty('Search limit reached', 'You’ve reached the limit set in your Google account. Try again tomorrow.', addOwn);
  else if (search.status === 'locating') html = empty('Finding you…', 'Allow location when your phone asks.', '<button class="btn" data-act="city">Choose a city instead</button>');
  else if (search.status === 'no-location') html = empty('Can’t see your location', esc(search.error), '<button class="btn main" data-act="city">Choose a city</button><button class="btn" data-act="locate">Try location again</button>');
  else if (search.status === 'loading' && !search.results.length) html = empty('Searching…', query ? `Looking for “${esc(query)}”.` : 'Looking for places nearby.');
  else if (search.status === 'error') html = empty('Search didn’t work', 'Check your connection and try again.', `<button class="btn main" data-act="retry">Try again</button>${addOwn}`);
  else if (!search.results.length) html = empty('Nothing found', query ? 'Check the spelling, or add the place yourself.' : 'There are no restaurants close by.', addOwn);
  else {
    html = `<h2 class="section-title">${!query ? 'Nearby' : isClose(search.results[0]) ? 'Results' : 'No matches nearby. Farther away:'}</h2><ul class="rows">${search.results.map((p) => {
      const s = savedFor(p);
      const side = s?.status === 'rated' ? scoreBadge(s.score, 'small')
        : `<button class="side ${s ? 'on' : ''}" data-want="${esc(p.id)}" aria-label="${s ? 'Saved to Want to Try' : 'Save to Want to Try'}: ${esc(p.name)}">${icon('mark')}</button>`;
      return `<li><button class="row" data-open="${esc(p.id)}"><span class="row-text"><span class="name">${esc(p.name)}</span>${meta([p.closed && 'Permanently closed', p.kind, fmtDistance(p)])}${meta([p.address])}</span></button>${side}</li>`;
    }).join('')}</ul><div style="padding-top:18px">${addOwn}</div>`;
  }
  $('#search-body').innerHTML = `${html}<p class="credit">${GMAPS} · <a href="https://maps.google.com/help/terms_maps/" target="_blank" rel="noopener">Terms</a> · <a href="https://policies.google.com/privacy" target="_blank" rel="noopener">Privacy</a> · <button data-act="key">Google key</button></p>`;
  drawPins();
}

const isClose = (p) => !search.origin || S.distanceKm(search.origin, p) < 50;

async function runSearch({ moveMap = true } = {}) {
  if (!getKey()) { needKey(); return; }
  const query = $('#q').value.trim();
  if (query.length < 2 && !search.origin) { locate(); return; }
  const run = search.run = {};
  search.status = 'loading';
  search.results = [];
  $('#search-area').hidden = true;
  if (tab === 'search') renderSearch();
  let status = 'done', results = [];
  try {
    results = query.length < 2 ? await nearby(search.origin) : await searchByName(query, search.origin);
  } catch (e) {
    console.warn('Search failed:', e);
    status = { key: 'key', limit: 'limit' }[reason(e)] || 'error';
  }
  if (search.run !== run) return; // a newer search replaced this one
  if (search.status !== 'key') search.status = status;
  // Google's order for places around the chosen area, then everything else by distance.
  search.results = [...results.filter(isClose), ...results.filter((p) => !isClose(p))
    .sort((a, b) => S.distanceKm(search.origin, a) - S.distanceKm(search.origin, b))];
  if (tab === 'search') renderSearch();
  if (moveMap) aim();
}
function needKey() {
  search.status = 'setup';
  if (tab === 'search') renderSearch();
}

// ---------- live location ----------
let watchId = null;
function stopWatching() {
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
}
function watch() {
  if (watchId !== null || !navigator.geolocation) return;
  watchId = navigator.geolocation.watchPosition(({ coords }) => {
    me = { lat: coords.latitude, lon: coords.longitude };
    drawMe();
    if (!search.live) return;
    const moved = !search.origin || S.distanceKm(search.origin, me) > 0.5;
    if (moved) {
      search.origin = me;
      // Refresh nearby places as you move, but leave a typed search alone.
      if ($('#q').value.trim().length < 2) runSearch();
    }
  }, locationFailed, { enableHighAccuracy: true, maximumAge: 15000, timeout: 20000 });
}
function locationFailed(e) {
  if (e.code === 1) stopWatching();
  if (me || search.origin || !search.live) return;
  search.status = 'no-location';
  search.error = e.code === 1
    ? 'Location is turned off for this app. Turn it on in Settings, Privacy & Security, Location Services, Safari Websites. Or choose a city.'
    : 'Your phone couldn’t find where you are right now.';
  if (tab === 'search') renderSearch();
}
function locate() {
  if (!getKey()) { needKey(); return; }
  search.live = true;
  search.label = 'Current location';
  search.origin = me;
  if (me) return runSearch();
  if (!navigator.geolocation) return locationFailed({ code: 2 });
  search.status = 'locating';
  renderSearch();
  stopWatching();
  watch();
}
function go(next) {
  tab = next;
  if (tab === 'search') {
    if (['idle', 'setup'].includes(search.status)) locate();
    else if (search.live) watch();
  } else stopWatching();
  render();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopWatching();
  else if (tab === 'search' && search.live && me) watch();
});

// ---------- sheets ----------
function sheet({ title, sub = '', body, foot = '', dismissable = true }) {
  const d = document.createElement('dialog');
  d.innerHTML = `<div class="sheet-head"><div><h2>${title}</h2>${sub ? `<p>${sub}</p>` : ''}</div><button class="icon-btn" data-close aria-label="Close">${icon('close')}</button></div><div class="sheet-body">${body}</div>${foot ? `<div class="sheet-foot">${foot}</div>` : ''}`;
  document.body.append(d);
  d.addEventListener('click', (e) => { if (e.target.closest('[data-close]') || (dismissable && e.target === d)) d.close(); });
  d.addEventListener('close', () => d.remove());
  d.setAttribute('aria-label', d.querySelector('h2').textContent);
  d.showModal();
  return d;
}

const STAR = 'M12 2.300l2.900 6.100 6.700.9-4.900 4.600 1.200 6.600L12 17.300l-5.900 3.200 1.200-6.600L2.400 9.300l6.700-.9z';
const starRow = (cls) => `<svg class="${cls}" viewBox="0 0 240 24" aria-hidden="true">${Array.from({ length: 10 }, (_, i) => `<path d="${STAR}" transform="translate(${i * 24})"/>`).join('')}</svg>`;

function setupStars(root, initial) {
  let value = initial;
  root.innerHTML = `<div class="score-line"><button type="button" class="step" data-step="-0.5" aria-label="Half a star less">−</button><div class="big" aria-hidden="true"></div><button type="button" class="step" data-step="0.5" aria-label="Half a star more">+</button></div>
    <div class="stars" role="slider" tabindex="0" aria-label="Your score out of 10" aria-valuemin="0.5" aria-valuemax="10">${starRow('')}${starRow('on')}</div><p class="hint">Tap or slide across the stars</p>`;
  const bar = $('.stars', root), big = $('.big', root);
  const set = (v) => {
    value = S.normalizeScore(v);
    big.textContent = value === null ? '–' : fmtScore(value);
    big.classList.toggle('none', value === null);
    $('.on', bar).style.clipPath = `inset(0 ${100 - (value ?? 0) * 10}% 0 0)`;
    bar.setAttribute('aria-valuenow', value ?? 0.5);
    bar.setAttribute('aria-valuetext', value === null ? 'Not rated' : `${fmtScore(value)} out of 10`);
  };
  const nudge = (by) => set(value === null ? 5 : value + by);
  const fromPointer = (e) => { const r = bar.getBoundingClientRect(); set(Math.ceil(((e.clientX - r.left) / r.width) * 20) / 2); };
  let start = null, dragging = false;
  bar.addEventListener('pointerdown', (e) => { start = value; dragging = true; bar.setPointerCapture(e.pointerId); fromPointer(e); });
  bar.addEventListener('pointermove', (e) => { if (dragging) fromPointer(e); });
  bar.addEventListener('pointerup', () => { dragging = false; });
  // The browser cancels the touch when it becomes a scroll, so put the score back.
  bar.addEventListener('pointercancel', () => { if (dragging) set(start); dragging = false; });
  bar.addEventListener('keydown', (e) => {
    const by = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[e.key];
    if (by) { e.preventDefault(); nudge(by); }
  });
  $$('[data-step]', root).forEach((b) => { b.onclick = () => nudge(Number(b.dataset.step)); });
  set(initial);
  return () => value;
}

function openPlace(seed, status) {
  const existing = savedFor(seed);
  const place = { categoryIds: [], notes: '', ordered: '', visited: '', score: null, ...seed, ...existing, ...known(existing?.id) };
  const manual = !existing && seed.id.startsWith('own:');
  const locked = existing?.status === 'rated';
  let mode = locked ? 'rated' : status || existing?.status || 'rated';
  let chosen = new Set(place.categoryIds);
  const d = sheet({
    title: manual ? 'Add a place' : nameOf(place),
    sub: esc([place.kind, place.address].filter(Boolean).join(' · ')),
    dismissable: false,
    body: `${manual ? `<label class="field"><span>Name</span><input name="name" maxlength="200" autocomplete="off"></label>
      <label class="field"><span>Address or area (optional)</span><input name="address" maxlength="300" autocomplete="off"></label>
      ${me ? '<label class="check"><input type="checkbox" name="here">I’m there now, so save this location</label>' : ''}` : ''}
      ${locked ? '' : '<div class="seg"><button type="button" data-mode="rated">I’ve been</button><button type="button" data-mode="want">Want to try</button></div>'}
      <div class="scorer" data-rated></div>
      <fieldset><legend>Categories</legend><div class="wrap" data-cats></div></fieldset>
      <label class="field" data-rated><span>What you ordered</span><input name="ordered" maxlength="1000" value="${esc(place.ordered)}"></label>
      <label class="field"><span>Notes</span><textarea name="notes" maxlength="5000">${esc(place.notes)}</textarea></label>
      <label class="field" data-rated><span>Date you visited</span><input type="date" name="visited" value="${esc(place.visited)}"></label>
      ${place.url ? `<p class="credit" style="padding:0"><a href="${esc(place.url)}" target="_blank" rel="noopener">Open in ${GMAPS}</a></p>` : ''}
      ${existing ? '<button type="button" class="btn danger" data-delete>Remove this place</button>' : ''}`,
    foot: '<p class="err" role="alert"></p><button type="button" class="btn main wide" data-save></button>',
  });
  const score = setupStars($('.scorer', d), place.score);
  for (const type of ['pointerdown', 'keydown']) d.addEventListener(type, () => { $('.err', d).textContent = ''; });
  const drawMode = () => {
    $$('[data-mode]', d).forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === mode));
    $$('[data-rated]', d).forEach((el) => { el.hidden = mode !== 'rated'; });
    $('[data-save]', d).textContent = mode === 'rated' ? 'Save rating' : 'Save to Want to Try';
    $('.err', d).textContent = '';
  };
  const drawCats = () => {
    $('[data-cats]', d).innerHTML = `${state.categories.map((c) => `<button type="button" class="chip" style="--c:${c.color}" data-pick="${esc(c.id)}" aria-pressed="${chosen.has(c.id)}">${esc(c.emoji)} ${esc(c.name)}</button>`).join('')}<button type="button" class="chip plain" data-add-cat>${icon('plus')}New category</button>`;
  };
  drawMode();
  drawCats();
  d.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.mode) { mode = b.dataset.mode; drawMode(); }
    if (b.dataset.pick) {
      if (!chosen.delete(b.dataset.pick)) chosen.add(b.dataset.pick);
      b.setAttribute('aria-pressed', chosen.has(b.dataset.pick));
    }
    if ('addCat' in b.dataset) openCategory(null, (id) => { chosen.add(id); drawCats(); });
    if ('delete' in b.dataset && commit(S.deletePlace(state, place.id), `Removed ${place.name || 'the place'}`, true)) d.close();
    if ('save' in b.dataset) save();
  });
  function save() {
    const val = (n) => $(`[name="${n}"]`, d)?.value ?? '';
    const next = {
      ...place, status: mode, score: mode === 'rated' ? score() : null, categoryIds: [...chosen],
      notes: val('notes'), ordered: val('ordered'), visited: val('visited'), savedAt: place.savedAt || Date.now(),
    };
    if (manual) {
      next.name = val('name');
      next.address = val('address');
      if ($('[name="here"]', d)?.checked) Object.assign(next, me);
    }
    const problem = manual && !next.name.trim() ? 'Give the restaurant a name.' : mode === 'rated' && next.score === null ? 'Pick a score first.' : '';
    $('.err', d).textContent = problem;
    if (problem) return;
    if (commit(S.upsertPlace(state, next), mode === 'rated' ? `Rated ${next.name.trim() || 'it'} ${fmtScore(next.score)}` : 'Saved to Want to Try')) d.close();
  }
}

const firstEmoji = (s) => {
  const t = s.trim();
  if (!t) return '';
  return window.Intl?.Segmenter ? [...new Intl.Segmenter().segment(t)][0].segment : [...t].slice(0, 2).join('');
};

function openCategory(id, onSaved) {
  const existing = state.categories.find((c) => c.id === id);
  const draft = existing ? { ...existing } : { id: crypto.randomUUID(), name: '', emoji: EMOJI[0], color: S.COLORS[state.categories.length % S.COLORS.length] };
  const d = sheet({
    title: existing ? 'Edit category' : 'New category',
    dismissable: false,
    body: `<label class="field"><span>Name</span><input name="name" maxlength="40" autocomplete="off" value="${esc(draft.name)}"></label>
      <fieldset><legend>Emoji</legend><div class="emoji-grid">${EMOJI.map((e) => `<button type="button" data-emoji="${e}">${e}</button>`).join('')}</div>
        <label class="emoji-own"><input name="emoji" autocomplete="off" aria-label="Your own emoji">Or type any emoji</label></fieldset>
      <fieldset><legend>Color</legend><div class="swatches">${S.COLORS.map((c, i) => `<button type="button" style="--c:${c}" data-color="${c}" aria-label="Color ${i + 1}"></button>`).join('')}</div></fieldset>
      ${existing ? '<button type="button" class="btn danger" data-delete>Delete category</button>' : ''}`,
    foot: '<p class="err" role="alert"></p><button type="button" class="btn main wide" data-save>Save category</button>',
  });
  const own = $('[name="emoji"]', d);
  if (!EMOJI.includes(draft.emoji)) own.value = draft.emoji;
  const draw = () => {
    $$('[data-emoji]', d).forEach((b) => b.setAttribute('aria-pressed', b.dataset.emoji === draft.emoji));
    $$('[data-color]', d).forEach((b) => b.setAttribute('aria-pressed', b.dataset.color === draft.color));
  };
  draw();
  own.addEventListener('input', () => { draft.emoji = firstEmoji(own.value) || EMOJI[0]; draw(); });
  own.addEventListener('blur', () => { own.value = firstEmoji(own.value); });
  d.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.emoji) { draft.emoji = b.dataset.emoji; own.value = ''; draw(); }
    if (b.dataset.color) { draft.color = b.dataset.color; draw(); }
    if ('delete' in b.dataset && commit(S.deleteCategory(state, draft.id), `Deleted ${draft.name}. Your restaurants are still here.`, true)) d.close();
    if ('save' in b.dataset) {
      draft.name = $('[name="name"]', d).value;
      try {
        if (commit(S.saveCategory(state, draft))) { d.close(); onSaved?.(draft.id); }
      } catch (err) { $('.err', d).textContent = err.message; }
    }
  });
}

const DISTANCES = usesMiles ? [1, 3, 5, 10, 25].map((m) => m * KM_PER_MILE) : [1, 5, 10, 20, 40];
const distanceLabel = (km) => (usesMiles ? `${Math.round(km / KM_PER_MILE)} mi` : `${km} km`);

function openFilter() {
  const d = sheet({
    title: 'Filter',
    body: `<label class="field"><span data-min></span><input type="range" name="min" min="0" max="10" step="0.5" value="${filter.minScore}"></label>
      <label class="field"><span>Distance from you</span><select name="dist"><option value="">Any distance</option>${DISTANCES.map((k) => `<option value="${k}" ${k === filter.maxKm ? 'selected' : ''}>Within ${distanceLabel(k)}</option>`).join('')}</select></label>`,
    foot: '<p class="err" role="alert"></p><button type="button" class="btn main wide" data-apply>Show restaurants</button><button type="button" class="btn danger" data-clear>Clear filters</button>',
  });
  const min = $('[name="min"]', d);
  const draw = () => { $('[data-min]', d).textContent = Number(min.value) ? `Score of ${fmtScore(Number(min.value))} or higher` : 'Any score'; };
  min.addEventListener('input', draw);
  draw();
  $('[data-clear]', d).onclick = () => { clearFilters(); d.close(); };
  $('[data-apply]', d).onclick = async (e) => {
    const km = Number($('[name="dist"]', d).value) || null;
    if (km && !me) {
      e.target.textContent = 'Finding you…';
      e.target.disabled = true;
      const pos = await new Promise((ok) => (navigator.geolocation ? navigator.geolocation.getCurrentPosition(ok, () => ok(null), { maximumAge: 60000, timeout: 15000 }) : ok(null)));
      e.target.textContent = 'Show restaurants';
      e.target.disabled = false;
      if (!pos) { $('.err', d).textContent = 'Turn on location to filter by distance.'; return; }
      me = { lat: pos.coords.latitude, lon: pos.coords.longitude };
    }
    if (km) {
      e.target.textContent = 'Checking distances…';
      e.target.disabled = true;
      await Promise.all(state.places.filter((p) => p.status === 'rated' && p.lat === null && S.isGoogle(p.id)).map((p) => fill(p.id)));
    }
    filter.minScore = Number(min.value);
    filter.maxKm = km;
    d.close();
    render();
  };
}
function clearFilters() {
  Object.assign(filter, { categoryIds: [], minScore: 0, maxKm: null });
  render();
}

function openCity() {
  const d = sheet({
    title: 'Search near',
    body: `<button type="button" class="btn wide" data-here>${icon('pin')}Use my current location</button>
      <label class="field"><span>City or neighborhood</span><input name="city" type="search" autocomplete="off" autocorrect="off"></label><div data-out aria-live="polite" style="min-height:220px"></div><p class="credit">Cities from <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a></p>`,
  });
  const out = $('[data-out]', d);
  let timer, run, cities = [];
  $('[data-here]', d).onclick = () => { d.close(); locate(); };
  $('[name="city"]', d).addEventListener('input', (e) => {
    clearTimeout(timer);
    run?.abort();
    const q = e.target.value.trim();
    if (q.length < 2) { out.innerHTML = ''; return; }
    timer = setTimeout(async () => {
      const mine = run = new AbortController();
      try {
        const found = await searchCities(q, mine.signal);
        if (mine !== run) return;
        cities = found;
        out.innerHTML = cities.length ? `<ul class="rows">${cities.map((c, i) => `<li><button type="button" class="row" data-i="${i}"><span class="row-text"><span class="name">${esc(c.name)}</span>${meta([c.detail])}</span></button></li>`).join('')}</ul>` : '<p class="hint">No city found. Check the spelling.</p>';
      } catch { if (!mine.signal.aborted) out.innerHTML = '<p class="err">City search didn’t work. Check your connection and try again.</p>'; }
    }, 350);
  });
  out.addEventListener('click', (e) => {
    const c = cities[e.target.closest('[data-i]')?.dataset.i];
    if (!c) return;
    stopWatching();
    Object.assign(search, { origin: { lat: c.lat, lon: c.lon }, label: c.name, live: false });
    d.close();
    runSearch();
  });
}

function openKey() {
  const current = getKey();
  const d = sheet({
    title: 'Google key',
    sub: 'Kept only on this device, and never put in a backup.',
    dismissable: false,
    body: `<ol class="steps"><li>In Google Cloud, create a project and turn on billing.</li><li>Turn on <strong>Maps JavaScript API</strong> and <strong>Places API (New)</strong>.</li><li>Create an API key. Limit it to those two APIs and to the website <strong>${esc(location.origin)}/*</strong></li><li>Set daily limits under Quotas so you don’t get charged by surprise.</li></ol>
      <a class="btn" href="https://console.cloud.google.com/google/maps-apis/" target="_blank" rel="noopener">Open Google Cloud</a>
      <label class="field"><span>${current ? `Replace the key ending in ${esc(current.slice(-4))}` : 'Paste your key'}</span><input name="key" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></label>
      ${current ? '<button type="button" class="btn danger" data-forget>Remove the key from this device</button>' : ''}`,
    foot: '<p class="err" role="alert"></p><button type="button" class="btn main wide" data-save>Save key</button>',
  });
  // Google's code can only be started with one key, so a new key needs a fresh start.
  const store = (key) => {
    try { setKey(key); } catch { $('.err', d).textContent = 'Your phone would not save that. Free up some storage and try again.'; return; }
    actions.reload();
  };
  $('[data-save]', d).onclick = () => {
    const key = $('[name="key"]', d).value.trim();
    if (/^[\w.-]{20,}$/.test(key)) store(key);
    else $('.err', d).textContent = 'That doesn’t look like a whole key. Copy it again from Google.';
  };
  if (current) $('[data-forget]', d).onclick = () => store('');
}

function openBackup() {
  const count = (s) => `${s.places.length} ${s.places.length === 1 ? 'place' : 'places'} and ${s.categories.length} ${s.categories.length === 1 ? 'category' : 'categories'}`;
  const d = sheet({
    title: 'Backup',
    sub: 'Your ratings are stored only on this device. Save a copy now and then so you can’t lose them.',
    body: `<p>You have ${count(state)}.</p><button type="button" class="btn main wide" data-export>Save a backup file</button>
      <label class="field"><span>Restore from a backup</span><input type="file" accept=".json,application/json"></label><div data-confirm></div><p class="err" role="alert"></p>`,
  });
  $('[data-export]', d).onclick = async () => {
    const file = new File([S.makeBackup(state)], `savor-backup-${new Date().toLocaleDateString('en-CA')}.json`, { type: 'application/json' });
    if (/iPhone|iPad|Android/.test(navigator.userAgent) && navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  };
  $('input[type=file]', d).addEventListener('change', async (e) => {
    const box = $('[data-confirm]', d), err = $('.err', d);
    box.innerHTML = err.textContent = '';
    if (!e.target.files[0]) return;
    try {
      const next = S.parseBackup(await e.target.files[0].text());
      box.innerHTML = `<p style="margin-bottom:10px">This file has ${count(next)}. Restoring replaces everything in the app now.</p><button type="button" class="btn main wide">Replace with this backup</button>`;
      $('button', box).onclick = () => { if (commit(next, 'Backup restored', true)) d.close(); };
    } catch (x) { err.textContent = x.message; }
  });
}

// ---------- taps ----------
const actions = {
  backup: openBackup,
  filter: openFilter,
  key: openKey,
  names: retryNames,
  reload: () => { sessionStorage.setItem('savor.tab', 'search'); location.reload(); },
  'clear-filters': clearFilters,
  'new-cat': () => openCategory(),
  city: openCity,
  locate,
  retry: () => runSearch(),
  manual: () => openPlace({ id: `own:${crypto.randomUUID()}`, name: '', address: '', kind: '', lat: null, lon: null }),
  area: () => {
    const c = map.getCenter();
    stopWatching();
    Object.assign(search, { origin: { lat: c.lat(), lon: c.lng() }, label: 'Map area', live: false });
    runSearch({ moveMap: false });
  },
  'hide-tip': () => { sessionStorage.setItem('savor.tip', '1'); render(); },
};
document.addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b || b.closest('dialog')) return;
  const { act, tab: t, go: g, open, rate, want, cat, filterCat } = b.dataset;
  if (t || g) go(t || g);
  else if (act) actions[act]();
  else if (open) openPlace((tab === 'search' && search.results.find((p) => p.id === open)) || saved(open));
  else if (rate) openPlace(saved(rate), 'rated');
  else if (cat) openCategory(cat);
  else if (want) {
    const place = search.results.find((p) => p.id === want);
    if (savedFor(place)) openPlace(place);
    else commit(S.upsertPlace(state, { ...place, status: 'want', savedAt: Date.now() }), 'Saved to Want to Try', true);
  } else if (filterCat) {
    const i = filter.categoryIds.indexOf(filterCat);
    if (i < 0) filter.categoryIds.push(filterCat); else filter.categoryIds.splice(i, 1);
    const left = $('#list-filters').scrollLeft;
    render();
    $('#list-filters').scrollLeft = left;
  }
});
let typing;
$('#q').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(runSearch, 800); });
$('#q').addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(typing); e.target.blur(); runSearch(); } });
window.addEventListener('storage', (e) => { if (e.key === S.KEY) { state = S.load().state; render(); } });

go(sessionStorage.getItem('savor.tab') || 'list');
sessionStorage.removeItem('savor.tab');
if (damaged) toast('Your saved list couldn’t be read. A copy was kept on this device.');
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
