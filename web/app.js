'use strict';

const $ = (id) => document.getElementById(id);
const apiUrl = String(window.CARD_API_URL || '').replace(/\/+$/, '');
let cameraStream = null;
let cameraRequest = 0;
let modalScrollY = 0;
let previousBodyTop = '';
const photos = { front: { blob: null, url: '' }, back: { blob: null, url: '' } };
const owners = ['David', 'Elijah', 'Ezra'];
const state = {
  owner: 'David',
  cards: [],
  valueHistory: [],
  shared: false,
  ready: false,
  busy: false,
  identify: false,
  soldComps: false,
  pricing: false,
  comps: new Map(),
  asks: new Map(),
  loading: null,
  editing: null,
  modalComps: null,
  modalAsks: null,
  modalLoading: '',
  transferring: false,
  pendingTransfer: null,
};
const fields = ['sport', 'player', 'year', 'setName', 'cardNumber', 'parallel', 'grade', 'notes', 'relic'];
const relicTypes = ['Jersey', 'Bat', 'Sweater'];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
}

function title(card) {
  return [card.year, card.setName, card.player, card.cardNumber && `#${card.cardNumber}`, card.parallel,
    card.serialNumber && card.serialTotal && `${card.serialNumber}/${card.serialTotal}`,
    card.relic && `Relic: ${card.relic}`, card.autograph && 'Autograph', card.rookie && 'Rookie']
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
  $('start-transfer').disabled = value;
  $('cancel-transfer').disabled = value;
  $('transfer-destination').disabled = value;
  $('transfer-quantity').disabled = value;
  $('transfer-confirm-cancel').disabled = value;
  $('transfer-confirm-proceed').disabled = value;
  $('identify').disabled = value || !state.identify || !photos.front.blob;
  $('open-camera').disabled = value;
  $('capture-photo').disabled = value || !cameraStream;
  $('close-camera').disabled = value;
  $('import-cards').disabled = value || !state.ready;
  document.querySelectorAll('.card-grid button, .card-grid input[data-action^="exclude-psa"]').forEach((control) => {
    control.disabled = value || !state.ready;
  });
  document.querySelectorAll('#modal-market button, #modal-market input').forEach((control) => {
    control.disabled = value;
  });
  if (!value && $('transfer-confirm').open) $('transfer-confirm-cancel').focus();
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
  url.searchParams.set('_nkw', [card.year, card.setName, card.player, card.cardNumber, card.parallel, card.rookie && 'rookie', card.grade].filter(Boolean).join(' '));
  url.searchParams.set('LH_BIN', '1');
  url.searchParams.set('_sop', '15');
  return url.href;
}

function compsQuery(card) {
  return [card.year, card.setName, card.player, card.cardNumber, card.parallel,
    card.serialTotal && `/${card.serialTotal}`, card.relic, card.autograph && 'autograph', card.rookie && 'rookie', card.grade]
    .filter(Boolean).join(' ').slice(0, 200);
}

function validComps(result, query) {
  return result && result.query === query && Array.isArray(result.sales)
    && Number.isInteger(result.averageCount) && result.averageCount >= 0
    && result.averageCount <= result.sales.length && Number.isInteger(result.omittedCount) && result.omittedCount >= 0
    && (result.averageCount === 0 ? result.averageCents === null
      : Number.isSafeInteger(result.averageCents) && result.averageCents > 0)
    && Number.isFinite(Date.parse(result.checkedAt))
    && result.sales.every((sale) => sale && typeof sale.id === 'string' && /^\d{1,20}$/.test(sale.id)
      && sale.url === `https://www.ebay.com/itm/${sale.id}`
      && typeof sale.title === 'string' && typeof sale.date === 'string' && typeof sale.priceNote === 'string'
      && (sale.priceCents === null || (Number.isSafeInteger(sale.priceCents) && sale.priceCents > 0)));
}

function validAsks(result) {
  return result && result.priceType === 'active_listing_asking_price'
    && Array.isArray(result.listings) && result.listings.length <= 20
    && Number.isFinite(Date.parse(result.checkedAt))
    && result.listings.every((listing) => listing && typeof listing.title === 'string' && listing.title.trim()
      && typeof listing.url === 'string' && /^https:\/\/www\.ebay\.com\/itm\//.test(listing.url)
      && typeof listing.price === 'number' && Number.isFinite(listing.price)
      && listing.price >= 0 && listing.price <= 1000000000
      && typeof listing.currency === 'string' && /^[A-Z]{3}$/.test(listing.currency));
}

function savedPhoto(card, side = 'front') {
  if (!(side === 'front' ? card.hasPhoto : card.hasBackPhoto)) return '';
  return `${apiUrl}/api/cards/${encodeURIComponent(card.id)}/photo/${side}?version=${encodeURIComponent(card.version)}`;
}

function formatValue(cents) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
}

function totalValue(cards) {
  const total = cards.reduce((sum, card) => sum + (card.manualValueCents ?? 0) * (card.quantity ?? 1), 0);
  if (!Number.isSafeInteger(total)) throw new Error('The portfolio total is too large to save.');
  return total;
}

function parseManualValue(value) {
  if (!value) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(value);
  if (!match) throw new Error('Enter a non-negative value with no more than two decimal places.');
  const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > 100000000000) throw new Error('Enter a value no greater than $1,000,000,000.');
  return cents;
}

