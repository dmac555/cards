import 'dotenv/config';
import cors from 'cors';
import express from 'express';
import multer from 'multer';
import { createClient } from '@supabase/supabase-js';
import { averageAskingPrice, confirmedSaleAverage, InputError, OWNERS, toCard, validateCard } from './domain.js';
import { identifyCard, IdentificationError } from './identify.js';
import { CompSniperError, searchSoldComps } from './compsniper.js';

const app = express();
const port = Number(process.env.PORT || 3001);
const sharedRequested = process.env.ENABLE_SHARED_COLLECTIONS === 'true';
const sharedAck = 'I_UNDERSTAND_ANYONE_CAN_READ_AND_EDIT';
const providersRequested = process.env.ENABLE_PUBLIC_PROVIDER_APIS === 'true';
const providersAck = 'I_UNDERSTAND_PROVIDER_ENDPOINTS_ARE_PUBLIC';
const salesStorageAck = 'I_HAVE_A_PLAN_THAT_ALLOWS_PERSISTENT_STORAGE';
const origins = (process.env.WEB_ORIGINS || 'http://localhost:5173')
  .split(',').map((origin) => origin.trim()).filter(Boolean);
const cardFields = 'id,owner,sport,player,year,set_name,card_number,parallel,serial_number,serial_total,relic,autograph,rookie,grade,notes,quantity,pinned,has_photo,has_back_photo,manual_value_cents,version,price_history,sold_history,created_at';
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 },
  fileFilter: (_request, file, done) => {
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.mimetype)) {
      done(new Error('Choose a JPG, PNG, WEBP, or GIF photo.'));
      return;
    }
    done(null, true);
  },
});

if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT must be a valid TCP port.');
if (sharedRequested && process.env.PUBLIC_COLLECTIONS_ACK !== sharedAck) {
  throw new Error(`Shared collections require PUBLIC_COLLECTIONS_ACK=${sharedAck}; they are public and writable.`);
}
if (sharedRequested && (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY)) {
  throw new Error('Shared collections require SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
}
if (providersRequested && process.env.PUBLIC_PROVIDER_APIS_ACK !== providersAck) {
  throw new Error(`Public provider APIs require PUBLIC_PROVIDER_APIS_ACK=${providersAck}; unauthenticated visitors can consume provider quotas or incur charges.`);
}

const sharedEnabled = sharedRequested;
const publicProviderApisEnabled = providersRequested;
const soldSalesEnabled = publicProviderApisEnabled
  && Boolean(process.env.THE_CARD_API_KEY);
const soldHistoryEnabled = soldSalesEnabled && process.env.THE_CARD_API_STORAGE_ACK === salesStorageAck;
const supabase = sharedEnabled
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  : null;

app.use(cors({
  origin(origin, callback) {
    if (!origin || origins.includes(origin)) {
      callback(null, true);
      return;
    }
    callback(new Error('This website origin is not allowed by WEB_ORIGINS.'));
  },
}));
app.use(express.json({ limit: '3mb' }));

app.get('/api/status', (_request, response) => {
  response.json({
    sharedCollectionsEnabled: sharedEnabled,
    cardDetailsVersion: 1,
    rookieFieldVersion: 1,
    quantityFieldVersion: 1,
    identificationAvailable: publicProviderApisEnabled && Boolean(process.env.CARDSIGHT_API_KEY || process.env.GEMINI_API_KEY),
    soldCompsAvailable: publicProviderApisEnabled && Boolean(process.env.COMPSNIPER_API_KEY),
    pricingAvailable: publicProviderApisEnabled && Boolean(process.env.EBAY_CLIENT_ID && process.env.EBAY_CLIENT_SECRET),
    soldSalesAvailable: soldSalesEnabled,
    notice: [
      sharedEnabled && 'Shared collections are publicly readable and writable by anyone who can reach this API.',
      publicProviderApisEnabled && 'Provider endpoints are public and can consume your API quotas or incur charges.',
    ].filter(Boolean).join(' '),
  });
});

app.get('/api/cards', async (request, response, next) => {
  if (!requireShared(response)) return;
  const owner = request.query.owner;
  if (!OWNERS.includes(owner)) return response.status(400).json({ error: 'Choose David, Ezra, or Elijah.' });
  try {
    const [cards, events] = await Promise.all([
      fetchAll((from, to) => supabase.from('cards').select(cardFields).eq('owner', owner)
        .order('created_at', { ascending: false }).order('id').range(from, to)),
      fetchAll((from, to) => supabase.from('portfolio_events').select('at,delta_cents').eq('owner', owner)
        .order('id').range(from, to)),
    ]);
    let total = 0;
    const valueHistory = events.map((event) => {
      total += event.delta_cents;
      if (!Number.isSafeInteger(total)) throw new Error('Portfolio history exceeds the supported total.');
      return { at: event.at, cents: total };
    });
    response.json({ cards: cards.map(toCard), valueHistory });
  } catch (error) {
    next(error);
  }
});

app.get('/api/cards/:id/photo/:side', async (request, response, next) => {
  if (!requireShared(response)) return;
  const column = request.params.side === 'front' ? 'photo' : request.params.side === 'back' ? 'back_photo' : '';
  const version = Number(request.query.version);
  if (!column || !Number.isSafeInteger(version) || version < 1) return response.status(400).json({ error: 'Choose a valid card photo.' });
  try {
    const { data, error } = await supabase.from('cards').select(column)
      .eq('id', request.params.id).eq('version', version).maybeSingle();
    if (error) throw error;
    if (!data || !data[column]) return response.status(404).json({ error: 'Card photo not found.' });
    response.set('Cache-Control', 'no-store');
    response.type('image/jpeg').send(Buffer.from(data[column].slice('data:image/jpeg;base64,'.length), 'base64'));
  } catch (error) {
    next(error);
  }
});

app.post('/api/cards/import', async (request, response, next) => {
  if (!requireShared(response)) return;
  try {
    const id = request.body?.id;
    if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      return response.status(400).json({ error: 'An existing card has an invalid ID and was not imported.' });
    }
    const card = validateCard({
      ...request.body,
      rookie: request.body.rookie === undefined
        ? typeof request.body.notes === 'string' && /rookie/i.test(request.body.notes)
        : request.body.rookie,
    });
    const { error } = await supabase.from('cards').upsert({ ...card, id }, { onConflict: 'id', ignoreDuplicates: true });
    if (error) throw error;
    response.json({ importedOrAlreadyPresent: true });
  } catch (error) {
    if (error instanceof InputError) return response.status(400).json({ error: error.message });
    next(error);
  }
});

