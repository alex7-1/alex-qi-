// D-270 transport for the linked customer form. Candidate; deployment is separate.
// Personal values live only in this session's closure; storage holds receipts.
const API = 'https://jidingding.cn/forms/profile/';
const SERVICES = ['strom', 'gas', 'network'];
const COMMON = ['firstName', 'lastName', 'gender', 'dateOfBirth', 'phone', 'email',
  'iban', 'street', 'houseNumber', 'postalCode', 'city'];
const ENERGY = ['meterNumber', 'maloId', 'previousSupplier', 'previousCustomerNumber'];
const COMPANY = ['legalForm', 'taxNumber', 'vatId', 'industry'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const REVISION = /^[0-9a-f]{24}$/;
const STATES = ['pending', 'accepted', 'unknown', 'needs_review', 'changed', 'expired', 'invalid'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => object(value) && Object.keys(value).sort().join(',') === [...keys].sort().join(',');
const fail = code => { throw new ProfileClientError(code); };
const fieldsFor = (service, business = false) => [...COMMON, ...(business ? COMPANY : []), ...(service === 'network' ? [] : ENERGY)];
const checkService = (service, business = false) => { if (!(business ? ['strom', 'gas'] : SERVICES).includes(service)) fail('invalid'); };

export function normalizeCompany(value) {
  if (typeof value !== 'string') fail('invalid');
  const name = value.replace(/\s+/g, ' ').trim();
  if (!name || [...name].length > 80 || /[\x00-\x1f\x7f*•●]/.test(name)) fail('invalid');
  return name;
}

export class ProfileClientError extends Error {
  constructor(code) {
    super(code);
    this.name = 'ProfileClientError';
    this.code = code;
  }
}

// Do not echo response bodies, transport errors, form references or field values.
function maskedPreview(data, service, business) {
  if (!object(data) || data.ok !== true || data.service !== service || !object(data.fields)) fail('unavailable');
  const result = {};
  for (const field of fieldsFor(service, business)) {
    const entry = data.fields[field];
    if (!object(entry) || typeof entry.present !== 'boolean' || typeof entry.needsReview !== 'boolean') fail('unavailable');
    const clean = { present: entry.present, needsReview: entry.needsReview, display: '' };
    if (entry.present) {
      if (field === 'iban' || field === 'phone') {
        if (!/^\*{4}[a-zA-Z0-9]{4}$/.test(entry.display)) fail('unavailable');
        clean.display = entry.display;
      } else {
        clean.display = '已保存';
      }
      if (!entry.needsReview) {
        if (!REVISION.test(entry.revision)) fail('unavailable');
        clean.revision = entry.revision;
      }
    }
    result[field] = clean;
  }
  return result;
}

function cleanPlan(plan, business) {
  if (!Array.isArray(plan) || plan.length < 1 || plan.length > 3) fail('invalid');
  const seen = new Set();
  return plan.map(item => {
    if (!exact(item, ['service', 'reuse', 'values'])) fail('invalid');
    const { service, reuse, values } = item;
    checkService(service, business);
    if (seen.has(service) || !object(reuse) || !object(values) || values.consent !== true) fail('invalid');
    seen.add(service);
    const fields = fieldsFor(service, business);
    const allowed = [...fields, 'consent', ...(service === 'network' ? [] : ['supplyScenario', 'moveInDate'])];
    if (Object.entries(values).some(([key, value]) => !allowed.includes(key) ||
        (key !== 'consent' && typeof value !== 'string')) ||
        Object.entries(reuse).some(([key, value]) => !fields.includes(key) ||
          typeof value !== 'string' || !REVISION.test(value) || Object.hasOwn(values, key))) fail('invalid');
    // Clone now: edits while sending or retrying cannot silently change the body.
    return { service, reuse: { ...reuse }, values: { ...values } };
  });
}

function parseReceipt(raw) {
  if (raw === null) return null;
  try {
    const data = JSON.parse(raw);
    if (!exact(data, ['version', 'batchId', 'items']) || data.version !== 1 || !UUID.test(data.batchId) ||
        !Array.isArray(data.items) || data.items.length < 1 || data.items.length > 3) fail('storage');
    const seen = new Set();
    for (const item of data.items) {
      if (!exact(item, ['service', 'requestId', 'status']) || !SERVICES.includes(item.service) ||
          !UUID.test(item.requestId) || !STATES.includes(item.status) || seen.has(item.service)) fail('storage');
      seen.add(item.service);
    }
    if (new Set(data.items.map(item => item.requestId)).size !== data.items.length) fail('storage');
    return data;
  } catch { fail('storage'); }
}

/** Call with the sent form reference; never infer a customer from entered data.
 * Requires Web Locks + durable receipt storage. Unsupported browsers fail closed.
 * Call submit() once per explicit user action. retry() reuses only in-memory data.
 * After refresh call recover(); unknown/pending require review, never a new UUID.
 * Receipt states mean "form received", not mail sent, portal parked or signed.
 */
export async function createProfileSession({ formRef, fetchImpl = globalThis.fetch,
  storage = globalThis.localStorage, locks = globalThis.navigator?.locks,
  cryptoImpl = globalThis.crypto, timeoutMs = 12000, company, readRetryMs = [2500, 6000] } = {}) {
  const business = company !== undefined;
  const companyName = business ? normalizeCompany(company) : undefined;
  if (typeof formRef !== 'string' || !/^[A-Za-z0-9_-]{10,40}$/.test(formRef)) fail('invalid');
  if (!storage || !locks?.request || !cryptoImpl?.subtle || !cryptoImpl?.randomUUID ||
      typeof fetchImpl !== 'function' || !Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 ||
      !Array.isArray(readRetryMs) || readRetryMs.length > 3 ||
      readRetryMs.some(ms => !Number.isFinite(ms) || ms < 0 || ms > 10000)) fail('unsupported');
  // The form reference has high entropy. Its hash scopes metadata without storing
  // the bearer reference itself. No field values or field hashes are persisted.
  const digest = await cryptoImpl.subtle.digest('SHA-256', new TextEncoder().encode(formRef));
  // One company attempt per sent link. The company name (or its hash) is never
  // stored. Reopening requires typing it again, then checking the original IDs.
  const key = (business ? 'xiaoq-profile-business:v1:' : 'xiaoq-profile:v1:') + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  let memory = null;
  let busy = false;
  const confirmed = new Set();

  function read() {
    try {
      const receipt = parseReceipt(storage.getItem(key));
      if (business && receipt?.items.some(i => i.service === 'network')) fail('storage');
      return receipt;
    } catch { fail('storage'); }
  }
  function write(receipt) {
    const raw = JSON.stringify(receipt);
    try {
      storage.setItem(key, raw);
      if (storage.getItem(key) !== raw) fail('storage');
    } catch { memory = null; fail('storage'); }
  }
  function view(receipt) {
    const visibleStatus = i => business && i.status === 'accepted' && !confirmed.has(i.requestId) ? 'pending' : i.status;
    return { hasSubmission: !!receipt, complete: !!receipt && receipt.items.every(i => visibleStatus(i) === 'accepted'),
      items: (receipt?.items || []).map(i => ({ service: i.service, status: visibleStatus(i) })),
      canRetry: !!memory && memory.batchId === receipt?.batchId && receipt.items.some(i => i.status === 'pending') &&
        receipt.items.every(i => ['accepted', 'pending'].includes(i.status)) };
  }
  // Only a receipt the server confirmed during this page session may be set aside for a new form.
  // Anything pending, unknown or under review stays, so the earlier form can never be sent twice.
  function confirmedAll(receipt) {
    return !!receipt && receipt.items.every(i => i.status === 'accepted' && confirmed.has(i.requestId));
  }
  async function exclusive(work) {
    if (busy) fail('busy');
    busy = true;
    try {
      return await locks.request(key, { mode: 'exclusive', ifAvailable: true }, async lock => {
        if (!lock) fail('busy');
        return work();
      });
    } catch (error) {
      if (error instanceof ProfileClientError) throw error;
      fail('unavailable');
    } finally { busy = false; }
  }
  async function post(endpoint, body) {
    const controller = new AbortController();
    let timer;
    try {
      // Abort alone does not bound a fetch implementation that ignores its signal.
      return await Promise.race([
        (async () => {
          const commercial = business && endpoint !== 'context';
          const response = await fetchImpl(API + (commercial ? 'business/' : '') + endpoint, { method: 'POST', mode: 'cors',
            credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(commercial ? { ...body, company: companyName } : body), signal: controller.signal });
          if (response.redirected) fail('unavailable');
          // Never return upstream error text, including HTML or reflected values.
          if (response.status === 410) return { status: 'expired' };
          if ([400, 403, 413].includes(response.status)) return { status: 'invalid' };
          if (response.status !== 200 && response.status !== 409) return { status: 'pending', transient: response.status === 429 || response.status >= 500 };
          const raw = await response.text();
          if (raw.length > 8192) fail('unavailable');
          const data = JSON.parse(raw);
          if (response.status === 409) return { status: data?.status === 'needs_review' ? 'needs_review' : 'changed' };
          if (endpoint === 'context') {
            if (data?.ok !== true || !Array.isArray(data.services) ||
                data.services.some(s => !SERVICES.includes(s)) || new Set(data.services).size !== data.services.length ||
                typeof data.requiresBusiness !== 'boolean') fail('unavailable');
            return { context: { services: [...data.services], requiresBusiness: data.requiresBusiness } };
          }
          if (endpoint === 'preview') return { fields: maskedPreview(data, body.service, business) };
          if (data?.ok !== true || !['accepted', ...(endpoint === 'status' ? ['pending', 'unknown'] : [])].includes(data.status)) fail('unavailable');
          return { status: data.status };
        })(),
        new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new ProfileClientError('timeout')); }, timeoutMs); }),
      ]);
    } catch (error) {
      // A dropped connection or a timeout may pass; a response that failed our own checks will not.
      return { status: 'pending', transient: !(error instanceof ProfileClientError) || error.code === 'timeout' };
    }
    finally { clearTimeout(timer); }
  }
  // Reading changes nothing, so a busy server (429) or a dropped phone connection gets a couple more
  // tries before the page gives up (#120). submit()/status keep their own pending and recover rules.
  async function fetchView(endpoint, body) {
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      const result = await post(endpoint, body);
      if (!result.transient || attempt >= readRetryMs.length || Date.now() - started > 15000) return result;
      await new Promise(resolve => setTimeout(resolve, readRetryMs[attempt]));
    }
  }
  async function send(receipt) {
    for (const item of receipt.items) {
      if (item.status === 'accepted') continue;
      if (item.status !== 'pending') break;
      const original = memory?.items.find(i => i.service === item.service);
      if (!original) fail('needs_review');
      const result = await post('submit', { formRef, service: item.service, requestId: item.requestId,
        reuse: original.reuse, values: original.values });
      item.status = result.status;
      if (result.status === 'accepted') confirmed.add(item.requestId);
      write(receipt);
      if (item.status === 'accepted' && memory) memory.items = memory.items.filter(i => i.service !== item.service);
      if (!memory || item.status !== 'accepted') break;
    }
    if (receipt.items.every(i => i.status === 'accepted') || receipt.items.some(i => !['accepted', 'pending'].includes(i.status))) memory = null;
    return view(receipt);
  }

  // Bad receipts are not silently discarded or treated as a new form.
  read();
  return Object.freeze({
    async context() {
      const result = await fetchView('context', { formRef });
      // 'offline': still no answer after the retries, so the page can offer 「再试一次」.
      if (!result.context) fail(result.transient ? 'offline' : 'unavailable');
      return result.context;
    },
    async preview(service) {
      checkService(service, business);
      const result = await fetchView('preview', { formRef, service });
      if (!result.fields) fail(result.transient ? 'offline' : 'unavailable');
      return result.fields;
    },
    snapshot() { return view(read()); },
    async submit(plan) {
      const items = cleanPlan(plan, business);
      // Validate per-request size before recording an attempt or calling a server.
      if (items.some(i => new TextEncoder().encode(JSON.stringify({ ...i, formRef, ...(business ? { company: companyName } : {}), requestId: '0'.repeat(36) })).length > 16384)) fail('invalid');
      return exclusive(async () => {
        if (read()) fail('existing_submission');
        const receipt = { version: 1, batchId: cryptoImpl.randomUUID(), items: items.map(i =>
          ({ service: i.service, requestId: cryptoImpl.randomUUID(), status: 'pending' })) };
        write(receipt); // All services reserved before the first network side effect.
        memory = { batchId: receipt.batchId, items };
        return send(receipt);
      });
    },
    async retry() {
      return exclusive(async () => {
        const receipt = read();
        if (!view(receipt).canRetry) fail('needs_review');
        return send(receipt);
      });
    },
    async recover() {
      return exclusive(async () => {
        const receipt = read();
        if (!receipt) return view(null);
        // Re-read every status, including cached success. No submission occurs.
        for (const item of receipt.items) {
          const result = await post('status', { formRef, service: item.service, requestId: item.requestId });
          if (result.status === 'accepted') confirmed.add(item.requestId);
          else confirmed.delete(item.requestId);
          // A confirmed receipt never becomes "not received" after a later outage.
          // A conflict/review is sticky; a status lookup cannot approve new edits.
          if (!['needs_review', 'changed', 'expired', 'invalid'].includes(item.status) &&
              !(item.status === 'accepted' && result.status === 'pending')) item.status = result.status;
          write(receipt);
        }
        if (receipt.items.every(i => i.status === 'accepted') ||
            receipt.items.some(i => !['accepted', 'pending'].includes(i.status))) memory = null;
        return view(receipt);
      });
    },
    canStartNew() {
      try { return confirmedAll(read()); } catch { return false; }
    },
    // 「再办一份」: the customer explicitly starts another form on the same sent link (the link stays the
    // customer's for good). Allowed only after the server confirmed every earlier item in this session;
    // the next submit() then draws new random IDs. Nothing is sent here.
    async startNew() {
      return exclusive(async () => {
        const receipt = read();
        if (!confirmedAll(receipt)) fail('needs_review');
        try { storage.removeItem(key); } catch { fail('storage'); }
        if (storage.getItem(key) !== null) fail('storage');
        memory = null; confirmed.clear();
        return view(null);
      });
    },
    forgetValues() { memory = null; },
  });
}