function renderValue() {
  const history = state.valueHistory;
  $('value-total').textContent = formatValue(totalValue(state.cards));
  $('value-note').textContent = 'Your per-card estimates in USD multiplied by quantity, not live market prices. Cards without a value are excluded.';
  $('value-history-details').hidden = history.length === 0;
  $('value-chart').innerHTML = '';
  $('value-history-list').innerHTML = '';
  if (history.length === 0) {
    $('value-history-note').textContent = 'History begins when you enter a value.';
    return;
  }
  const dates = history.map((point) => Date.parse(point.at));
  const values = history.map((point) => point.cents);
  const firstTime = dates.reduce((min, date) => Math.min(min, date));
  const timeRange = dates.reduce((max, date) => Math.max(max, date)) - firstTime;
  const min = values.reduce((lowest, value) => Math.min(lowest, value));
  const max = values.reduce((highest, value) => Math.max(highest, value));
  const points = history.map((point, index) => {
    const x = timeRange ? 5 + 590 * (dates[index] - firstTime) / timeRange
      : history.length === 1 ? 300 : 5 + 590 * index / (history.length - 1);
    const y = max === min ? 55 : 105 - 100 * (point.cents - min) / (max - min);
    return { x: x.toFixed(2), y: y.toFixed(2) };
  });
  $('value-chart').innerHTML = `<svg viewBox="0 0 600 110" preserveAspectRatio="none"><polyline points="${points.map((point) => `${point.x},${point.y}`).join(' ')}"></polyline>${points.map((point) => `<circle cx="${point.x}" cy="${point.y}" r="3"></circle>`).join('')}</svg>`;
  const change = values[values.length - 1] - values[0];
  const signedChange = `${change > 0 ? '+' : change < 0 ? '-' : ''}${formatValue(Math.abs(change))}`;
  $('value-history-note').textContent = `${signedChange} since first entry · Range: ${formatValue(min)} to ${formatValue(max)} · ${new Date(dates[0]).toLocaleString()} to ${new Date(dates[dates.length - 1]).toLocaleString()}. Changes include cards added or removed.`;
  $('value-history-list').innerHTML = [...history].reverse().map((point) =>
    `<li>${escapeHtml(new Date(point.at).toLocaleString())}: ${escapeHtml(formatValue(point.cents))}</li>`).join('');
}

function sortCards(cards) {
  const sort = $('sort').value;
  if (sort === 'newest' || !sort) return cards;
  return [...cards].sort((a, b) => {
    if (sort === 'value-high' || sort === 'value-low') {
      if (a.manualValueCents == null) return b.manualValueCents == null ? 0 : 1;
      if (b.manualValueCents == null) return -1;
      return sort === 'value-high'
        ? b.manualValueCents - a.manualValueCents : a.manualValueCents - b.manualValueCents;
    }
    if (sort === 'player-asc' || sort === 'player-desc') {
      const order = String(a.player || '').localeCompare(String(b.player || ''), undefined, { sensitivity: 'base', numeric: true });
      return sort === 'player-asc' ? order : -order;
    }
    return 0;
  });
}

