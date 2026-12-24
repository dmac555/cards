'use strict';

const $ = (id) => document.getElementById(id);
const apiUrl = String(window.CARD_API_URL || '').replace(/\/+$/, '');
const sessionCards = { David: [], Ezra: [], Elijah: [] };
let cameraStream = null;
let cameraRequest = 0;
let photoBlob = null;
let previewUrl = '';
const state = {
  owner: 'David',
  cards: [],
  shared: false,
  ready: false,
  busy: false,
  pricing: false,
  sales: false,
  identify: false,
  editing: null,
  results: {},
};
const fields = ['sport', 'player', 'year', 'setName', 'cardNumber', 'parallel', 'grade', 'notes'];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}

function money(value, currency) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(value);
  } catch {
    return `${value.toFixed(2)} ${currency}`;
  }
}

function title(card) {
  return [card.year, card.setName, card.player, card.cardNumber && `#${card.cardNumber}`]
    .filter(Boolean).join(' · ');
}

function showMessage(id, message) {
  $(id).textContent = message;
  $(id).hidden = !message;
}

function setBusy(value) {
  state.busy = value;
  $('owner').disabled = value || !state.ready;
  $('add-card').disabled = value || !state.ready;
  $('new-card').disabled = value || !state.ready;
  $('save-card').disabled = value;
  $('close-dialog').disabled = value;
  $('cancel-dialog').disabled = value;
  $('identify').disabled = value || !state.identify || !photoBlob;
  $('open-camera').disabled = value;
  $('capture-photo').disabled = value || !cameraStream;
  $('close-camera').disabled = value;
  $('market-button').disabled = value || !state.pricing;
  document.querySelectorAll('.card-grid button').forEach((button) => {
    const action = button.dataset.action;
    button.disabled = value || (action === 'asking' && !state.pricing) || (action === 'sold' && !state.sales);
  });
}

async function request(path, options = {}) {
  if (!apiUrl) throw new Error('The online service has not been configured.');
  const response = await fetch(`${apiUrl}${path}`, options);
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error(`The online service returned an invalid response (${response.status}).`);
  }
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : `Request failed (${response.status}).`);
  return data;
}

