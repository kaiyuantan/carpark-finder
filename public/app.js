import { STATIC } from './config.js';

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
let searchId = 0;
let suggestId = 0;
let suggestTimer = 0;
const MIN_SUGGEST_CHARS = 3;
const SUGGEST_DELAY_MS = 200;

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
  if (STATIC) return (await import('./static-api.js')).handle(path, params);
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
  const age = c.ageMin >= 90 ? `${Math.round(c.ageMin / 60)} h` : `${c.ageMin} min`;
  const stale = c.stale ? `reading ${age} old` : '';
  return [lots, `${c.walkMin} min walk away`, trend, stale].filter(Boolean).join(' · ');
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

function clearResults() {
  listEl.replaceChildren();
  bestEl.replaceChildren();
  bestEl.hidden = true;
}

async function loadNearby() {
  if (!destination) return;
  const id = ++requestId;
  clearResults(); // Never leave another destination's carparks on screen.
  setStatus(`Checking carparks near ${destination.name}…`);
  try {
    const data = await api('/api/nearby', { lat: destination.lat, lon: destination.lon, radius: 500, horizon });
    if (id !== requestId) return; // A newer request superseded this one.
    if (data.items.length === 0) {
      setStatus('No HDB carparks within 500 m. Try a nearby block or landmark.');
      return;
    }
    // Only a carpark that is not probably full, with a fresh reading, deserves the Best bet card.
    const hasBest = data.items[0].tier !== 'unlikely' && !data.items[0].stale;
    const rows = hasBest ? data.items.slice(1) : data.items;
    if (hasBest) renderBest(data.items[0]);
    for (const c of rows) listEl.append(renderRow(c));
    const noHistory = data.historyStats.snapshots === 0;
    let base = `${data.items.length} carparks within 500 m of ${destination.name}.`;
    if (!hasBest) {
      base = data.items[0].stale
        ? `Live readings near ${destination.name} are out of date, so no Best bet. Treat the counts below with care.`
        : `No likely carpark within 500 m of ${destination.name}. These are the nearest, all probably full.`;
    }
    setStatus(`${base}${noHistory && horizon > 0 ? ` Predictions use the recent trend only${STATIC ? '.' : ' until history builds up.'}` : ''}`);
  } catch (err) {
    if (id === requestId) setStatus(err.message, true);
  }
}

function showSuggestions(places) {
  suggestions.replaceChildren(...places.map((r) => {
    const b = el('button', { type: 'button', text: r.name });
    b.addEventListener('click', () => choose(r));
    return el('li', {}, b);
  }));
  suggestions.hidden = places.length === 0;
}

function dropPendingSuggestions() {
  clearTimeout(suggestTimer);
  suggestId += 1;
}

function choose(place) {
  searchId += 1; // Drop any search still in flight.
  dropPendingSuggestions();
  destination = place;
  suggestions.hidden = true;
  input.value = place.name;
  loadNearby();
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = input.value.trim();
  if (q.length < 3) return setStatus('Type at least 3 characters.', true);
  const id = ++searchId;
  dropPendingSuggestions();
  setStatus('Searching…');
  suggestions.hidden = true;
  try {
    const { results, unavailable } = await api('/api/search', { q });
    if (id !== searchId) return; // A newer search superseded this one.
    if (results.length === 0) {
      return setStatus(unavailable
        ? 'Place search is temporarily unavailable. Try an HDB block address such as "Blk 270".'
        : 'No matching place in Singapore. Try a block number or landmark.', true);
    }
    if (results.length === 1) return choose(results[0]);
    showSuggestions(results);
    setStatus('Pick the right place.');
  } catch (err) {
    if (id === searchId) setStatus(err.message, true);
  }
});

// Suggestions while typing come from the HDB address list only (instant, no online lookup).
input.addEventListener('input', () => {
  dropPendingSuggestions();
  const id = suggestId;
  const q = input.value.trim();
  if (q.length < MIN_SUGGEST_CHARS) {
    suggestions.hidden = true;
    return;
  }
  suggestTimer = setTimeout(async () => {
    try {
      const { results } = await api('/api/search', { q, local: '1' });
      if (id === suggestId) showSuggestions(results);
    } catch {
      // Suggestions are a convenience; pressing Search reports real errors.
    }
  }, SUGGEST_DELAY_MS);
});

input.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' && !suggestions.hidden) {
    e.preventDefault();
    suggestions.querySelector('button')?.focus();
  } else if (e.key === 'Escape') {
    dropPendingSuggestions(); // Otherwise a pending timer reopens the list.
    suggestions.hidden = true;
  }
});

suggestions.addEventListener('keydown', (e) => {
  const buttons = [...suggestions.querySelectorAll('button')];
  const i = buttons.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    buttons[Math.min(i + 1, buttons.length - 1)]?.focus();
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    (i > 0 ? buttons[i - 1] : input).focus();
  } else if (e.key === 'Escape') {
    dropPendingSuggestions();
    suggestions.hidden = true;
    input.focus();
  }
});

document.addEventListener('click', (e) => {
  if (!form.contains(e.target) && !suggestions.contains(e.target)) suggestions.hidden = true;
});

$('locate').addEventListener('click', () => {
  if (!window.isSecureContext) {
    return setStatus('Your browser only shares location on HTTPS or localhost. Search for a place instead.', true);
  }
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