function marketResultsMarkup(card, comps, asks, id) {
  const query = compsQuery(card);
  const currentComps = comps?.query === query ? comps : null;
  const sales = currentComps ? currentComps.sales.filter((sale) =>
    !currentComps.excludePsa || !/\bpsa(?=\b|\d)/i.test(sale.title)) : [];
  const prices = sales.flatMap((sale) => sale.priceCents == null ? [] : [sale.priceCents]);
  const average = prices.length ? Math.round(prices.reduce((sum, price) => sum + price, 0) / prices.length) : null;
  const currentAsks = asks?.query === query.slice(0, 180) ? asks : null;
  const usdAsks = currentAsks ? currentAsks.listings.filter((listing) => listing.currency === 'USD') : [];
  const visibleAsks = usdAsks.filter((listing) =>
    !currentAsks.excludePsa || !/\bpsa(?=\b|\d)/i.test(listing.title));
  const askCents = visibleAsks.map((listing) => Math.round(listing.price * 100));
  const averageAsk = askCents.length ? Math.round(askCents.reduce((sum, price) => sum + price, 0) / askCents.length) : null;
  return `${currentComps ? `<section class="sold-comps" aria-label="eBay sold comparisons">
    <p><strong>CompSniper-reported eBay sold comparisons</strong></p>
    <label class="comps-filter"><input type="checkbox" data-action="exclude-psa" data-id="${id}" ${currentComps.excludePsa ? 'checked' : ''}> Exclude titles mentioning PSA</label>
    ${currentComps.excludePsa ? `<p>${currentComps.sales.length - sales.length} PSA-titled listings hidden. Titles may not identify every graded card.</p>` : ''}
    <p>${average == null ? 'No usable USD prices for an average.' : `Average: ${escapeHtml(formatValue(average))} from ${prices.length} ${prices.length === 1 ? 'sale' : 'sales'}`}</p>
    <p>Search: ${escapeHtml(currentComps.query)}. Results may be similar rather than exact; check each listing. Shipping is excluded. Prices are not your saved value.</p>
    ${currentComps.matchQuality === 'similar' ? '<p>CompSniper marked these as similar matches.</p>' : ''}
    ${currentComps.omittedCount ? `<p>${currentComps.omittedCount} incomplete listings omitted.</p>` : ''}
    ${sales.length ? `<details><summary>View ${sales.length} sold listings</summary>${sales.map((sale) => `<a class="sold-comps-item" href="${escapeHtml(sale.url)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(sale.title)}<small>${escapeHtml(sale.date)}</small></span><strong>${sale.priceCents == null ? escapeHtml(sale.priceNote) : escapeHtml(formatValue(sale.priceCents))}</strong></a>`).join('')}</details>` : '<p>No sold listings to show.</p>'}
    <p>Unconfirmed prices and unavailable Best Offers are excluded from the average. Checked ${escapeHtml(new Date(currentComps.checkedAt).toLocaleString())}.</p>
  </section>` : ''}
  ${currentAsks ? `<section class="sold-comps" aria-label="eBay active asking prices">
    <p><strong>eBay active asking prices (not sold prices)</strong></p>
    <label class="comps-filter"><input type="checkbox" data-action="exclude-psa-asks" data-id="${id}" ${currentAsks.excludePsa ? 'checked' : ''}> Exclude titles mentioning PSA</label>
    ${currentAsks.excludePsa ? `<p>${usdAsks.length - visibleAsks.length} PSA-titled listings hidden. Titles may not identify every graded card.</p>` : ''}
    <p>${averageAsk == null ? 'No usable USD asking prices for an average.' : `Average asking price: ${escapeHtml(formatValue(averageAsk))} from ${visibleAsks.length} ${visibleAsks.length === 1 ? 'listing' : 'listings'}`}</p>
    <p>Search: ${escapeHtml(currentAsks.query)}. Listings may not match your card; check each one. Shipping and non-USD prices are excluded. This does not change your saved value.</p>
    ${visibleAsks.length ? `<details><summary>View ${visibleAsks.length} active listings</summary>${visibleAsks.map((listing) => `<a class="sold-comps-item" href="${escapeHtml(listing.url)}" target="_blank" rel="noopener noreferrer"><span>${escapeHtml(listing.title)}</span><strong>${escapeHtml(formatValue(Math.round(listing.price * 100)))}</strong></a>`).join('')}</details>` : '<p>No active USD listings to show.</p>'}
    <p>Checked ${escapeHtml(new Date(currentAsks.checkedAt).toLocaleString())}.</p>
  </section>` : ''}`;
}

function renderCards() {
  const query = $('filter').value.trim().toLowerCase();
  const cards = sortCards(state.cards.filter((card) =>
    [card.player, card.sport, card.year, card.setName, card.cardNumber, card.parallel]
      .some((value) => String(value || '').toLowerCase().includes(query))));
  $('collection-title').textContent = `${state.owner}'s collection`;
  $('count').textContent = state.cards.reduce((count, card) => count + (card.quantity ?? 1), 0);
  $('empty').hidden = cards.length > 0;
  $('empty-title').textContent = query ? 'No cards match that search.' : 'A little room for a first.';
  $('empty-description').textContent = query ? 'Try another player, set, or card number.' : 'Use Add a card to get started.';
  const pinnedCards = sortCards(state.cards.filter((card) => card.pinned));
  $('favorites-count').textContent = pinnedCards.length;
  $('favorites-empty').hidden = pinnedCards.length > 0;
  function cardMarkup(card) {
    const id = escapeHtml(card.id);
    const initials = String(card.player || '').split(/\s+/).map((part) => part[0] || '').join('').slice(0, 2);
    const photo = savedPhoto(card);
    const backPhoto = savedPhoto(card, 'back');
    const query = compsQuery(card);
    const comps = state.comps.get(card.id);
    const currentComps = comps?.query === query ? comps : null;
    const askQuery = query.slice(0, 180);
    const asks = state.asks.get(card.id);
    const currentAsks = asks?.query === askQuery ? asks : null;
    return `<article class="collection-card">
      <button type="button" class="card-cover ${card.sport === 'Basketball' ? 'basketball' : ''}" data-action="edit" data-id="${id}" aria-label="View details for ${escapeHtml(title(card))}">
        ${photo || backPhoto ? `<span class="card-photos">
          ${photo ? `<img class="card-photo" src="${escapeHtml(photo)}" alt="">` : '<span class="card-photo-placeholder">Front not added</span>'}
          ${backPhoto ? `<img class="card-photo" src="${escapeHtml(backPhoto)}" alt="">` : ''}
        </span>` : `
        <span class="sport-tag">${escapeHtml(card.sport)}</span><span class="cover-year">${escapeHtml(card.year || '—')}</span>
        <span class="cover-initials">${escapeHtml(initials || 'CC')}</span>
        <span class="cover-name">${escapeHtml(card.player)}<small>${escapeHtml(card.setName || 'Card set')} ${card.cardNumber ? `· #${escapeHtml(card.cardNumber)}` : ''}</small></span>`}
      </button>
      <div class="card-content">
        <div class="card-title-row">
          <button type="button" class="card-info" data-action="edit" data-id="${id}" aria-label="View details for ${escapeHtml(title(card))}">
            <span class="card-title" role="heading" aria-level="3">${escapeHtml(title(card))}</span>
            ${card.grade ? `<span class="card-meta">${escapeHtml(card.grade)}</span>` : ''}
            ${card.quantity && card.quantity > 1 ? `<span class="card-meta">Quantity: ${card.quantity}</span>` : ''}
            ${card.manualValueCents == null ? '' : `<span class="card-meta">Your value: ${escapeHtml(formatValue(card.manualValueCents))}${card.quantity > 1 ? ' each' : ''}</span>`}
          </button>
          <div class="title-actions"><button class="pin-button" data-action="pin" data-id="${id}" aria-pressed="${Boolean(card.pinned)}" aria-label="${card.pinned ? 'Unpin' : 'Pin'} ${escapeHtml(title(card))}">${card.pinned ? '★ Pinned' : '☆ Pin'}</button><button class="more-button" data-action="edit" data-id="${id}" aria-label="Edit ${escapeHtml(title(card))}">•••</button></div>
        </div>
        ${marketResultsMarkup(card, comps, asks, id)}
        ${state.loading?.id === card.id ? `<p class="loading-indicator" role="status"><span class="loading-spinner" aria-hidden="true"></span>${state.loading.action === 'comps' ? 'Searching sold comparisons...' : 'Searching eBay asking prices...'}</p>` : ''}
        <div class="card-actions">
          <a class="ebay-search-link" href="${escapeHtml(ebaySearchUrl(card))}" target="_blank" rel="noopener noreferrer">Find on eBay ↗</a>
          ${state.soldComps ? `<button type="button" class="comps-button" data-action="comps" data-id="${id}" aria-label="${currentComps ? 'Refresh' : 'Find'} sold comps for ${escapeHtml(title(card))}">${currentComps ? 'Refresh sold comps' : 'Find sold comps'}</button>` : ''}
          ${state.pricing ? `<button type="button" class="comps-button" data-action="asks" data-id="${id}" aria-label="${currentAsks ? 'Refresh' : 'Find'} eBay asking prices for ${escapeHtml(title(card))}">${currentAsks ? 'Refresh asking prices' : 'Find asking prices'}</button>` : ''}
          <button class="remove-button" data-action="remove" data-id="${id}">Remove</button>
        </div>
      </div>
    </article>`;
  }
  $('cards').innerHTML = cards.map(cardMarkup).join('');
  $('favorites-cards').innerHTML = pinnedCards.map(cardMarkup).join('');
  renderValue();
  setBusy(state.busy);
}

function legacyLocalKey(owner) {
  return `card-cabinet.cards.v1.${owner}`;
}

function localKey(owner) {
  return `card-cabinet.collection.v2.${owner}`;
}

function readLocalCollection(owner) {
  let saved;
  let legacy = false;
  try {
    saved = localStorage.getItem(localKey(owner));
    if (saved === null) {
      saved = localStorage.getItem(legacyLocalKey(owner));
      legacy = saved !== null;
    }
  } catch {
    throw new Error('Could not access saved cards in this browser. Check your browser storage settings.');
  }
  if (saved === null) return { cards: [], valueHistory: [] };
  let data;
  try {
    data = JSON.parse(saved);
  } catch {
    throw new Error('Saved cards could not be read. They have not been overwritten.');
  }
  const cards = legacy ? data : data?.cards;
  const valueHistory = legacy ? [] : data?.valueHistory;
  if (!Array.isArray(cards) || cards.some((card) => !card || typeof card !== 'object'
    || card.owner !== owner || typeof card.id !== 'string' || typeof card.player !== 'string'
    || (card.manualValueCents != null && (!Number.isSafeInteger(card.manualValueCents) || card.manualValueCents < 0)))
    || !Array.isArray(valueHistory) || valueHistory.some((point) => !point
      || typeof point.at !== 'string' || !Number.isFinite(Date.parse(point.at))
      || !Number.isSafeInteger(point.cents) || point.cents < 0)) {
    throw new Error('Saved cards have an invalid format. They have not been overwritten.');
  }
  totalValue(cards);
  return { cards, valueHistory };
}

async function loadCards(owner = state.owner) {
  const data = await request(`/api/cards?owner=${encodeURIComponent(owner)}`);
  if (!Array.isArray(data.cards) || !Array.isArray(data.valueHistory)) throw new Error('The online service returned an invalid collection.');
  const changed = !state.ready || owner !== state.owner
    || JSON.stringify(data.cards) !== JSON.stringify(state.cards)
    || JSON.stringify(data.valueHistory) !== JSON.stringify(state.valueHistory);
  state.owner = owner;
  state.cards = data.cards;
  state.valueHistory = data.valueHistory;
  if (changed) renderCards();
}

function relicValue() {
  const form = $('card-form').elements;
  return form.relic.value === 'Other' ? form.relicOther.value.trim() : form.relic.value;
}

function updateRelicField() {
  const other = $('card-form').elements.relic.value === 'Other';
  $('relic-other-field').hidden = !other;
  $('card-form').elements.relicOther.required = other;
}

function draftCard() {
  const form = $('card-form').elements;
  return {
    ...Object.fromEntries(fields.map((field) => [field, form[field].value.trim()])),
    relic: relicValue(),
    serialTotal: form.serialTotal.value.trim(),
    autograph: form.autograph.checked,
    rookie: form.rookie.checked,
  };
}

function renderModalMarket() {
  const card = draftCard();
  const query = compsQuery(card);
  const comps = state.modalComps?.query === query ? state.modalComps : null;
  const asks = state.modalAsks?.query === query.slice(0, 180) ? state.modalAsks : null;
  $('modal-market').innerHTML = `${marketResultsMarkup(card, comps, asks, '')}
    ${state.modalLoading ? `<p class="loading-indicator" role="status"><span class="loading-spinner" aria-hidden="true"></span>${state.modalLoading === 'comps' ? 'Searching sold comparisons...' : 'Searching eBay asking prices...'}</p>` : ''}
    <div class="card-actions">
      <a class="ebay-search-link" href="${escapeHtml(ebaySearchUrl(card))}" target="_blank" rel="noopener noreferrer">Find on eBay ↗</a>
      ${state.soldComps ? `<button type="button" class="comps-button" data-action="comps" ${state.busy ? 'disabled' : ''}>${comps ? 'Refresh sold comps' : 'Find sold comps'}</button>` : ''}
      ${state.pricing ? `<button type="button" class="comps-button" data-action="asks" ${state.busy ? 'disabled' : ''}>${asks ? 'Refresh asking prices' : 'Find asking prices'}</button>` : ''}
    </div>`;
}

function setTransferMode(enabled) {
  state.transferring = enabled;
  $('start-transfer').hidden = enabled;
  $('transfer-destination-field').hidden = !enabled;
  $('transfer-quantity-field').hidden = !enabled;
  $('transfer-destination').required = enabled;
  $('transfer-quantity').required = enabled;
  $('cancel-transfer').hidden = !enabled;
  $('save-card').textContent = enabled ? 'Transfer card' : 'Save card';
  $('dialog-message').textContent = '';
}

function openCard(card) {
  clearPhoto();
  state.editing = card || null;
  $('card-form').reset();
  $('card-form').elements.quantity.value = String(card?.quantity ?? 1);
  $('transfer-quantity').value = '1';
  state.pendingTransfer = null;
  $('collector-field').hidden = Boolean(card);
  $('transfer-section').hidden = !card;
  $('transfer-destination').innerHTML = `<option value="">Choose a collector</option>${owners
    .filter((owner) => owner !== card?.owner)
    .map((owner) => `<option value="${escapeHtml(owner)}">${escapeHtml(owner)}</option>`).join('')}`;
  $('transfer-destination').value = '';
  setTransferMode(false);
  $('photo').value = '';
  $('photo-name').textContent = 'Add a card photo';
  $('dialog-message').textContent = '';
  $('identify-message').textContent = '';
  $('modal-market-message').textContent = '';
  $('photo-instruction').hidden = Boolean(card?.hasPhoto || card?.hasBackPhoto);
  $('identify-privacy').hidden = false;
  state.modalComps = null;
  state.modalAsks = null;
  state.modalLoading = '';
  $('dialog-title').textContent = card ? 'Card details' : 'New card';
  $('card-form').elements.collector.value = card?.owner || state.owner;
  $('photo-side').value = 'front';
  if (card) {
    fields.forEach((field) => { $('card-form').elements[field].value = card[field] || ''; });
    $('card-form').elements.serialNumber.value = card.serialNumber || '';
    $('card-form').elements.serialTotal.value = card.serialTotal || '';
    $('card-form').elements.autograph.checked = Boolean(card.autograph);
    $('card-form').elements.rookie.checked = Boolean(card.rookie);
    if (card.manualValueCents != null) $('card-form').elements.manualValue.value = (card.manualValueCents / 100).toFixed(2);
    const photo = savedPhoto(card);
    if (photo) {
      $('photo-preview').src = photo;
      $('photo-preview').hidden = false;
    }
    const backPhoto = savedPhoto(card, 'back');
    if (backPhoto) {
      $('back-photo-preview').src = backPhoto;
      $('back-photo-preview').hidden = false;
    }
  }
  const relic = card?.relic || '';
  $('card-form').elements.relic.value = relicTypes.includes(relic) ? relic : relic ? 'Other' : '';
  $('card-form').elements.relicOther.value = relic && !relicTypes.includes(relic) ? relic : '';
  updateRelicField();
  renderModalMarket();
  $('identify').disabled = true;
  const scrollY = window.scrollY;
  $('card-dialog').showModal();
  modalScrollY = scrollY;
  previousBodyTop = document.body.style.top;
  document.body.style.top = `-${scrollY}px`;
  document.documentElement.classList.add('modal-open');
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
  $('photo').value = '';
  for (const side of ['front', 'back']) {
    if (photos[side].url) URL.revokeObjectURL(photos[side].url);
    photos[side] = { blob: null, url: '' };
    const preview = $(side === 'front' ? 'photo-preview' : 'back-photo-preview');
    preview.removeAttribute('src');
    preview.hidden = true;
  }
  $('identify').disabled = true;
}

function setPhoto(blob, label) {
  const side = $('photo-side').value;
  if (photos[side].url) URL.revokeObjectURL(photos[side].url);
  photos[side] = { blob, url: URL.createObjectURL(blob) };
  const preview = $(side === 'front' ? 'photo-preview' : 'back-photo-preview');
  preview.src = photos[side].url;
  preview.hidden = false;
  $('photo-name').textContent = label;
  $('photo-instruction').hidden = true;
  $('identify-privacy').hidden = false;
  $('identify-message').textContent = '';
  $('identify').disabled = state.busy || !state.identify || !photos.front.blob;
}

async function preparePhoto(url) {
  const image = new Image();
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = () => reject(new Error('Could not read the photo. Choose another image.'));
    image.src = url;
  });
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('The photo has no image content.');
  const scale = Math.min(1, 800 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Could not prepare the photo for saving.');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  const photo = canvas.toDataURL('image/jpeg', 0.75);
  if (!photo.startsWith('data:image/jpeg;base64,')) throw new Error('Could not prepare the photo for saving.');
  return photo;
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
  const data = await request(card.id ? `/api/cards/${encodeURIComponent(card.id)}` : '/api/cards',
    jsonOptions(card.id ? 'PUT' : 'POST', { ...card, sourceOwner: state.owner }));
  if (!data.card) throw new Error('The online service did not return the saved card.');
}

