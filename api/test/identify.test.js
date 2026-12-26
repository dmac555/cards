import test from 'node:test';
import assert from 'node:assert/strict';
import { identifyCard, IdentificationError } from '../src/identify.js';

const file = { mimetype: 'image/jpeg', buffer: Buffer.from('photo') };
const options = { file, sport: 'Basketball', cardSightApiKey: 'cardsight-key', geminiApiKey: 'gemini-key' };
const response = (data, status = 200) => ({ ok: status < 400, status, json: async () => data });
const geminiResponse = () => response({
  candidates: [{ content: { parts: [{ text: JSON.stringify({ player: 'Player', sport: 'Basketball' }) }] } }],
});

test('a high-confidence CardSight result does not call Gemini', async () => {
  const calls = [];
  const result = await identifyCard({
    ...options,
    fetchImpl: async (url) => {
      calls.push(url);
      return response({ success: true, detections: [{ confidence: 'High', card: { name: 'Player' } }] });
    },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /cardsight/);
  assert.match(result.note, /CardSight suggestion/);
});

test('CardSight results without high confidence fall back to Gemini', async (t) => {
  for (const [confidence, expected] of [['Medium', 'medium'], ['Low', 'low'], [undefined, 'unknown'], ['unexpected', 'unknown']]) {
    await t.test(expected + (confidence || ''), async () => {
      const calls = [];
      const result = await identifyCard({
        ...options,
        fetchImpl: async (url, request) => {
          calls.push({ url, request });
          return url.includes('cardsight')
            ? response({ success: true, detections: [{ confidence, card: { name: 'CardSight player' } }] })
            : geminiResponse();
        },
      });
      assert.equal(calls.length, 2);
      assert.match(calls[1].url, /generativelanguage/);
      assert.equal(JSON.parse(calls[1].request.body).contents[0].parts[1].inline_data.data, file.buffer.toString('base64'));
      assert.equal(result.suggestion.player, 'Player');
      assert.match(result.note, new RegExp(`${expected} confidence`));
      assert.match(result.note, /Gemini was used instead/);
    });
  }
});

test('medium-confidence results are not returned when Gemini is unavailable or fails', async () => {
  const cardSightResponse = () => response({
    success: true, detections: [{ confidence: 'Medium', card: { name: 'CardSight player' } }],
  });
  await assert.rejects(identifyCard({
    ...options, geminiApiKey: '', fetchImpl: async () => cardSightResponse(),
  }), (error) => error instanceof IdentificationError && error.status === 422
    && /medium confidence/.test(error.message) && /not configured/.test(error.message));
  await assert.rejects(identifyCard({
    ...options,
    fetchImpl: async (url) => url.includes('cardsight') ? cardSightResponse() : response({}, 503),
  }), (error) => error instanceof IdentificationError
    && /medium confidence/.test(error.message) && /Gemini fallback failed/.test(error.message));
});

test('CardSight failures retry the same photo with Gemini and identify the fallback', async (t) => {
  const failures = [
    ['invalid response', () => response({ success: true })],
    ['unreadable response', () => ({ ok: true, json: async () => { throw new SyntaxError('invalid JSON'); } })],
    ['no identified card', () => response({ success: true, detections: [{ card: {} }] })],
    ['multiple cards', () => response({ success: true, detectedCount: 2, detections: [{ card: {} }] })],
    ['HTTP error', () => response({}, 429)],
    ['network error', () => { throw new TypeError('network failure'); }],
    ['timeout', () => { throw new DOMException('timeout', 'TimeoutError'); }],
  ];
  for (const [name, fail] of failures) {
    await t.test(name, async () => {
      const calls = [];
      const result = await identifyCard({
        ...options,
        fetchImpl: async (url, request) => {
          calls.push({ url, request });
          return url.includes('cardsight') ? fail() : geminiResponse();
        },
      });
      assert.equal(calls.length, 2);
      assert.match(calls[1].url, /generativelanguage/);
      assert.equal(JSON.parse(calls[1].request.body).contents[0].parts[1].inline_data.data, file.buffer.toString('base64'));
      assert.equal(result.suggestion.player, 'Player');
      assert.match(result.note, /CardSight failed; Gemini was used instead/);
    });
  }
});

test('a GIF falls back to Gemini without sending an unsupported photo to CardSight', async () => {
  const calls = [];
  const result = await identifyCard({
    ...options,
    file: { ...file, mimetype: 'image/gif' },
    fetchImpl: async (url) => { calls.push(url); return geminiResponse(); },
  });
  assert.equal(calls.length, 1);
  assert.match(calls[0], /generativelanguage/);
  assert.match(result.note, /Gemini was used instead/);
});

test('CardSight failures remain visible when Gemini is not configured', async () => {
  await assert.rejects(identifyCard({
    ...options, geminiApiKey: '',
    fetchImpl: async () => response({ success: true }),
  }), (error) => error instanceof IdentificationError && error.status === 422
    && /invalid identification response/.test(error.message) && /not configured/.test(error.message));
});

test('failures from both providers are reported rather than returning a suggestion', async () => {
  await assert.rejects(identifyCard({
    ...options,
    fetchImpl: async (url) => url.includes('cardsight') ? response({}, 429) : response({}, 503),
  }), (error) => error instanceof IdentificationError
    && /CardSight failed/.test(error.message) && /429/.test(error.message)
    && /Gemini fallback failed/.test(error.message) && /503/.test(error.message));
});

test('Gemini can still be used alone and rejects empty suggestions', async () => {
  const result = await identifyCard({ ...options, cardSightApiKey: '', fetchImpl: async () => geminiResponse() });
  assert.match(result.note, /Gemini suggestion/);
  await assert.rejects(identifyCard({
    ...options, cardSightApiKey: '',
    fetchImpl: async () => response({ candidates: [{ content: { parts: [{ text: '{}' }] } }] }),
  }), /Gemini did not identify/);
});
