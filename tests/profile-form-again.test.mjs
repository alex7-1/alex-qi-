// D-270 (#102) 「再办一份」: the sent link stays the customer's for good, so a customer who comes back later
// may start another form, but only after the server confirmed every earlier item in this page session.
// Pending, unknown, review or unread receipts stay put, so the earlier form can never be sent twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createProfileSession, ProfileClientError } from '../profile-form-client.mjs';

const REF = 'synthetic_form_reference_102';
const NAME = 'Synthetic Company GmbH';
const plan = (service = 'strom') => ({ service, reuse: {},
  values: { consent: true, lastName: 'SYNTHETIC', meterNumber: 'TEST123', supplyScenario: 'move_in', moveInDate: '01.01.2027' } });
const bizPlan = (service = 'strom') => ({ service, reuse: {}, values: { consent: true, legalForm: 'GmbH', industry: 'Synthetic',
  taxNumber: 'TEST-102', supplyScenario: 'switch', meterNumber: service + '-TEST' } });
const reply = (status = 'accepted', code = 200) => new Response(JSON.stringify({ ok: true, status }), { status: code });
const rejects = (promise, code) => assert.rejects(promise, e => e instanceof ProfileClientError && e.code === code);

function setup(handler = () => reply(), { removable = true, company } = {}) {
  const values = new Map(), calls = [], held = new Set();
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  if (removable) storage.removeItem = k => values.delete(k);
  const config = { formRef: REF, cryptoImpl: webcrypto, storage, ...(company ? { company } : {}),
    locks: { async request(k, o, cb) { if (held.has(k)) return cb(null); held.add(k); try { return await cb({}); } finally { held.delete(k); } } },
    fetchImpl: async (url, init) => {
      const call = { endpoint: url.split('/').at(-1), url, body: JSON.parse(init.body) };
      calls.push(call); return handler(call, calls.length);
    } };
  return { values, calls, session: () => createProfileSession(config), raw: () => JSON.stringify([...values]) };
}

test('after the server confirms every item, the same link starts a fresh form with new IDs', async () => {
  const h = setup(); const s = await h.session();
  await s.submit([plan(), plan('gas')]);
  const first = h.calls.map(c => c.body.requestId);
  assert.equal(s.canStartNew(), true);
  const view = await s.startNew();
  assert.equal(view.hasSubmission, false); assert.equal(h.values.size, 0);
  assert.equal(s.snapshot().hasSubmission, false); assert.equal(s.canStartNew(), false);
  assert.equal(h.calls.length, 2);                              // starting anew sends nothing
  assert.equal((await s.submit([plan()])).complete, true);
  assert.equal(h.calls.length, 3);
  assert.ok(!first.includes(h.calls[2].body.requestId));
});

test('a receipt only read from storage needs the server to confirm it first', async () => {
  const h = setup(); await (await h.session()).submit([plan()]);
  const before = h.raw();
  const back = await h.session();                               // the customer opens the link again later
  assert.equal(back.snapshot().complete, true);
  assert.equal(back.canStartNew(), false);
  await rejects(back.startNew(), 'needs_review'); assert.equal(h.raw(), before);
  assert.equal((await back.recover()).complete, true);
  assert.equal(h.calls.at(-1).endpoint, 'status');
  assert.equal(back.canStartNew(), true);
  await back.startNew(); assert.equal(h.values.size, 0);
});

for (const [label, submitReply, statusReply] of [
  ['pending (no answer)', () => reply('pending', 503), () => reply('pending', 503)],
  ['unknown', () => reply('pending', 503), () => reply('unknown')],
  ['under review', () => reply('needs_review', 409), () => reply()],
  ['changed', () => reply('changed', 409), () => reply()],
  ['expired', () => new Response('', { status: 410 }), () => reply()],
]) test(`${label} never starts a new form and keeps the original IDs`, async () => {
  const h = setup(call => call.endpoint === 'submit' ? submitReply() : statusReply());
  const s = await h.session(); await s.submit([plan()]);
  // A status lookup may still update the recorded state; the receipt and its IDs must stay.
  const ids = () => { const r = JSON.parse([...h.values.values()][0]); return [r.batchId, ...r.items.map(i => i.requestId)].join(); };
  const before = ids();
  assert.equal(s.canStartNew(), false); await rejects(s.startNew(), 'needs_review');
  const back = await h.session(); await back.recover();
  assert.equal(back.canStartNew(), false); await rejects(back.startNew(), 'needs_review');
  assert.equal(h.values.size, 1); assert.equal(ids(), before);
});

test('one item confirmed and one pending is not enough', async () => {
  const h = setup((call, n) => call.endpoint === 'submit' && n === 2 ? reply('pending', 503) : reply());
  const s = await h.session(); await s.submit([plan(), plan('gas')]);
  assert.equal(s.canStartNew(), false); await rejects(s.startNew(), 'needs_review');
  assert.equal(h.values.size, 1);
});

test('a confirmed receipt that a later lookup cannot reach stays usable only while confirmed', async () => {
  let outage = false;
  const h = setup(() => outage ? reply('pending', 503) : reply());
  await (await h.session()).submit([plan()]);
  outage = true;
  const back = await h.session(); await back.recover();
  assert.equal(back.canStartNew(), false);                     // not confirmed in this session
  outage = false; await back.recover();
  assert.equal(back.canStartNew(), true);
});

test('storage that cannot forget fails closed and keeps the receipt', async () => {
  const h = setup(() => reply(), { removable: false });
  const s = await h.session(); await s.submit([plan()]);
  const before = h.raw();
  await rejects(s.startNew(), 'storage'); assert.equal(h.raw(), before);
});

test('a second tab cannot start anew while the first is busy', async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const h = setup(async call => { if (call.endpoint === 'status') await gate; return reply(); });
  await (await h.session()).submit([plan()]);
  const a = await h.session(), b = await h.session();
  const checking = a.recover();
  await rejects(b.startNew(), 'busy');
  release(); await checking;
  assert.equal(a.canStartNew(), true); await a.startNew();
});

test('company: only the typed company’s confirmed receipt is set aside; the private receipt stays', async () => {
  // Same browser storage for both: private and company receipts under separate keys.
  const shared = new Map();
  const store = { getItem: k => shared.get(k) ?? null, setItem: (k, v) => shared.set(k, v), removeItem: k => shared.delete(k) };
  const held = new Set();
  const locks = { async request(k, o, cb) { if (held.has(k)) return cb(null); held.add(k); try { return await cb({}); } finally { held.delete(k); } } };
  const fetchImpl = async () => reply();
  const personal = await createProfileSession({ formRef: REF, cryptoImpl: webcrypto, storage: store, locks, fetchImpl });
  const company = await createProfileSession({ formRef: REF, cryptoImpl: webcrypto, storage: store, locks, fetchImpl, company: NAME });
  await personal.submit([plan()]); await company.submit([bizPlan(), bizPlan('gas')]);
  assert.equal(shared.size, 2);
  const companyAgain = await createProfileSession({ formRef: REF, cryptoImpl: webcrypto, storage: store, locks, fetchImpl, company: NAME });
  assert.equal(companyAgain.canStartNew(), false);
  await companyAgain.recover(); assert.equal(companyAgain.canStartNew(), true);
  await companyAgain.startNew();
  assert.equal(shared.size, 1);
  assert.equal(personal.snapshot().hasSubmission, true);
  assert.ok(![...shared.keys()][0].startsWith('xiaoq-profile-business:'));
});
