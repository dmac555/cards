export class CompSniperError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

function priceInCents(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}

export async function searchSoldComps(query, apiKey, fetchImpl = fetch) {
  const url = new URL('https://api.compsniper.com/v1/scrape');
  url.searchParams.set('keyword', query);
  url.searchParams.set('sold', 'true');
  url.searchParams.set('ebaySite', 'ebay.com');
  url.searchParams.set('count', '60');
  url.searchParams.set('relevance', 'true');
  url.searchParams.set('bestOfferPrice', 'true');
  url.searchParams.set('fresh', 'true');
  let upstream;
  try {
    upstream = await fetchImpl(url, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(60000),
    });
  } catch (error) {
    if (!(error instanceof TypeError) && error?.name !== 'TimeoutError' && error?.name !== 'AbortError') throw error;
    throw new CompSniperError('CompSniper could not be reached. The request may still count toward your allowance.');
  }
  if (!upstream.ok) {
    throw new CompSniperError(`CompSniper search failed (${upstream.status}). Check its dashboard for account or quota details.`,
      upstream.status === 429 ? 429 : 502);
  }
  let data;
  try {
    data = await upstream.json();
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof TypeError)
      && error?.name !== 'TimeoutError' && error?.name !== 'AbortError') throw error;
    throw new CompSniperError('CompSniper returned an unreadable response.');
  }
  if (!data || !Array.isArray(data.items) || data.items.length > 240) {
    throw new CompSniperError('CompSniper returned an invalid sold-listings response.');
  }
  const sales = [];
  const seen = new Set();
  let omittedCount = 0;
  for (const item of data.items) {
    if (item?.listingType != null && item.listingType !== 'sold') {
      throw new CompSniperError('CompSniper returned a non-sold listing; no comparisons were shown.');
    }
    const id = typeof item?.itemId === 'string' ? item.itemId : '';
    const title = typeof item?.title === 'string' ? item.title.trim().slice(0, 300) : '';
    const date = typeof item?.endedAt === 'string' ? item.endedAt.slice(0, 10) : '';
    const timestamp = Date.parse(date);
    if (!/^\d{1,20}$/.test(id) || seen.has(id) || !title || !/^\d{4}-\d{2}-\d{2}$/.test(date)
      || !Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
      omittedCount += 1;
      continue;
    }
    seen.add(id);
    let priceCents = null;
    let priceNote = '';
    if (item.bestOfferAccepted === true) {
      if (item.acceptedOfferPriceStatus === 'found' && item.acceptedOfferPriceCurrency === 'USD') {
        priceCents = priceInCents(item.acceptedOfferPrice);
      }
      if (priceCents === null) priceNote = 'Accepted offer price unavailable';
    } else if (item.bestOfferAccepted === false || item.bestOfferAccepted === null) {
      if (item.soldCurrency === 'USD') priceCents = priceInCents(item.soldPrice);
      if (priceCents === null) priceNote = 'USD sold price unavailable';
    } else {
      priceNote = 'Sold price unconfirmed';
    }
    sales.push({
      id, title, date, priceCents, priceNote,
      url: `https://www.ebay.com/itm/${id}`,
    });
  }
  const prices = sales.flatMap((sale) => sale.priceCents == null ? [] : [sale.priceCents]);
  return {
    query,
    sales,
    averageCents: prices.length ? Math.round(prices.reduce((sum, price) => sum + price, 0) / prices.length) : null,
    averageCount: prices.length,
    omittedCount,
    matchQuality: ['exact', 'similar'].includes(data.matchQuality) ? data.matchQuality : null,
    checkedAt: new Date().toISOString(),
  };
}
