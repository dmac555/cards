const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { Blob } = require('node:buffer');

function createBackend(enabled = true) {
  const cards = new Map();
  const histories = { David: [], Ezra: [], Elijah: [] };
  const total = (owner) => [...cards.values()].filter((card) => card.owner === owner)
    .reduce((sum, card) => sum + (card.manualValueCents ?? 0) * (card.quantity ?? 1), 0);
  function record(owners) {
    for (const owner of new Set(owners)) {
      const cents = total(owner);
      const history = histories[owner];
      if ((history.length && history[history.length - 1].cents !== cents)
        || (!history.length && [...cards.values()].some((card) => card.owner === owner && card.manualValueCents != null))) {
        history.push({ at: new Date().toISOString(), cents });
      }
    }
  }
  const response = (data, status = 200) => ({
    ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(data)),
  });
  function external(card) {
    const { photo, backPhoto, ...other } = card;
    return { ...other, hasPhoto: Boolean(photo), hasBackPhoto: Boolean(backPhoto) };
  }
  async function fetch(url, options = {}) {
    const address = new URL(url);
    const method = options.method || 'GET';
    const body = options.body && typeof options.body === 'string' ? JSON.parse(options.body) : {};
    if (address.pathname === '/api/status') return response({ sharedCollectionsEnabled: enabled, identificationAvailable: true, cardDetailsVersion: 1, rookieFieldVersion: 1, quantityFieldVersion: 1 });
    if (address.pathname === '/api/cards' && method === 'GET') {
      const owner = address.searchParams.get('owner');
      return response({ cards: [...cards.values()].filter((card) => card.owner === owner).map(external), valueHistory: histories[owner] });
    }
    if (address.pathname === '/api/cards/import') {
      if (!cards.has(body.id)) {
        cards.set(body.id, { ...body, version: 1 });
        record([body.owner]);
      }
      return response({ importedOrAlreadyPresent: true });
    }
    if (address.pathname.startsWith('/api/cards/') && address.pathname.endsWith('/transfer') && method === 'POST') {
      const id = address.pathname.split('/')[3];
      const old = cards.get(id);
      if (!old || old.owner !== body.sourceOwner || old.version !== body.version
        || body.transferQuantity < 1 || body.transferQuantity > body.card.quantity) {
        return response({ error: 'This card changed or was moved. Reload the page.' }, 409);
      }
      const remaining = body.card.quantity - body.transferQuantity;
      if (remaining === 0) {
        const card = { ...old, ...body.card, owner: body.destinationOwner, quantity: body.transferQuantity, id, version: old.version + 1 };
        cards.set(id, card);
        record([old.owner, card.owner]);
      } else {
        const source = { ...old, ...body.card, owner: body.sourceOwner, quantity: remaining, id, version: old.version + 1 };
        cards.set(id, source);
        const destination = { ...old, ...body.card, id: webcrypto.randomUUID(), owner: body.destinationOwner, quantity: body.transferQuantity, version: 1 };
        cards.set(destination.id, destination);
        record([old.owner, destination.owner]);
      }
      return response({ cards: [...cards.values()].filter((card) => card.owner === body.sourceOwner || card.owner === body.destinationOwner) });
    }
    if (address.pathname === '/api/cards' && method === 'POST') {
      const card = { ...body, id: webcrypto.randomUUID(), version: 1 };
      cards.set(card.id, card);
      record([card.owner]);
      return response({ card: external(card) }, 201);
    }
    const id = address.pathname.split('/').pop();
    const old = cards.get(id);
    if (method === 'PUT') {
      if (!old || old.owner !== body.sourceOwner || old.version !== body.version) {
        return response({ error: 'This card changed or was moved. Reload the page.' }, 409);
      }
      const card = { ...old, ...body, id, version: old.version + 1 };
      cards.set(id, card);
      record([old.owner, card.owner]);
      return response({ card: external(card) });
    }
    if (method === 'DELETE') {
      if (!old || old.owner !== address.searchParams.get('owner')
        || old.version !== Number(address.searchParams.get('version'))) {
        return response({ error: 'This card changed or was moved. Reload the page.' }, 409);
      }
      cards.delete(id);
      record([old.owner]);
      return response({ deleted: true });
    }
    throw new Error(`Unexpected request: ${method} ${url}`);
  }
  return { cards, fetch };
}