async function refreshAfterChange() {
  try {
    await loadCards();
  } catch (error) {
    state.ready = false;
    throw new Error(`The change was saved, but the collection could not be refreshed. Reload the page. ${error.message}`);
  }
}

async function perform(action, messageId = 'dialog-message') {
  if (state.busy) return;
  showMessage('error', '');
  setBusy(true);
  try {
    await action();
  } catch (error) {
    showMessage('error', error.message || 'The operation failed.');
    if ($('card-dialog').open) $(messageId).textContent = error.message || 'The operation failed.';
  } finally {
    setBusy(false);
  }
}

$('add-card').addEventListener('click', () => openCard(null));
$('new-card').addEventListener('click', () => openCard(null));
$('filter').addEventListener('input', renderCards);
$('sort').addEventListener('change', renderCards);
$('theme-toggle').addEventListener('click', () => {
  const dark = document.body.classList.toggle('dark');
  $('theme-toggle').setAttribute('aria-pressed', String(dark));
  $('theme-toggle').setAttribute('title', dark ? 'Switch to light mode' : 'Switch to dark mode');
  $('theme-color').setAttribute('content', dark ? '#111827' : '#ffffff');
  const icon = `src/icon-${dark ? 'dark' : 'light'}.svg`;
  $('brand-mark').setAttribute('src', icon);
  $('favicon').setAttribute('href', icon);
});
$('close-dialog').addEventListener('click', () => $('card-dialog').close());
$('cancel-dialog').addEventListener('click', () => $('card-dialog').close());
$('start-transfer').addEventListener('click', () => {
  if (!state.editing || state.busy) return;
  setTransferMode(true);
  $('transfer-destination').focus();
});
$('cancel-transfer').addEventListener('click', () => {
  setTransferMode(false);
  $('transfer-destination').value = '';
  $('start-transfer').focus();
});
$('transfer-confirm-cancel').addEventListener('click', () => $('transfer-confirm').close());
$('transfer-confirm').addEventListener('close', () => { state.pendingTransfer = null; });
$('transfer-confirm-proceed').addEventListener('click', () => {
  if (state.busy || !state.pendingTransfer) return;
  const card = state.pendingTransfer;
  $('transfer-confirm').close();
  perform(() => saveCard(card));
});
$('card-dialog').addEventListener('close', () => {
  if ($('transfer-confirm').open) $('transfer-confirm').close();
  state.pendingTransfer = null;
  clearPhoto();
  document.documentElement.classList.remove('modal-open');
  document.body.style.top = previousBodyTop;
  window.scrollTo(0, modalScrollY);
});
$('card-dialog').addEventListener('cancel', (event) => {
  if (state.busy) event.preventDefault();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopCamera();
  else refreshInBackground();
});
$('owner').addEventListener('change', () => perform(async () => {
  try {
    await loadCards($('owner').value);
  } catch (error) {
    $('owner').value = state.owner;
    throw error;
  }
  try {
    localStorage.setItem('card-cabinet.owner', state.owner);
  } catch {
    showMessage('error', 'The collection loaded, but this browser could not remember your collector selection.');
  }
}));
$('import-cards').addEventListener('click', () => perform(async () => {
  if (!confirm('Import previously saved cards from this browser? Existing shared cards are not overwritten. Old portfolio history is not imported, and importing again may restore cards you deleted.')) return;
  const collections = owners.map(readLocalCollection);
  for (const collection of collections) {
    for (const card of collection.cards) {
      await request('/api/cards/import', jsonOptions('POST', card));
    }
  }
  $('import-cards').hidden = true;
  await refreshAfterChange();
  showMessage('notice', 'Previous cards were imported. Original browser data was kept as a backup.');
}));
$('photo').addEventListener('change', () => {
  const file = $('photo').files[0];
  if (!file) return;
  stopCamera();
  setPhoto(file, file.name);
});
$('photo-side').addEventListener('change', () => { $('photo').value = ''; });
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
  setPhoto(blob, 'Camera photo');
  $('dialog-message').textContent = 'Photo captured. Save the card to keep it in the shared collection.';
}));
$('identify').addEventListener('click', () => perform(async () => {
  const form = new FormData();
  if (!photos.front.blob) throw new Error('Take or choose a front photo first.');
  form.append('photo', photos.front.blob, photos.front.blob.name || 'card.jpg');
  form.append('sport', $('card-form').elements.sport.value);
  $('dialog-message').textContent = '';
  $('identify-message').textContent = '';
  $('photo-instruction').hidden = true;
  $('identify-privacy').hidden = true;
  $('identify-loading').hidden = false;
  try {
    const data = await request('/api/identify', { method: 'POST', body: form });
    if (!data.suggestion || typeof data.suggestion !== 'object') throw new Error('No card suggestion was returned.');
    fields.filter((field) => !['notes', 'relic'].includes(field)).forEach((field) => {
      if (data.suggestion[field]) $('card-form').elements[field].value = data.suggestion[field];
    });
    $('identify-message').textContent = data.note || 'This is an AI suggestion. Check every field before saving.';
    renderModalMarket();
  } finally {
    $('identify-loading').hidden = true;
  }
}, 'identify-message'));
$('card-form').addEventListener('input', (event) => {
  const name = event.target.name;
  if (!name) return;
  if (name === 'notes' && /rookie/i.test(event.target.value)) $('card-form').elements.rookie.checked = true;
  renderModalMarket();
});
$('card-form').addEventListener('change', (event) => {
  if (event.target.name === 'relic') updateRelicField();
  if (event.target.name) renderModalMarket();
});
$('modal-market').addEventListener('change', (event) => {
  const action = event.target.dataset.action;
  const result = action === 'exclude-psa' ? state.modalComps : action === 'exclude-psa-asks' ? state.modalAsks : null;
  if (!result || state.busy) return;
  result.excludePsa = event.target.checked;
  renderModalMarket();
  $('modal-market').querySelector(`input[data-action="${action}"]`)?.focus();
});
$('modal-market').addEventListener('click', (event) => {
  const action = event.target.closest('button[data-action]')?.dataset.action;
  if (!['comps', 'asks'].includes(action)) return;
  perform(async () => {
    const query = compsQuery(draftCard()).slice(0, action === 'asks' ? 180 : 200);
    if (query.trim().length < 4) throw new Error('Add more card details before searching.');
    const key = action === 'comps' ? 'modalComps' : 'modalAsks';
    const excludePsa = state[key]?.excludePsa ?? true;
    state[key] = null;
    state.modalLoading = action;
    $('modal-market-message').textContent = '';
    renderModalMarket();
    try {
      const result = await request(action === 'comps' ? '/api/comps/search' : '/api/pricing/search', jsonOptions('POST', { query }));
      if (action === 'comps' ? !validComps(result, query) : !validAsks(result)) {
        throw new Error(action === 'comps' ? 'The online service returned invalid sold comparisons.' : 'The online service returned invalid eBay listings.');
      }
      state[key] = { ...result, query, excludePsa };
    } finally {
      state.modalLoading = '';
      renderModalMarket();
    }
  }, 'modal-market-message');
});
async function saveCard(card) {
  if (photos.front.blob) card.photo = await preparePhoto(photos.front.url);
  if (photos.back.blob) card.backPhoto = await preparePhoto(photos.back.url);
  card.priceHistory ||= [];
  card.soldHistory ||= [];
  if (state.transferring && state.editing) {
    await request(`/api/cards/${encodeURIComponent(card.id)}/transfer`, jsonOptions('POST', {
      sourceOwner: state.owner,
      destinationOwner: card.owner,
      transferQuantity: Number($('transfer-quantity').value),
      version: state.editing.version,
      card,
    }));
  } else {
    await storeCard(card);
  }
  $('card-dialog').close();
  await refreshAfterChange();
}

