'use strict';

const $ = (id) => document.getElementById(id);
const apiUrl = String(window.CARD_API_URL || '').replace(/\/+$/, '');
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
  identify: false,
  editing: null,
};
const fields = ['sport', 'player', 'year', 'setName', 'cardNumber', 'parallel', 'grade', 'notes'];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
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
  document.querySelectorAll('.card-grid button').forEach((button) => {
    button.disabled = value;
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

function ebaySearchUrl(card) {
  const url = new URL('https://www.ebay.com/sch/i.html');
  url.searchParams.set('_nkw', [card.year, card.setName, card.player, card.cardNumber, card.parallel, card.grade].filter(Boolean).join(' '));
  url.searchParams.set('LH_BIN', '1');
  url.searchParams.set('_sop', '15');
  return url.href;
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
    return `<article class="collection-card">
      <div class="card-cover ${card.sport === 'Basketball' ? 'basketball' : ''}">
        <span class="sport-tag">${escapeHtml(card.sport)}</span><span class="cover-year">${escapeHtml(card.year || '—')}</span>
        <div class="cover-initials">${escapeHtml(initials || 'CC')}</div>
        <div class="cover-name">${escapeHtml(card.player)}<small>${escapeHtml(card.setName || 'Card set')} ${card.cardNumber ? `· #${escapeHtml(card.cardNumber)}` : ''}</small></div><span class="cover-star">✦</span>
      </div>
      <div class="card-content">
        <div class="card-title-row"><h3>${escapeHtml(title(card))}</h3><div class="title-actions"><button class="pin-button" data-action="pin" data-id="${id}" aria-pressed="${Boolean(card.pinned)}" aria-label="${card.pinned ? 'Unpin' : 'Pin'} ${escapeHtml(title(card))}">${card.pinned ? '★ Pinned' : '☆ Pin'}</button><button class="more-button" data-action="edit" data-id="${id}" aria-label="Edit ${escapeHtml(title(card))}">•••</button></div></div>
        <p class="card-meta">${escapeHtml([card.parallel, card.grade].filter(Boolean).join(' · ') || 'Details not added')}</p>
        <div class="card-actions">
          <a class="ebay-search-link" href="${escapeHtml(ebaySearchUrl(card))}" target="_blank" rel="noopener noreferrer">Find on eBay ↗</a>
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
  $('connection').innerHTML = !state.ready ? '<i></i>Storage unavailable' : state.shared ? '<i></i>Shared collection' : '<i></i>Saved on this device';
  $('connection').classList.toggle('online', state.shared);
  $('storage-note').textContent = !state.ready
    ? 'Cards could not be loaded. Saving is disabled until the storage problem is resolved.'
    : state.shared
      ? 'Shared collections are on. Without sign-in, anyone who can reach the API can read or change all collections.'
      : 'Cards and favorites are saved in this browser on this device. They do not sync to other devices and can be lost if browser data is cleared.';
  $('photo-hint').hidden = state.identify;
}

function localKey(owner) {
  return `card-cabinet.cards.v1.${owner}`;
}

function readLocalCards(owner) {
  let saved;
  try {
    saved = localStorage.getItem(localKey(owner));
  } catch {
    throw new Error('Could not access saved cards in this browser. Check your browser storage settings.');
  }
  if (saved === null) return [];
  let cards;
  try {
    cards = JSON.parse(saved);
  } catch {
    throw new Error('Saved cards could not be read. They have not been overwritten.');
  }
  if (!Array.isArray(cards) || cards.some((card) => !card || typeof card !== 'object'
    || card.owner !== owner || typeof card.id !== 'string' || typeof card.player !== 'string')) {
    throw new Error('Saved cards have an invalid format. They have not been overwritten.');
  }
  return cards;
}

function writeLocalCards(owner, cards) {
  try {
    localStorage.setItem(localKey(owner), JSON.stringify(cards));
  } catch {
    throw new Error('Could not save cards in this browser. Check available storage and browser settings.');
  }
}

async function loadCards(owner = state.owner) {
  let cards;
  if (state.shared) {
    const data = await request(`/api/cards?owner=${encodeURIComponent(owner)}`);
    if (!Array.isArray(data.cards)) throw new Error('The online service returned an invalid collection.');
    cards = data.cards;
  } else {
    cards = readLocalCards(owner);
  }
  state.owner = owner;
  state.cards = cards;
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
    const cards = exists ? state.cards.map((item) => item.id === card.id ? card : item) : [card, ...state.cards];
    writeLocalCards(state.owner, cards);
    state.cards = cards;
  }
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
  try {
    await loadCards($('owner').value);
  } catch (error) {
    $('owner').value = state.owner;
    throw error;
  }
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
  const view = video.getBoundingClientRect();
  const frame = $('camera-frame').getBoundingClientRect();
  if (!view.width || !view.height || !frame.width || !frame.height) throw new Error('The camera frame is not ready yet. Please try again.');
  const displayScale = Math.max(view.width / video.videoWidth, view.height / video.videoHeight);
  const left = view.left + (view.width - video.videoWidth * displayScale) / 2;
  const top = view.top + (view.height - video.videoHeight * displayScale) / 2;
  const x = Math.max(0, (frame.left - left) / displayScale);
  const y = Math.max(0, (frame.top - top) / displayScale);
  const width = Math.min(frame.width / displayScale, video.videoWidth - x);
  const height = Math.min(frame.height / displayScale, video.videoHeight - y);
  if (width <= 0 || height <= 0) throw new Error('The camera frame is outside the picture. Please try again.');
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 2048 / Math.max(width, height));
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not capture a photo on this device.');
  context.drawImage(video, x, y, width, height, 0, 0, canvas.width, canvas.height);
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
  form.append('sport', $('card-form').elements.sport.value);
  const data = await request('/api/identify', { method: 'POST', body: form });
  if (!data.suggestion || typeof data.suggestion !== 'object') throw new Error('No card suggestion was returned.');
  fields.filter((field) => field !== 'notes').forEach((field) => {
    if (data.suggestion[field]) $('card-form').elements[field].value = data.suggestion[field];
  });
  $('dialog-message').textContent = data.note || 'This is an AI suggestion. Check every field before saving.';
}));
$('card-form').addEventListener('submit', (event) => {
  event.preventDefault();
  perform(async () => {
    const card = { ...(state.editing || {}), owner: state.owner };
    fields.forEach((field) => { card[field] = $('card-form').elements[field].value.trim(); });
    if (!card.player) throw new Error('Enter a player name.');
    if (!['Baseball', 'Basketball'].includes(card.sport)) throw new Error('Choose Baseball or Basketball.');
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
      const cards = state.cards.filter((item) => item.id !== card.id);
      if (!state.shared) writeLocalCards(state.owner, cards);
      state.cards = cards;
      renderCards();
    }
  });
});

async function start() {
  setBusy(true);
  try {
    if (apiUrl) {
      try {
        const status = await request('/api/status');
        state.shared = Boolean(status.sharedCollectionsEnabled);
        state.identify = Boolean(status.identificationAvailable);
        showMessage('notice', status.notice || '');
      } catch (error) {
        showMessage('error', `Could not connect to the online service: ${error.message}. Cards will be saved only on this device.`);
      }
    }
    await loadCards();
    state.ready = true;
  } catch (error) {
    showMessage('error', error.message || 'Could not load saved cards.');
  } finally {
    showStorageStatus();
    setBusy(false);
  }
}

start();