function jsonOptions(method, body) {
  return { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
}

function historyMarkup(history, label, amount) {
  if (!history?.length) return '';
  return `<div class="history-list"><p>${escapeHtml(label)}</p>${history.slice(-4).reverse().map((entry) =>
    `<div><span>${escapeHtml(new Date(entry.checkedAt).toLocaleDateString())}</span><strong>${escapeHtml(money(entry[amount], entry.currency))}</strong></div>`).join('')}</div>`;
}

function listingMarkup(listings) {
  return listings.map((listing) => {
    const url = safeUrl(listing.url);
    const content = `<span>${escapeHtml(listing.title)}</span><strong>${escapeHtml(money(listing.price, listing.currency))}</strong>`;
    return url ? `<a class="listing-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${content}</a>` : `<div class="listing-link">${content}</div>`;
  }).join('');
}

function renderCards() {
  const query = $('filter').value.trim().toLowerCase();
  const cards = state.cards.filter((card) =>
    [card.player, card.sport, card.year, card.setName, card.cardNumber, card.parallel]
      .some((value) => String(value || '').toLowerCase().includes(query)));
  $('collection-title').textContent = `${state.owner}'s collection`;
  $('count').textContent = state.cards.length;
  $('empty').hidden = cards.length > 0;
  $('empty-title').textContent = query ? 'No cards match that search.' : 'A little room for a first.';
  $('empty-description').textContent = query ? 'Try another player, set, or card number.' : 'Use Add a card to get started.';
  const pinnedCards = state.cards.filter((card) => card.pinned);
  $('favorites-count').textContent = pinnedCards.length;
  $('favorites-empty').hidden = pinnedCards.length > 0;
  function cardMarkup(card) {
    const id = escapeHtml(card.id);
    const initials = String(card.player || '').split(/\s+/).map((part) => part[0] || '').join('').slice(0, 2);
    const result = state.results[card.id] || {};
    const ask = result.ask;
    const sold = result.sold;
    return `<article class="collection-card">
      <div class="card-cover ${card.sport === 'Basketball' ? 'basketball' : ''}">
        <span class="sport-tag">${escapeHtml(card.sport)}</span><span class="cover-year">${escapeHtml(card.year || '—')}</span>
        <div class="cover-initials">${escapeHtml(initials || 'CC')}</div>
        <div class="cover-name">${escapeHtml(card.player)}<small>${escapeHtml(card.setName || 'Card set')} ${card.cardNumber ? `· #${escapeHtml(card.cardNumber)}` : ''}</small></div><span class="cover-star">✦</span>
      </div>
      <div class="card-content">
        <div class="card-title-row"><h3>${escapeHtml(title(card))}</h3><div class="title-actions"><button class="pin-button" data-action="pin" data-id="${id}" aria-pressed="${Boolean(card.pinned)}" aria-label="${card.pinned ? 'Unpin' : 'Pin'} ${escapeHtml(title(card))}">${card.pinned ? '★ Pinned' : '☆ Pin'}</button><button class="more-button" data-action="edit" data-id="${id}" aria-label="Edit ${escapeHtml(title(card))}">•••</button></div></div>
        <p class="card-meta">${escapeHtml([card.parallel, card.grade].filter(Boolean).join(' · ') || 'Details not added')}</p>
        ${historyMarkup(card.priceHistory, 'ASKING-PRICE SNAPSHOTS', 'averageAsk')}
        ${historyMarkup(card.soldHistory, 'CONFIRMED EBAY SOLD-PRICE SNAPSHOTS', 'averageSold')}
        ${ask ? `<div class="listing-results"><p class="asking-average">${ask.listings.length ? `Current asking-price average: <strong>${escapeHtml(money(ask.averageAsk, ask.currency))}</strong>` : 'No current listings found.'}</p>${listingMarkup(ask.listings.slice(0, 5))}</div>` : ''}
        ${sold ? `<div class="listing-results"><p class="asking-average">${sold.averageSaleCount ? `Average of ${escapeHtml(sold.averageSaleCount)} confirmed eBay sales: <strong>${escapeHtml(money(sold.averageSold, sold.currency))}</strong>` : 'No confirmed eBay sales found.'}</p><p class="history-note">The Card API title matches may include similar cards. Excludes shipping and tax.${sold.historyStorageAllowed === true ? '' : ' This result is temporary and is not saved to price history.'}</p></div>` : ''}
        <div class="card-actions">
          <button class="refresh-button" data-action="asking" data-id="${id}">↻ Refresh asking prices</button>
          <button class="sold-refresh-button" data-action="sold" data-id="${id}">↻ Refresh sold comps</button>
          <button class="remove-button" data-action="remove" data-id="${id}">Remove</button>
        </div>
      </div>
    </article>`;
  }
  $('cards').innerHTML = cards.map(cardMarkup).join('');
  $('favorites-cards').innerHTML = pinnedCards.map(cardMarkup).join('');
  setBusy(state.busy);
}

function showStorageStatus() {
  $('connection').innerHTML = state.shared ? '<i></i>Shared collection' : '<i></i>Temporary session';
  $('connection').classList.toggle('online', state.shared);
  $('storage-note').textContent = state.shared
    ? 'Shared collections are on. Without sign-in, anyone who can reach the API can read or change all collections.'
    : 'Temporary preview only: cards disappear when this page is reloaded or closed. Shared storage is not configured.';
  $('market-hint').hidden = state.pricing;
  $('photo-hint').hidden = state.identify;
}

async function loadCards() {
  state.results = {};
  if (state.shared) {
    const data = await request(`/api/cards?owner=${encodeURIComponent(state.owner)}`);
    if (!Array.isArray(data.cards)) throw new Error('The online service returned an invalid collection.');
    state.cards = data.cards;
  } else {
    state.cards = sessionCards[state.owner];
  }
  renderCards();
}

function openCard(card) {
  clearPhoto();
  state.editing = card || null;
  $('card-form').reset();
  $('photo').value = '';
  $('photo-name').textContent = 'Add a card photo';
  $('dialog-message').textContent = '';
  $('dialog-title').textContent = card ? 'Edit card' : 'New card';
  if (card) fields.forEach((field) => { $('card-form').elements[field].value = card[field] || ''; });
  $('identify').disabled = true;
  $('card-dialog').showModal();
}

function stopCamera() {
  cameraRequest += 1;
  if (cameraStream) cameraStream.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  $('camera-video').srcObject = null;
  $('camera-panel').hidden = true;
  $('capture-photo').disabled = true;
  $('open-camera').disabled = state.busy;
}

function clearPhoto() {
  stopCamera();
  photoBlob = null;
  $('photo').value = '';
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = '';
  $('photo-preview').removeAttribute('src');
  $('photo-preview').hidden = true;
  $('identify').disabled = true;
}

function setPhoto(blob, label) {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  photoBlob = blob;
  previewUrl = URL.createObjectURL(blob);
  $('photo-preview').src = previewUrl;
  $('photo-preview').hidden = false;
  $('photo-name').textContent = label;
  $('identify').disabled = state.busy || !state.identify;
}

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    $('dialog-message').textContent = 'Camera access is not available here. Open the HTTPS website in a supported browser or choose a photo.';
    return;
  }
  stopCamera();
  const requestId = cameraRequest;
  $('camera-panel').hidden = false;
  $('open-camera').disabled = true;
  $('dialog-message').textContent = 'Waiting for camera permission…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    if (requestId !== cameraRequest || !$('card-dialog').open) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }
    cameraStream = stream;
    $('camera-video').srcObject = stream;
    await $('camera-video').play();
    if (requestId !== cameraRequest || !$('card-dialog').open) return;
    $('capture-photo').disabled = state.busy;
    $('dialog-message').textContent = '';
  } catch (error) {
    if (requestId !== cameraRequest) return;
    stopCamera();
    $('dialog-message').textContent = `Unable to open the camera: ${error.message || 'permission was denied'}. You can choose a photo instead.`;
  } finally {
    if (requestId === cameraRequest) $('open-camera').disabled = state.busy;
  }
}

async function storeCard(card) {
  if (state.shared) {
    const data = await request(card.id ? `/api/cards/${encodeURIComponent(card.id)}` : '/api/cards',
      jsonOptions(card.id ? 'PUT' : 'POST', card));
    if (!data.card) throw new Error('The online service did not return the saved card.');
    state.cards = card.id ? state.cards.map((item) => item.id === card.id ? data.card : item) : [data.card, ...state.cards];
  } else {
    if (!card.id) card.id = crypto.randomUUID();
    const exists = state.cards.some((item) => item.id === card.id);
    state.cards = exists ? state.cards.map((item) => item.id === card.id ? card : item) : [card, ...state.cards];
    sessionCards[state.owner] = state.cards;
  }
  renderCards();
}

async function refreshCard(card, type) {
  const asking = type === 'asking';
  const data = await request(asking ? '/api/pricing/search' : '/api/sales/search', jsonOptions('POST', {
    player: card.player, year: card.year, setName: card.setName, cardNumber: card.cardNumber,
    parallel: card.parallel, grade: card.grade, sport: card.sport,
  }));
  const value = asking ? data.averageAsk : data.averageSold;
  if ((asking || data.historyStorageAllowed === true)
      && value !== null && typeof value === 'number' && Number.isFinite(value)) {
    const snapshot = asking
      ? { checkedAt: data.checkedAt, averageAsk: value, currency: data.currency, listingCount: data.averageListingCount }
      : { checkedAt: data.checkedAt, averageSold: value, currency: data.currency, saleCount: data.averageSaleCount };
    const key = asking ? 'priceHistory' : 'soldHistory';
    await storeCard({ ...card, [key]: [...(card[key] || []).slice(-499), snapshot] });
  }
  state.results[card.id] ||= {};
  state.results[card.id][asking ? 'ask' : 'sold'] = data;
  renderCards();
}

async function perform(action) {
  if (state.busy) return;
  showMessage('error', '');
  setBusy(true);
  try {
    await action();
  } catch (error) {
    showMessage('error', error.message || 'The operation failed.');
    if ($('card-dialog').open) $('dialog-message').textContent = error.message || 'The operation failed.';
  } finally {
    setBusy(false);
  }
}

$('add-card').addEventListener('click', () => openCard(null));
$('new-card').addEventListener('click', () => openCard(null));
$('filter').addEventListener('input', renderCards);
$('close-dialog').addEventListener('click', () => $('card-dialog').close());
$('cancel-dialog').addEventListener('click', () => $('card-dialog').close());
$('card-dialog').addEventListener('close', clearPhoto);
$('card-dialog').addEventListener('cancel', (event) => {
  if (state.busy) event.preventDefault();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
});
$('owner').addEventListener('change', () => perform(async () => {
  state.owner = $('owner').value;
  state.cards = [];
  renderCards();
  await loadCards();
}));
$('photo').addEventListener('change', () => {
  const file = $('photo').files[0];
  if (!file) return;
  stopCamera();
  setPhoto(file, file.name);
});
$('open-camera').addEventListener('click', openCamera);
$('close-camera').addEventListener('click', stopCamera);
$('capture-photo').addEventListener('click', () => perform(async () => {
  const video = $('camera-video');
  if (!cameraStream || !video.videoWidth || !video.videoHeight) throw new Error('The camera is not ready yet. Please try again.');
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 2048 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not capture a photo on this device.');
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  if (!blob) throw new Error('Could not capture a photo. Please try again.');
  $('photo').value = '';
  stopCamera();
  setPhoto(blob, 'Temporary camera photo');
  $('dialog-message').textContent = 'Photo captured for this session. It has not been sent or saved.';
}));
$('identify').addEventListener('click', () => perform(async () => {
  const form = new FormData();
  if (!photoBlob) throw new Error('Take or choose a photo first.');
  form.append('photo', photoBlob, photoBlob.name || 'card.jpg');
  const data = await request('/api/identify', { method: 'POST', body: form });
  if (!data.suggestion || typeof data.suggestion !== 'object') throw new Error('No card suggestion was returned.');
  fields.filter((field) => field !== 'notes').forEach((field) => {
    if (data.suggestion[field]) $('card-form').elements[field].value = data.suggestion[field];
  });
  $('dialog-message').textContent = 'This is an AI suggestion. Check every field before saving.';
}));
$('card-form').addEventListener('submit', (event) => {
  event.preventDefault();
  perform(async () => {
    const card = { ...(state.editing || {}), owner: state.owner };
    fields.forEach((field) => { card[field] = $('card-form').elements[field].value.trim(); });
    if (!card.player) throw new Error('Enter a player name.');
    card.priceHistory ||= [];
    card.soldHistory ||= [];
    await storeCard(card);
    $('card-dialog').close();
  });
});
document.addEventListener('click', (event) => {
  if (!event.target.closest('.card-grid')) return;
  const button = event.target.closest('button[data-action]');
  if (!button || state.busy) return;
  const card = state.cards.find((item) => String(item.id) === button.dataset.id);
  if (!card) return;
  if (button.dataset.action === 'edit') return openCard(card);
  if (button.dataset.action === 'remove' && !confirm(`Remove ${title(card)}?`)) return;
  perform(async () => {
    if (button.dataset.action === 'pin') {
      await storeCard({ ...card, pinned: !card.pinned });
    } else if (button.dataset.action === 'remove') {
      if (state.shared) await request(`/api/cards/${encodeURIComponent(card.id)}?owner=${encodeURIComponent(state.owner)}`, { method: 'DELETE' });
      state.cards = state.cards.filter((item) => item.id !== card.id);
      if (!state.shared) sessionCards[state.owner] = state.cards;
      renderCards();
    } else {
      await refreshCard(card, button.dataset.action);
    }
  });
});
$('market-form').addEventListener('submit', (event) => {
  event.preventDefault();
  perform(async () => {
    const data = await request('/api/pricing/search', jsonOptions('POST', { query: $('market-query').value.trim() }));
    $('market-results').innerHTML = `<p>${data.listings.length ? `Current asking-price average: <strong>${escapeHtml(money(data.averageAsk, data.currency))}</strong>` : 'No current listings found.'}</p>${listingMarkup(data.listings)}`;
    $('market-results').hidden = false;
  });
});

async function start() {
  setBusy(true);
  try {
    if (apiUrl) {
      const status = await request('/api/status');
      state.shared = Boolean(status.sharedCollectionsEnabled);
      state.pricing = Boolean(status.pricingAvailable);
      state.sales = Boolean(status.soldSalesAvailable);
      state.identify = Boolean(status.identificationAvailable);
      showMessage('notice', status.notice || '');
    }
    await loadCards();
  } catch (error) {
    showMessage('error', `Could not connect to the online service: ${error.message}. Cards in this preview are temporary.`);
    state.shared = false;
    state.cards = sessionCards[state.owner];
    renderCards();
  } finally {
    state.ready = true;
    showStorageStatus();
    setBusy(false);
  }
}

start();
