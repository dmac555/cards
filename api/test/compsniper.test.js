import test from 'node:test';
import assert from 'node:assert/strict';
import { CompSniperError, searchSoldComps } from '../src/compsniper.js';

const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
const sale = (id, fields = {}) => ({
  itemId: String(id), title: `Card ${id}`, listingType: 'sold', endedAt: '2026-03-10',
  bestOfferAccepted: null, soldPrice: '120.00', soldCurrency: 'USD', ...fields,
});

test('a manual search requests fresh sold listings and safely averages usable USD prices', async () => {
  const calls = [];
  const result = await searchSoldComps('Player 2024', 'server-key', async (url, options) => {
    calls.push({ url, options });
    return response({ matchQuality: 'similar', items: [
      sale(1),
      sale(2, { bestOfferAccepted: true, soldPrice: '100.00', acceptedOfferPrice: '80.00',
        acceptedOfferPriceStatus: 'found', acceptedOfferPriceCurrency: 'USD' }),
      sale(3, { bestOfferAccepted: true, soldPrice: '200.00', acceptedOfferPriceStatus: 'pending' }),
      sale(4, { soldCurrency: 'EUR' }),
      sale(5, { bestOfferAccepted: true, acceptedOfferPriceStatus: 'found',
        acceptedOfferPrice: '50.00', acceptedOfferPriceCurrency: 'CAD' }),
      sale(6, { bestOfferAccepted: undefined }),
      sale(7, { soldPrice: 'not a price' }),
      sale(7),
      sale('bad-id'),
      sale(8, { endedAt: '2026-02-31' }),
    ] });
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.origin + calls[0].url.pathname, 'https://api.compsniper.com/v1/scrape');
  for (const [key, value] of Object.entries({
    keyword: 'Player 2024', sold: 'true', ebaySite: 'ebay.com', count: '60',
    relevance: 'true', bestOfferPrice: 'true', fresh: 'true',
  })) assert.equal(calls[0].url.searchParams.get(key), value);
  assert.equal(calls[0].options.headers.Authorization, 'Bearer server-key');
  assert.equal(result.averageCents, 10000);
  assert.equal(result.averageCount, 2);
  assert.equal(result.omittedCount, 3);
  assert.equal(result.matchQuality, 'similar');
  assert.equal(result.sales[0].url, 'https://www.ebay.com/itm/1');
  assert.equal(result.sales[1].priceCents, 8000);
  assert.equal(result.sales[2].priceCents, null);
  assert.match(result.sales[2].priceNote, /offer price unavailable/i);
  assert.equal(result.sales[3].priceCents, null);
  assert.equal(result.sales[4].priceCents, null);
  assert.equal(result.sales[5].priceCents, null);
  assert.equal(result.sales[6].priceCents, null);
});

test('empty results and unavailable best offers do not produce an average', async () => {
  const empty = await searchSoldComps('Player', 'key', async () => response({ items: [] }));
  assert.equal(empty.averageCents, null);
  assert.equal(empty.averageCount, 0);
  assert.deepEqual(empty.sales, []);
  const pending = await searchSoldComps('Player', 'key', async () => response({ items: [
    sale(1, { bestOfferAccepted: true, soldPrice: '100.00', acceptedOfferPriceStatus: 'not_available' }),
  ] }));
  assert.equal(pending.averageCents, null);
  assert.equal(pending.sales[0].priceCents, null);
});

test('invalid or active results are not presented as sold comparisons', async () => {
  for (const data of [{}, { items: null }, { items: [sale(1, { listingType: 'active' })] }]) {
    await assert.rejects(searchSoldComps('Player', 'key', async () => response(data)),
      (error) => error instanceof CompSniperError && error.status === 502);
  }
});

test('provider failures are surfaced without exposing the key or upstream error body', async () => {
  await assert.rejects(searchSoldComps('Player', 'server-key', async () => response({ error: 'server-key' }, 429)),
    (error) => error instanceof CompSniperError && error.status === 429
      && /429/.test(error.message) && !error.message.includes('server-key'));
  await assert.rejects(searchSoldComps('Player', 'key', async () => response({}, 401)),
    (error) => error instanceof CompSniperError && error.status === 502 && /401/.test(error.message));
  await assert.rejects(searchSoldComps('Player', 'key', async () => ({
    ok: true, json: async () => { throw new SyntaxError('bad JSON'); },
  })), /unreadable response/);
  await assert.rejects(searchSoldComps('Player', 'key', async () => { throw new TypeError('network'); }),
    /could not be reached/);
  await assert.rejects(searchSoldComps('Player', 'key', async () => { throw new DOMException('timeout', 'TimeoutError'); }),
    /may still count/);
});