$('card-form').addEventListener('submit', (event) => {
  event.preventDefault();
  perform(async () => {
    const owner = state.transferring ? $('transfer-destination').value
      : state.editing?.owner || $('card-form').elements.collector.value;
    const card = { ...(state.editing || {}), owner };
    fields.forEach((field) => { card[field] = $('card-form').elements[field].value.trim(); });
    card.relic = relicValue();
    if ($('card-form').elements.relic.value === 'Other' && !card.relic) {
      throw new Error('Specify the relic.');
    }
    if (!owners.includes(card.owner)) throw new Error('Choose a collector.');
    if (state.transferring && (!state.editing || card.owner === state.editing.owner)) {
      throw new Error('Choose a different collector for the transfer.');
    }
    if (!card.player) throw new Error('Enter a player name.');
    if (!['Baseball', 'Basketball'].includes(card.sport)) throw new Error('Choose Baseball or Basketball.');
    card.serialNumber = $('card-form').elements.serialNumber.value.trim();
    card.serialTotal = $('card-form').elements.serialTotal.value.trim();
    if (!((card.serialNumber === '' && card.serialTotal === '')
      || (/^[0-9]{1,10}$/.test(card.serialNumber) && /^[0-9]{1,10}$/.test(card.serialTotal)))) {
      throw new Error('Enter both numbered values as whole numbers, or leave both blank.');
    }
    card.autograph = $('card-form').elements.autograph.checked;
    card.rookie = $('card-form').elements.rookie.checked;
    card.manualValueCents = parseManualValue($('card-form').elements.manualValue.value.trim());
    card.quantity = Number($('card-form').elements.quantity.value);
    if (!Number.isSafeInteger(card.quantity) || card.quantity < 1 || card.quantity > 100000) {
      throw new Error('Quantity must be a whole number from 1 to 100000.');
    }
    if (!Number.isSafeInteger((card.manualValueCents ?? 0) * card.quantity)) {
      throw new Error('The total value for this quantity is too large.');
    }
    if (state.transferring) {
      const transferQuantity = Number($('transfer-quantity').value);
      if (!Number.isSafeInteger(transferQuantity) || transferQuantity < 1
        || transferQuantity > card.quantity) {
        throw new Error(`Enter a transfer quantity from 1 to ${card.quantity}.`);
      }
      state.pendingTransfer = card;
      $('transfer-confirm-message').textContent = `Transfer ${transferQuantity} ${transferQuantity === 1 ? 'copy' : 'copies'} of ${title(card)} to ${card.owner}?`;
      $('transfer-confirm').showModal();
      return;
    }
    await saveCard(card);
  });
});
document.addEventListener('change', (event) => {
  const input = event.target.closest('input[data-action="exclude-psa"], input[data-action="exclude-psa-asks"]');
  const grid = input?.closest('.card-grid');
  if (!input || !grid || state.busy) return;
  const action = input.dataset.action === 'exclude-psa-asks' ? 'exclude-psa-asks' : 'exclude-psa';
  const comps = (action === 'exclude-psa-asks' ? state.asks : state.comps).get(input.dataset.id);
  if (!comps) return;
  comps.excludePsa = input.checked;
  renderCards();
  const replacement = [...grid.querySelectorAll(`input[data-action="${action}"]`)]
    .find((item) => item.dataset.id === input.dataset.id);
  replacement?.focus();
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
      await request(`/api/cards/${encodeURIComponent(card.id)}?owner=${encodeURIComponent(state.owner)}&version=${encodeURIComponent(card.version)}`, { method: 'DELETE' });
    } else if (button.dataset.action === 'comps') {
      const query = compsQuery(card);
      if (query.trim().length < 4) throw new Error('Add more card details before searching sold comparisons.');
      const excludePsa = state.comps.get(card.id)?.excludePsa ?? true;
      state.comps.delete(card.id);
      state.loading = { action: 'comps', id: card.id };
      renderCards();
      const previousNotice = $('notice').textContent;
      showMessage('notice', 'Searching eBay sold comparisons through CompSniper...');
      try {
        const result = await request('/api/comps/search', jsonOptions('POST', { query }));
        if (!validComps(result, query)) {
          throw new Error('The online service returned invalid sold comparisons.');
        }
        state.comps.set(card.id, { ...result, excludePsa });
      } finally {
        showMessage('notice', previousNotice);
        state.loading = null;
        renderCards();
      }
      return;
    } else if (button.dataset.action === 'asks') {
      const query = compsQuery(card).slice(0, 180);
      if (query.trim().length < 4) throw new Error('Add more card details before searching asking prices.');
      const excludePsa = state.asks.get(card.id)?.excludePsa ?? true;
      state.asks.delete(card.id);
      state.loading = { action: 'asks', id: card.id };
      renderCards();
      const previousNotice = $('notice').textContent;
      showMessage('notice', 'Searching eBay active listings...');
      try {
        const result = await request('/api/pricing/search', jsonOptions('POST', { query }));
        if (!validAsks(result)) throw new Error('The online service returned invalid eBay listings.');
        state.asks.set(card.id, { ...result, query, excludePsa });
      } finally {
        showMessage('notice', previousNotice);
        state.loading = null;
        renderCards();
      }
      return;
    }
    await refreshAfterChange();
  });
});

