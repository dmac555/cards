import test from 'node:test';
import assert from 'node:assert/strict';
import { averageAskingPrice, cardSightSuggestion, confirmedSaleAverage, toCard, validateCard } from '../src/domain.js';

test('maps CardSight card details without guessing a parallel or sport', () => {
  const result = cardSightSuggestion({
    success: true, detectedCount: 1,
    detections: [{ confidence: 'Medium', card: {
      name: 'Jalen Brunson', year: '2026', number: 'DR-20', releaseName: 'Topps',
      setName: 'Drivers', parallelSuggestions: [{ name: 'Gold', confidence: 'Low' }],
    } }],
  });
  assert.deepEqual(result.suggestion, {
    sport: '', player: 'Jalen Brunson', year: '2026', setName: 'Topps Drivers',
    cardNumber: 'DR-20', parallel: '', grade: '',
  });
  assert.match(result.note, /medium confidence/);
});

test('rejects CardSight responses with multiple or unidentified cards', () => {
  assert.throws(() => cardSightSuggestion({ success: true, detectedCount: 2, detections: [{ card: {} }] }), /exactly one card/);
  assert.throws(() => cardSightSuggestion({ success: true, detections: [{ card: {} }] }), /did not identify/);
});

test('validates and maps the supported collector and sports fields', () => {
  const saved = validateCard({
    owner: 'Ezra',
    sport: 'Basketball',
    player: '  Sue Bird ',
    setName: 'Prizm',
    pinned: true,
    manualValueCents: 1025,
    photo: 'data:image/jpeg;base64,cGhvdG8=',
    backPhoto: 'data:image/jpeg;base64,YmFjaw==',
    priceHistory: [],
    soldHistory: [{
      checkedAt: '2026-01-02T03:04:05.000Z',
      averageSold: 14.5,
      currency: 'USD',
      saleCount: 2,
    }],
  });
  assert.equal(saved.player, 'Sue Bird');
  assert.equal(saved.owner, 'Ezra');
  assert.equal(saved.set_name, 'Prizm');
  assert.equal(toCard({ ...saved, id: 'card-id' }).pinned, true);
  assert.equal(toCard({ ...saved, id: 'card-id' }).setName, 'Prizm');
  assert.equal(toCard({ ...saved, id: 'card-id' }).soldHistory[0].averageSold, 14.5);
  assert.equal(toCard({ ...saved, id: 'card-id', version: 3 }).manualValueCents, 1025);
  assert.equal(toCard({ ...saved, id: 'card-id', version: 3 }).hasBackPhoto, true);
  assert.equal(toCard({ ...saved, id: 'card-id', version: 3 }).version, 3);
});

test('rejects unknown collectors, unsupported sports, and malformed price history', () => {
  assert.throws(() => validateCard({ owner: 'Someone', sport: 'Baseball', player: 'Player' }));
  assert.throws(() => validateCard({ owner: 'David', sport: 'Hockey', player: 'Player' }));
  assert.throws(() => validateCard({ owner: 'David', sport: 'Baseball', player: 'Player', pinned: 'yes' }));
  assert.throws(() => validateCard({ owner: 'David', sport: 'Baseball', player: 'Player', manualValueCents: -1 }));
  assert.throws(() => validateCard({ owner: 'David', sport: 'Baseball', player: 'Player', manualValueCents: 1.5 }));
  assert.throws(() => validateCard({ owner: 'David', sport: 'Baseball', player: 'Player', backPhoto: 'https://example.com/image.jpg' }));
  assert.throws(() => validateCard({
    owner: 'David',
    sport: 'Baseball',
    player: 'Player',
    priceHistory: [{ checkedAt: 'not a date', averageAsk: 4, currency: 'USD', listingCount: 1 }],
  }));
  assert.throws(() => validateCard({
    owner: 'David',
    sport: 'Baseball',
    player: 'Player',
    soldHistory: [{ checkedAt: '2026-01-02', averageAsk: 4, currency: 'USD', listingCount: 1 }],
  }));
});

test('validates and maps numbered, relic, and autograph details without erasing omitted fields', () => {
  const base = { owner: 'David', sport: 'Baseball', player: 'Player' };
  const oldClient = validateCard(base);
  assert.equal('serial_number' in oldClient, false);
  assert.equal('relic' in oldClient, false);
  assert.equal('autograph' in oldClient, false);
  const saved = validateCard({ ...base, serialNumber: '04', serialTotal: '25', relic: ' Jersey ', autograph: true });
  const card = toCard(saved);
  assert.equal(card.serialNumber, '04');
  assert.equal(card.serialTotal, '25');
  assert.equal(card.relic, 'Jersey');
  assert.equal(card.autograph, true);
  assert.deepEqual(
    Object.fromEntries(Object.entries(validateCard({ ...base, serialNumber: '', serialTotal: '', relic: '', autograph: false }))
      .filter(([key]) => ['serial_number', 'serial_total', 'relic', 'autograph'].includes(key))),
    { serial_number: '', serial_total: '', relic: '', autograph: false },
  );
  assert.throws(() => validateCard({ ...base, serialNumber: '4' }), /both numbered values/);
  assert.throws(() => validateCard({ ...base, serialNumber: '4.5', serialTotal: '25' }), /both numbered values/);
  assert.throws(() => validateCard({ ...base, serialNumber: '12345678901', serialTotal: '25' }), /both numbered values/);
  assert.throws(() => validateCard({ ...base, autograph: 'yes' }), /Autograph/);
});

test('validates and preserves the Rookie checkbox without erasing it for older clients', () => {
  const base = { owner: 'David', sport: 'Baseball', player: 'Player' };
  assert.equal('rookie' in validateCard(base), false);
  assert.equal(toCard(validateCard({ ...base, rookie: true })).rookie, true);
  assert.equal(toCard(validateCard({ ...base, rookie: false })).rookie, false);
  assert.throws(() => validateCard({ ...base, rookie: 'yes' }), /Rookie/);
});

test('validates and maps card quantity', () => {
  const base = { owner: 'David', sport: 'Baseball', player: 'Player' };
  assert.equal(toCard(validateCard({ ...base, quantity: 2 })).quantity, 2);
  assert.equal('quantity' in validateCard(base), false);
  assert.throws(() => validateCard({ ...base, quantity: 0 }), /Quantity/);
  assert.throws(() => validateCard({ ...base, quantity: 1.5 }), /Quantity/);
  assert.throws(() => validateCard({ ...base, quantity: null }), /Quantity/);
  assert.throws(() => validateCard({ ...base, quantity: 100000, manualValueCents: 100000000000 }), /too large/);
});

test('averages valid listing asking prices and returns null for no usable prices', () => {
  assert.equal(averageAskingPrice([
    { price: 10 },
    { price: 14.5 },
    { price: null },
    { price: 'not a price' },
  ]), 12.25);
  assert.equal(averageAskingPrice([]), null);
});

test('sold average includes only confirmed numeric prices in the same currency', () => {
  assert.deepEqual(confirmedSaleAverage([
    { price_confirmed: true, price: 10, currency: 'USD' },
    { price_confirmed: true, price: 14.5, currency: 'USD' },
    { price_confirmed: true, price: null, currency: 'USD' },
    { price_confirmed: false, price: 100, currency: 'USD' },
    { price_confirmed: true, price: 999, currency: 'CAD' },
  ]), { averageSold: 12.25, averageSaleCount: 2, currency: 'USD' });
  assert.equal(confirmedSaleAverage([]).averageSold, null);
});
