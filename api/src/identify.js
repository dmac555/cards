import { cardSightSuggestion, CardSightResponseError, InputError, SPORTS } from './domain.js';

export class IdentificationError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

class CardSightError extends IdentificationError {}
class CardSightConfidenceError extends CardSightError {}

async function requestJson(fetchImpl, url, options, provider, ErrorType) {
  let upstream;
  try {
    upstream = await fetchImpl(url, { ...options, signal: AbortSignal.timeout(30000) });
  } catch (error) {
    if (!(error instanceof TypeError) && error?.name !== 'TimeoutError' && error?.name !== 'AbortError') throw error;
    throw new ErrorType(`${provider} could not be reached.`, 502);
  }
  if (!upstream.ok) throw new ErrorType(`${provider} request failed (${upstream.status}).`, 502);
  try {
    return await upstream.json();
  } catch (error) {
    if (!(error instanceof SyntaxError) && !(error instanceof TypeError)
      && error?.name !== 'TimeoutError' && error?.name !== 'AbortError') throw error;
    throw new ErrorType(`${provider} returned an unreadable response.`, 502);
  }
}

async function identifyWithCardSight(file, sport, apiKey, fetchImpl) {
  const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.mimetype];
  if (!extension) throw new CardSightError('CardSight needs a JPG, PNG, or WEBP photo.', 400);
  const form = new FormData();
  form.append('image', new Blob([file.buffer], { type: file.mimetype }), `card-photo.${extension}`);
  const endpoint = `https://api.cardsight.ai/v1/identify/card${sport ? `/${sport.toLowerCase()}` : ''}`;
  const data = await requestJson(fetchImpl, endpoint, {
    method: 'POST', headers: { 'X-Api-Key': apiKey }, body: form,
  }, 'CardSight', CardSightError);
  let result;
  try {
    result = cardSightSuggestion(data, sport);
  } catch (error) {
    if (!(error instanceof CardSightResponseError) && !(error instanceof InputError)) throw error;
    throw new CardSightError(error instanceof InputError ? 'CardSight returned invalid card details.' : error.message, 422);
  }
  const confidence = typeof data.detections[0].confidence === 'string'
    ? data.detections[0].confidence.trim().toLowerCase() : '';
  if (confidence !== 'high') {
    const level = ['medium', 'low'].includes(confidence) ? confidence : 'unknown';
    throw new CardSightConfidenceError(`CardSight returned ${level} confidence; only high-confidence results are used.`, 422);
  }
  return result;
}

async function identifyWithGemini(file, apiKey, fetchImpl) {
  const endpoint = 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent';
  const data = await requestJson(fetchImpl, endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
    body: JSON.stringify({
      contents: [{
        parts: [
          { text: 'Examine this trading card photo. Return only a JSON object with these string fields: sport (Baseball or Basketball only, or empty if unsure), player, year, setName, cardNumber, parallel, grade. Do not guess unreadable details; leave those fields empty. This is only a suggestion and must be checked by a person.' },
          { inline_data: { mime_type: file.mimetype, data: file.buffer.toString('base64') } },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json' },
    }),
  }, 'Gemini', IdentificationError);
  const parts = data?.candidates?.[0]?.content?.parts;
  const text = Array.isArray(parts) ? parts.find((part) => typeof part?.text === 'string')?.text : '';
  if (!text) throw new IdentificationError('Gemini returned no card suggestion.');
  let suggested;
  try {
    suggested = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new IdentificationError('Gemini returned unreadable card details.');
  }
  if (!suggested || typeof suggested !== 'object' || Array.isArray(suggested)) {
    throw new IdentificationError('Gemini returned invalid card details.');
  }
  const textField = (value, maxLength) => typeof value === 'string' || typeof value === 'number'
    ? String(value).trim().slice(0, maxLength) : '';
  const suggestion = {
    sport: SPORTS.includes(suggested.sport) ? suggested.sport : '',
    player: textField(suggested.player, 120),
    year: textField(suggested.year, 12),
    setName: textField(suggested.setName, 120),
    cardNumber: textField(suggested.cardNumber, 40),
    parallel: textField(suggested.parallel, 80),
    grade: textField(suggested.grade, 40),
  };
  if (!suggestion.player && !suggestion.year && !suggestion.setName && !suggestion.cardNumber) {
    throw new IdentificationError('Gemini did not identify this card. Try a clearer photo or enter its details manually.', 422);
  }
  return { suggestion, note: 'Gemini suggestion. Check every field before saving.' };
}

export async function identifyCard({ file, sport, cardSightApiKey, geminiApiKey, fetchImpl = fetch }) {
  if (cardSightApiKey) {
    if (sport && !SPORTS.includes(sport)) throw new IdentificationError('Choose Baseball or Basketball.', 400);
    try {
      return await identifyWithCardSight(file, sport, cardSightApiKey, fetchImpl);
    } catch (error) {
      if (!(error instanceof CardSightError)) throw error;
      if (!geminiApiKey) throw new IdentificationError(`${error.message} Gemini fallback is not configured.`, error.status);
      console.warn('CardSight identification was not used; trying Gemini:', error.message);
      try {
        const result = await identifyWithGemini(file, geminiApiKey, fetchImpl);
        const reason = error instanceof CardSightConfidenceError ? error.message : 'CardSight failed;';
        return { ...result, note: `${reason} Gemini was used instead. ${result.note}` };
      } catch (geminiError) {
        if (!(geminiError instanceof IdentificationError)) throw geminiError;
        throw new IdentificationError(`CardSight failed: ${error.message} Gemini fallback failed: ${geminiError.message}`);
      }
    }
  }
  if (!geminiApiKey) throw new IdentificationError('Photo suggestions are not configured. Enter the card details manually.', 503);
  return identifyWithGemini(file, geminiApiKey, fetchImpl);
}
