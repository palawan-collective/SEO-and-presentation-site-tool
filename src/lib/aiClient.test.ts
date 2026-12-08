import test from 'node:test';
import assert from 'node:assert/strict';
import { callChatCompletions, testAIConnection } from './aiClient';
import { DEFAULT_AI_SETTINGS } from '../types/tour';

const settings = { ...DEFAULT_AI_SETTINGS, apiKey: 'test-key', model: 'example/vision:free' };
const catalog = { data: ['example/vision:free', 'example/backup:free'].map(id => ({ id, pricing: { prompt: '0', completion: '0' }, architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } })) };
const messages = [{ role: 'user' as const, content: 'Hello' }];

test('settings connection test leaves enough output tokens for the vision model', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    if (String(url).endsWith('/models')) return Response.json(catalog);
    const body = JSON.parse(init.body as string);
    assert.ok(body.max_tokens >= 8192);
    assert.deepEqual(body.reasoning, { effort: 'low' });
    return Response.json({ choices: [{ message: { content: 'OK' } }] });
  });
  assert.equal((await testAIConnection(settings)).ok, true);
});

test('empty reasoning-only success falls back with the original screenshot payload', async (t) => {
  const bodies: any[] = [];
  const visionMessages = [{ role: 'user' as const, content: [{ type: 'image_url' as const, image_url: { url: 'data:image/png;base64,test' } }] }];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    if (String(url).endsWith('/models')) return Response.json(catalog);
    bodies.push(JSON.parse(init.body as string));
    return bodies.length === 1
      ? Response.json({ choices: [{ finish_reason: 'length', message: { content: null, reasoning: 'Internal reasoning' } }] })
      : Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"title":"Complete"}' } }] });
  });
  assert.equal(await callChatCompletions(settings, visionMessages), '{"title":"Complete"}');
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].messages, visionMessages);
  assert.deepEqual(bodies[1].provider.max_price, { prompt: 0, completion: 0 });
});

test('empty HTTP 200 answers cannot cause unlimited retries or expose reasoning as output', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    if (String(url).endsWith('/models')) return Response.json(catalog);
    calls++;
    return Response.json({ choices: [{ message: { content: '', reasoning: 'Do not display this' } }] });
  });
  await assert.rejects(callChatCompletions(settings, messages), /empty completion/);
  assert.equal(calls, 2);
});

test('truncated JSON is never returned as a successful completion', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/models')
    ? Response.json(catalog)
    : Response.json({ choices: [{ finish_reason: 'length', message: { content: '{"title":' } }] }));
  await assert.rejects(callChatCompletions(settings, messages), /output limit before finishing/);
});

test('free provider overload falls back once to a verified free vision model with zero-price limits', async (t) => {
  const bodies: any[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    if (String(url).endsWith('/models')) return Response.json(catalog);
    bodies.push(JSON.parse(init.body as string));
    return bodies.length === 1
      ? Response.json({ error: { message: 'Provider returned error', metadata: { raw: 'Model temporarily rate-limited' } } }, { status: 429 })
      : Response.json({ choices: [{ message: { content: 'OK' } }] });
  });
  assert.equal(await callChatCompletions(settings, messages), 'OK');
  assert.deepEqual(bodies.map(b => b.model), ['example/vision:free', 'example/backup:free']);
  for (const body of bodies) {
    assert.deepEqual(body.provider.max_price, { prompt: 0, completion: 0 });
    assert.deepEqual(body.messages, messages);
  }
});

test('daily quota metadata stops retries and explains the free quota', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/models') ? Response.json(catalog) : Response.json({
    error: { message: 'Provider returned error', metadata: { raw: 'Rate limit exceeded: free-models-per-day' } },
  }, { status: 429 }));
  await assert.rejects(callChatCompletions(settings, messages), /quota is exhausted/);
  assert.equal(fetchMock.mock.callCount(), 2);
});

test('free vision fallback has a bounded request count', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: unknown) => String(url).endsWith('/models') ? Response.json(catalog) :
    Response.json({ error: { message: 'Provider returned error' } }, { status: 429 }));
  await assert.rejects(callChatCompletions(settings, messages), /rate-limited or at capacity/);
  assert.equal(fetchMock.mock.callCount(), 3);
});

test('free preset refuses a paid model before making any completion request', async (t) => {
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json(catalog));
  await assert.rejects(callChatCompletions({ ...settings, model: 'example/paid' }, messages), /Choose an available free Vision model/);
  assert.equal(fetchMock.mock.callCount(), 1);
});

test('free mode rejects a text-only model and an incompletely priced model', async (t) => {
  let completions = 0;
  t.mock.method(globalThis, 'fetch', async (url: unknown) => {
    if (!String(url).endsWith('/models')) completions++;
    return Response.json({ data: [
      { id: 'example/text:free', pricing: { prompt: '0', completion: '0' }, architecture: { input_modalities: ['text'] } },
      { id: 'example/unknown:free', pricing: { prompt: '0' }, architecture: { input_modalities: ['image'] } },
    ] });
  });
  for (const model of ['example/text:free', 'example/unknown:free']) {
    await assert.rejects(callChatCompletions({ ...settings, model }, messages), /Choose an available free Vision model/);
  }
  assert.equal(completions, 0);
});

test('paid and custom providers do not use the free router', async (t) => {
  const bodies: any[] = [];
  t.mock.method(globalThis, 'fetch', async (url: unknown, init: RequestInit) => {
    if (String(url).endsWith('/models')) return Response.json(catalog);
    bodies.push(JSON.parse(init.body as string));
    return Response.json({ error: { message: 'Overloaded' } }, { status: 429 });
  });
  await assert.rejects(callChatCompletions({ ...settings, providerPreset: 'custom', baseUrl: 'https://example.com/v1' }, messages));
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].provider, undefined);
});

