import { createProfileSession, normalizeCompany } from './profile-form-client.mjs';
import { SERVICES, LABELS, COMMON, ENERGY, COMPANY, LABEL, MAX, buildPlan } from './profile-form-fields.mjs';

// No HTML from the server, raw profile values, field storage or legacy fallback.
const root = document.getElementById('profileForm');
// A busy server or a weak connection is not the customer's fault: offer one tap to try again (#120).
if (document.documentElement.dataset.profile === '1') start().catch(error => error?.code === 'offline' ? offline() : stop('请联系小Q'));

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function stop(text) {
  root.replaceChildren(el('div', text, 'content profile-status'));
  root.setAttribute('aria-busy', 'false');
}
function offline() {
  const box = el('div', '', 'content profile-status');
  box.append(el('p', '网络不稳，没读到资料'), button('再试一次', () => location.reload(), 'submit-btn'));
  root.replaceChildren(box);
  root.setAttribute('aria-busy', 'false');
}
function panel(title) {
  const node = el('section', '', 'panel'); node.append(el('h2', title)); return node;
}
function button(text, action, className = 'profile-small') {
  const node = el('button', text, className); node.type = 'button'; node.addEventListener('click', action); return node;
}
function formatDate(input) {
  input.addEventListener('input', () => {
    const n = input.value.replace(/\D/g, '').slice(0, 8);
    input.value = [n.slice(0, 2), n.slice(2, 4), n.slice(4)].filter(Boolean).join('.');
  });
}

