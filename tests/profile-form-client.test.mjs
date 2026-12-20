import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createProfileSession, ProfileClientError } from '../profile-form-client.mjs';

const REF = 'synthetic_form_reference_102';
const REV = '1234567890abcdef12345678';
const plan = (service = 'strom') => ({ service, reuse: { firstName: REV },
  values: { consent: true, lastName: 'SYNTHETIC', meterNumber: 'TEST123', supplyScenario: 'move_in', moveInDate: '01.01.2027' } });
const reply = (status = 'accepted', code = 200) => new Response(JSON.stringify({ ok: true, status }), { status: code });
const rejects = (promise, code) => assert.rejects(promise, e => e instanceof ProfileClientError && e.code === code);

test('context accepts only known business flags and strips everything else', async () => {
  const h = setup(() => new Response(JSON.stringify({ ok: true, services: ['strom', 'gas'], requiresBusiness: false,
    privateExtra: 'must_not_surface' })));
  assert.deepEqual(await (await h.session()).context(), { services: ['strom', 'gas'], requiresBusiness: false });
  assert.deepEqual(h.calls[0].body, { formRef: REF }); assert.equal(h.store.values.size, 0);
});
test('invalid context never defaults to electricity or exposes response', async () => {
  for (const services of [['mobile'], ['gas', 'gas'], 'gas']) {
    const h = setup(() => new Response(JSON.stringify({ ok: true, services, requiresBusiness: false })));
    await rejects((await h.session()).context(), 'unavailable');
  }
});
function storage() {
  const values = new Map();
  return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}
function locks() {
  const held = new Set();
  return { async request(key, options, callback) {
    assert.equal(options.ifAvailable, true);
    if (held.has(key)) return callback(null);
    held.add(key);
    try { return await callback({ name: key }); } finally { held.delete(key); }
  } };
}
function setup(handler = () => reply(), options = {}) {
  const calls = [];
  const store = options.storage || storage();
  const sharedLocks = options.locks || locks();
  const config = { formRef: REF, cryptoImpl: webcrypto, storage: store, locks: sharedLocks,
    fetchImpl: async (url, init) => {
      const call = { endpoint: url.split('/').at(-1), body: JSON.parse(init.body), init, url };
      calls.push(call);
      return handler(call, calls.length);
    }, ...options };
  return { calls, store, config, session: () => createProfileSession(config),
    receipt: () => JSON.parse([...store.values.values()][0]) };
}

