export const OWNERS = ['David', 'Ezra', 'Elijah'];
export const SPORTS = ['Baseball', 'Basketball'];

export class InputError extends Error {}
export class CardSightResponseError extends Error {}

export function cardSightSuggestion(data, sport = '') {
  if (!data || data.success !== true || !Array.isArray(data.detections)) {
    throw new CardSightResponseError('CardSight returned an invalid identification response.');
  }
  if (data.detections.length !== 1 || (typeof data.detectedCount === 'number' && data.detectedCount !== 1)) {
    throw new CardSightResponseError('CardSight could not identify exactly one card. Try a photo of one card inside the frame.');
  }
  const detection = data.detections[0];
  const card = detection?.card;
  if (!card || typeof card !== 'object' || Array.isArray(card)) {
    throw new CardSightResponseError('CardSight returned invalid card details.');
  }
  const release = clean(card.releaseName, 120);
  const set = clean(card.setName, 120);
  const setName = [release, set && set !== 'Base Set' && set !== release ? set : ''].filter(Boolean).join(' ').slice(0, 120);
  const company = clean(detection.grading?.company?.name, 40);
  const gradeValue = clean(detection.grading?.grade?.value, 40);
  const suggestion = {
    sport: SPORTS.includes(sport) ? sport : '',
    player: clean(card.name, 120),
    year: clean(card.year, 12),
    setName,
    cardNumber: clean(card.number, 40),
    parallel: '',
    grade: gradeValue ? [company, gradeValue].filter(Boolean).join(' ').slice(0, 40) : '',
  };
  if (!suggestion.player && !suggestion.year && !suggestion.setName && !suggestion.cardNumber) {
    throw new CardSightResponseError('CardSight did not identify this card. Try a clearer photo or enter its details manually.');
  }
  const confidence = ['High', 'Medium', 'Low'].includes(detection.confidence) ? detection.confidence : '';
  return {
    suggestion,
    note: `CardSight suggestion${confidence ? ` (${confidence.toLowerCase()} confidence)` : ''}. Check all fields, including sport and parallel, before saving.`,
  };
}

export function validateCard(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new InputError('Card details are required.');
  }
  if (!OWNERS.includes(body.owner)) throw new InputError('Choose David, Ezra, or Elijah.');
  if (!SPORTS.includes(body.sport)) throw new InputError('Sport must be Baseball or Basketball.');
  const player = clean(body.player, 120);
  if (!player) throw new InputError('Player name is required.');
  if (body.pinned != null && typeof body.pinned !== 'boolean') throw new InputError('Favorite must be true or false.');
  if (body.manualValueCents != null && (!Number.isSafeInteger(body.manualValueCents)
    || body.manualValueCents < 0 || body.manualValueCents > 100000000000)) {
    throw new InputError('Manual value must be a non-negative amount in cents.');
  }
  if (body.quantity !== undefined && (!Number.isSafeInteger(body.quantity) || body.quantity < 1 || body.quantity > 100000)) {
    throw new InputError('Quantity must be a whole number from 1 to 100000.');
  }
  if (body.quantity !== undefined && body.manualValueCents != null
    && !Number.isSafeInteger(body.quantity * body.manualValueCents)) {
    throw new InputError('The total value for this quantity is too large.');
  }
  const hasSerial = body.serialNumber !== undefined || body.serialTotal !== undefined;
  if (hasSerial && (typeof body.serialNumber !== 'string' || typeof body.serialTotal !== 'string'
    || !((body.serialNumber === '' && body.serialTotal === '')
      || (/^[0-9]{1,10}$/.test(body.serialNumber) && /^[0-9]{1,10}$/.test(body.serialTotal))))) {
    throw new InputError('Enter both numbered values as whole numbers, or leave both blank.');
  }
  if (body.autograph !== undefined && typeof body.autograph !== 'boolean') {
    throw new InputError('Autograph must be checked or unchecked.');
  }
  if (body.rookie !== undefined && typeof body.rookie !== 'boolean') {
    throw new InputError('Rookie must be checked or unchecked.');
  }

  return {
    owner: body.owner,
    sport: body.sport,
    player,
    year: clean(body.year, 12),
    set_name: clean(body.setName, 120),
    card_number: clean(body.cardNumber, 40),
    parallel: clean(body.parallel, 80),
    ...(hasSerial ? { serial_number: body.serialNumber, serial_total: body.serialTotal } : {}),
    ...(body.relic === undefined ? {} : { relic: clean(body.relic, 120) }),
    ...(body.autograph === undefined ? {} : { autograph: body.autograph }),
    ...(body.rookie === undefined ? {} : { rookie: body.rookie }),
    grade: clean(body.grade, 40),
    notes: clean(body.notes, 500),
    pinned: body.pinned ?? false,
    ...(body.photo === undefined ? {} : { photo: validatePhoto(body.photo) }),
    ...(body.backPhoto === undefined ? {} : { back_photo: validatePhoto(body.backPhoto) }),
    manual_value_cents: body.manualValueCents ?? null,
    ...(body.quantity === undefined ? {} : { quantity: body.quantity }),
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
    serialNumber: row.serial_number,
    serialTotal: row.serial_total,
    relic: row.relic,
    autograph: row.autograph,
    rookie: row.rookie,
    grade: row.grade,
    notes: row.notes,
    pinned: row.pinned ?? false,
    hasPhoto: row.has_photo ?? Boolean(row.photo),
    hasBackPhoto: row.has_back_photo ?? Boolean(row.back_photo),
    manualValueCents: row.manual_value_cents ?? null,
    quantity: row.quantity ?? 1,
    version: row.version,
    priceHistory: row.price_history || [],
    soldHistory: row.sold_history || [],
  };
}

function validatePhoto(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || value.length > 1000000
    || !/^data:image\/jpeg;base64,[a-z0-9+/=]+$/i.test(value)) {
    throw new InputError('Card photos must be JPEG images smaller than 1 MB.');
  }
  return value;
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
