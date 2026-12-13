/* Milan trip planner: Google Maps + Places (New) + Routes */
'use strict';
const KEY = CONFIG.GOOGLE_KEY;
const LS = 'trip-planner-v1';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const DAYS = (() => { const out = []; let d = new Date(CONFIG.TRIP.from + 'T12:00:00'); const end = new Date(CONFIG.TRIP.to + 'T12:00:00');
  while (d <= end) { out.push(d.toISOString().slice(0, 10)); d = new Date(d.getTime() + 864e5); } return out; })();
const dayLabel = k => { const d = new Date(k + 'T12:00:00'); return [d.toLocaleDateString('en-GB',{weekday:'short'}), d.getDate() + ' ' + d.toLocaleDateString('en-GB',{month:'short'})]; };

/* ---------- state ---------- */
let U = { flats: FLATS, active: 'all', tab: 'explore', ex: 'search', saved: {}, plan: {}, day: DAYS[0], showGuide: true };
try { Object.assign(U, JSON.parse(localStorage.getItem(LS)) || {}); } catch (e) {}
DAYS.forEach(d => U.plan[d] = U.plan[d] || []);
if (!DAYS.includes(U.day)) U.day = DAYS[0];
if (U.tab === 'stays') U.tab = 'explore';
const save = () => { try { localStorage.setItem(LS, JSON.stringify(U)); } catch (e) {} };

const P = {};                      // every known place by id
GUIDE.forEach(g => P[g.id] = { ...g, src: 'guide' });
Object.values(U.saved).forEach(p => P[p.id] = { ...P[p.id], ...p });
let results = [], lastQuery = '', sel = null, hover = null;
const flatsOn = () => U.active === 'all' ? U.flats : U.flats.filter(f => f.id === U.active);
const catOf = p => CATS[p.c] || ['Place', '#d93025'];

/* ---------- utilities ---------- */
function toast(msg, ms = 3500) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, ms); }
function km(a, b) { const R = 6371, r = Math.PI / 180, dl = (b[0]-a[0])*r, dn = (b[1]-a[1])*r;
  const x = Math.sin(dl/2)**2 + Math.cos(a[0]*r)*Math.cos(b[0]*r)*Math.sin(dn/2)**2; return 2*R*Math.asin(Math.sqrt(x)); }
const fmtKm = d => d < 1 ? Math.round(d*1000) + ' m' : d.toFixed(d < 10 ? 1 : 0) + ' km';
const fmtMin = m => m == null ? '…' : m < 60 ? m + ' min' : Math.floor(m/60) + ' h ' + (m%60 ? m%60 + ' min' : '');
const priceTxt = p => ({PRICE_LEVEL_FREE:'Free',PRICE_LEVEL_INEXPENSIVE:'€',PRICE_LEVEL_MODERATE:'€€',PRICE_LEVEL_EXPENSIVE:'€€€',PRICE_LEVEL_VERY_EXPENSIVE:'€€€€'})[p] || '';
const photoUrl = (name, w = 400) => name ? `https://places.googleapis.com/v1/${name}/media?maxWidthPx=${w}&key=${KEY}` : '';
const gmapsPlace = p => p.uri || `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.n)}&query=${p.ll[0]},${p.ll[1]}`;
const gmapsDir = (a, b) => `https://www.google.com/maps/dir/?api=1&origin=${a[0]},${a[1]}&destination=${b[0]},${b[1]}&travelmode=transit`;

async function gapi(url, body, mask, method = 'POST') {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': KEY, 'X-Goog-FieldMask': mask }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const m = j.error?.message || ('HTTP ' + r.status); toast('Google: ' + m, 7000); throw new Error(m); }
  return j;
}

/* ---------- Places (New) ---------- */
const PFIELDS = 'id,displayName,formattedAddress,location,rating,userRatingCount,priceLevel,primaryTypeDisplayName,currentOpeningHours.openNow,photos,googleMapsUri,editorialSummary';
function fromGoogle(g) {
  return { id: 'G' + g.id, gid: g.id, n: g.displayName?.text || 'Place', ll: [g.location.latitude, g.location.longitude], src: 'google',
    addr: g.formattedAddress, rating: g.rating, count: g.userRatingCount, price: g.priceLevel, type: g.primaryTypeDisplayName?.text,
    open: g.currentOpeningHours?.openNow, photo: g.photos?.[0]?.name, uri: g.googleMapsUri, d: g.editorialSummary?.text || '' };
}
/* Search area: results are restricted to this rectangle (a city, town, region or postcode, or the current map view) */
const MILAN = { name: 'Milan', vp: { low: { latitude: 45.386, longitude: 9.04 }, high: { latitude: 45.536, longitude: 9.278 } } };
if (!U.area) U.area = MILAN;
const AREA_CHIPS = ['Milan', 'Como', 'Bergamo', 'Monza'];
function areaRect() {
  if (U.area.view && map?.getBounds()) { const b = map.getBounds(), sw = b.getSouthWest(), ne = b.getNorthEast();
    return { low: { latitude: sw.lat(), longitude: sw.lng() }, high: { latitude: ne.lat(), longitude: ne.lng() } }; }
  return U.area.vp;
}
async function setArea(q) {
  if (q === 'view') { U.area = { name: 'This map view', view: true }; save(); render(); if (lastQuery) doSearch(lastQuery); return; }
  if (q.toLowerCase() === 'milan') { U.area = MILAN; }
  else {
    try {
      const j = await gapi('https://places.googleapis.com/v1/places:searchText', { textQuery: q, maxResultCount: 1 }, 'places.displayName,places.viewport,places.location,places.types');
      const g = j.places?.[0]; if (!g) return toast('Couldn’t find “' + q + '”');
      const region = (g.types || []).some(t => /locality|postal_code|administrative_area|sublocality|neighborhood|country|colloquial_area|natural_feature/.test(t));
      let vp = region ? g.viewport : null;
      if (!vp) { const d = 0.03; vp = { low: { latitude: g.location.latitude - d, longitude: g.location.longitude - d }, high: { latitude: g.location.latitude + d, longitude: g.location.longitude + d } }; }
      U.area = { name: region ? (g.displayName?.text || q) : q, vp };
    } catch (e) { return; }
  }
  save();
  if (map) map.fitBounds(new google.maps.LatLngBounds({ lat: U.area.vp.low.latitude, lng: U.area.vp.low.longitude }, { lat: U.area.vp.high.latitude, lng: U.area.vp.high.longitude }));
  results = []; drawMarkers(); render(); toast('Searching in ' + U.area.name);
  if (lastQuery) doSearch(lastQuery);
}
async function searchPlaces(q, opts = {}) {
  const body = { textQuery: q, maxResultCount: 15 };
  if (opts.anywhere) { const c = map.getCenter(); body.locationBias = { circle: { center: { latitude: c.lat(), longitude: c.lng() }, radius: 20000 } }; }
  else body.locationRestriction = { rectangle: areaRect() };
  if (opts.openNow) body.openNow = true;
  if (opts.minRating) body.minRating = opts.minRating;
  const j = await gapi('https://places.googleapis.com/v1/places:searchText', body, PFIELDS.split(',').map(f => 'places.' + f).join(','));
  return (j.places || []).map(fromGoogle);
}
const DC = JSON.parse(localStorage.getItem(LS + '-details') || '{}');
const DFIELDS = 'rating,userRatingCount,priceLevel,primaryTypeDisplayName,currentOpeningHours,regularOpeningHours.weekdayDescriptions,photos,googleMapsUri,websiteUri,editorialSummary,formattedAddress';
function keepDetails(gid, j) { DC[gid] = { ...j, _t: Date.now() }; const ks = Object.keys(DC); if (ks.length > 300) delete DC[ks[0]]; try { localStorage.setItem(LS + '-details', JSON.stringify(DC)); } catch (e) {} }
const freshDC = gid => DC[gid] && Date.now() - DC[gid]._t < 3 * 864e5 ? DC[gid] : null;
async function placeDetails(p) {
  if (p._details) return p._details;
  if (p.gid && freshDC(p.gid)) return p._details = freshDC(p.gid);
  if (!p.gid) { // guide place: find it on Google once
    const cached = U.saved[p.id]?.gid;
    if (cached) p.gid = cached;
    else {
      const body = { textQuery: p.n, maxResultCount: 1, locationBias: { circle: { center: { latitude: p.ll[0], longitude: p.ll[1] }, radius: 400 } } };
      const j = await gapi('https://places.googleapis.com/v1/places:searchText', body, 'places.id,places.location');
      const g = j.places?.[0]; if (!g || km(p.ll, [g.location.latitude, g.location.longitude]) > 1.5) return null;
      p.gid = g.id;
    }
  }
  const j = await gapi('https://places.googleapis.com/v1/places/' + p.gid, null, DFIELDS, 'GET');
  keepDetails(p.gid, j);
  Object.assign(p, { rating: j.rating, count: j.userRatingCount, price: j.priceLevel, type: p.type || j.primaryTypeDisplayName?.text,
    open: j.currentOpeningHours?.openNow, photo: p.photo || j.photos?.[0]?.name, uri: j.googleMapsUri, addr: p.addr || j.formattedAddress });
  if (U.saved[p.id]) { Object.assign(U.saved[p.id], slim(p)); save(); }
  return p._details = j;
}

