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
  const drawings = [];
  const saved = api.saved || new Map();
  const localStorage = api.localStorage || {
    getItem: (key) => saved.has(key) ? saved.get(key) : null,
    setItem: (key, value) => saved.set(key, value),
  };
  function element(id) {
    if (!elements.has(id)) {
      const handlers = {};
      elements.set(id, {
        id, handlers, value: '', textContent: '', innerHTML: '', hidden: false,
        disabled: false, files: [], dataset: {}, open: false, srcObject: null,
        videoWidth: 1200, videoHeight: 1800,
        getBoundingClientRect() {
          return id === 'camera-frame'
            ? { left: 50, top: 50, width: 200, height: 280 }
            : { left: 0, top: 0, width: 300, height: 400 };
        },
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
      .map((name) => [name, { value: '' }]),
  );
  form.reset = () => {
    for (const field of Object.values(form.elements)) field.value = '';
  };
  const document = {
    hidden: false,
    getElementById: element,
    querySelectorAll: () => [],
    addEventListener(name, callback) { documentHandlers[name] = callback; },
    createElement(name) {
      assert.equal(name, 'canvas');
      return {
        getContext: () => ({ drawImage(...args) { drawings.push(args); } }),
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
    console, setTimeout, clearTimeout, fetch: api.fetch, localStorage,
  };
  const source = fs.readFileSync(new URL('../web/app.js', `file://${__filename}`), 'utf8');
  vm.runInNewContext(source, context);
  return { element, documentHandlers, revoked, drawings, saved };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('pinning a card adds and removes it from the favorites section', async () => {
  const page = createPage(async () => { throw new Error('not used'); });
  await settle();
  page.element('add-card').handlers.click();
  page.element('card-form').elements.player.value = 'Example Player';
  page.element('card-form').elements.sport.value = 'Baseball';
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
  assert.deepEqual(page.drawings[0].slice(1), [200, 300, 800, 1120, 0, 0, 800, 1120]);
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

test('cards and favorites persist across reloads, separately by owner, with an eBay search link', async () => {
  const saved = new Map();
  const page = createPage(async () => { throw new Error('not used'); }, { saved });
  await settle();
  page.element('add-card').handlers.click();
  const fields = page.element('card-form').elements;
  fields.player.value = 'Jalen Brunson';
  fields.sport.value = 'Basketball';
  fields.setName.value = 'Drivers';
  fields.cardNumber.value = 'DR-20';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  const markup = page.element('cards').innerHTML;
  const cardId = markup.match(/data-action="pin" data-id="([^"]+)"/)[1];
  const url = new URL(markup.match(/href="([^"]+)"/)[1].replace(/&amp;/g, '&'));
  assert.equal(url.hostname, 'www.ebay.com');
  assert.equal(url.searchParams.get('_nkw'), 'Drivers Jalen Brunson DR-20');
  assert.equal(url.searchParams.get('LH_BIN'), '1');
  assert.equal(url.searchParams.get('_sop'), '15');
  const button = { dataset: { action: 'pin', id: cardId } };
  page.documentHandlers.click({ target: { closest: (selector) => selector === '.card-grid' ? {} : button } });
  await settle();
  const reloaded = createPage(async () => { throw new Error('not used'); }, { saved });
  await settle();
  assert.match(reloaded.element('favorites-cards').innerHTML, /Jalen Brunson/);
  reloaded.element('owner').value = 'Ezra';
  reloaded.element('owner').handlers.change();
  await settle();
  assert.equal(reloaded.element('cards').innerHTML, '');
});

test('storage failures are visible and do not claim a card was saved', async () => {
  const localStorage = { getItem: () => null, setItem: () => { throw new Error('quota'); } };
  const page = createPage(async () => { throw new Error('not used'); }, { localStorage });
  await settle();
  page.element('add-card').handlers.click();
  page.element('card-form').elements.player.value = 'Example Player';
  page.element('card-form').elements.sport.value = 'Baseball';
  page.element('card-form').handlers.submit({ preventDefault() {} });
  await settle();
  assert.match(page.element('dialog-message').textContent, /Could not save/);
  assert.equal(page.element('card-dialog').open, true);
  assert.equal(page.element('cards').innerHTML, '');
});

test('invalid saved data is not overwritten and disables saving', async () => {
  const saved = new Map([['card-cabinet.cards.v1.David', '{broken']]);
  const page = createPage(async () => { throw new Error('not used'); }, { saved });
  await settle();
  assert.match(page.element('error').textContent, /not been overwritten/);
  assert.equal(page.element('add-card').disabled, true);
  assert.equal(saved.get('card-cabinet.cards.v1.David'), '{broken');
});