app.post('/api/cards', async (request, response, next) => {
  if (!requireShared(response)) return;
  try {
    const card = validateCard(request.body);
    const { data, error } = await supabase.from('cards').insert(card).select(cardFields).single();
    if (error) throw error;
    response.status(201).json({ card: toCard(data) });
  } catch (error) {
    if (error instanceof InputError) return response.status(400).json({ error: error.message });
    next(error);
  }
});

app.put('/api/cards/:id', async (request, response, next) => {
  if (!requireShared(response)) return;
  try {
    const card = validateCard(request.body);
    if (!OWNERS.includes(request.body.sourceOwner)) return response.status(400).json({ error: 'Choose the original collector.' });
    if (!Number.isSafeInteger(request.body.version) || request.body.version < 1) return response.status(400).json({ error: 'A valid card version is required.' });
    const { data, error } = await supabase.from('cards').update(card)
      .eq('id', request.params.id).eq('owner', request.body.sourceOwner).eq('version', request.body.version).select(cardFields).maybeSingle();
    if (error) throw error;
    if (!data) return response.status(409).json({ error: 'This card changed or was moved. Reload the page before editing it again.' });
    response.json({ card: toCard(data) });
  } catch (error) {
    if (error instanceof InputError) return response.status(400).json({ error: error.message });
    next(error);
  }
});

app.post('/api/cards/:id/transfer', async (request, response, next) => {
  if (!requireShared(response)) return;
  try {
    const sourceOwner = request.body.sourceOwner;
    const destinationOwner = request.body.destinationOwner;
    const transferQuantity = request.body.transferQuantity;
    const version = request.body.version;
    if (!OWNERS.includes(sourceOwner) || !OWNERS.includes(destinationOwner)) {
      return response.status(400).json({ error: 'Choose valid collectors.' });
    }
    if (destinationOwner === sourceOwner) return response.status(400).json({ error: 'Choose a different collector for the transfer.' });
    if (!Number.isSafeInteger(transferQuantity) || transferQuantity < 1 || transferQuantity > 100000) {
      return response.status(400).json({ error: 'Transfer quantity must be at least 1.' });
    }
    if (!Number.isSafeInteger(version) || version < 1) {
      return response.status(400).json({ error: 'A valid card version is required.' });
    }

    const edited = validateCard({ ...request.body.card, owner: destinationOwner });
    if (edited.quantity === undefined) {
      return response.status(400).json({ error: 'Quantity is required for a transfer.' });
    }
    if (transferQuantity > edited.quantity) return response.status(400).json({ error: 'Transfer quantity cannot exceed the available quantity.' });
    const { data, error } = await supabase.rpc('transfer_card', {
      p_id: request.params.id, p_source_owner: sourceOwner, p_destination_owner: destinationOwner,
      p_version: version, p_quantity: transferQuantity, p_changes: edited,
    });
    if (error) throw error;
    if (data === 'conflict') return response.status(409).json({ error: 'This card changed or was moved. Reload the page before transferring it again.' });
    if (data !== 'transferred') throw new Error('The transfer returned an unexpected result.');
    response.json({ transferred: true });
  } catch (error) {
    if (error instanceof InputError) return response.status(400).json({ error: error.message });
    next(error);
  }
});

