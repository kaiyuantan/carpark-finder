const $ = (id) => document.getElementById(id);
const form = $('search');
const input = $('q');
const suggestions = $('suggestions');
const statusEl = $('status');
const bestEl = $('best');
const listEl = $('list');

const TIER_LABEL = { likely: 'Likely', risky: 'Risky', unlikely: 'Unlikely' };
const TREND_LABEL = { filling: 'filling up', emptying: 'emptying', steady: 'steady', unknown: '' };

let destination = null; // { name, lat, lon }
let horizon = 0;
let requestId = 0;

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
}

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

async function api(path, params) {
  const res = await fetch(`${path}?${new URLSearchParams(params)}`);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

const mapsUrl = (c) => `https://www.google.com/maps/dir/?api=1&destination=${c.lat},${c.lon}&travelmode=driving`;
const wazeUrl = (c) => `https://waze.com/ul?ll=${c.lat},${c.lon}&navigate=yes`;

function describe(c) {
  const trend = TREND_LABEL[c.trend];
  const lots = horizon === 0 ? `${c.lots} of ${c.total} lots` : `~${c.expectedLots} lots expected (${c.lots} now)`;
  return [lots, `${c.walkMin} min walk`, trend].filter(Boolean).join(' · ');
}

function renderBest(c) {
  bestEl.replaceChildren(
    el('div', { class: 'eyebrow', text: 'Best bet' }),
    el('div', { class: 'name', text: c.address }),
    el('div', { class: 'facts' }, el('span', { class: `pill ${c.tier}`, text: TIER_LABEL[c.tier] }), el('span', { text: describe(c) })),
    el('div', { class: 'nav' },
      el('a', { href: mapsUrl(c), target: '_blank', rel: 'noopener', text: 'Google Maps' }),
      el('a', { href: wazeUrl(c), target: '_blank', rel: 'noopener', text: 'Waze' })),
  );
  bestEl.hidden = false;
}

function renderRow(c) {
  return el('li', { class: 'row' },
    el('div', { class: 'name', text: c.address }),
    el('div', { class: 'meta', text: describe(c) }),
    el('div', { class: 'tier' }, el('span', { class: `pill ${c.tier}`, text: TIER_LABEL[c.tier] })),
    el('a', { href: mapsUrl(c), target: '_blank', rel: 'noopener', text: 'Navigate' }));
}

async function loadNearby() {
  if (!destination) return;
  const id = ++requestId;
  setStatus(`Checking carparks near ${destination.name}…`);
  try {
    const data = await api('/api/nearby', { lat: destination.lat, lon: destination.lon, radius: 500, horizon });
    if (id !== requestId) return; // A newer request superseded this one.
    listEl.replaceChildren();
    bestEl.hidden = true;
    if (data.items.length === 0) {
      setStatus('No HDB carparks within 500 m. Try a nearby block or landmark.');
      return;
    }
    const [best, ...rest] = data.items;
    renderBest(best);
    for (const c of rest) listEl.append(renderRow(c));
    const noHistory = data.historyStats.snapshots === 0;
    setStatus(`${data.items.length} carparks within 500 m of ${destination.name}.${noHistory && horizon > 0 ? ' Predictions use the current trend only until history builds up.' : ''}`);
  } catch (err) {
    if (id === requestId) setStatus(err.message, true);
  }
}

function choose(place) {
  destination = place;
  suggestions.hidden = true;
  input.value = place.name;
  loadNearby();
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = input.value.trim();
  if (q.length < 3) return setStatus('Type at least 3 characters.', true);
  setStatus('Searching…');
  suggestions.hidden = true;
  try {
    const { results } = await api('/api/search', { q });
    if (results.length === 0) return setStatus('No matching place in Singapore. Try a block number or landmark.', true);
    if (results.length === 1) return choose(results[0]);
    suggestions.replaceChildren(...results.map((r) => {
      const b = el('button', { type: 'button', text: r.name });
      b.addEventListener('click', () => choose(r));
      return el('li', {}, b);
    }));
    suggestions.hidden = false;
    setStatus('Pick the right place.');
  } catch (err) {
    setStatus(err.message, true);
  }
});

$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) return setStatus('This browser cannot share your location.', true);
  setStatus('Finding your location…');
  navigator.geolocation.getCurrentPosition(
    (pos) => choose({ name: 'your location', lat: pos.coords.latitude, lon: pos.coords.longitude }),
    () => setStatus('Could not get your location. Search for a place instead.', true),
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 },
  );
});

for (const btn of document.querySelectorAll('.horizon button')) {
  btn.addEventListener('click', () => {
    horizon = Number(btn.dataset.h);
    for (const b of document.querySelectorAll('.horizon button')) b.setAttribute('aria-pressed', String(b === btn));
    loadNearby();
  });
}