test('single service receives one receipt and safe transport options', async () => {
  const h = setup(); const client = await h.session();
  assert.equal(client.snapshot().hasSubmission, false);
  const result = await client.submit([plan()]);
  assert.deepEqual(result, { hasSubmission: true, complete: true, canRetry: false, items: [{ service: 'strom', status: 'accepted' }] });
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, 'https://jidingding.cn/forms/profile/submit');
  for (const [key, value] of Object.entries({ credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' })) assert.equal(h.calls[0].init[key], value);
  assert.ok(!h.calls[0].url.includes(REF));
});

test('both service IDs persisted before sending, sequential and separate meters', async () => {
  let h; const inFlight = [];
  h = setup(async call => {
    assert.equal(h.receipt().items.length, 2);
    assert.equal(inFlight.length, 0); inFlight.push(1);
    await new Promise(r => setTimeout(r, 2)); inFlight.pop(); return reply();
  });
  const client = await h.session(); const gas = plan('gas'); gas.values.meterNumber = 'GAS456';
  assert.equal((await client.submit([plan(), gas])).complete, true);
  assert.deepEqual(h.calls.map(c => c.body.service), ['strom', 'gas']);
  assert.deepEqual(h.calls.map(c => c.body.values.meterNumber), ['TEST123', 'GAS456']);
  assert.notEqual(h.calls[0].body.requestId, h.calls[1].body.requestId);
});

test('storage contains only version, random IDs, service and state; never values, masks or bearer', async () => {
  const h = setup(); const c = await h.session(); await c.submit([plan()]);
  const raw = JSON.stringify([...h.store.values]);
  for (const secret of [REF, 'SYNTHETIC', 'TEST123', REV, '01.01.2027', 'firstName', 'consent']) assert.equal(raw.includes(secret), false);
  assert.deepEqual(Object.keys(h.receipt()).sort(), ['batchId', 'items', 'version']);
  assert.deepEqual(Object.keys(h.receipt().items[0]).sort(), ['requestId', 'service', 'status']);
});

test('dropped response retries exact frozen body with same ID, never mutated input', async () => {
  const h = setup((call, n) => n === 1 ? Promise.reject(Error('private reflected failure')) : reply());
  const c = await h.session(); const input = plan();
  assert.equal((await c.submit([input])).canRetry, true);
  input.values.lastName = 'CHANGED'; input.reuse.firstName = 'bad';
  assert.equal((await c.retry()).complete, true);
  assert.deepEqual(h.calls[0].body, h.calls[1].body);
  await rejects(c.retry(), 'needs_review');
});

test('first succeeds, second times out: retry only the second', async () => {
  const h = setup((call, n) => n === 2 ? new Response('', { status: 503 }) : reply());
  const c = await h.session(); const result = await c.submit([plan(), plan('gas')]);
  assert.deepEqual(result.items.map(i => i.status), ['accepted', 'pending']);
  assert.equal((await c.retry()).complete, true);
  assert.deepEqual(h.calls.map(i => i.body.service), ['strom', 'gas', 'gas']);
  assert.deepEqual(h.calls[1].body, h.calls[2].body);
});

test('first uncertain stops second; same in-memory retry completes both', async () => {
  const h = setup((_, n) => n === 1 ? reply('pending', 503) : reply());
  const c = await h.session(); await c.submit([plan(), plan('gas')]);
  assert.equal(h.calls.length, 1);
  await c.retry();
  assert.deepEqual(h.calls.map(i => i.body.service), ['strom', 'strom', 'gas']);
});

test('refresh sends only reference/service/ID to status, no form values', async () => {
  const h = setup(call => call.endpoint === 'submit' ? reply('pending', 503) : reply());
  await (await h.session()).submit([plan(), plan('gas')]);
  const fresh = await h.session(); await rejects(fresh.retry(), 'needs_review');
  assert.equal((await fresh.recover()).complete, true);
  for (const call of h.calls.slice(1)) {
    assert.equal(call.endpoint, 'status');
    assert.deepEqual(Object.keys(call.body).sort(), ['formRef', 'requestId', 'service']);
  }
  await rejects(fresh.submit([plan()]), 'existing_submission');
});

for (const state of ['unknown', 'pending']) test(`refresh ${state} cannot resubmit or mint a new ID`, async () => {
  const h = setup(call => call.endpoint === 'submit' ? reply('pending', 503) : reply(state));
  await (await h.session()).submit([plan()]); const before = h.receipt().items[0].requestId;
  const c = await h.session(); const result = await c.recover();
  assert.equal(result.complete, false); assert.equal(result.canRetry, false);
  await rejects(c.submit([plan()]), 'existing_submission'); await rejects(c.retry(), 'needs_review');
  assert.equal(h.receipt().items[0].requestId, before); assert.equal(h.calls.length, 2);
});

for (const [code, state] of [[400, 'invalid'], [403, 'invalid'], [409, 'changed'], [410, 'expired'], [413, 'invalid']]) {
  test(`HTTP ${code} blocks automatic retry and keeps original IDs`, async () => {
    const h = setup(call => call.endpoint === 'status' ? reply() : reply('ignored', code));
    const c = await h.session(); assert.equal((await c.submit([plan(), plan('gas')])).items[0].status, state);
    assert.equal(h.calls.length, 1); await rejects(c.retry(), 'needs_review');
    assert.equal((await c.recover()).items[0].status, state);
    await rejects(c.submit([plan()]), 'existing_submission');
  });
}

test('server needs_review remains sticky even when lookup later says received', async () => {
  const h = setup(call => call.endpoint === 'submit' ? reply('needs_review', 409) : reply());
  const c = await h.session(); await c.submit([plan()]);
  assert.equal((await c.recover()).items[0].status, 'needs_review'); await rejects(c.retry(), 'needs_review');
});

for (const response of [() => new Response('<private error>'), () => reply('unexpected'),
  () => new Response('x'.repeat(9000)), () => ({ redirected: true }), () => reply('accepted', 302)]) {
  test('malformed/redirect response is inconclusive, never success', async () => {
    const h = setup(response); const c = await h.session(); const result = await c.submit([plan()]);
    assert.equal(result.items[0].status, 'pending'); assert.equal(result.complete, false);
  });
}

test('timeout bounds even an implementation that ignores abort; late success cannot update state', async () => {
  let finish; const h = setup(() => new Promise(r => { finish = r; }), { timeoutMs: 5 });
  const c = await h.session(); const result = await c.submit([plan()]);
  assert.equal(result.items[0].status, 'pending'); assert.equal(h.calls[0].init.signal.aborted, true);
  finish(reply()); await new Promise(r => setTimeout(r, 5));
  assert.equal(c.snapshot().items[0].status, 'pending');
});

test('concurrent clicks and second tab cannot create another batch', async () => {
  let finish; const h = setup(() => new Promise(r => { finish = r; }));
  const a = await h.session(), b = await h.session(); const sending = a.submit([plan()]);
  await rejects(a.submit([plan()]), 'busy'); await rejects(b.submit([plan()]), 'busy');
  assert.equal(h.calls.length, 1); finish(reply()); await sending;
  await rejects(b.submit([plan()]), 'existing_submission');
});

test('different form references cannot see or reuse another receipt', async () => {
  const h = setup(); await (await h.session()).submit([plan()]);
  const second = await createProfileSession({ ...h.config, formRef: 'synthetic_different_reference_102' });
  assert.equal(second.snapshot().hasSubmission, false); await second.submit([plan()]);
  assert.equal(h.store.values.size, 2);
});

test('storage unavailable before first send stops all network side effects', async () => {
  const s = storage(); s.setItem = () => { throw Error('quota'); };
  const h = setup(undefined, { storage: s }); const c = await h.session();
  await rejects(c.submit([plan()]), 'storage'); assert.equal(h.calls.length, 0);
});

test('receipt write fails after acceptance: refresh recovers prior ID, no duplicate', async () => {
  const s = storage(); const set = s.setItem; let writes = 0;
  s.setItem = (...args) => { if (++writes === 2) throw Error('quota'); set(...args); };
  const h = setup(undefined, { storage: s }); const c = await h.session();
  await rejects(c.submit([plan()]), 'storage'); const id = h.receipt().items[0].requestId;
  await rejects(c.retry(), 'needs_review');
  assert.equal((await (await h.session()).recover()).complete, true);
  assert.equal(h.calls[1].body.requestId, id); assert.equal(h.calls[1].endpoint, 'status');
});

test('corrupt storage is preserved and blocks new submission', async () => {
  const h = setup(); await (await h.session()).submit([plan()]);
  const key = [...h.store.values.keys()][0]; h.store.values.set(key, '{bad json');
  await rejects(h.session(), 'storage'); assert.equal(h.store.values.get(key), '{bad json'); assert.equal(h.calls.length, 1);
});

test('receipt with unexpected personal fields is not loaded', async () => {
  const h = setup(); await (await h.session()).submit([plan()]); const r = h.receipt(); r.values = { private: 'SYNTHETIC' };
  h.store.values.set([...h.store.values.keys()][0], JSON.stringify(r));
  await rejects(h.session(), 'storage');
});

test('required browser capabilities fail closed', async () => {
  for (const options of [{ locks: null }, { cryptoImpl: {} }, { storage: null }, { formRef: 'bad' }]) {
    const h = setup(undefined, options); await assert.rejects(h.session(), ProfileClientError); assert.equal(h.calls.length, 0);
  }
});

test('wrong services, raw+reuse conflict, missing consent, repeated businesses, business fields rejected before persistence', async () => {
  for (const entries of [[plan('mobile')], [plan('business')], [], [plan(), plan()],
    [{ ...plan(), values: { consent: true, firstName: 'conflict' } }],
    [{ ...plan(), values: { consent: false } }],
    [{ ...plan(), values: { consent: true, external_userid: 'test' } }],
    [{ ...plan(), reuse: { firstName: 'bad' } }], [plan('network')]]) {
    const h = setup(); await rejects((await h.session()).submit(entries), 'invalid');
    assert.equal(h.store.values.size, 0); assert.equal(h.calls.length, 0);
  }
});

test('network uses common fields only; oversize inputs fail before storing IDs', async () => {
  const h = setup(); const c = await h.session();
  await rejects(c.submit([{ service: 'network', reuse: {}, values: { consent: true, firstName: '字'.repeat(6000) } }]), 'invalid');
  assert.equal(h.store.values.size, 0);
  assert.equal((await c.submit([{ service: 'network', reuse: {}, values: { consent: true, firstName: 'SYNTHETIC' } }])).complete, true);
});

function preview(service = 'strom') {
  const fields = Object.fromEntries(['firstName', 'lastName', 'gender', 'dateOfBirth', 'phone', 'email', 'iban',
    'street', 'houseNumber', 'postalCode', 'city', 'meterNumber', 'maloId', 'previousSupplier', 'previousCustomerNumber']
    .map(f => [f, { present: true, needsReview: false, display: ['phone', 'iban'].includes(f) ? '****1234' : '已保存', revision: REV }]));
  return { ok: true, service, fields };
}

test('preview projects only masked fields and never persists data', async () => {
  const data = preview(); data.fields.firstName.display = 'unexpected raw value';
  data.fields.firstName.raw = 'unexpected raw value'; data.private = 'unexpected raw value';
  data.fields.iban.needsReview = true;
  const h = setup(() => new Response(JSON.stringify(data))); const c = await h.session(); const fields = await c.preview('strom');
  assert.equal(fields.firstName.display, '已保存'); assert.equal('raw' in fields.firstName, false);
  assert.equal('revision' in fields.iban, false); assert.equal(JSON.stringify(fields).includes('unexpected'), false);
  assert.equal(h.store.values.size, 0); assert.deepEqual(Object.keys(h.calls[0].body).sort(), ['formRef', 'service']);
});

test('raw phone/IBAN or wrong business preview cannot reach the page', async () => {
  for (const mutate of [data => { data.fields.phone.display = 'full-raw-value'; },
    data => { data.service = 'gas'; }, data => { delete data.fields.lastName; },
    data => { data.fields.iban.revision = 'bad'; }]) {
    const data = preview(); mutate(data); const h = setup(() => new Response(JSON.stringify(data)));
    await rejects((await h.session()).preview('strom'), 'unavailable');
  }
});

test('page lifecycle can drop in-memory data while keeping the recoverable receipt', async () => {
  const h = setup(() => reply('pending', 503)); const c = await h.session(); await c.submit([plan()]);
  c.forgetValues(); assert.equal(c.snapshot().canRetry, false); await rejects(c.retry(), 'needs_review');
  assert.equal(h.store.values.size, 1);
});

test('leaving while sending records the in-flight receipt, stops the next business and drops retry values', async () => {
  let finish; const h = setup(() => new Promise(resolve => { finish = resolve; }));
  const c = await h.session(); const sending = c.submit([plan(), plan('gas')]);
  c.forgetValues(); finish(reply());
  const result = await sending;
  assert.deepEqual(result.items.map(i => i.status), ['accepted', 'pending']);
  assert.equal(result.canRetry, false); assert.equal(h.calls.length, 1);
  await rejects(c.retry(), 'needs_review');
});

test('cached acceptance survives a temporary status outage without sending anything again', async () => {
  const h = setup(call => call.endpoint === 'status' ? reply('pending', 503) : reply());
  const c = await h.session(); await c.submit([plan()]); assert.equal((await c.recover()).complete, true);
  assert.deepEqual(h.calls.map(i => i.endpoint), ['submit', 'status']);
});

// #120: one tap on the form sends context + three previews (each with a CORS preflight). A busy server
// (429 from the rate limit) or a dropped phone connection used to end on a dead 「请联系小Q」.
const fast = { readRetryMs: [0, 0] };
test('reads retry a busy server or dropped connection, then succeed without touching storage', async () => {
  const h = setup((call, n) => n === 1 ? new Response('', { status: 429 }) : n === 2 ? new Response('<html>', { status: 503 })
    : new Response(JSON.stringify({ ok: true, services: ['gas'], requiresBusiness: false })), fast);
  assert.deepEqual(await (await h.session()).context(), { services: ['gas'], requiresBusiness: false });
  assert.equal(h.calls.length, 3); assert.equal(h.store.values.size, 0);
  const g = setup((call, n) => { if (n === 1) throw new TypeError('network'); return new Response(JSON.stringify(preview('gas'))); }, fast);
  assert.equal((await (await g.session()).preview('gas')).phone.display, '****1234');
  assert.equal(g.calls.length, 2); assert.equal(g.store.values.size, 0);
});
test('reads give up after the retries with offline, so the page can offer 再试一次', async () => {
  const h = setup(() => new Response('', { status: 429 }), fast);
  await rejects((await h.session()).preview('strom'), 'offline'); assert.equal(h.calls.length, 3);
  const c = setup(() => { throw new TypeError('network'); }, fast);
  await rejects((await c.session()).context(), 'offline'); assert.equal(c.calls.length, 3);
});
test('a timed-out read is retried; a late answer to the first try is ignored', async () => {
  let late; const h = setup((call, n) => n === 1 ? new Promise(r => { late = r; }) : new Response(JSON.stringify(preview())),
    { ...fast, timeoutMs: 5 });
  assert.equal((await (await h.session()).preview('strom')).iban.display, '****1234');
  assert.equal(h.calls.length, 2); assert.equal(h.calls[0].init.signal.aborted, true); late(new Response('{}'));
});
test('refused, expired or malformed reads are not retried and still say unavailable', async () => {
  for (const respond of [() => new Response('', { status: 403 }), () => new Response('', { status: 410 }),
    () => new Response(JSON.stringify({ ok: true, services: 'gas', requiresBusiness: false }))]) {
    const h = setup(respond, fast);
    await rejects((await h.session()).context(), 'unavailable'); assert.equal(h.calls.length, 1);
  }
  const data = preview(); data.fields.phone.display = 'full-raw-value';
  const p = setup(() => new Response(JSON.stringify(data)), fast);
  await rejects((await p.session()).preview('strom'), 'unavailable'); assert.equal(p.calls.length, 1);
});
test('submit is never retried by the read retry', async () => {
  const h = setup(() => new Response('', { status: 429 }), fast); const c = await h.session();
  assert.equal((await c.submit([plan()])).items[0].status, 'pending'); assert.equal(h.calls.length, 1);
});
test('retry settings are bounded', async () => {
  for (const readRetryMs of [[1, 2, 3, 4], [-1], [20000], 'x', [NaN]]) await rejects(setup(undefined, { readRetryMs }).session(), 'unsupported');
});