async function start() {
  const params = new URLSearchParams(location.search);
  if (params.getAll('k').length !== 1) return stop('请重开原链接');
  let session = await createProfileSession({ formRef: params.get('k') });
  const frame = el('div', '', 'content');
  const heading = panel('合同资料');
  heading.prepend(el('p', '小Q德国万事通', 'profile-badge'));
  frame.append(heading); root.replaceChildren(frame);
  const statusBox = el('div', '', 'profile-status'); statusBox.setAttribute('role', 'status');
  const actions = el('div', '', 'profile-actions');
  let busy = false, frozen = false, departed = false, submittedHere = false;
  const submitButton = button('提交资料', submit, 'submit-btn');
  const retryButton = button('继续提交', () => work(() => session.retry()));
  const checkButton = button('查看结果', () => work(() => session.recover()));
  // The same link is the customer's for good; after every earlier item is confirmed received, they may start
  // another form. The page reopens fresh (and shows what was just saved, masked). Nothing is sent by this button.
  const againButton = button('再办一份', () => work(async () => {
    const view = await session.startNew();
    departed = true; location.reload();
    return view;
  }));
  againButton.hidden = true;
  actions.append(retryButton, checkButton, againButton);
  function renderReceipt(view) {
    frozen = view.hasSubmission;
    if (formFields) formFields.disabled = frozen;
    submitButton.hidden = frozen;
    statusBox.replaceChildren();
    if (view.hasSubmission) {
      const labels = { accepted: '已收好', pending: '待确认', unknown: '请联系小Q', needs_review: '请联系小Q',
        changed: '请联系小Q', expired: '请联系小Q', invalid: '请联系小Q' };
      const list = el('ul');
      for (const item of view.items) list.append(el('li', LABELS[item.service] + '：' + labels[item.status]));
      statusBox.append(list);
      statusBox.append(el('p', view.complete ? '资料已收好，合同还未办完。' : '结果未确认前，请勿另交一份。'));
    }
    retryButton.hidden = !view.canRetry;
    checkButton.hidden = !view.hasSubmission;
    // Not on the page that just sent it: only when the customer comes back to the link later.
    againButton.hidden = submittedHere || !(view.complete && session.canStartNew());
  }
  let formFields;
  frame.append(statusBox, actions);
  const old = session.snapshot();
  if (old.hasSubmission && params.get('business') !== '1') {
    renderReceipt(old); root.setAttribute('aria-busy', 'false');
    await work(() => session.recover());
    return;
  }
  const context = await session.context();
  // A company card sent to this chat only makes the company form the default: a private person
  // must always be able to switch back (#119), and the switch is explicit in both directions.
  const business = params.get('business') === '1' || (context.requiresBusiness && params.get('business') !== '0');
  const services = business ? ['strom', 'gas'] : SERVICES;
  const switchTo = value => () => {
    const url = new URL(location.href); url.searchParams.set('business', value); location.replace(url);
  };
  heading.append(business ? button('个人办理', switchTo('0')) : button('公司办理', switchTo('1')));
  let companyName;
  if (business) {
    const gate = panel('公司资料'), form = el('form'), label = el('label', '公司全名', 'form-label');
    const input = el('input', '', 'form-input'), error = el('div', '', 'profile-field-error');
    input.id = 'pf-company'; input.autocomplete = 'off'; input.maxLength = 160; label.htmlFor = input.id;
    const open = el('button', '查看资料', 'submit-btn'); open.type = 'submit';
    form.append(label, input, error, open); gate.append(form); frame.insertBefore(gate, statusBox);
    actions.hidden = true; root.setAttribute('aria-busy', 'false');
    window.addEventListener('pagehide', () => { input.value = ''; });
    window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
    companyName = await new Promise(resolve => form.addEventListener('submit', event => {
      event.preventDefault();
      try { const name = normalizeCompany(input.value); open.disabled = true; input.value = ''; gate.remove(); resolve(name); }
      catch { error.textContent = '请填完整公司名'; input.focus(); }
    }));
    session = await createProfileSession({ formRef: params.get('k'), company: companyName });
    const saved = session.snapshot();
    if (saved.hasSubmission) {
      actions.hidden = false; renderReceipt(saved);
      await work(() => session.recover());
      return;
    }
    heading.append(el('p', companyName));
  }
  const previews = Object.fromEntries(await Promise.all(services.map(async service => [service, await session.preview(service)])));
  if (departed) return;
  const editors = new Map(), choices = new Map(), scenarios = new Map(), parts = new Map();
  const form = el('form'); form.noValidate = true; form.autocomplete = 'off';
  form.addEventListener('submit', event => { event.preventDefault(); submit(); });
  formFields = el('fieldset'); form.append(formFields);
  const businessPanel = panel('这次办什么'), options = el('div', '', 'profile-options');
  for (const service of services) {
    const label = el('label', '', 'profile-choice'), input = el('input');
    input.type = 'checkbox'; input.value = service; input.id = 'pf-service-' + service;
    // Private-card defaults do not identify a company's intended energy.
    input.checked = !business && context.services.includes(service); choices.set(service, input);
    input.addEventListener('change', updateSelection); label.append(input, el('span', LABELS[service])); options.append(label);
  }
  businessPanel.append(options); formFields.append(businessPanel);
  function editor(parent, key, name, entry, title = LABEL[name]) {
    const wrap = el('div', '', 'field'), id = 'pf-' + key.replace('.', '-');
    const label = el('label', title, 'form-label'); label.htmlFor = id;
    const input = el(name === 'gender' ? 'select' : 'input', '', 'form-input'); input.id = id;
    if (name === 'gender') {
      for (const [value, text] of [['', '请选择'], ['Herr', '男士'], ['Frau', '女士']]) {
        const option = el('option', text); option.value = value; input.append(option);
      }
    } else {
      input.type = name === 'email' ? 'email' : name === 'phone' ? 'tel' : 'text';
      input.maxLength = MAX[name]; input.autocomplete = 'off';
      if (['dateOfBirth', 'moveInDate', 'postalCode', 'maloId'].includes(name)) input.inputMode = 'numeric';
      if (['dateOfBirth', 'moveInDate'].includes(name)) { input.placeholder = '日月年：01021990'; formatDate(input); }
    }
    const saved = el('div', '', 'profile-kept'), error = el('div', '', 'profile-field-error');
    error.id = id + '-error'; input.setAttribute('aria-describedby', error.id);
    let keep = !!(entry?.present && !entry.needsReview && entry.revision);
    const canKeep = keep;
    const edit = button('修改', () => { keep = false; update(); input.focus(); });
    saved.append(el('span', entry?.display || '已保存'), edit);
    const restore = button('保留原值', () => { input.value = ''; keep = true; update(); });
    function update() { saved.hidden = !keep; input.hidden = keep; input.disabled = keep; restore.hidden = keep || !canKeep; error.textContent = ''; }
    wrap.append(label, saved, input, restore, error); parent.append(wrap); update();
    if (entry?.needsReview) error.textContent = '请核对重填';
    const item = { input, error, wrap, read: () => ({ keep, value: input.value }), clear: () => { input.value = ''; } };
    editors.set(key, item); return item;
  }
  if (business) {
    const companyPanel = panel('公司资料');
    for (const name of COMPANY) {
      const entries = services.map(s => previews[s][name]), first = entries[0];
      const usable = entries.every(e => e.present && !e.needsReview && e.revision && e.display === first.display);
      editor(companyPanel, name, name, usable ? first : { needsReview: entries.some(e => e.needsReview) });
    }
    formFields.append(companyPanel);
  }
  const commonPanel = panel(business ? '联系和地址' : '共用资料');
  const nameRow = el('div', '', 'grid-2'); commonPanel.append(nameRow);
  for (const name of COMMON) {
    const entries = services.map(s => previews[s][name]), first = entries[0];
    // All business-bound markers must be available before offering a common keep.
    const usable = entries.every(e => e.present && !e.needsReview && e.revision && e.display === first.display);
    editor(['lastName', 'firstName'].includes(name) ? nameRow : commonPanel, name, name,
      usable ? first : { needsReview: entries.some(e => e.needsReview) },
      business && ['lastName', 'firstName'].includes(name) ? '联系人' + LABEL[name] : LABEL[name]);
  }
  formFields.append(commonPanel);
  for (const service of ['strom', 'gas']) {
    const part = panel(service === 'strom' ? '电费资料' : '燃气资料'); parts.set(service, part);
    const row = el('div', '', 'field'), label = el('label', '办理方式', 'form-label');
    const select = el('select', '', 'form-input'); select.id = 'pf-' + service + '-scenario'; label.htmlFor = select.id;
    for (const [value, text] of [['', '请选择'], ['switch', '换供应商'], ['movein', '新入住']]) {
      const option = el('option', text); option.value = value; select.append(option);
    }
    const error = el('div', '', 'profile-field-error'); select.addEventListener('change', updateSelection);
    scenarios.set(service, select); editors.set(service + '.supplyScenario', { input: select, error, wrap: row, clear() {} });
    row.append(label, select, error); part.append(row);
    for (const name of ENERGY) editor(part, service + '.' + name, name, previews[service][name],
      name === 'meterNumber' ? service === 'strom' ? '电表号' : '燃气表号' : LABEL[name]);
    formFields.append(part);
  }
  const movingPanel = panel('入住日期'); editor(movingPanel, 'moveInDate', 'moveInDate'); formFields.append(movingPanel);
  const consentPanel = panel('资料用途'), privacy = el('details', '', 'profile-privacy');
  privacy.append(el('summary', '查看说明'), el('p', '共用资料及银行账户长期保存在小Q，用于你办理业务时复用。电和气的资料分开。表上已存资料只显示打码值；提交资料不代表合同已办好。'),
    el('p', 'IBAN 是银行扣款账户号，填写用于合同扣款。办宽带需要填写，电和气可以先不填。MaLo 是旧电费或燃气账单上的11位用能点号，没有可先不填。'));
  if (business) privacy.append(el('p', '公司类型按登记资料填写，例如 GmbH（有限责任公司）；不清楚时请核对登记文件。税号和增值税号至少填写一项。联系人的姓名、生日和联系方式，以及公司使用地址、扣款账户，只用于这家公司。'));
  const consentLabel = el('label', '', 'check-row'), consent = el('input'); consent.type = 'checkbox'; consent.id = 'pf-consent';
  consentLabel.append(consent, el('span', '同意保存并复用资料（含银行账户），用于合同办理。'));
  const consentError = el('div', '', 'profile-field-error');
  editors.set('consent', { input: consent, error: consentError, wrap: consentPanel, clear() { consent.checked = false; } });
  consentPanel.append(privacy, consentLabel, consentError); formFields.append(consentPanel);
  form.append(submitButton); frame.insertBefore(form, statusBox);
  actions.hidden = false; retryButton.hidden = true; checkButton.hidden = true; againButton.hidden = true;
  root.setAttribute('aria-busy', 'false'); updateSelection();
  const onLeave = () => {
    departed = true; session.forgetValues();
    for (const item of editors.values()) item.clear();
    formFields.disabled = true; submitButton.disabled = true;
  };
  window.addEventListener('pagehide', onLeave);
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

  function selected() { return services.filter(s => choices.get(s).checked); }
  function updateSelection() {
    const chosen = selected();
    for (const service of ['strom', 'gas']) {
      parts.get(service).hidden = !chosen.includes(service);
      for (const name of ['previousSupplier', 'previousCustomerNumber']) {
        editors.get(service + '.' + name).wrap.hidden = scenarios.get(service).value !== 'switch';
      }
    }
    movingPanel.hidden = !chosen.some(s => s !== 'network' && scenarios.get(s).value === 'movein');
  }
  async function submit() {
    if (busy || frozen || departed || !formFields) return;
    const data = { services: selected(), previews, common: {}, energy: {}, companyFields: {}, business, consent: consent.checked,
      moveInDate: editors.get('moveInDate').input.value.trim() };
    for (const name of COMMON) data.common[name] = editors.get(name).read();
    if (business) for (const name of COMPANY) data.companyFields[name] = editors.get(name).read();
    for (const service of ['strom', 'gas']) {
      data.energy[service] = { supplyScenario: scenarios.get(service).value };
      for (const name of ENERGY) data.energy[service][name] = editors.get(service + '.' + name).read();
    }
    const { plan, errors } = buildPlan(data);
    for (const item of editors.values()) { item.error.textContent = ''; item.input.removeAttribute('aria-invalid'); }
    if (!plan) {
      statusBox.textContent = errors.services || '请检查标出的格子';
      for (const [key, message] of Object.entries(errors)) {
        const item = editors.get(key); if (item) { item.error.textContent = message; item.input.setAttribute('aria-invalid', 'true'); }
      }
      const first = editors.get(Object.keys(errors)[0]); (first?.input || choices.get('strom')).focus(); return;
    }
    submittedHere = true;
    await work(() => session.submit(plan));
  }
  async function work(action) {
    if (busy || departed) return;
    busy = true; submitButton.disabled = retryButton.disabled = checkButton.disabled = againButton.disabled = true;
    if (formFields) formFields.disabled = true;
    try {
      const view = await action(); if (!departed) renderReceipt(view);
    } catch (error) {
      if (!departed) {
        // Re-read metadata even if another window created it while this one waited.
        try { renderReceipt(session.snapshot()); } catch { frozen = true; submitButton.hidden = true; }
        statusBox.append(el('p', error.code === 'busy' ? '另一个窗口正在处理，请稍后查看。' : '暂时无法确认，请联系小Q。'));
      }
    } finally {
      busy = false;
      submitButton.disabled = departed; retryButton.disabled = checkButton.disabled = againButton.disabled = false;
      if (formFields) formFields.disabled = frozen || departed;
      if (frozen && formFields) for (const item of editors.values()) item.clear();
    }
  }
}