/* ---------- Routes (transit) with cache ---------- */
const RC = JSON.parse(localStorage.getItem(LS + '-routes') || '{}');
const rkey = (a, b) => a.map(x => x.toFixed(4)).join(',') + '>' + b.map(x => x.toFixed(4)).join(',');
const inflight = {};
function departIso() {
  const now = new Date(), from = new Date(CONFIG.TRIP.from + 'T10:00:00' + CONFIG.TRIP.tz), to = new Date(CONFIG.TRIP.to + 'T22:00:00' + CONFIG.TRIP.tz);
  return now < from ? from.toISOString() : now > to ? null : null;
}
async function route(a, b) {
  const k = rkey(a, b);
  if (RC[k]) return RC[k];
  if (inflight[k]) return inflight[k];
  return inflight[k] = (async () => {
    const mask = 'routes.duration,routes.distanceMeters,routes.polyline.encodedPolyline,routes.legs.steps.travelMode,routes.legs.steps.staticDuration,routes.legs.steps.polyline.encodedPolyline,routes.legs.steps.transitDetails.transitLine,routes.legs.steps.transitDetails.stopDetails,routes.legs.steps.transitDetails.stopCount';
    const ll = x => ({ location: { latLng: { latitude: x[0], longitude: x[1] } } });
    let res = null;
    const d = km(a, b);
    if (d > 0.9) {
      const body = { origin: ll(a), destination: ll(b), travelMode: 'TRANSIT' };
      const dep = departIso(); if (dep) body.departureTime = dep;
      try { res = (await gapi('https://routes.googleapis.com/directions/v2:computeRoutes', body, mask)).routes?.[0]; } catch (e) {}
    }
    let walkOnly = false;
    if (!res) { walkOnly = true; try { res = (await gapi('https://routes.googleapis.com/directions/v2:computeRoutes', { origin: ll(a), destination: ll(b), travelMode: 'WALK' }, mask)).routes?.[0]; } catch (e) {} }
    if (!res) { delete inflight[k]; return null; }
    const mins = Math.round(parseInt(res.duration) / 60);
    const steps = [];
    for (const s of res.legs?.[0]?.steps || []) {
      const sec = parseInt(s.staticDuration || '0');
      if (s.travelMode === 'TRANSIT' && s.transitDetails) {
        const L = s.transitDetails.transitLine || {};
        steps.push({ m: 'T', l: L.nameShort || L.name || L.vehicle?.name?.text || 'Transit', c: L.color || '#555', tc: L.textColor || '#fff',
          v: L.vehicle?.type || '', from: s.transitDetails.stopDetails?.departureStop?.name, to: s.transitDetails.stopDetails?.arrivalStop?.name,
          stops: s.transitDetails.stopCount, sec, p: s.polyline?.encodedPolyline });
      } else {
        const last = steps[steps.length - 1];
        if (last && last.m === 'W') { last.sec += sec; last.p.push(s.polyline?.encodedPolyline); }
        else steps.push({ m: 'W', sec, p: [s.polyline?.encodedPolyline] });
      }
    }
    const out = { mins, walkOnly: walkOnly || !steps.some(s => s.m === 'T'), steps, poly: res.polyline?.encodedPolyline, km: (res.distanceMeters || 0) / 1000 };
    RC[k] = out; try { localStorage.setItem(LS + '-routes', JSON.stringify(RC)); } catch (e) {}
    return out;
  })();
}
const cachedRoute = (a, b) => RC[rkey(a, b)];
function stepsHtml(r) {
  if (!r) return '<span class="muted small">No route found</span>';
  return r.steps.map(s => s.m === 'W' ? (s.sec > 60 ? `<span class="walk">🚶 ${Math.round(s.sec/60)}</span>` : '')
    : `<span class="line" style="background:${esc(s.c)};color:${esc(s.tc)}">${vIcon(s.v)} ${esc(s.l)}</span>`).join('<span class="walk">›</span>');
}
const vIcon = v => /SUBWAY|METRO/.test(v) ? 'Ⓜ' : /TRAM|LIGHT/.test(v) ? '🚋' : /BUS/.test(v) ? '🚌' : /RAIL|TRAIN/.test(v) ? '🚆' : /FERRY/.test(v) ? '⛴' : /FUNICULAR|CABLE|GONDOLA/.test(v) ? '🚠' : '';

