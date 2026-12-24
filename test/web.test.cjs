const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');
const { Blob } = require('node:buffer');

function createPage(getUserMedia, api = {}) {
  const elements = new Map();
  const documentHandlers = {};
  const revoked = [];
  function element(id) {
    if (!elements.has(id)) {
      const handlers = {};
      elements.set(id, {
        id, handlers, value: '', textContent: '', innerHTML: '', hidden: false,
        disabled: false, files: [], dataset: {}, open: false, srcObject: null,
        videoWidth: 1200, videoHeight: 1800,
        classList: { toggle() {} },
        addEventListener(name, callback) { handlers[name] = callback; },
        removeAttribute(name) { delete this[name]; },
        showModal() { this.open = true; },
        close() { this.open = false; handlers.close?.(); },
        play: async () => {},
      });
    }
    return elements.get(id);
  }
  const form = element('card-form');
  form.elements = Object.fromEntries(
    ['sport', 'player', 'year', 'setName', 'cardNumber', 'parallel', 'grade', 'notes']
      .map((name) => [name, { value: name === 'sport' ? 'Baseball' : '' }]),
  );
  form.reset = () => {
    for (const [name, field] of Object.entries(form.elements)) field.value = name === 'sport' ? 'Baseball' : '';
  };
  const document = {
    hidden: false,
    getElementById: element,
    querySelectorAll: () => [],
    addEventListener(name, callback) { documentHandlers[name] = callback; },
    createElement(name) {
      assert.equal(name, 'canvas');
      return {
        getContext: () => ({ drawImage() {} }),
        toBlob: (callback) => callback(new Blob(['image'], { type: 'image/jpeg' })),
      };
    },
  };
  const urls = class extends URL {};
  urls.createObjectURL = () => 'blob:temporary-photo';
  urls.revokeObjectURL = (url) => revoked.push(url);
  const context = {
    document, window: { CARD_API_URL: api.url || '' }, navigator: { mediaDevices: { getUserMedia } },
    URL: urls, Blob, FormData, Intl, crypto: webcrypto, confirm: () => true,
    console, setTimeout, clearTimeout, fetch: api.fetch,
  };
  const source = fs.readFileSync(new URL('../web/app.js', `file://${__filename}`), 'utf8');
  vm.runInNewContext(source, context);
  return { element, documentHandlers, revoked };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('pinning a card adds and removes it from the favorites section', async () => {
  const page = createPage(async () => { throw new Error('not used'); });
  await settle();
  page.element('add-card').handlers.click();
  page.element('card-form').elements.player.value = 'Example Player';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.match(page.element('cards').innerHTML, /Example Player/);
  const cardId = page.element('cards').innerHTML.match(/data-action="pin" data-id="([^"]+)"/)[1];
  const button = { dataset: { action: 'pin', id: cardId } };
  const target = { closest: (selector) => selector === '.card-grid' ? {} : button };
  page.documentHandlers.click({ target });
  await settle();
  assert.match(page.element('favorites-cards').innerHTML, /Example Player/);
  assert.equal(page.element('favorites-count').textContent, 1);
  page.element('owner').value = 'Ezra';
  page.element('owner').handlers.change();
  await settle();
  assert.equal(page.element('favorites-count').textContent, 0);
  page.element('owner').value = 'David';
  page.element('owner').handlers.change();
  await settle();
  assert.equal(page.element('favorites-count').textContent, 1);
  page.documentHandlers.click({ target });
  await settle();
  assert.equal(page.element('favorites-cards').innerHTML, '');
  assert.equal(page.element('favorites-count').textContent, 0);
});

test('camera capture stays temporary and releases camera and preview on close', async () => {
  let stopped = 0;
  const stream = { getTracks: () => [{ stop: () => { stopped += 1; } }] };
  const page = createPage(async () => stream);
  await settle();
  page.element('add-card').handlers.click();
  await page.element('open-camera').handlers.click();
  assert.equal(page.element('camera-video').srcObject, stream);
  page.element('capture-photo').handlers.click();
  await settle();
  assert.equal(stopped, 1);
  assert.equal(page.element('photo-preview').src, 'blob:temporary-photo');
  page.element('close-dialog').handlers.click();
  assert.deepEqual(page.revoked, ['blob:temporary-photo']);
  assert.equal(page.element('photo-preview').hidden, true);
});

test('closing the dialog while camera permission is pending stops a late stream', async () => {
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
  assert.equal(page.element('camera-video').srcObject, null);
});

test('camera permission errors are visible and do not leave the camera open', async () => {
  const page = createPage(async () => { throw new Error('Permission denied'); });
  await settle();
  page.element('add-card').handlers.click();
  await page.element('open-camera').handlers.click();
  assert.match(page.element('dialog-message').textContent, /Permission denied/);
  assert.equal(page.element('camera-panel').hidden, true);
});

for (const historyStorageAllowed of [false, true]) {
  test(`sold prices ${historyStorageAllowed ? 'save' : 'do not save'} history with storage ${historyStorageAllowed ? 'allowed' : 'disabled'}`, async () => {
    const calls = [];
    const card = { id: 'card-1', owner: 'David', sport: 'Baseball', player: 'Example Player', priceHistory: [], soldHistory: [] };
    const fetch = async (url, options = {}) => {
      calls.push({ url, options });
      let data;
      if (url.endsWith('/api/status')) data = { sharedCollectionsEnabled: true, soldSalesAvailable: true };
      else if (url.includes('/api/cards?')) data = { cards: [card] };
      else if (url.endsWith('/api/sales/search')) {
        data = { averageSold: 12.5, averageSaleCount: 2, currency: 'USD', checkedAt: '2026-01-02T03:04:05.000Z', historyStorageAllowed };
      } else if (url.endsWith('/api/cards/card-1') && options.method === 'PUT') {
        data = { card: JSON.parse(options.body) };
      } else throw new Error(`Unexpected request: ${url}`);
      return { ok: true, json: async () => data };
    };
    const page = createPage(async () => { throw new Error('not used'); }, { url: 'https://example.test', fetch });
    await settle();
    const button = { dataset: { action: 'sold', id: card.id } };
    page.documentHandlers.click({ target: { closest: (selector) => selector === '.card-grid' ? {} : button } });
    await settle();
    assert.match(page.element('cards').innerHTML, /Average of 2 confirmed eBay sales/);
    const writes = calls.filter((call) => call.options.method === 'PUT');
    assert.equal(writes.length, historyStorageAllowed ? 1 : 0);
    if (historyStorageAllowed) assert.equal(JSON.parse(writes[0].options.body).soldHistory[0].averageSold, 12.5);
    else assert.match(page.element('cards').innerHTML, /temporary and is not saved/);
  });
}