function refreshInBackground() {
  if (!state.ready || state.busy || document.hidden || $('card-dialog').open) return;
  perform(() => loadCards());
}

setInterval(refreshInBackground, 30000);

async function start() {
  setBusy(true);
  try {
    try {
      const owner = localStorage.getItem('card-cabinet.owner');
      if (owners.includes(owner)) state.owner = owner;
    } catch {
      showMessage('error', 'This browser could not read the last collector selection.');
    }
    $('owner').value = state.owner;
    const status = await request('/api/status');
    state.shared = Boolean(status.sharedCollectionsEnabled);
    state.identify = Boolean(status.identificationAvailable);
    state.soldComps = Boolean(status.soldCompsAvailable);
    state.pricing = Boolean(status.pricingAvailable);
    $('comps-hint').hidden = !state.soldComps;
    if (!state.shared) throw new Error('Shared storage is not configured. Cards cannot be loaded or saved yet.');
    if (status.cardDetailsVersion !== 1) throw new Error('The online service needs an update before cards can be loaded or saved.');
    if (status.rookieFieldVersion !== 1) throw new Error('The online service needs an update before cards can be loaded or saved.');
    if (status.quantityFieldVersion !== 1) throw new Error('The online service needs an update before cards can be loaded or saved.');
    await loadCards();
    state.ready = true;
    try {
      $('import-cards').hidden = !owners.some((owner) => readLocalCollection(owner).cards.length);
    } catch (error) {
      showMessage('error', `Could not check previous browser cards: ${error.message}`);
    }
  } catch (error) {
    showMessage('error', error.message || 'Could not load saved cards.');
  } finally {
    $('photo-hint').hidden = state.identify;
    setBusy(false);
  }
}

start();