/* ---------- map ---------- */
let map, AM, transit, markers = {}, lines = [];
/* HTML markers drawn with an OverlayView, so the map can use a custom JSON style */
function makeHtmlMarker() {
  return class extends google.maps.OverlayView {
    constructor({ map, position, content, zIndex, title }) {
      super(); this.position = new google.maps.LatLng(position); this.content = content; this._z = zIndex || 0;
      content.style.position = 'absolute'; content.style.zIndex = this._z; if (title) content.title = '';
      content.addEventListener('click', e => { e.stopPropagation(); this._click?.(); });
      google.maps.OverlayView.preventMapHitsAndGesturesFrom(content);
      this.setMap(map);
    }
    addEventListener(ev, fn) { if (ev === 'gmp-click') this._click = fn; }
    setZ(z) { this._z = z; this.content.style.zIndex = z; }
    onAdd() { this.getPanes().overlayMouseTarget.appendChild(this.content); }
    draw() { const p = this.getProjection().fromLatLngToDivPixel(this.position); if (!p) return; this.content.style.left = p.x + 'px'; this.content.style.top = p.y + 'px'; }
    onRemove() { this.content.remove(); }
  };
}
window.initMap = async function () {
  const { Map } = await google.maps.importLibrary('maps');
  await google.maps.importLibrary('geometry');
  AM = makeHtmlMarker();
  map = new Map($('#map'), { center: { lat: CONFIG.START.lat, lng: CONFIG.START.lng }, zoom: CONFIG.START.zoom, styles: window.MAP_STYLE || [],
    clickableIcons: true, streetViewControl: false, mapTypeControl: true, fullscreenControl: false, gestureHandling: 'greedy' });
  map.addListener('rightclick', e => dropPin([e.latLng.lat(), e.latLng.lng()]));
  map.addListener('click', e => { if (e.placeId) { e.stop(); openGooglePlace(e.placeId); return; } if (sel) closeDetail(); });
  transit = new google.maps.TransitLayer(); if (U.transit === true) transit.setMap(map);
  const tb = document.createElement('button'); tb.className = 'mapbtn' + (U.transit === true ? ' on' : ''); tb.textContent = 'Ⓜ Transit lines';
  tb.onclick = () => { U.transit = U.transit !== true; transit.setMap(U.transit ? map : null); tb.classList.toggle('on', U.transit); save(); };
  map.controls[google.maps.ControlPosition.TOP_LEFT].push(tb);
  drawMarkers(); render();
};
function mkEl(p, kind, label) {
  const el = document.createElement('div');
  el.className = 'mk ' + kind;
  const col = kind === 'flat' ? p.c : catOf(p)[1];
  el.innerHTML = `<div class="pin" style="background:${esc(col)}">${kind === 'flat' ? '⌂' : kind === 'saved' ? '★' : kind === 'res' ? label : ''}</div><div class="lbl">${esc(p.n)}</div>`;
  el.addEventListener('mouseenter', () => setHover(p.id, true));
  el.addEventListener('mouseleave', () => setHover(null, true));
  return el;
}
function drawMarkers() {
  if (!map) return;
  Object.values(markers).forEach(m => m.setMap(null)); markers = {};
  const add = (p, kind, label, z) => {
    if (markers[p.id]) return;
    const m = new AM({ map, position: { lat: p.ll[0], lng: p.ll[1] }, content: mkEl(p, kind, label), zIndex: z, title: p.n });
    m.addEventListener('gmp-click', () => kind === 'flat' ? selectFlat(p.id) : openDetail(p.id));
    markers[p.id] = m;
  };
  U.flats.forEach(f => add(f, 'flat', '', 1000));
  if (sel && P[sel] && !markers[sel]) add(P[sel], U.saved[sel] ? 'saved' : 'res', '•', 900);
  Object.keys(U.saved).forEach(id => P[id] && add(P[id], 'saved', '', 800));
  results.forEach((p, i) => add(p, 'res', i + 1, 700));
  U.flats.forEach(f => markers[f.id].content.classList.toggle('dim', U.active !== 'all' && U.active !== f.id));
}
function setHover(id, fromMap) {
  if (hover && markers[hover]) markers[hover].content.classList.remove('hl');
  document.querySelectorAll('.card.hl').forEach(c => c.classList.remove('hl'));
  hover = id;
  if (id && markers[id]) { markers[id].content.classList.add('hl'); markers[id].setZ(2000); }
  if (id && fromMap) {
    const els = document.querySelectorAll(`#body .card[data-id="${CSS.escape(id)}"], #body [data-stop="${CSS.escape(id)}"], #body tr[data-open="${CSS.escape(id)}"]`);
    els.forEach(c => c.classList.add('hl'));
    if (els[0]) els[0].scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  if (!sel) { clearTimeout(setHover.t); if (!id) { clearLines(); return; } previewRoutes(id, true); setHover.t = setTimeout(() => previewRoutes(id), 250); }
}
/* hover preview: route lines + times on the marker label (cached after first fetch) */
async function previewRoutes(id, cacheOnly) {
  const p = P[id]; if (!p || !map) return;
  const fl = flatsOn();
  const rs = cacheOnly ? fl.map(f => cachedRoute(f.ll, p.ll)) : await Promise.all(fl.map(f => route(f.ll, p.ll)));
  if (hover !== id || sel) return;
  if (rs.every(r => !r)) return;
  const best = Math.min(...rs.map(r => r ? r.mins : 1e9));
  clearLines(); rs.forEach((r, k) => drawRoute(r, fl[k], r && r.mins === best));
  const lbl = markers[id]?.content.querySelector('.lbl');
  if (lbl) lbl.innerHTML = `${esc(p.n)}<div style="font-weight:500;margin-top:3px">${fl.map((f, k) => rs[k] ? `<span style="color:${rs[k].mins === best && fl.length > 1 ? '#047857' : '#444'}"><span class="dot" style="display:inline-block;width:8px;height:8px;background:${f.c}"></span> ${fmtMin(rs[k].mins)}</span>` : '').join(' &nbsp; ')}</div>`;
  document.querySelectorAll(`.card[data-id="${CSS.escape(id)}"] .times`).forEach(el => el.innerHTML = timesHtml(p));
}
function timesHtml(p) {
  const fl = flatsOn(); const rs = fl.map(f => cachedRoute(f.ll, p.ll)); if (rs.every(r => !r)) return '';
  const best = Math.min(...rs.map(r => r ? r.mins : 1e9));
  return (fl.length === 1 ? '🚇 ' : '') + fl.map((f, k) => rs[k] ? `<span style="margin-right:8px;${rs[k].mins === best && fl.length > 1 ? 'color:#047857;font-weight:600' : ''}"><span class="dot" style="display:inline-block;width:8px;height:8px;background:${f.c}"></span> ${fmtMin(rs[k].mins)}${fl.length === 1 ? ' from ' + esc(f.n) : ''}</span>` : '').join('');
}
/* work out transit times for the cards in the list (cached, 3 at a time) */
let timesRun = 0;
async function fillTimes() {
  const run = ++timesRun, fl = flatsOn();
  const ids = [...document.querySelectorAll('#body .card[data-id]')].map(c => c.dataset.id).slice(0, 20);
  const jobs = []; ids.forEach(id => fl.forEach(f => { if (P[id] && !cachedRoute(f.ll, P[id].ll)) jobs.push([f, id]); }));
  const paint = id => document.querySelectorAll(`#body .card[data-id="${CSS.escape(id)}"]`).forEach(c => { c.querySelector('.times').innerHTML = timesHtml(P[id]); const m = c.querySelectorAll('.m')[1]; if (m) m.innerHTML = m.innerHTML.replace(/ · [\d.,]+ k?m from .*$/, ''); });
  ids.forEach(paint);
  let i = 0;
  const worker = async () => { while (i < jobs.length && run === timesRun) { const [f, id] = jobs[i++]; await route(f.ll, P[id].ll); if (run === timesRun) paint(id); } };
  await Promise.all([worker(), worker(), worker()]);
  if (run === timesRun && filt.sort === 'time' && U.tab === 'explore' && jobs.length) render();
}
const bestMins = p => Math.min(...flatsOn().map(f => cachedRoute(f.ll, p.ll)?.mins ?? 1e9));
function clearLines() { lines.forEach(l => l.setMap(null)); lines = []; }
function drawRoute(r, flat, best) {
  if (!r) return;
  const dec = s => s ? google.maps.geometry.encoding.decodePath(s) : [];
  const single = U.active !== 'all';
  for (const s of r.steps) {
    if (s.m === 'W') s.p.forEach(pp => lines.push(new google.maps.Polyline({ map, path: dec(pp), strokeOpacity: 0, zIndex: 5,
      icons: [{ icon: { path: 'M 0,-1 0,1', strokeOpacity: .9, strokeColor: single ? '#555' : flat.c, scale: 3 }, offset: '0', repeat: '10px' }] })));
    else lines.push(new google.maps.Polyline({ map, path: dec(s.p), strokeColor: single ? s.c : flat.c, strokeWeight: best ? 6 : 4, strokeOpacity: best ? .95 : .6, zIndex: best ? 10 : 6 }));
  }
}

/* ---------- panel rendering ---------- */
function render() {
  document.querySelectorAll('.tabs button').forEach(b => { b.classList.toggle('on', b.dataset.tab === U.tab); if (b.dataset.tab === 'saved') b.textContent = 'Saved' + (Object.keys(U.saved).length ? ` (${Object.keys(U.saved).length})` : ''); });
  $('#base').innerHTML = baseHtml();
  const B = $('#body');
  B.innerHTML = U.tab === 'saved' ? savedHtml() : U.tab === 'explore' ? exploreHtml() : planHtml();
  if (U.tab === 'saved') fillCompare();
  if (U.tab === 'plan') fillLegs();
  if (U.tab !== 'plan') fillTimes();
  save();
}
document.querySelector('.tabs').addEventListener('click', e => { const t = e.target.dataset.tab; if (t) { U.tab = t; render(); } });

function slim(p) { const { _details, ...rest } = p; return rest; }
function isSaved(id) { return !!U.saved[id]; }
function toggleSave(id) {
  if (U.saved[id]) { delete U.saved[id]; DAYS.forEach(d => U.plan[d] = U.plan[d].filter(x => x !== id)); toast('Removed from saved'); }
  else { U.saved[id] = slim(P[id]); toast('Saved ★'); }
  save(); drawMarkers(); render(); if (sel === id) openDetail(id);
}
function cardHtml(p, extra = '') {
  const [cn, cc] = catOf(p);
  const img = p.photo ? `<img loading="lazy" src="${photoUrl(p.photo, 160)}" alt="">` : `<div class="ph" style="background:${cc}22;color:${cc}">●</div>`;
  const near = flatsOn()[0]; const d = near ? fmtKm(km(near.ll, p.ll)) : '';
  const meta = [p.rating ? `<span class="star">★</span> ${p.rating}${p.count ? ` (${p.count.toLocaleString()})` : ''}` : '', priceTxt(p.price), p.type || (p.src === 'guide' ? cn : ''),
    p.open === true ? '<span style="color:#047857">Open</span>' : p.open === false ? '<span style="color:#b91c1c">Closed</span>' : ''].filter(Boolean).join(' · ');
  return `<div class="card" data-id="${esc(p.id)}" draggable="${U.tab === 'plan'}">${img}<div class="grow"><div class="t">${esc(p.n)}</div>
    <div class="m">${meta}</div><div class="m">${esc((p.d || p.addr || '').slice(0, 90))}${(p.d || p.addr || '').length > 90 ? '…' : ''}${d && !timesHtml(p) ? ` · ${d} from ${esc(near.n)}` : ''}</div><div class="m times">${timesHtml(p)}</div>${extra}</div>
    <button class="savebtn ${isSaved(p.id) ? 'on' : ''}" data-save="${esc(p.id)}" title="Save">${isSaved(p.id) ? '★' : '☆'}</button></div>`;
}

/* Stays */
/* Base switcher: where times and routes are measured from */
let addingBase = false;
function baseHtml() {
  const act = U.flats.find(f => f.id === U.active);
  return `<div class="basebar"><span class="small muted">🏠 Times from</span>
    ${U.flats.map(f => `<button class="bchip ${U.active === f.id ? 'on' : ''}" data-flat="${f.id}" title="${esc(f.sub || '')}"><span class="dot" style="background:${f.c}"></span>${esc(f.n)}</button>`).join('')}
    ${U.flats.length > 1 ? `<button class="bchip ${U.active === 'all' ? 'on' : ''}" data-flat="all" title="Show times from every base">⇄ Compare</button>` : ''}
    <button class="bchip add" id="addbase" title="Add a hotel, flat, home or work">＋</button></div>
  ${act && (act.link || U.flats.length > 1) ? `<div class="basemeta small muted">${esc(act.sub || '')}${act.link ? ` · <a href="${esc(act.link)}" target="_blank">Listing ↗</a>` : ''}${U.flats.length > 1 ? ` · <a href="#" data-delflat="${act.id}">Remove</a>` : ''}</div>` : ''}
  ${addingBase ? `<form id="bform" class="row" style="margin-top:8px"><input id="flatq" type="search" placeholder="Hotel, address or postcode, any city" class="grow" autofocus><button class="btn dark" id="flatgo">Add</button></form>
    <div class="small muted" style="margin-top:4px">Or right-click the map to drop a pin, then “Use as a base”.</div>` : ''}`;
}
function savedHtml() {
  const saved = Object.keys(U.saved);
  if (!saved.length) return '<div class="empty">Nothing saved yet. Tap ☆ on any place in Explore or on the map.</div>';
  const cmp = U.flats.length > 1 ? `<details class="cmpbox" ${U.active === 'all' ? 'open' : ''}><summary><b>Compare bases</b> · door-to-door by public transport</summary>
   <table class="cmp"><thead><tr><th>Place</th>${U.flats.map(f => `<th><span class="dot" style="display:inline-block;background:${f.c}"></span> ${esc(f.n)}</th>`).join('')}</tr></thead>
   <tbody>${saved.map(id => `<tr data-open="${esc(id)}"><td>${esc(P[id]?.n)}</td>${U.flats.map(f => `<td data-c="${f.id}|${esc(id)}">…</td>`).join('')}</tr>`).join('')}</tbody>
   <tfoot><tr><td><b>Average</b></td>${U.flats.map(f => `<td data-avg="${f.id}">…</td>`).join('')}</tr></tfoot></table>
   <p class="small muted">Green = fastest base for each place.</p></details>` : '';
  return cmp + `<h3>${saved.length} saved place${saved.length === 1 ? '' : 's'}</h3>` + saved.map(id => cardHtml(P[id])).join('');
}
async function fillCompare() {
  const ids = Object.keys(U.saved); const tot = {};
  const jobs = [];
  for (const id of ids) for (const f of U.flats) jobs.push([f, id]);
  let i = 0;
  const worker = async () => { while (i < jobs.length) { const [f, id] = jobs[i++]; const r = await route(f.ll, P[id].ll); const td = document.querySelector(`td[data-c="${f.id}|${CSS.escape(id)}"]`); if (td) td.textContent = r ? fmtMin(r.mins) : '—'; tot[f.id] = (tot[f.id] || []); if (r) tot[f.id].push(r.mins); } };
  await Promise.all([worker(), worker(), worker()]);
  if (U.tab !== 'saved') return;
  for (const id of ids) { const ms = U.flats.map(f => cachedRoute(f.ll, P[id].ll)?.mins ?? 1e9); const best = Math.min(...ms);
    U.flats.forEach((f, k) => { const td = document.querySelector(`td[data-c="${f.id}|${CSS.escape(id)}"]`); if (td) td.classList.toggle('best', ms[k] === best && U.flats.length > 1); }); }
  const avgs = U.flats.map(f => tot[f.id]?.length ? Math.round(tot[f.id].reduce((a, b) => a + b, 0) / tot[f.id].length) : null);
  const bestAvg = Math.min(...avgs.filter(x => x != null));
  U.flats.forEach((f, k) => { const td = document.querySelector(`td[data-avg="${f.id}"]`); if (td) { td.textContent = fmtMin(avgs[k]); td.classList.toggle('best', avgs[k] === bestAvg && U.flats.length > 1); } });
}
function selectFlat(id) { U.active = id; drawMarkers(); render(); if (sel) openDetail(sel); }

/* Explore */
const IDEAS = ['Aperitivo', 'Cocktail bars', 'Gay bars', 'Clubs', 'Vintage shops', 'Streetwear', 'Pizza', 'Trattoria', 'Coffee', 'Brunch', 'Museums', 'Christmas markets'];
let filt = { openNow: false, minRating: 0, sort: 'relevance' };
function exploreHtml() {
  let list = '';
  {
    let r = results.filter(p => !filt.minRating || (p.rating || 0) >= filt.minRating);
    const ref = flatsOn()[0]?.ll || [map?.getCenter().lat(), map?.getCenter().lng()];
    if (filt.sort === 'rating') r = [...r].sort((a, b) => (b.rating || 0) - (a.rating || 0));
    if (filt.sort === 'distance') r = [...r].sort((a, b) => km(ref, a.ll) - km(ref, b.ll));
    if (filt.sort === 'time') r = [...r].sort((a, b) => bestMins(a) - bestMins(b));
    list = r.length ? r.map(p => cardHtml(p)).join('') : `<div class="empty">${lastQuery ? 'No results for “' + esc(lastQuery) + '” in ' + esc(U.area.name) + '. Try a wider area.' : 'Pick an area above, then search for anything: a bar, a shop, a market…'}</div>`;
  }
  return `<form id="aform" class="area"><span class="pinico">📍</span><input id="aq" type="search" placeholder="City, town, region or postcode" value="${esc(U.area.name)}" class="grow" onfocus="this.select()">
    <button type="button" class="btn sm" data-area="view" title="Search only what's on the map">Map view</button></form>
  <div class="chips" style="margin:6px 0 10px">${AREA_CHIPS.map(a => `<span class="chip sm ${U.area.name === a ? 'on' : ''}" data-area="${a}">${a}</span>`).join('')}</div>
  <form id="sform" class="row"><input id="q" type="search" placeholder="Search in ${esc(U.area.name)}…" value="${esc(lastQuery)}" class="grow"><button class="btn dark">Search</button></form>
  <div class="chips">${IDEAS.map(x => `<span class="chip" data-idea="${x}">${x}</span>`).join('')}</div>
  <div class="row small"><label class="row" style="gap:5px"><input type="checkbox" id="fopen" ${filt.openNow ? 'checked' : ''}> Open now</label>
    <select id="frate" style="width:auto"><option value="0">Any rating</option><option value="4" ${filt.minRating == 4 ? 'selected' : ''}>4.0+</option><option value="4.5" ${filt.minRating == 4.5 ? 'selected' : ''}>4.5+</option></select>
    <select id="fsort" style="width:auto"><option value="relevance">Best match</option><option value="rating" ${filt.sort === 'rating' ? 'selected' : ''}>Top rated</option><option value="time" ${filt.sort === 'time' ? 'selected' : ''}>Quickest from base</option></select></div>
  ${results.length ? `<h3>${results.length} results</h3>` : ''}${list}
  <p class="small muted" style="margin-top:14px">Right-click (or long-press) the map to drop a pin anywhere.</p>`;
}
async function doSearch(q) {
  if (!q) return; lastQuery = q; U.tab = 'explore'; render(); toast('Searching…', 1200);
  try {
    results = await searchPlaces(q, { openNow: filt.openNow, minRating: filt.minRating || undefined });
    results.forEach(p => P[p.id] = Object.assign(P[p.id] || {}, p));
    results = results.map(p => P[p.id]);
    drawMarkers(); render();
    if (results.length) { const b = new google.maps.LatLngBounds(); results.forEach(p => b.extend({ lat: p.ll[0], lng: p.ll[1] })); const vb = map.getBounds(); const seen = vb ? results.filter(p => vb.contains({ lat: p.ll[0], lng: p.ll[1] })).length : 0;
      if (seen < Math.ceil(results.length / 2)) { if (results.length > 1) map.fitBounds(b, { left: 20, right: 20, top: 40, bottom: 40 }); else map.panTo(b.getCenter()); } }
  } catch (e) {}
}

/* Plan days */
function planHtml() {
  const stops = U.plan[U.day].filter(id => P[id]);
  const home = flatsOn()[0] || U.flats[0];
  const tray = Object.keys(U.saved).filter(id => !stops.includes(id));
  return `<div class="days">${DAYS.map(d => { const [a, b] = dayLabel(d); return `<div class="day ${d === U.day ? 'on' : ''}" data-day="${d}"><b>${a} ${b.split(' ')[0]}</b><span>${U.plan[d].length} stop${U.plan[d].length === 1 ? '' : 's'}</span></div>`; }).join('')}</div>
  <div class="row" style="margin-top:12px"><b class="grow">${dayLabel(U.day).join(' ')}</b>
    <button class="btn sm" id="optim" title="Reorder for the shortest trip">Shortest order</button>
    <a class="btn sm" target="_blank" href="${dayLink(home, stops)}">Open in Google Maps</a></div>
  <div class="tl" id="tl">
    <div class="stop home"><span class="dot" style="background:${home.c}"></span><div class="grow"><b>Start at ${esc(home.n)}</b></div></div>
    ${stops.map((id, i) => `<div class="leg" data-leg="${i}">…</div><div class="stop" draggable="true" data-stop="${esc(id)}"><span class="n">${i + 1}</span><div class="grow"><b>${esc(P[id].n)}</b><div class="small muted">${esc(P[id].type || catOf(P[id])[0])}</div></div>
      <button class="btn sm" data-up="${i}" title="Move up">↑</button><button class="btn sm" data-rm="${esc(id)}" title="Remove">✕</button></div>`).join('')}
    ${stops.length ? `<div class="leg" data-leg="${stops.length}">…</div>` : '<div class="empty" style="margin:8px 0">Drag saved places here, or tap + below.</div>'}
    <div class="stop home"><span class="dot" style="background:${home.c}"></span><div class="grow"><b>Back to ${esc(home.n)}</b></div></div>
  </div>
  <h3>Saved places</h3>
  <div class="tray">${tray.length ? tray.map(id => cardHtml(P[id], `<button class="btn sm" style="margin-top:5px" data-add="${esc(id)}">+ Add to ${dayLabel(U.day)[0]}</button>`)).join('') : '<div class="empty">Save places with ☆ in Explore to plan them here.</div>'}</div>
  <p class="small muted">Drag a stop onto another day to move it.</p>`;
}
function dayLink(home, stops) {
  const pts = [home.ll, ...stops.map(id => P[id].ll), home.ll].map(x => x.join(','));
  return 'https://www.google.com/maps/dir/' + pts.join('/');
}
async function fillLegs() {
  const stops = U.plan[U.day].filter(id => P[id]); const home = flatsOn()[0] || U.flats[0];
  const pts = [home.ll, ...stops.map(id => P[id].ll), home.ll];
  for (let i = 0; i < pts.length - 1; i++) {
    route(pts[i], pts[i + 1]).then(r => { const el = document.querySelector(`.leg[data-leg="${i}"]`); if (el) el.innerHTML = r ? `${fmtMin(r.mins)} &nbsp;${stepsHtml(r)}` : 'No route'; });
  }
}
function optimise() {
  const home = (flatsOn()[0] || U.flats[0]).ll; let left = [...U.plan[U.day]], cur = home, out = [];
  while (left.length) { left.sort((a, b) => km(cur, P[a].ll) - km(cur, P[b].ll)); const n = left.shift(); out.push(n); cur = P[n].ll; }
  U.plan[U.day] = out; render(); toast('Reordered for the shortest trip');
}
function addToDay(id, day = U.day) { DAYS.forEach(d => U.plan[d] = U.plan[d].filter(x => x !== id)); if (!U.saved[id]) U.saved[id] = slim(P[id]); U.plan[day].push(id); save(); drawMarkers(); render(); }

/* drag and drop (plan) */
let dragId = null;
document.addEventListener('dragstart', e => { const el = e.target.closest('[data-stop],.tray .card'); if (!el) return; dragId = el.dataset.stop || el.dataset.id; el.classList.add('dragging'); e.dataTransfer.setData('text/plain', dragId); e.dataTransfer.effectAllowed = 'move'; });
document.addEventListener('dragend', () => { document.querySelectorAll('.dragging,.drop').forEach(x => x.classList.remove('dragging', 'drop')); document.querySelectorAll('.ins').forEach(x => x.remove()); dragId = null; });
document.addEventListener('dragover', e => {
  if (!dragId) return;
  const day = e.target.closest('.day'); document.querySelectorAll('.day.drop').forEach(x => x.classList.remove('drop'));
  if (day) { e.preventDefault(); day.classList.add('drop'); return; }
  const tl = e.target.closest('#tl'); if (!tl) return; e.preventDefault();
  document.querySelectorAll('.ins').forEach(x => x.remove());
  const stops = [...tl.querySelectorAll('[data-stop]')]; const after = stops.find(s => e.clientY < s.getBoundingClientRect().top + s.offsetHeight / 2);
  const ins = document.createElement('div'); ins.className = 'ins';
  if (after) after.before(ins); else (stops.length ? stops[stops.length - 1].after(ins) : tl.lastElementChild.before(ins));
});
document.addEventListener('drop', e => {
  if (!dragId) return; e.preventDefault(); const id = dragId;
  const day = e.target.closest('.day');
  if (day) { addToDay(id, day.dataset.day); toast('Moved to ' + dayLabel(day.dataset.day).join(' ')); return; }
  const tl = e.target.closest('#tl'); if (!tl) return;
  const order = []; let placed = false;
  for (const el of tl.children) { if (el.classList.contains('ins')) { order.push(id); placed = true; } else if (el.dataset.stop && el.dataset.stop !== id) order.push(el.dataset.stop); }
  if (!placed) order.push(id);
  DAYS.forEach(d => U.plan[d] = U.plan[d].filter(x => x !== id));
  if (!U.saved[id]) U.saved[id] = slim(P[id]);
  U.plan[U.day] = order; save(); drawMarkers(); render();
});

/* ---------- detail ---------- */
async function openDetail(id) {
  const p = P[id]; if (!p) return; sel = id;
  const D = $('#detail'); D.hidden = false;
  if (!markers[id]) drawMarkers();
  const paint = (det) => {
    const [cn, cc] = catOf(p);
    const fl = flatsOn();
    const rs = fl.map(f => cachedRoute(f.ll, p.ll)); const best = Math.min(...rs.map(r => r ? r.mins : 1e9));
    const revs = (det?.reviews || []).slice(0, 4);
    D.innerHTML = `<button class="x" id="dx">✕</button>${p.photo ? `<img class="hero" src="${photoUrl(p.photo, 800)}" alt="">` : `<div class="hero" style="background:${cc}22"></div>`}
    <div class="in"><h2>${esc(p.n)}</h2>
    <div class="small muted">${[p.rating ? `<span class="star">★</span> ${p.rating} (${(p.count || 0).toLocaleString()} Google reviews)` : '', priceTxt(p.price), p.type || cn,
      p.open === true ? '<span style="color:#047857">Open now</span>' : p.open === false ? '<span style="color:#b91c1c">Closed now</span>' : ''].filter(Boolean).join(' · ')}</div>
    ${p.addr ? `<div class="small muted" style="margin-top:4px">${esc(p.addr)}</div>` : ''}
    ${p.d ? `<p>${esc(p.d)}</p>` : ''}${p.t ? `<p class="small" style="background:#fff8e6;padding:8px 10px;border-radius:9px">💡 ${esc(p.t)}</p>` : ''}
    ${det?.editorialSummary?.text && det.editorialSummary.text !== p.d ? `<p class="small muted">${esc(det.editorialSummary.text)}</p>` : ''}
    <div class="row" style="flex-wrap:wrap;margin:10px 0 14px">
      <button class="btn ${isSaved(id) ? '' : 'dark'}" data-save="${esc(id)}">${isSaved(id) ? '★ Saved' : '☆ Save'}</button>
      <select id="addday" class="btn" style="width:auto"><option value="">+ Add to day…</option>${DAYS.map(d => `<option value="${d}">${dayLabel(d).join(' ')}</option>`).join('')}</select>
      <a class="btn" target="_blank" href="${esc(gmapsPlace(p))}">Google Maps</a>
      ${p.link ? `<a class="btn" target="_blank" href="${esc(p.link[1])}">${esc(p.link[0])}</a>` : ''}${det?.websiteUri ? `<a class="btn" target="_blank" href="${esc(det.websiteUri)}">Website</a>` : ''}</div>
    <h3>Getting there</h3>
    ${fl.map((f, k) => { const r = rs[k]; return `<div class="route ${r && r.mins === best && fl.length > 1 ? 'best' : ''}"><div class="h"><span><span class="dot" style="display:inline-block;background:${f.c}"></span> From ${esc(f.n)}</span><span>${r ? fmtMin(r.mins) : '…'}</span></div>
      <div>${r ? stepsHtml(r) : '<span class="muted small">Working it out…</span>'}</div>
      ${r ? `<div class="small muted" style="margin-top:5px">${r.steps.filter(s => s.m === 'T').map(s => `${esc(s.l)}: ${esc(s.from)} → ${esc(s.to)}${s.stops ? ` (${s.stops} stops)` : ''}`).join('<br>')}</div>` : ''}
      <a class="small" target="_blank" href="${gmapsDir(f.ll, p.ll)}">Directions in Google Maps ↗</a></div>`; }).join('')}
    ${det?.regularOpeningHours?.weekdayDescriptions ? `<details><summary>Opening hours</summary><div class="small">${det.regularOpeningHours.weekdayDescriptions.map(esc).join('<br>')}</div></details>` : ''}
    ${!revs.length && p.gid && !det?._noRev ? `<button class="btn" id="loadrev" style="margin-top:12px">Show Google reviews</button>` : ''}
    ${revs.length ? `<h3>Google reviews</h3>${revs.map(r => `<div class="rev"><div class="a">${r.authorAttribution?.uri ? `<a href="${esc(r.authorAttribution.uri)}" target="_blank">${esc(r.authorAttribution.displayName)}</a>` : esc(r.authorAttribution?.displayName || '')} · ${'★'.repeat(r.rating || 0)} · ${esc(r.relativePublishTimeDescription || '')}</div>${esc(r.text?.text || r.originalText?.text || '')}</div>`).join('')}` : ''}
    ${p.src === 'pin' ? `<button class="btn" id="asflat">Use as a base</button>` : ''}
    </div>`;
    clearLines(); rs.forEach((r, k) => drawRoute(r, fl[k], r && r.mins === best));
  };
  paint(p._details);
  const vb = map.getBounds();   // only move the map if the place is off screen; never zoom
  if (vb && !vb.contains({ lat: p.ll[0], lng: p.ll[1] })) map.panTo({ lat: p.ll[0], lng: p.ll[1] });
  setHover(id);
  await Promise.all(flatsOn().map(f => route(f.ll, p.ll)));
  if (sel === id) paint(p._details);
  if (p.src !== 'pin') { try { await placeDetails(p); } catch (e) {} if (sel === id) paint(p._details); }
}
async function openGooglePlace(gid, session) {
  const id = 'G' + gid;
  if (!P[id]) {
    try {
      const g = freshDC(gid)?.location ? freshDC(gid) : await gapi('https://places.googleapis.com/v1/places/' + gid + (session ? '?sessionToken=' + session : ''), null, 'id,displayName,location,' + DFIELDS, 'GET');
      keepDetails(gid, g);
      P[id] = fromGoogle(g); P[id]._details = g; P[id].open = g.currentOpeningHours?.openNow;
    } catch (e) { return; }
  }
  if (!results.some(r => r.id === id)) results = [P[id], ...results];
  drawMarkers(); if (U.tab === 'explore') render();
  openDetail(id);
}
function closeDetail() { sel = null; $('#detail').hidden = true; clearLines(); setHover(null); }
function dropPin(ll) {
  const id = 'pin' + Date.now(); P[id] = { id, n: 'Dropped pin', ll, src: 'pin', c: 'pin', d: ll.map(x => x.toFixed(5)).join(', ') };
  results = [P[id], ...results.filter(p => p.src !== 'pin')]; drawMarkers(); openDetail(id); if (U.tab === 'explore') render();
}

/* ---------- events ---------- */
document.addEventListener('click', async e => {
  const t = e.target;
  const s = t.closest('[data-save]'); if (s) { e.stopPropagation(); toggleSave(s.dataset.save); return; }
  if (t.closest('#dx')) { closeDetail(); return; }
  if (t.id === 'asflat' && sel) { const p = P[sel]; const name = prompt('Name this base', 'New base'); if (!name) return;
    U.flats.push({ id: 'f' + Date.now(), n: name, sub: p.d, ll: p.ll, c: ['#059669','#d97706','#7c3aed','#0891b2'][U.flats.length % 4] }); U.active = U.flats[U.flats.length - 1].id; save(); closeDetail(); drawMarkers(); render(); toast('Added ' + name + ' as a base'); return; }
  const add = t.closest('[data-add]'); if (add) { addToDay(add.dataset.add); return; }
  const rm = t.closest('[data-rm]'); if (rm) { U.plan[U.day] = U.plan[U.day].filter(x => x !== rm.dataset.rm); render(); return; }
  const up = t.closest('[data-up]'); if (up) { const i = +up.dataset.up, a = U.plan[U.day]; if (i > 0) [a[i - 1], a[i]] = [a[i], a[i - 1]]; render(); return; }
  const ar = t.closest('[data-area]'); if (ar) { setArea(ar.dataset.area); return; }
  if (t.id === 'optim') { optimise(); return; }
  if (t.id === 'loadrev' && sel) { const p = P[sel]; t.disabled = true; t.textContent = 'Loading…';
    try { const j = await gapi('https://places.googleapis.com/v1/places/' + p.gid, null, 'reviews', 'GET');
      p._details = { ...(p._details || {}), reviews: j.reviews || [], _noRev: !(j.reviews || []).length }; keepDetails(p.gid, p._details); } catch (e) {}
    openDetail(sel); return; }
  const day = t.closest('[data-day]'); if (day) { U.day = day.dataset.day; render(); return; }
  if (t.id === 'addbase') { addingBase = !addingBase; render(); return; }
  const idea = t.closest('[data-idea]'); if (idea) { doSearch(idea.dataset.idea); return; }
  const del = t.closest('[data-delflat]'); if (del) { e.preventDefault(); e.stopPropagation(); U.flats = U.flats.filter(f => f.id !== del.dataset.delflat); if (U.active === del.dataset.delflat) U.active = 'all'; drawMarkers(); render(); return; }
  const fl = t.closest('[data-flat]'); if (fl && !t.closest('a')) { selectFlat(fl.dataset.flat); return; }
  const op = t.closest('[data-open]'); if (op) { openDetail(op.dataset.open); return; }
  const card = t.closest('.card[data-id]'); if (card && !t.closest('button,a')) { openDetail(card.dataset.id); }
});
async function addBase() {
  const q = $('#flatq')?.value.trim(); if (!q) return;
  try { const r = (await searchPlaces(q, { anywhere: true }))[0]; if (!r) return toast('Couldn’t find that address');
    const id = 'f' + Date.now();
    U.flats.push({ id, n: r.n, sub: r.addr, ll: r.ll, c: ['#059669','#d97706','#7c3aed','#0891b2'][U.flats.length % 4] });
    U.active = id; addingBase = false; drawMarkers(); render(); toast('Added ' + r.n + ' as a base'); } catch (e) {}
}
document.addEventListener('submit', e => { if (e.target.id === 'bform') { e.preventDefault(); addBase(); return; } if (e.target.id === 'sform') { e.preventDefault(); doSearch($('#q').value.trim()); } if (e.target.id === 'aform') { e.preventDefault(); const v = $('#aq').value.trim(); if (v) setArea(v); } });
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'fopen') { filt.openNow = t.checked; if (lastQuery) doSearch(lastQuery); }
  if (t.id === 'frate') { filt.minRating = +t.value; render(); }
  if (t.id === 'fsort') { filt.sort = t.value; render(); }
  if (t.id === 'showguide') { U.showGuide = t.checked; drawMarkers(); save(); }
  if (t.id === 'addday' && t.value && sel) { addToDay(sel, t.value); toast('Added to ' + dayLabel(t.value).join(' ')); openDetail(sel); }
});
document.addEventListener('mouseover', e => { const c = e.target.closest('.card[data-id],[data-stop],tr[data-open]'); const id = c && (c.dataset.id || c.dataset.stop || c.dataset.open); if (!sel && id !== hover && (id || !e.target.closest('#map'))) setHover(id || null); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && sel && !e.target.closest('input')) closeDetail(); });

