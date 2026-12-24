export const OWNERS = ['David', 'Ezra', 'Elijah'];
export const SPORTS = ['Baseball', 'Basketball'];

export class InputError extends Error {}

export function validateCard(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new InputError('Card details are required.');
  }
  if (!OWNERS.includes(body.owner)) throw new InputError('Choose David, Ezra, or Elijah.');
  if (!SPORTS.includes(body.sport)) throw new InputError('Sport must be Baseball or Basketball.');
  const player = clean(body.player, 120);
  if (!player) throw new InputError('Player name is required.');
  if (body.pinned != null && typeof body.pinned !== 'boolean') throw new InputError('Favorite must be true or false.');

  return {
    owner: body.owner,
    sport: body.sport,
    player,
    year: clean(body.year, 12),
    set_name: clean(body.setName, 120),
    card_number: clean(body.cardNumber, 40),
    parallel: clean(body.parallel, 80),
    grade: clean(body.grade, 40),
    notes: clean(body.notes, 500),
    pinned: body.pinned ?? false,
    price_history: validateHistory(body.priceHistory, 'averageAsk', 'listingCount'),
    sold_history: validateHistory(body.soldHistory, 'averageSold', 'saleCount'),
  };
}

export function toCard(row) {
  return {
    id: row.id,
    owner: row.owner,
    sport: row.sport,
    player: row.player,
    year: row.year,
    setName: row.set_name,
    cardNumber: row.card_number,
    parallel: row.parallel,
    grade: row.grade,
    notes: row.notes,
    pinned: row.pinned ?? false,
    priceHistory: row.price_history || [],
    soldHistory: row.sold_history || [],
  };
}

export function averageAskingPrice(listings) {
  const prices = listings
    .map((listing) => listing.price)
    .filter((price) => typeof price === 'number' && Number.isFinite(price) && price >= 0);
  if (prices.length === 0) return null;
  return Math.round((prices.reduce((sum, price) => sum + price, 0) / prices.length) * 100) / 100;
}

export function confirmedSaleAverage(sales) {
  const confirmed = sales.filter((sale) => sale?.price_confirmed === true
    && typeof sale.price === 'number' && Number.isFinite(sale.price)
    && sale.price >= 0 && typeof sale.currency === 'string'
    && /^[A-Z]{3}$/.test(sale.currency));
  const currency = confirmed[0]?.currency || 'USD';
  const matching = confirmed.filter((sale) => sale.currency === currency);
  return {
    averageSold: matching.length
      ? Math.round((matching.reduce((sum, sale) => sum + sale.price, 0) / matching.length) * 100) / 100
      : null,
    averageSaleCount: matching.length,
    currency,
  };
}

function clean(value, maxLength) {
  if (value == null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new InputError('Card fields must be text.');
  }
  return String(value).trim().slice(0, maxLength);
}

function validateHistory(history, averageField, countField) {
  if (history == null) return [];
  if (!Array.isArray(history) || history.length > 500) {
    throw new InputError('Price history must be a list of at most 500 snapshots.');
  }
  return history.map((snapshot) => {
    if (!snapshot || typeof snapshot.checkedAt !== 'string'
      || !Number.isFinite(Date.parse(snapshot.checkedAt))
      || !Number.isFinite(snapshot[averageField])
      || snapshot[averageField] < 0
      || !Number.isInteger(snapshot[countField])
      || snapshot[countField] < 0
      || typeof snapshot.currency !== 'string'
      || !/^[A-Z]{3}$/.test(snapshot.currency)) {
      throw new InputError('A price-history snapshot is invalid.');
    }
    return {
      checkedAt: snapshot.checkedAt,
      [averageField]: snapshot[averageField],
      [countField]: snapshot[countField],
      currency: snapshot.currency,
    };
  });
}