app.delete('/api/cards/:id', async (request, response, next) => {
  if (!requireShared(response)) return;
  if (!OWNERS.includes(request.query.owner)) return response.status(400).json({ error: 'Choose David, Ezra, or Elijah.' });
  const version = Number(request.query.version);
  if (!Number.isSafeInteger(version) || version < 1) return response.status(400).json({ error: 'A valid card version is required.' });
  try {
    const { data, error } = await supabase.from('cards').delete()
      .eq('id', request.params.id).eq('owner', request.query.owner).eq('version', version).select('id').maybeSingle();
    if (error) throw error;
    if (!data) return response.status(409).json({ error: 'This card changed or was moved. Reload the page before removing it.' });
    response.json({ deleted: true });
  } catch (error) {
    next(error);
  }
});

app.post('/api/identify', (request, response, next) => {
  if (!publicProviderApisEnabled) {
    return response.status(503).json({ error: 'Public provider APIs are disabled. The photo was not forwarded.' });
  }
  if (!process.env.CARDSIGHT_API_KEY && !process.env.GEMINI_API_KEY) {
    return response.status(503).json({ error: 'Photo suggestions are not configured. Enter the card details manually.' });
  }
  upload.single('photo')(request, response, next);
}, async (request, response, next) => {
  if (!request.file) return response.status(400).json({ error: 'Choose a card photo first.' });
  try {
    response.json(await identifyCard({
      file: request.file,
      sport: request.body.sport,
      cardSightApiKey: process.env.CARDSIGHT_API_KEY,
      geminiApiKey: process.env.GEMINI_API_KEY,
    }));
  } catch (error) {
    if (error instanceof IdentificationError) return response.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post('/api/comps/search', async (request, response, next) => {
  response.set('Cache-Control', 'no-store');
  if (!publicProviderApisEnabled || !process.env.COMPSNIPER_API_KEY) {
    return response.status(503).json({ error: 'CompSniper sold comparisons are not configured.' });
  }
  const query = typeof request.body?.query === 'string' ? request.body.query.trim() : '';
  if (query.length < 4 || query.length > 200) {
    return response.status(400).json({ error: 'A card search of 4 to 200 characters is required.' });
  }
  try {
    response.json(await searchSoldComps(query, process.env.COMPSNIPER_API_KEY));
  } catch (error) {
    if (error instanceof CompSniperError) return response.status(error.status).json({ error: error.message });
    next(error);
  }
});

app.post('/api/pricing/search', async (request, response, next) => {
  if (!publicProviderApisEnabled) {
    return response.status(503).json({ error: 'Public provider APIs are disabled. No eBay request was made.' });
  }
  const query = buildSearchQuery(request.body);
  if (!query) return response.status(400).json({ error: 'Enter a player or card search phrase.' });
  try {
    const token = await ebayAccessToken();
    const marketplace = process.env.EBAY_MARKETPLACE_ID || 'EBAY_US';
    const url = new URL('https://api.ebay.com/buy/browse/v1/item_summary/search');
    url.searchParams.set('q', query);
    url.searchParams.set('limit', '20');
    const upstream = await fetch(url, {
      headers: { Authorization: `Bearer ${token}`, 'X-EBAY-C-MARKETPLACE-ID': marketplace },
    });
    const data = await upstream.json();
    if (!upstream.ok) {
      return response.status(502).json({ error: `eBay Browse API failed (${upstream.status}): ${data.errors?.[0]?.message || 'request rejected'}` });
    }
    const listings = (data.itemSummaries || []).flatMap((item) => {
      const price = Number(item.price?.value);
      if (!item.itemWebUrl || item.price?.value == null || !Number.isFinite(price) || price < 0
        || !/^[A-Z]{3}$/.test(item.price?.currency || '')) return [];
      return [{
        id: item.itemId || item.itemWebUrl,
        title: textField(item.title, 300),
        url: item.itemWebUrl,
        price,
        currency: item.price.currency,
      }];
    });
    const currency = listings[0]?.currency || 'USD';
    const sameCurrencyListings = listings.filter((listing) => listing.currency === currency);
    response.json({
      averageAsk: averageAskingPrice(sameCurrencyListings),
      averageListingCount: sameCurrencyListings.length,
      currency,
      listings,
      priceType: 'active_listing_asking_price',
      note: 'Active listing asking prices only; these are not completed sales.',
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    if (error.message === 'eBay listing search is not configured.') {
      return response.status(503).json({ error: 'eBay listing search is not configured. No price was fetched or recorded.' });
    }
    next(error);
  }
});

app.post('/api/sales/search', async (request, response, next) => {
  response.set('Cache-Control', 'no-store');
  if (!soldSalesEnabled) {
    return response.status(503).json({ error: 'Completed-sale data is not configured.' });
  }
  const query = buildSearchQuery(request.body);
  if (query.length < 4) return response.status(400).json({ error: 'Enter at least four characters to search sold cards.' });
  try {
    const url = new URL('https://www.thecardapi.com/api/v1/market/sales');
    url.searchParams.set('q', query);
    url.searchParams.set('platform', 'ebay');
    url.searchParams.set('category', 'sports');
    url.searchParams.set('limit', '25');
    url.searchParams.set('sort', 'date_desc');
    const upstream = await fetch(url, {
      headers: { 'x-market-api-key': process.env.THE_CARD_API_KEY },
    });
    const data = await upstream.json();
    if (!upstream.ok) {
      return response.status(502).json({ error: `Completed-sales provider failed (${upstream.status}): ${data.detail || data.error || 'request rejected'}` });
    }
    if (!Array.isArray(data.data)) {
      return response.status(502).json({ error: 'Completed-sales provider returned an invalid response.' });
    }
    response.json({
      ...confirmedSaleAverage(data.data),
      priceType: 'confirmed_ebay_sales',
      historyStorageAllowed: soldHistoryEnabled,
      note: 'Aggregate of third-party eBay completed-sale title matches with confirmed paid prices only. Matches may include similar cards.',
      checkedAt: new Date().toISOString(),
    });
  } catch (error) {
    next(error);
  }
});

app.use((error, _request, response, _next) => {
  if (response.headersSent) return;
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return response.status(status).json({ error: error.code === 'LIMIT_FILE_SIZE' ? 'Photo must be 5 MB or smaller.' : error.message });
  }
  if (error.message === 'This website origin is not allowed by WEB_ORIGINS.') {
    return response.status(403).json({ error: error.message });
  }
  if (error.message === 'Choose a JPG, PNG, WEBP, or GIF photo.') {
    return response.status(400).json({ error: error.message });
  }
  console.error('API request failed:', error);
  response.status(500).json({ error: 'The API request failed. Check the API host logs for details.' });
});

app.listen(port, () => console.log(`Card API listening on port ${port}`));

async function fetchAll(query) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

function requireShared(response) {
  if (sharedEnabled) return true;
  response.status(503).json({ error: 'Shared collections are disabled. No shared data is available.' });
  return false;
}

function textField(value, maxLength) {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value).trim().slice(0, maxLength)
    : '';
}

function buildSearchQuery(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return '';
  if (typeof body.query === 'string') return body.query.trim().slice(0, 180);
  return [
    body.year, body.setName, body.player,
    body.cardNumber && `#${body.cardNumber}`, body.parallel, body.grade,
  ].filter(Boolean).map((part) => String(part).trim().slice(0, 120)).join(' ').slice(0, 180);
}

let ebayToken = '';
let ebayTokenExpiresAt = 0;

async function ebayAccessToken() {
  if (!process.env.EBAY_CLIENT_ID || !process.env.EBAY_CLIENT_SECRET) {
    throw new Error('eBay listing search is not configured.');
  }
  if (ebayToken && Date.now() < ebayTokenExpiresAt - 60_000) return ebayToken;

  const credentials = Buffer.from(`${process.env.EBAY_CLIENT_ID}:${process.env.EBAY_CLIENT_SECRET}`).toString('base64');
  const upstream = await fetch('https://api.ebay.com/identity/v1/oauth2/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      scope: 'https://api.ebay.com/oauth/api_scope',
    }),
  });
  const data = await upstream.json();
  if (!upstream.ok || !data.access_token) {
    throw new Error(`eBay OAuth failed (${upstream.status}): ${data.error_description || 'access denied'}`);
  }
  ebayToken = data.access_token;
  ebayTokenExpiresAt = Date.now() + Number(data.expires_in || 0) * 1000;
  return ebayToken;
}