function createPage(getUserMedia, options = {}) {
  const elements = new Map();
  const documentHandlers = {};
  const revoked = [];
  const drawings = [];
  const saved = options.saved || new Map();
  const backend = options.backend || createBackend();
  const localStorage = {
    getItem: (key) => saved.has(key) ? saved.get(key) : null,
    setItem: (key, value) => saved.set(key, value),
  };
  function element(id) {
    if (!elements.has(id)) {
      const handlers = {};
      elements.set(id, {
        id, handlers, value: id === 'photo-side' ? 'front' : '', textContent: '', innerHTML: '', hidden: id === 'identify-loading',
        disabled: false, files: [], dataset: {}, open: false, srcObject: null,
        videoWidth: 1200, videoHeight: 1800,
        getBoundingClientRect() {
          return id === 'camera-frame'
            ? { left: 50, top: 50, width: 200, height: 280 }
            : { left: 0, top: 0, width: 300, height: 400 };
        },
        addEventListener(name, callback) { handlers[name] = callback; },
        setAttribute(name, value) { this[name] = value; },
        removeAttribute(name) { delete this[name]; },
        querySelector() { return null; },
        focus() {},
        showModal() { this.open = true; },
        close() { this.open = false; handlers.close?.(); },
        play: async () => {},
      });
    }
    return elements.get(id);
  }
  const form = element('card-form');
  form.elements = Object.fromEntries(
    ['sport', 'player', 'year', 'setName', 'cardNumber', 'parallel', 'grade', 'notes', 'relic', 'relicOther', 'quantity', 'serialNumber', 'serialTotal', 'autograph', 'rookie', 'manualValue', 'collector']
      .map((name) => [name, { value: '', checked: false }]),
  );
  form.reset = () => { for (const field of Object.values(form.elements)) { field.value = ''; field.checked = false; } };
  let dark = true;
  const rootClasses = new Set();
  const document = {
    hidden: false,
    documentElement: { classList: {
      add(name) { rootClasses.add(name); },
      remove(name) { rootClasses.delete(name); },
      contains(name) { return rootClasses.has(name); },
    } },
    body: { style: { top: '' }, classList: { toggle() { dark = !dark; return dark; } } },
    getElementById: element,
    querySelectorAll: () => [],
    addEventListener(name, callback) { documentHandlers[name] = callback; },
    createElement(name) {
      assert.equal(name, 'canvas');
      return {
        getContext: () => ({ fillRect() {}, drawImage(...args) { drawings.push(args); } }),
        toBlob: (callback) => callback(new Blob(['image'], { type: 'image/jpeg' })),
        toDataURL: () => 'data:image/jpeg;base64,cGhvdG8=',
      };
    },
  };
  const urls = class extends URL {};
  urls.createObjectURL = () => 'blob:temporary-photo';
  urls.revokeObjectURL = (url) => revoked.push(url);
  const window = {
    CARD_API_URL: 'https://example.test', scrollY: options.scrollY ?? 0,
    scrollTo(_x, y) { this.scrollY = y; },
  };
  const context = {
    document, window, navigator: { mediaDevices: { getUserMedia } },
    URL: urls, Blob, FormData, Intl, confirm: () => true, localStorage,
    Image: class {
      naturalWidth = 1200;
      naturalHeight = 1800;
      set src(_url) { if (options.invalidImage) this.onerror(); else this.onload(); }
    },
    console, setTimeout, clearTimeout, setInterval() {}, fetch: backend.fetch,
  };
  const source = fs.readFileSync(new URL('../web/app.js', `file://${__filename}`), 'utf8');
  vm.runInNewContext(source, context);
  function click(action, id) {
    documentHandlers.click({ target: { closest: (selector) => selector === '.card-grid' ? {} : { dataset: { action, id } } } });
  }
  return { element, document, window, documentHandlers, revoked, drawings, saved, backend, click };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));
const unusedCamera = async () => { throw new Error('not used'); };

test('theme changes keep the logo and favicon', async () => {
  const page = createPage(unusedCamera);
  await settle();
  page.element('brand-mark').src = 'src/icon-light.svg?v=5';
  page.element('favicon').href = 'src/icon-light.svg?v=5';
  page.element('theme-toggle').handlers.click();
  assert.equal(page.element('brand-mark').src, 'src/icon-light.svg?v=5');
  assert.equal(page.element('favicon').href, 'src/icon-light.svg?v=5');
  page.element('theme-toggle').handlers.click();
  assert.equal(page.element('brand-mark').src, 'src/icon-light.svg?v=5');
  assert.equal(page.element('favicon').href, 'src/icon-light.svg?v=5');
});