/* ---------- autocomplete (search box + area box) ---------- */
const AC = { cache: {}, items: [], idx: -1, input: null, t: 0, session: null };
const newSession = () => (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2));
function acBox(input) {
  let box = input.parentElement.querySelector('.ac');
  if (!box) { box = document.createElement('div'); box.className = 'ac'; input.parentElement.style.position = 'relative'; input.parentElement.appendChild(box); }
  return box;
}
function acClose() { document.querySelectorAll('.ac').forEach(b => b.remove()); AC.items = []; AC.idx = -1; }
async function acFetch(input) {
  const q = input.value.trim(), area = input.id === 'aq';
  if (q.length < 2) return acClose();
  AC.session = AC.session || newSession();
  const body = { input: q, sessionToken: AC.session };
  if (area) body.includedPrimaryTypes = ['(regions)'];
  else { body.includeQueryPredictions = true; body.locationRestriction = { rectangle: areaRect() }; }
  const key = (area ? 'A|' : 'S|' + U.area.name + '|') + q.toLowerCase();
  let sug = AC.cache[key];
  if (!sug) {
    try { sug = (await gapi('https://places.googleapis.com/v1/places:autocomplete', body, '*')).suggestions || []; } catch (e) { return; }
    AC.cache[key] = sug;
  }
  if (input.value.trim() !== q || document.activeElement !== input) return;
  AC.input = input; AC.idx = -1;
  AC.items = sug.slice(0, 7).map(s => s.placePrediction
    ? { kind: 'place', id: s.placePrediction.placeId, main: s.placePrediction.structuredFormat?.mainText?.text || s.placePrediction.text?.text, sub: s.placePrediction.structuredFormat?.secondaryText?.text || '' }
    : { kind: 'query', main: s.queryPrediction?.text?.text || '', sub: '' }).filter(x => x.main);
  if (!area) AC.items.unshift({ kind: 'query', main: q, sub: 'Search in ' + U.area.name, typed: true });
  const box = acBox(input);
  box.innerHTML = AC.items.map((it, i) => `<div class="aci" data-ac="${i}"><span class="aco">${it.kind === 'place' ? (area ? '📍' : '●') : '🔍'}</span><div class="grow"><div>${esc(it.main)}</div>${it.sub ? `<div class="small muted">${esc(it.sub)}</div>` : ''}</div></div>`).join('');
}
function acPick(i) {
  const it = AC.items[i], input = AC.input; if (!it || !input) return;
  const session = AC.session; AC.session = null; acClose();
  if (input.id === 'aq') { input.value = it.main; setArea(it.main + (it.sub ? ', ' + it.sub : '')); return; }
  if (it.kind === 'place') { input.value = it.main; openGooglePlace(it.id, session); }
  else { input.value = it.main; doSearch(it.main); }
}
document.addEventListener('input', e => { if (e.target.id === 'q' || e.target.id === 'aq') { clearTimeout(AC.t); const inp = e.target; AC.t = setTimeout(() => acFetch(inp), 220); } });
document.addEventListener('keydown', e => {
  if (!AC.items.length || (e.target.id !== 'q' && e.target.id !== 'aq')) return;
  const rows = document.querySelectorAll('.ac .aci');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); AC.idx = (AC.idx + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length; rows.forEach((r, k) => r.classList.toggle('on', k === AC.idx)); }
  else if (e.key === 'Enter' && AC.idx >= 0) { e.preventDefault(); acPick(AC.idx); }
  else if (e.key === 'Escape') acClose();
  else if (e.key === 'Enter') acClose();
});
document.addEventListener('mousedown', e => { const r = e.target.closest('[data-ac]'); if (r) { e.preventDefault(); acPick(+r.dataset.ac); } else if (!e.target.closest('.ac')) acClose(); });
document.addEventListener('focusout', e => { if (e.target.id === 'q' || e.target.id === 'aq') setTimeout(() => { if (!document.activeElement?.closest?.('.ac')) acClose(); }, 150); });

/* ---------- boot ---------- */
render();
if (!KEY || KEY.startsWith('PASTE')) toast('Add your Google API key to config.js', 1e9);
else { const s = document.createElement('script'); s.src = `https://maps.googleapis.com/maps/api/js?key=${KEY}&v=weekly&loading=async&callback=initMap`; s.async = true; document.head.appendChild(s); }