test('icon background matches the dark theme primary button', () => {
  const icon = fs.readFileSync(new URL('../web/src/icon-light.svg', `file://${__filename}`), 'utf8');
  const css = fs.readFileSync(new URL('../web/src/styles.css', `file://${__filename}`), 'utf8');
  const iconColor = icon.match(/<rect width="512" height="512" fill="(#[0-9a-f]{6})"/i);
  const buttonColor = css.match(/body\.dark \.button-dark\s*\{[^}]*background:\s*(#[0-9a-f]{6})/i);
  assert.ok(iconColor && buttonColor);
  assert.equal(iconColor[1].toLowerCase(), buttonColor[1].toLowerCase());
});

test('opening and closing either card dialog preserves the page scroll position', async () => {
  const backend = createBackend();
  backend.cards.set('existing', { id: 'existing', owner: 'David', sport: 'Baseball', player: 'Player', version: 1 });
  const page = createPage(unusedCamera, { backend, scrollY: 420 });
  await settle();
  page.document.body.style.top = '2px';

  for (const [open, close] of [
    [() => page.element('add-card').handlers.click(), () => page.element('cancel-dialog').handlers.click()],
    [() => page.click('edit', 'existing'), () => page.element('close-dialog').handlers.click()],
    [() => page.element('new-card').handlers.click(), () => page.element('card-dialog').close()],
  ]) {
    open();
    assert.equal(page.document.documentElement.classList.contains('modal-open'), true);
    assert.equal(page.document.body.style.top, '-420px');
    page.window.scrollY = 0;
    close();
    assert.equal(page.document.documentElement.classList.contains('modal-open'), false);
    assert.equal(page.document.body.style.top, '2px');
    assert.equal(page.window.scrollY, 420);
  }
});

test('Rookie can be checked from notes, saved, and explicitly unchecked', async () => {
  const backend = createBackend();
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.element('add-card').handlers.click();
  assert.match(page.element('modal-market').innerHTML, /Find on eBay/);
  const fields = page.element('card-form').elements;
  fields.player.value = 'Player';
  fields.sport.value = 'Baseball';
  fields.notes.value = 'ROOKIE season';
  page.element('card-form').handlers.input({ target: { name: 'notes', value: fields.notes.value } });
  assert.equal(fields.rookie.checked, true);
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  const id = [...backend.cards.keys()][0];
  assert.equal(backend.cards.get(id).rookie, true);
  assert.match(page.element('cards').innerHTML, /Rookie/);
  page.click('edit', id);
  assert.equal(fields.rookie.checked, true);
  fields.rookie.checked = false;
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.equal(backend.cards.get(id).rookie, false);
  page.click('edit', id);
  assert.equal(fields.rookie.checked, false);
  assert.equal(fields.notes.value, 'ROOKIE season');
});

test('modal searches use unsaved details without changing the saved card', async () => {
  const backend = createBackend();
  const fetch = backend.fetch;
  const queries = [];
  backend.fetch = async (url, options = {}) => {
    if (url.endsWith('/api/status')) return { ok: true, json: async () => ({
      sharedCollectionsEnabled: true, cardDetailsVersion: 1, rookieFieldVersion: 1, quantityFieldVersion: 1, soldCompsAvailable: true, pricingAvailable: true,
    }) };
    if (url.endsWith('/api/comps/search') || url.endsWith('/api/pricing/search')) {
      const { query } = JSON.parse(options.body);
      queries.push(query);
      return { ok: true, json: async () => url.endsWith('/api/comps/search')
        ? { query, averageCents: 3000, averageCount: 2, omittedCount: 0, checkedAt: '2026-03-10T12:00:00Z',
          sales: [
            { id: '1', title: 'Card', date: '2026-03-09', priceCents: 1000, priceNote: '', url: 'https://www.ebay.com/itm/1' },
            { id: '2', title: 'PSA 10 Card', date: '2026-03-09', priceCents: 5000, priceNote: '', url: 'https://www.ebay.com/itm/2' },
          ] }
        : { priceType: 'active_listing_asking_price', checkedAt: '2026-03-10T12:00:00Z',
          listings: [{ title: 'Card', price: 20, currency: 'USD', url: 'https://www.ebay.com/itm/2' }] } };
    }
    return fetch(url, options);
  };
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.element('add-card').handlers.click();
  const fields = page.element('card-form').elements;
  fields.player.value = 'Player';
  fields.rookie.checked = true;
  page.element('card-form').handlers.input({ target: { name: 'player' } });
  assert.match(page.element('modal-market').innerHTML, /Player\+rookie/);
  for (const action of ['comps', 'asks']) {
    page.element('modal-market').handlers.click({ target: { closest: () => ({ dataset: { action } }) } });
    await settle();
  }
  assert.deepEqual(queries, ['Player rookie', 'Player rookie']);
  assert.match(page.element('modal-market').innerHTML, /Average: \$10\.00/);
  assert.match(page.element('modal-market').innerHTML, /Average asking price: \$20\.00/);
  page.element('modal-market').handlers.change({ target: { dataset: { action: 'exclude-psa' }, checked: false } });
  assert.match(page.element('modal-market').innerHTML, /Average: \$30\.00/);
  assert.equal(queries.length, 2);
  assert.equal(backend.cards.size, 0);
  fields.player.value = 'Another player';
  page.element('card-form').handlers.input({ target: { name: 'player' } });
  assert.doesNotMatch(page.element('modal-market').innerHTML, /Average:/);
  assert.doesNotMatch(page.element('modal-market').innerHTML, /Average asking price/);
});

test('card details appear in titles and survive editing on another device', async () => {
  const backend = createBackend();
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.element('add-card').handlers.click();
  const fields = page.element('card-form').elements;
  fields.player.value = 'Player';
  fields.sport.value = 'Baseball';
  fields.parallel.value = 'Gold Refractor';
  fields.serialNumber.value = '04';
  fields.serialTotal.value = '25';
  fields.relic.value = 'Jersey';
  fields.autograph.checked = true;
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  const id = [...backend.cards.keys()][0];
  const other = createPage(unusedCamera, { backend });
  await settle();
  assert.match(other.element('cards').innerHTML, /Gold Refractor · 04\/25 · Relic: Jersey · Autograph/);
  other.click('edit', id);
  const edit = other.element('card-form').elements;
  assert.equal(edit.serialNumber.value, '04');
  assert.equal(edit.serialTotal.value, '25');
  assert.equal(edit.relic.value, 'Jersey');
  assert.equal(edit.autograph.checked, true);
  edit.serialNumber.value = '';
  edit.serialTotal.value = '';
  edit.relic.value = '';
  edit.autograph.checked = false;
  other.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.doesNotMatch(other.element('cards').innerHTML, /04\/25|Relic: Jersey|Autograph/);
});

test('relic defaults to none and Other requires and saves a description', async () => {
  const backend = createBackend();
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.element('add-card').handlers.click();
  const fields = page.element('card-form').elements;
  assert.equal(fields.relic.value, '');
  assert.equal(page.element('relic-other-field').hidden, true);
  fields.player.value = 'Player';
  fields.sport.value = 'Baseball';
  fields.relic.value = 'Other';
  page.element('card-form').handlers.change({ target: { name: 'relic' } });
  assert.equal(page.element('relic-other-field').hidden, false);
  assert.equal(fields.relicOther.required, true);
  fields.relicOther.value = '   ';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.match(page.element('dialog-message').textContent, /Specify the relic/);
  assert.equal(backend.cards.size, 0);
  fields.relicOther.value = '  Glove patch  ';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  const card = [...backend.cards.values()][0];
  assert.equal(card.relic, 'Glove patch');
  assert.match(page.element('cards').innerHTML, /Relic: Glove patch/);
  page.click('edit', card.id);
  assert.equal(fields.relic.value, 'Other');
  assert.equal(fields.relicOther.value, 'Glove patch');
  fields.relic.value = '';
  page.element('card-form').handlers.change({ target: { name: 'relic' } });
  assert.equal(page.element('relic-other-field').hidden, true);
  assert.equal(fields.relicOther.required, false);
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.equal(backend.cards.get(card.id).relic, '');
});

test('editing existing relic types and custom descriptions preserves their values', async () => {
  const backend = createBackend();
  for (const relic of ['Jersey', 'Bat', 'Sweater', 'jersey patch', 'Other']) {
    backend.cards.set(relic, { id: relic, owner: 'David', sport: 'Baseball', player: 'Player', relic, version: 1 });
  }
  const page = createPage(unusedCamera, { backend });
  await settle();
  const fields = page.element('card-form').elements;
  for (const relic of ['Jersey', 'Bat', 'Sweater', 'jersey patch', 'Other']) {
    page.click('edit', relic);
    const custom = !['Jersey', 'Bat', 'Sweater'].includes(relic);
    assert.equal(fields.relic.value, custom ? 'Other' : relic);
    assert.equal(page.element('relic-other-field').hidden, !custom);
    if (custom) assert.equal(fields.relicOther.value, relic);
    page.element('card-form').handlers.submit({ preventDefault() {} });
    await settle();
    assert.equal(backend.cards.get(relic).relic, relic);
  }
});

test('an incomplete numbered pair is not saved', async () => {
  const backend = createBackend();
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.element('add-card').handlers.click();
  const fields = page.element('card-form').elements;
  fields.player.value = 'Player';
  fields.sport.value = 'Baseball';
  fields.serialNumber.value = '4';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.match(page.element('dialog-message').textContent, /both numbered values/);
  assert.equal(backend.cards.size, 0);
});

test('sorts collection and pinned cards by value or player, keeping unpriced cards last', async () => {
  const backend = createBackend();
  for (const [player, value, pinned] of [
    ['Zoe', 0, true], ['Alice', null, true], ['Bob', 1025, true], ['Cara', 1025, false],
  ]) {
    backend.cards.set(player, {
      id: player, owner: 'David', sport: 'Baseball', player, manualValueCents: value, pinned, version: 1,
    });
  }
  const page = createPage(unusedCamera, { backend });
  await settle();
  const names = (id) => [...page.element(id).innerHTML.matchAll(/class="card-title" role="heading" aria-level="3">([^<]+)</g)]
    .map((match) => match[1]);
  const select = (value) => {
    page.element('sort').value = value;
    page.element('sort').handlers.change();
  };
  assert.deepEqual(names('cards'), ['Zoe', 'Alice', 'Bob', 'Cara']);
  select('value-high');
  assert.deepEqual(names('cards'), ['Bob', 'Cara', 'Zoe', 'Alice']);
  assert.deepEqual(names('favorites-cards'), ['Bob', 'Zoe', 'Alice']);
  select('value-low');
  assert.deepEqual(names('cards'), ['Zoe', 'Bob', 'Cara', 'Alice']);
  select('player-asc');
  assert.deepEqual(names('cards'), ['Alice', 'Bob', 'Cara', 'Zoe']);
  select('player-desc');
  assert.deepEqual(names('cards'), ['Zoe', 'Cara', 'Bob', 'Alice']);
  select('newest');
  assert.deepEqual(names('cards'), ['Zoe', 'Alice', 'Bob', 'Cara']);
});

test('sold comps are searched only on demand and never change saved values', async () => {
  const backend = createBackend();
  const id = '11111111-1111-4111-8111-111111111111';
  backend.cards.set(id, {
    id, owner: 'David', sport: 'Baseball', player: 'Player', year: '2024', setName: 'Topps',
    serialTotal: '25', autograph: true, manualValueCents: 5000, pinned: true, version: 1,
  });
  const fetch = backend.fetch;
  const queries = [];
  let fail = false;
  let onlyPsa = false;
  backend.fetch = async (url, options = {}) => {
    if (url.endsWith('/api/status')) {
      return { ok: true, json: async () => ({
        sharedCollectionsEnabled: true, cardDetailsVersion: 1, rookieFieldVersion: 1, quantityFieldVersion: 1, soldCompsAvailable: true,
      }) };
    }
    if (url.endsWith('/api/comps/search')) {
      const { query } = JSON.parse(options.body);
      queries.push(query);
      if (fail) return { ok: false, status: 429, json: async () => ({ error: 'CompSniper search failed (429).' }) };
      const sales = [
        { id: '1', title: '<Card>', date: '2026-03-09', priceCents: 1000, priceNote: '', url: 'https://www.ebay.com/itm/1' },
        { id: '2', title: 'Offer', date: '2026-03-08', priceCents: null, priceNote: 'Accepted offer price unavailable', url: 'https://www.ebay.com/itm/2' },
        { id: '3', title: 'PSA10 Player', date: '2026-03-07', priceCents: 5000, priceNote: '', url: 'https://www.ebay.com/itm/3' },
        { id: '4', title: 'psa 9 Offer', date: '2026-03-06', priceCents: null, priceNote: 'Accepted offer price unavailable', url: 'https://www.ebay.com/itm/4' },
        { id: '5', title: 'Psalms card', date: '2026-03-05', priceCents: null, priceNote: 'USD sold price unavailable', url: 'https://www.ebay.com/itm/5' },
      ];
      return { ok: true, json: async () => ({
        query, averageCents: onlyPsa ? 5000 : 3000, averageCount: onlyPsa ? 1 : 2, omittedCount: 0,
        checkedAt: '2026-03-10T12:00:00Z', sales: onlyPsa ? sales.slice(2, 4) : sales,
      }) };
    }
    return fetch(url, options);
  };
  const page = createPage(unusedCamera, { backend });
  await settle();
  assert.equal(queries.length, 0);
  assert.match(page.element('cards').innerHTML, /Find sold comps/);
  page.click('comps', id);
  await settle();
  assert.deepEqual(queries, ['2024 Topps Player /25 autograph']);
  assert.match(page.element('cards').innerHTML, /Average: \$10\.00 from 1 sale/);
  for (const section of ['cards', 'favorites-cards']) {
    assert.match(page.element(section).innerHTML, /Your value: \$50\.00[\s\S]*Average: \$10\.00 from 1 sale[\s\S]*class="card-actions"/);
  }
  assert.match(page.element('cards').innerHTML, /&lt;Card&gt;/);
  assert.match(page.element('cards').innerHTML, /Accepted offer price unavailable/);
  assert.match(page.element('cards').innerHTML, /2 PSA-titled listings hidden/);
  assert.doesNotMatch(page.element('cards').innerHTML, /PSA10 Player|psa 9 Offer/);
  assert.match(page.element('cards').innerHTML, /Psalms card/);
  const filter = (checked) => {
    const grid = { querySelectorAll: () => [] };
    const input = { checked, dataset: { id }, closest: () => grid };
    page.documentHandlers.change({ target: { closest: () => input } });
  };
  filter(false);
  assert.match(page.element('cards').innerHTML, /Average: \$30\.00 from 2 sales/);
  assert.match(page.element('favorites-cards').innerHTML, /PSA10 Player/);
  assert.equal(queries.length, 1);
  filter(true);
  assert.match(page.element('cards').innerHTML, /Average: \$10\.00 from 1 sale/);
  assert.match(page.element('favorites-cards').innerHTML, /Refresh sold comps/);
  assert.equal(page.element('value-total').textContent, '$50.00');
  assert.equal(backend.cards.get(id).manualValueCents, 5000);
  page.element('sort').handlers.change();
  assert.equal(queries.length, 1);
  filter(false);
  page.click('comps', id);
  await settle();
  assert.equal(queries.length, 2);
  assert.match(page.element('cards').innerHTML, /Average: \$30\.00 from 2 sales/);
  filter(true);
  onlyPsa = true;
  page.click('comps', id);
  await settle();
  assert.match(page.element('cards').innerHTML, /No usable USD prices for an average/);
  assert.match(page.element('cards').innerHTML, /No sold listings to show/);
  fail = true;
  page.click('comps', id);
  await settle();
  assert.match(page.element('error').textContent, /429/);
  assert.doesNotMatch(page.element('cards').innerHTML, /Average: \$10\.00/);
  assert.equal(backend.cards.get(id).manualValueCents, 5000);
});

test('sold comps stay hidden until the service is configured', async () => {
  const backend = createBackend();
  backend.cards.set('1', { id: '1', owner: 'David', sport: 'Baseball', player: 'Player', version: 1 });
  const page = createPage(unusedCamera, { backend });
  await settle();
  assert.doesNotMatch(page.element('cards').innerHTML, /Find sold comps/);
  assert.doesNotMatch(page.element('cards').innerHTML, /Find asking prices/);
});

test('asking prices are requested on demand, filtered locally, and never saved as card values', async () => {
  const backend = createBackend();
  const id = '11111111-1111-4111-8111-111111111111';
  backend.cards.set(id, {
    id, owner: 'David', sport: 'Baseball', player: 'Player', year: '2024',
    setName: 'Topps', manualValueCents: 5000, pinned: true, version: 1,
  });
  const fetch = backend.fetch;
  const queries = [];
  let invalid = false;
  let fail = false;
  backend.fetch = async (url, options = {}) => {
    if (url.endsWith('/api/status')) {
      return { ok: true, json: async () => ({
        sharedCollectionsEnabled: true, cardDetailsVersion: 1, rookieFieldVersion: 1, quantityFieldVersion: 1, pricingAvailable: true,
      }) };
    }
    if (url.endsWith('/api/pricing/search')) {
      queries.push(JSON.parse(options.body).query);
      if (fail) return { ok: false, status: 502, json: async () => ({ error: 'eBay search failed.' }) };
      return { ok: true, json: async () => ({
        priceType: 'active_listing_asking_price', checkedAt: '2026-03-10T12:00:00Z',
        listings: [
          { title: '<Raw card>', price: 10, currency: 'USD', url: invalid ? 'javascript:alert(1)' : 'https://www.ebay.com/itm/1' },
          { title: 'PSA10 Player', price: 50, currency: 'USD', url: 'https://www.ebay.com/itm/2' },
          { title: 'Foreign currency', price: 100, currency: 'CAD', url: 'https://www.ebay.com/itm/3' },
        ],
      }) };
    }
    return fetch(url, options);
  };
  const page = createPage(unusedCamera, { backend });
  await settle();
  assert.equal(queries.length, 0);
  assert.match(page.element('cards').innerHTML, /Find asking prices/);
  page.click('asks', id);
  await settle();
  assert.deepEqual(queries, ['2024 Topps Player']);
  assert.match(page.element('cards').innerHTML, /active asking prices \(not sold prices\)/);
  assert.match(page.element('cards').innerHTML, /Average asking price: \$10\.00 from 1 listing/);
  assert.match(page.element('cards').innerHTML, /&lt;Raw card&gt;/);
  assert.doesNotMatch(page.element('cards').innerHTML, /PSA10 Player|Foreign currency/);
  assert.match(page.element('favorites-cards').innerHTML, /Refresh asking prices/);
  const grid = { querySelectorAll: () => [] };
  const input = { checked: false, dataset: { id, action: 'exclude-psa-asks' }, closest: () => grid };
  page.documentHandlers.change({ target: { closest: () => input } });
  assert.match(page.element('cards').innerHTML, /Average asking price: \$30\.00 from 2 listings/);
  assert.equal(queries.length, 1);
  assert.equal(page.element('value-total').textContent, '$50.00');
  assert.equal(backend.cards.get(id).manualValueCents, 5000);
  invalid = true;
  page.click('asks', id);
  await settle();
  assert.match(page.element('error').textContent, /invalid eBay listings/);
  assert.doesNotMatch(page.element('cards').innerHTML, /Average asking price/);
  invalid = false;
  fail = true;
  page.click('asks', id);
  await settle();
  assert.match(page.element('error').textContent, /eBay search failed/);
  assert.equal(backend.cards.get(id).manualValueCents, 5000);
});

test('provider loading indicators appear while requests run and clear on success or failure', async () => {
  const backend = createBackend();
  const id = '11111111-1111-4111-8111-111111111111';
  backend.cards.set(id, { id, owner: 'David', sport: 'Baseball', player: 'Player', version: 1 });
  const fetch = backend.fetch;
  let finish;
  backend.fetch = async (url, options = {}) => {
    if (url.endsWith('/api/status')) {
      return { ok: true, json: async () => ({
        sharedCollectionsEnabled: true, cardDetailsVersion: 1, rookieFieldVersion: 1, quantityFieldVersion: 1,
        identificationAvailable: true, soldCompsAvailable: true, pricingAvailable: true,
      }) };
    }
    if (url.endsWith('/api/comps/search') || url.endsWith('/api/pricing/search') || url.endsWith('/api/identify')) {
      return new Promise((resolve) => { finish = resolve; });
    }
    return fetch(url, options);
  };
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.click('comps', id);
  await settle();
  assert.match(page.element('cards').innerHTML, /loading-spinner[\s\S]*Searching sold comparisons/);
  finish({ ok: true, json: async () => ({
    query: 'Player', sales: [], averageCents: null, averageCount: 0, omittedCount: 0,
    checkedAt: '2026-03-10T12:00:00Z',
  }) });
  await settle();
  assert.doesNotMatch(page.element('cards').innerHTML, /loading-spinner/);
  assert.match(page.element('cards').innerHTML, /No sold listings to show/);

  page.click('asks', id);
  await settle();
  assert.match(page.element('cards').innerHTML, /loading-spinner[\s\S]*Searching eBay asking prices/);
  finish({ ok: false, status: 502, json: async () => ({ error: 'Search failed.' }) });
  await settle();
  assert.doesNotMatch(page.element('cards').innerHTML, /loading-spinner/);
  assert.match(page.element('error').textContent, /Search failed/);

  page.element('add-card').handlers.click();
  assert.equal(page.element('photo-instruction').hidden, false);
  page.element('photo').files = [new Blob(['front'], { type: 'image/jpeg' })];
  page.element('photo').handlers.change();
  assert.equal(page.element('photo-instruction').hidden, true);
  assert.equal(page.element('identify-privacy').hidden, false);
  page.element('identify').handlers.click();
  await settle();
  assert.equal(page.element('identify-privacy').hidden, true);
  assert.equal(page.element('identify-loading').hidden, false);
  assert.equal(page.element('identify').disabled, true);
  finish({ ok: false, status: 502, json: async () => ({ error: 'Identification failed.' }) });
  await settle();
  assert.equal(page.element('identify-loading').hidden, true);
  assert.match(page.element('identify-message').textContent, /Identification failed/);
  assert.equal(page.element('identify').disabled, false);
  page.element('identify').handlers.click();
  await settle();
  finish({ ok: true, json: async () => ({ suggestion: { player: 'Suggested' }, note: 'CardSight suggestion.' }) });
  await settle();
  assert.equal(page.element('identify-message').textContent, 'CardSight suggestion.');
  assert.equal(page.element('dialog-message').textContent, '');
  assert.equal(page.element('card-form').elements.player.value, 'Suggested');
});

test('front and back photos and values are shared, and transferring keeps the card', async () => {
  const backend = createBackend();
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.element('add-card').handlers.click();
  page.element('photo').files = [new Blob(['front'], { type: 'image/jpeg' })];
  page.element('photo').handlers.change();
  page.element('photo-side').value = 'back';
  page.element('photo').files = [new Blob(['back'], { type: 'image/jpeg' })];
  page.element('photo').handlers.change();
  const fields = page.element('card-form').elements;
  fields.player.value = 'Jalen Brunson';
  fields.sport.value = 'Basketball';
  fields.manualValue.value = '10.25';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.equal(page.element('value-total').textContent, '$10.25');
  const card = [...backend.cards.values()][0];
  assert.match(card.photo, /^data:image\/jpeg;base64,/);
  assert.match(card.backPhoto, /^data:image\/jpeg;base64,/);
  const secondDevice = createPage(unusedCamera, { backend });
  await settle();
  const markup = secondDevice.element('cards').innerHTML;
  assert.match(markup, /photo\/front\?version=1[\s\S]*photo\/back\?version=1/);
  assert.match(markup, /<button type="button" class="card-info" data-action="edit"/);
  assert.doesNotMatch(markup, /Details not added/);
  assert.match(markup, /www\.ebay\.com\/sch\/i\.html/);
  secondDevice.click('edit', card.id);
  assert.equal(secondDevice.element('photo-preview').src, `https://example.test/api/cards/${card.id}/photo/front?version=1`);
  assert.equal(secondDevice.element('back-photo-preview').src, `https://example.test/api/cards/${card.id}/photo/back?version=1`);
  assert.equal(secondDevice.element('collector-field').hidden, true);
  assert.equal(secondDevice.element('transfer-section').hidden, false);
  secondDevice.element('start-transfer').handlers.click();
  assert.equal(secondDevice.element('save-card').textContent, 'Transfer card');
  assert.doesNotMatch(secondDevice.element('transfer-destination').innerHTML, /value="David"/);
  assert.match(secondDevice.element('transfer-destination').innerHTML, /value="Elijah"/);
  assert.match(secondDevice.element('transfer-destination').innerHTML, /value="Ezra"/);
  secondDevice.element('card-form').elements.notes.value = 'Updated during transfer';
  secondDevice.element('transfer-destination').value = 'Elijah';
  secondDevice.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.equal(secondDevice.element('transfer-confirm').open, true);
  assert.match(secondDevice.element('transfer-confirm-message').textContent, /Jalen Brunson to Elijah/);
  assert.equal(backend.cards.get(card.id).owner, 'David');
  secondDevice.element('transfer-confirm-cancel').handlers.click();
  assert.equal(secondDevice.element('transfer-confirm').open, false);
  assert.equal(secondDevice.element('card-dialog').open, true);
  assert.equal(backend.cards.get(card.id).owner, 'David');
  secondDevice.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  secondDevice.element('transfer-confirm-proceed').handlers.click();
  await settle();
  assert.equal(secondDevice.element('cards').innerHTML, '');
  assert.equal(backend.cards.get(card.id).photo, card.photo);
  assert.equal(backend.cards.get(card.id).backPhoto, card.backPhoto);
  assert.equal(backend.cards.get(card.id).notes, 'Updated during transfer');
  secondDevice.element('owner').value = 'Elijah';
  secondDevice.element('owner').handlers.change();
  await settle();
  assert.match(secondDevice.element('cards').innerHTML, /Jalen Brunson/);
  assert.equal(secondDevice.element('value-total').textContent, '$10.25');
  assert.equal(secondDevice.saved.get('card-cabinet.owner'), 'Elijah');
  assert.deepEqual([...secondDevice.saved.keys()], ['card-cabinet.owner']);
  const reloaded = createPage(unusedCamera, { backend, saved: secondDevice.saved });
  await settle();
  assert.equal(reloaded.element('owner').value, 'Elijah');
  assert.match(reloaded.element('cards').innerHTML, /Jalen Brunson/);
});

test('quantity persists and a partial transfer preserves both copies and their details', async () => {
  const backend = createBackend();
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.element('add-card').handlers.click();
  const fields = page.element('card-form').elements;
  assert.equal(fields.quantity.value, '1');
  fields.player.value = 'Player';
  fields.sport.value = 'Baseball';
  fields.manualValue.value = '10.00';
  fields.quantity.value = '2';
  page.element('photo').files = [new Blob(['front'], { type: 'image/jpeg' })];
  page.element('photo').handlers.change();
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  const original = [...backend.cards.values()][0];
  assert.equal(original.quantity, 2);
  assert.equal(page.element('count').textContent, 2);
  assert.equal(page.element('value-total').textContent, '$20.00');
  assert.match(page.element('cards').innerHTML, /Quantity: 2/);

  page.click('edit', original.id);
  assert.equal(fields.quantity.value, '2');
  fields.notes.value = 'Edited';
  page.element('start-transfer').handlers.click();
  page.element('transfer-destination').value = 'Ezra';
  page.element('transfer-quantity').value = '3';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.match(page.element('dialog-message').textContent, /quantity from 1 to 2/);
  assert.equal(backend.cards.size, 1);
  page.element('transfer-quantity').value = '1';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  page.element('transfer-confirm-proceed').handlers.click();
  await settle();
  const source = backend.cards.get(original.id);
  const destination = [...backend.cards.values()].find((card) => card.owner === 'Ezra');
  assert.equal(source.quantity, 1);
  assert.equal(destination.quantity, 1);
  assert.equal(destination.photo, source.photo);
  assert.equal(source.notes, 'Edited');
  assert.equal(destination.notes, 'Edited');
  assert.equal(page.element('value-total').textContent, '$10.00');
  page.element('owner').value = 'Ezra';
  page.element('owner').handlers.change();
  await settle();
  assert.equal(page.element('value-total').textContent, '$10.00');
});

test('ordinary editing cannot transfer a card through the collector field', async () => {
  const backend = createBackend();
  const id = '11111111-1111-4111-8111-111111111111';
  backend.cards.set(id, { id, owner: 'David', sport: 'Baseball', player: 'Player', version: 1 });
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.click('edit', id);
  page.element('card-form').elements.collector.value = 'Elijah';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.equal(backend.cards.get(id).owner, 'David');
  assert.equal(page.element('transfer-confirm').open, false);
});

test('transfer rejects the current collector and stale cards without moving them', async () => {
  const backend = createBackend();
  const id = '11111111-1111-4111-8111-111111111111';
  backend.cards.set(id, { id, owner: 'David', sport: 'Baseball', player: 'Player', version: 1 });
  const page = createPage(unusedCamera, { backend });
  await settle();
  page.click('edit', id);
  page.element('start-transfer').handlers.click();
  page.element('transfer-destination').value = 'David';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.match(page.element('dialog-message').textContent, /different collector/);
  assert.equal(page.element('transfer-confirm').open, false);
  assert.equal(backend.cards.get(id).owner, 'David');
  page.element('cancel-transfer').handlers.click();
  assert.equal(page.element('save-card').textContent, 'Save card');
  page.element('start-transfer').handlers.click();
  page.element('transfer-destination').value = 'Ezra';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  backend.cards.get(id).version = 2;
  page.element('transfer-confirm-proceed').handlers.click();
  await settle();
  assert.match(page.element('dialog-message').textContent, /changed or was moved/);
  assert.equal(page.element('card-dialog').open, true);
  assert.equal(backend.cards.get(id).owner, 'David');
});

test('a back-only photo is visible beside a front placeholder', async () => {
  const backend = createBackend();
  const id = '11111111-1111-4111-8111-111111111111';
  backend.cards.set(id, {
    id, owner: 'David', sport: 'Baseball', player: 'Player', version: 1,
    backPhoto: 'data:image/jpeg;base64,YmFjaw==',
  });
  const page = createPage(unusedCamera, { backend });
  await settle();
  assert.match(page.element('cards').innerHTML, /Front not added[\s\S]*photo\/back\?version=1/);
  page.click('edit', id);
  assert.equal(page.element('card-dialog').open, true);
});

test('manual values total multiple cards and persist their history', async () => {
  const backend = createBackend();
  const page = createPage(unusedCamera, { backend });
  await settle();
  for (const [player, value] of [['First', '10.25'], ['Second', '0.50']]) {
    page.element('add-card').handlers.click();
    page.element('card-form').elements.player.value = player;
    page.element('card-form').elements.sport.value = 'Baseball';
    page.element('card-form').elements.manualValue.value = value;
    page.element('card-form').handlers.submit({ preventDefault() {} });
    await settle();
  }
  assert.equal(page.element('value-total').textContent, '$10.75');
  const first = [...backend.cards.values()].find((card) => card.player === 'First');
  page.click('edit', first.id);
  page.element('card-form').elements.manualValue.value = '8.10';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.equal(page.element('value-total').textContent, '$8.60');
  assert.match(page.element('value-history-list').innerHTML, /\$10.75/);
  assert.match(page.element('value-chart').innerHTML, /<polyline/);
  const reload = createPage(unusedCamera, { backend });
  await settle();
  assert.equal(reload.element('value-total').textContent, '$8.60');
});

test('stale edits are rejected instead of overwriting another device', async () => {
  const backend = createBackend();
  const first = createPage(unusedCamera, { backend });
  await settle();
  first.element('add-card').handlers.click();
  first.element('card-form').elements.player.value = 'Player';
  first.element('card-form').elements.sport.value = 'Baseball';
  first.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  const id = [...backend.cards.keys()][0];
  const second = createPage(unusedCamera, { backend });
  await settle();
  first.click('pin', id);
  await settle();
  second.click('edit', id);
  second.element('card-form').elements.player.value = 'Old edit';
  second.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.match(second.element('dialog-message').textContent, /changed or was moved/);
  assert.equal(backend.cards.get(id).player, 'Player');
  assert.equal(backend.cards.get(id).pinned, true);
});

test('old browser cards can be imported without overwriting existing shared cards', async () => {
  const backend = createBackend();
  const id = '11111111-1111-4111-8111-111111111111';
  const saved = new Map([['card-cabinet.cards.v1.David', JSON.stringify([{
    id, owner: 'David', sport: 'Baseball', player: 'Old card',
  }])]]);
  const page = createPage(unusedCamera, { backend, saved });
  await settle();
  assert.equal(page.element('import-cards').hidden, false);
  page.element('import-cards').handlers.click();
  await settle();
  assert.equal(backend.cards.get(id).player, 'Old card');
  assert.ok(saved.has('card-cabinet.cards.v1.David'));
  assert.match(page.element('cards').innerHTML, /Old card/);
  page.click('edit', id);
  page.element('card-form').elements.player.value = 'Updated card';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  page.element('import-cards').handlers.click();
  await settle();
  assert.equal(backend.cards.get(id).player, 'Updated card');
});

test('unavailable shared storage disables saving instead of saving locally', async () => {
  const page = createPage(unusedCamera, { backend: createBackend(false) });
  await settle();
  assert.match(page.element('error').textContent, /Shared storage is not configured/);
  assert.equal(page.element('add-card').disabled, true);
  assert.equal(page.saved.size, 0);
});

test('an older API cannot silently discard Rookie details', async () => {
  const backend = createBackend();
  const fetch = backend.fetch;
  backend.fetch = async (url, options) => url.endsWith('/api/status')
    ? { ok: true, json: async () => ({ sharedCollectionsEnabled: true, cardDetailsVersion: 1 }) }
    : fetch(url, options);
  const page = createPage(unusedCamera, { backend });
  await settle();
  assert.match(page.element('error').textContent, /online service needs an update/);
  assert.equal(page.element('add-card').disabled, true);
});

test('invalid images do not save a partial card', async () => {
  const backend = createBackend();
  const page = createPage(unusedCamera, { backend, invalidImage: true });
  await settle();
  page.element('add-card').handlers.click();
  page.element('photo').files = [new Blob(['bad'], { type: 'image/jpeg' })];
  page.element('photo').handlers.change();
  page.element('card-form').elements.player.value = 'Player';
  page.element('card-form').elements.sport.value = 'Baseball';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.match(page.element('dialog-message').textContent, /Could not read the photo/);
  assert.equal(backend.cards.size, 0);
});

test('camera capture crops the frame and releases the camera on close', async () => {
  let stopped = 0;
  const stream = { getTracks: () => [{ stop: () => { stopped += 1; } }] };
  const page = createPage(async () => stream);
  await settle();
  page.element('add-card').handlers.click();
  await page.element('open-camera').handlers.click();
  page.element('capture-photo').handlers.click();
  await settle();
  assert.equal(stopped, 1);
  assert.deepEqual(page.drawings[0].slice(1), [200, 300, 800, 1120, 0, 0, 800, 1120]);
  page.element('close-dialog').handlers.click();
  assert.deepEqual(page.revoked, ['blob:temporary-photo']);
});

test('late camera permission is released after closing the dialog', async () => {
  let resolveCamera;
  let stopped = 0;
  const page = createPage(() => new Promise((resolve) => { resolveCamera = resolve; }));
  await settle();
  page.element('add-card').handlers.click();
  const opening = page.element('open-camera').handlers.click();
  page.element('close-dialog').handlers.click();
  resolveCamera({ getTracks: () => [{ stop: () => { stopped += 1; } }] });
  await opening;
  assert.equal(stopped, 1);
});

test('dark mode is the default and toggles without storing a device preference', async () => {
  const html = fs.readFileSync(new URL('../web/index.html', `file://${__filename}`), 'utf8');
  assert.match(html, /<body class="dark">/);
  assert.match(html, /aria-label="Dark mode" aria-pressed="true"/);
  const page = createPage(unusedCamera);
  await settle();
  page.element('theme-toggle').handlers.click();
  assert.equal(page.element('theme-toggle')['aria-pressed'], 'false');
  assert.equal(page.element('theme-toggle').title, 'Switch to dark mode');
  page.element('theme-toggle').handlers.click();
  assert.equal(page.element('theme-toggle')['aria-pressed'], 'true');
  assert.equal(page.element('theme-toggle').title, 'Switch to light mode');
  assert.equal(page.saved.size, 0);
});
