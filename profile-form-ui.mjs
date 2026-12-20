import { createProfileSession, normalizeCompany } from './profile-form-client.mjs';
import { SERVICES, LABELS, COMMON, ENERGY, COMPANY, LABEL, MAX, buildPlan } from './profile-form-fields.mjs';

// No HTML from the server, raw profile values, field storage or legacy fallback.
// #121: the dedicated link looks like the anonymous form again (小Q hero, 「办哪种合同」 three cards, 个人信息 first).
// Everything D-270 / #102 / #119 / #120 does is kept: masked reuse, 电费 + 燃气 in one go, company profiles behind
// the company name, explicit switch both ways, receipts / 继续提交 / 再办一份, retry on a busy server.
const root = document.getElementById('profileForm');
const body = document.getElementById('profileBody');
// A busy server or a weak connection is not the customer's fault: offer one tap to try again (#120).
if (document.documentElement.dataset.profile === '1') start().catch(error => error?.code === 'offline' ? offline() : stop('请联系小Q'));

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function stop(text) {
  const box = el('div', '', 'content'); box.append(el('div', text, 'profile-status'));
  body.replaceChildren(box);
  root.setAttribute('aria-busy', 'false');
}
function offline() {
  const box = el('div', '', 'content'), status = el('div', '', 'profile-status');
  status.append(el('p', '网络不稳，没读到资料'), button('再试一次', () => location.reload(), 'submit-btn'));
  box.append(status); body.replaceChildren(box);
  root.setAttribute('aria-busy', 'false');
}
function panel(title) {
  const node = el('section', '', 'panel'); node.append(el('h2', title)); return node;
}
function button(text, action, className = 'profile-small') {
  const node = el('button', text, className); node.type = 'button'; node.addEventListener('click', action); return node;
}
function pressed(node, on) {
  node.classList.toggle('active', on); node.setAttribute('aria-pressed', String(on));
}
function card(id, main, sub) {
  const node = el('button', '', 'type-btn'); node.type = 'button'; node.id = id;
  node.append(el('span', main, 'type-main')); if (sub) node.append(el('span', sub, 'type-sub'));
  return node;
}
function formatDate(input) {
  input.addEventListener('input', () => {
    const n = input.value.replace(/\D/g, '').slice(0, 8);
    input.value = [n.slice(0, 2), n.slice(2, 4), n.slice(4)].filter(Boolean).join('.');
  });
}
// Same choices as the anonymous form, read from its (hidden) lists so the two never drift apart.
function legacyOptions(id) {
  return [...document.querySelectorAll('#' + id + ' option')].map(option => option.value).filter(Boolean);
}

async function start() {
  const params = new URLSearchParams(location.search);
  if (params.getAll('k').length !== 1) return stop('请重开原链接');
  let session = await createProfileSession({ formRef: params.get('k') });
  const frame = el('div', '', 'content'), end = el('div', '', 'submit-area');
  // The static 「正在读取资料」 stays until there is something to show.
  const mount = () => { if (!frame.isConnected) body.replaceChildren(frame, end); };
  const trust = document.querySelector('#legacyForm .trust')?.cloneNode(true);
  if (trust) {
    const second = trust.querySelectorAll('span')[1];
    if (second?.lastChild?.nodeType === Node.TEXT_NODE) second.lastChild.textContent = '只用于办合同';
    frame.append(trust);
  }
  const tipBox = el('div', '', 'error-tip'); tipBox.setAttribute('role', 'alert'); root.append(tipBox);
  let tipTimer = 0;
  const tip = text => {
    tipBox.textContent = text; tipBox.style.display = 'block';
    clearTimeout(tipTimer); tipTimer = setTimeout(() => { tipBox.style.display = 'none'; }, 3000);
  };
  const statusBox = el('div', '', 'profile-status'); statusBox.setAttribute('role', 'status');
  const actions = el('div', '', 'profile-actions');
  let busy = false, frozen = false, departed = false, submittedHere = false;
  const submitButton = button('提交资料，自动发给 Alex', submit, 'submit-btn');
  const submitNote = el('p', '提交后资料直接发给 Alex，他会按这些信息给你出合同。', 'submit-note');
  const retryButton = button('继续提交', () => work(() => session.retry()));
  const checkButton = button('查看结果', () => work(() => session.recover()));
  // The same link is the customer's for good; after every earlier item is confirmed received, they may start
  // another form. The page reopens fresh (and shows what was just saved, masked). Nothing is sent by this button.
  const againButton = button('再办一份', () => work(async () => {
    const view = await session.startNew();
    departed = true; location.reload();
    return view;
  }));
  retryButton.hidden = checkButton.hidden = againButton.hidden = true;
  actions.append(retryButton, checkButton, againButton);
  const footer = el('footer', '', 'footer');
  footer.append(el('strong', '小Q德国万事通'), el('span', '一次办理，终身托管'));
  submitButton.hidden = submitNote.hidden = true;
  end.append(submitButton, submitNote, statusBox, actions, footer);
  function renderReceipt(view) {
    frozen = view.hasSubmission;
    if (formFields) formFields.disabled = frozen;
    submitButton.hidden = submitNote.hidden = frozen || !formFields;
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
  const old = session.snapshot();
  if (old.hasSubmission && params.get('business') !== '1') {
    mount(); renderReceipt(old); root.setAttribute('aria-busy', 'false');
    await work(() => session.recover());
    return;
  }
  const context = await session.context();
  // A company card sent to this chat only makes 「商业」 the default: a private person
  // must always be able to switch back (#119), and the switch is explicit in both directions.
  const business = params.get('business') === '1' || (context.requiresBusiness && params.get('business') !== '0');
  const services = business ? ['strom', 'gas'] : SERVICES;
  let type = business ? 'business' : params.get('type') === 'network' ? 'network' : 'energy';
  let refresh = () => {};
  const switchTo = (value, kind) => () => {
    const url = new URL(location.href); url.searchParams.set('business', value);
    if (kind) url.searchParams.set('type', kind); else url.searchParams.delete('type');
    location.replace(url);
  };
  const typePanel = panel('办哪种合同'), switcher = el('nav', '', 'type-switcher');
  switcher.setAttribute('aria-label', '选择合同类型');
  const cards = { energy: card('pf-type-energy', '电 / 气', 'IBAN 选填'), network: card('pf-type-network', '网络', 'IBAN 必填'),
    business: card('pf-type-business', '商业', '电、气') };
  for (const [kind, node] of Object.entries(cards)) {
    pressed(node, kind === type); switcher.append(node);
    node.addEventListener('click', () => {
      if (kind === type) return;
      if (kind === 'business') return switchTo('1')();
      if (business) return switchTo('0', kind === 'network' ? 'network' : '')();
      if (busy || frozen || departed) return;
      type = kind; refresh();
    });
  }
  typePanel.append(switcher); frame.append(typePanel);
  let companyName;
  if (business) {
    const gate = panel('公司信息'), form = el('form'), field = el('div', '', 'field');
    gate.classList.add('profile-gate');
    const label = el('label', '公司名称', 'form-label');
    const input = el('input', '', 'form-input'), error = el('div', '', 'profile-field-error');
    input.id = 'pf-company'; input.autocomplete = 'off'; input.maxLength = 160; input.placeholder = 'Firmenname'; label.htmlFor = input.id;
    const open = el('button', '查看资料', 'submit-btn'); open.type = 'submit';
    field.append(label, input, error);
    form.append(field, open); gate.append(el('p', '先填公司全名，存过的资料会打码带出。', 'panel-lead'), form); frame.append(gate);
    mount();
    actions.hidden = true; root.setAttribute('aria-busy', 'false');
    window.addEventListener('pagehide', () => { input.value = ''; });
    window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
    companyName = await new Promise(resolve => form.addEventListener('submit', event => {
      event.preventDefault();
      try { const name = normalizeCompany(input.value); open.disabled = true; input.value = ''; gate.remove(); resolve(name); }
      catch { error.textContent = '请填完整公司名'; input.classList.add('is-invalid'); input.focus(); }
    }));
    session = await createProfileSession({ formRef: params.get('k'), company: companyName });
    const saved = session.snapshot();
    if (saved.hasSubmission) {
      actions.hidden = false; renderReceipt(saved);
      await work(() => session.recover());
      return;
    }
  }
  const previews = Object.fromEntries(await Promise.all(services.map(async service => [service, await session.preview(service)])));
  if (departed) return;
  const editors = new Map(), chosen = new Set(), serviceButtons = new Map(), scenarioButtons = new Map(), parts = new Map();
  let scenario = '';
  const form = el('form'); form.noValidate = true; form.autocomplete = 'off';
  form.addEventListener('submit', event => { event.preventDefault(); submit(); });
  formFields = el('fieldset'); form.append(formFields);
  const shared = name => {
    const entries = services.map(s => previews[s][name]), first = entries[0];
    // All business-bound markers must be available before offering a common keep.
    const usable = entries.every(e => e.present && !e.needsReview && e.revision && e.display === first.display);
    return usable ? first : { needsReview: entries.some(e => e.needsReview) };
  };
  function editor(parent, key, name, entry, { title = LABEL[name], optional = '', placeholder = '', kind = 'text', options = [], tipText } = {}) {
    if (kind === 'select' && !options.length) kind = 'text';
    const wrap = el('div', '', 'field'), id = 'pf-' + key.replace('.', '-');
    const label = el(kind === 'gender' ? 'span' : 'label', title, 'form-label');
    if (optional) label.append(el('span', optional, 'opt'));
    const error = el('div', '', 'profile-field-error'); error.id = id + '-error';
    let input, control, gender = '';
    const genderButtons = [];
    if (kind === 'gender') {
      input = control = el('div', '', 'gender-group'); input.id = id; label.id = id + '-label';
      input.setAttribute('role', 'group'); input.setAttribute('aria-labelledby', label.id);
      for (const [value, text] of [['Herr', '男 (Herr)'], ['Frau', '女 (Frau)']]) {
        const choice = button(text, () => {
          gender = value; for (const other of genderButtons) pressed(other, other === choice);
          input.classList.remove('is-invalid'); error.textContent = '';
        }, 'gender-btn');
        choice.dataset.value = value; pressed(choice, false); genderButtons.push(choice); input.append(choice);
      }
    } else if (kind === 'select') {
      input = el('select', '', 'form-input'); input.id = id; label.htmlFor = id;
      const none = el('option', '请选择'); none.value = ''; input.append(none);
      for (const text of options) { const option = el('option', text); option.value = text; input.append(option); }
      control = el('div', '', 'select-wrap'); control.append(input);
    } else {
      input = control = el('input', '', 'form-input'); input.id = id; label.htmlFor = id;
      input.type = name === 'email' ? 'email' : name === 'phone' ? 'tel' : 'text';
      input.maxLength = MAX[name]; input.autocomplete = 'off';
      if (placeholder) input.placeholder = placeholder;
      if (['dateOfBirth', 'moveInDate', 'postalCode', 'maloId'].includes(name)) input.inputMode = 'numeric';
      if (name === 'email') input.inputMode = 'email';
      if (name === 'phone') input.inputMode = 'tel';
      if (['dateOfBirth', 'moveInDate'].includes(name)) formatDate(input);
    }
    input.setAttribute('aria-describedby', error.id);
    const saved = el('div', '', 'profile-kept');
    let keep = !!(entry?.present && !entry.needsReview && entry.revision);
    const canKeep = keep;
    const focus = () => (kind === 'gender' ? genderButtons[0] : input).focus();
    const edit = button('修改', () => { keep = false; update(); focus(); });
    saved.append(el('span', entry?.display || '已保存'), edit);
    const clear = () => {
      if (kind === 'gender') { gender = ''; for (const choice of genderButtons) pressed(choice, false); } else input.value = '';
    };
    const restore = button('保留原值', () => { clear(); keep = true; update(); });
    const mark = on => {
      input.classList.toggle('is-invalid', on);
      if (on) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    };
    function update() {
      saved.hidden = !keep; control.hidden = keep; restore.hidden = keep || !canKeep; error.textContent = ''; mark(false);
      if (kind === 'gender') for (const choice of genderButtons) choice.disabled = keep; else input.disabled = keep;
    }
    wrap.append(label, saved, control, restore, error); parent.append(wrap); update();
    if (entry?.needsReview) error.textContent = '请核对重填';
    const item = { input, error, wrap, title, tipText, focus, mark, clear,
      read: () => ({ keep, value: kind === 'gender' ? gender : input.value }) };
    editors.set(key, item); return item;
  }
  function group(id, title) {
    const block = el('div', '', 'scenario-block'), label = el('span', title, 'form-label'), node = el('div', '', 'scenario-group');
    label.id = id + '-label'; node.id = id; node.setAttribute('role', 'group'); node.setAttribute('aria-labelledby', label.id);
    const error = el('div', '', 'profile-field-error');
    block.append(label, node, error);
    return { block, node, error };
  }

  const privacy = panel('资料怎么用'); privacy.classList.add('privacy');
  const use = el('p'); use.append('以下信息', el('b', '只用于合同的签署与履行'),
    '。提交后直接发给 Alex，不用复制粘贴。电和气的资料分开存，下次办合同存过的可以直接用，表上只显示打码。');
  const law = el('div', '', 'law');
  law.append(el('b', 'DSGVO Art. 6 Abs. 1 lit. b'), '：个人数据及公司信息只在履行合同所必要的范围内处理，不用于合同以外的任何用途。');
  privacy.append(use, law, el('p', '挂靠德国合规团队 manyreason，身份可查证。', 'company'));
  formFields.append(privacy);

  const person = panel(business ? '联系人 / 签约人信息' : '个人信息');
  const anyKept = [...COMMON, ...(business ? COMPANY : [])].some(name => shared(name).present);
  person.append(el('p', '标了「选填」的可以空着，其他都要填。' + (anyKept ? '存过的只显示打码，要改点「修改」。' : ''), 'panel-lead'));
  editor(person, 'gender', 'gender', shared('gender'), { title: '性别', kind: 'gender', tipText: '请选择性别' });
  const nameRow = el('div', '', 'grid-2'); person.append(nameRow);
  editor(nameRow, 'lastName', 'lastName', shared('lastName'), { title: '姓', placeholder: 'Nachname' });
  editor(nameRow, 'firstName', 'firstName', shared('firstName'), { title: '名', placeholder: 'Vorname' });
  editor(person, 'dateOfBirth', 'dateOfBirth', shared('dateOfBirth'), { title: '出生日期', placeholder: '输入8位数字，如 01061990' });
  editor(person, 'email', 'email', shared('email'), { title: '邮箱', placeholder: 'beispiel@email.com' });
  editor(person, 'phone', 'phone', shared('phone'), { title: '手机号', placeholder: '+49 ...' });
  formFields.append(person);

  if (business) {
    const company = panel('公司信息');
    company.append(el('p', '公司形式按登记资料选。税号和 USt-IdNr 至少填一项。', 'panel-lead'));
    const nameField = el('div', '', 'field'), kept = el('div', '', 'profile-kept');
    kept.append(el('span', companyName), button('换一家', () => location.reload()));
    nameField.append(el('span', '公司名称', 'form-label'), kept); company.append(nameField);
    editor(company, 'legalForm', 'legalForm', shared('legalForm'),
      { title: '公司形式 Rechtsform', kind: 'select', options: legacyOptions('f-legal-form') });
    editor(company, 'taxNumber', 'taxNumber', shared('taxNumber'), { title: '税号 Steuernummer', optional: '二选一', placeholder: 'Steuernummer' });
    editor(company, 'vatId', 'vatId', shared('vatId'), { title: 'USt-IdNr', optional: '二选一', placeholder: 'DE123456789' });
    editor(company, 'industry', 'industry', shared('industry'),
      { title: '行业 Branche', kind: 'select', options: legacyOptions('f-industry') });
    formFields.append(company);
  }

  const address = panel(business ? '公司 / 使用地址' : '居住地址');
  const streetRow = el('div', '', 'grid-2 grid-street'), cityRow = el('div', '', 'grid-2 grid-city');
  address.append(streetRow, cityRow);
  editor(streetRow, 'street', 'street', shared('street'), { title: '街道名称', placeholder: 'Straße' });
  editor(streetRow, 'houseNumber', 'houseNumber', shared('houseNumber'), { title: '街道号', placeholder: 'Nr.' });
  editor(cityRow, 'postalCode', 'postalCode', shared('postalCode'), { title: '邮政编码', placeholder: '52062' });
  editor(cityRow, 'city', 'city', shared('city'), { title: '城市', placeholder: 'Stadt' });
  formFields.append(address);

  const contract = panel(business ? '商业电 / 气合同信息' : '电 / 气合同信息');
  const pick = group('pf-services', '办哪样？可以都选'); pick.block.classList.add('profile-block-services');
  for (const service of ['strom', 'gas']) {
    const choice = card('pf-service-' + service, LABELS[service]); serviceButtons.set(service, choice);
    // Private-card defaults do not identify a company's intended energy.
    if (!business && context.services.includes(service)) chosen.add(service);
    choice.addEventListener('click', () => {
      if (chosen.has(service)) chosen.delete(service); else chosen.add(service);
      pick.node.classList.remove('is-invalid'); pick.error.textContent = ''; refresh();
    });
    pick.node.append(choice);
  }
  const how = group('pf-scenario', '你现在是哪种情况？');
  for (const [value, main, sub] of [['switch', '换供应商', '已经住在这里、换一家电／气公司'], ['movein', '新入住', '刚搬进来、还没有自己的电／气合同']]) {
    const choice = card('pf-scenario-' + value, main, sub); scenarioButtons.set(value, choice);
    choice.addEventListener('click', () => { scenario = value; how.node.classList.remove('is-invalid'); how.error.textContent = ''; refresh(); });
    how.node.append(choice);
  }
  // One answer for both energies, as on the anonymous form (D-209b); each energy still gets its own copy.
  const scenarioItem = { input: how.node, error: how.error, wrap: how.block, title: '办理方式', tipText: '请选择换供应商还是新入住',
    focus: () => scenarioButtons.get('switch').focus(), mark: on => how.node.classList.toggle('is-invalid', on), clear() {} };
  editors.set('strom.supplyScenario', scenarioItem); editors.set('gas.supplyScenario', scenarioItem);
  const moveIn = editor(how.block, 'moveInDate', 'moveInDate', undefined, { title: '入住日期', placeholder: '输入8位数字，如 01122026' });
  contract.append(pick.block, how.block);
  for (const service of ['strom', 'gas']) {
    const part = el('div', '', 'energy-part'), switchRows = el('div', '', 'switch-rows');
    part.id = 'pf-part-' + service; part.append(el('h3', LABELS[service], 'part-title'), switchRows);
    editor(switchRows, service + '.previousSupplier', 'previousSupplier', previews[service].previousSupplier,
      { title: service === 'strom' ? '现在的电费公司（看旧账单）' : '现在的燃气公司（看旧账单）', optional: '选填', placeholder: '比如 Stadtwerke、E.ON' });
    editor(switchRows, service + '.previousCustomerNumber', 'previousCustomerNumber', previews[service].previousCustomerNumber,
      { title: '旧账单上的客户号 Kundennummer', optional: '选填', placeholder: 'Kundennummer' });
    editor(part, service + '.meterNumber', 'meterNumber', previews[service].meterNumber,
      { title: service === 'strom' ? '电表号' : '燃气表号', optional: '选填', placeholder: 'Zählernummer' });
    editor(part, service + '.maloId', 'maloId', previews[service].maloId,
      { title: 'MaLo-ID', optional: '选填', placeholder: '旧账单上的 11 位数字' });
    parts.set(service, { part, switchRows }); contract.append(part);
  }
  formFields.append(contract);

  const bank = panel('银行信息');
  const ibanEntry = shared('iban'), savedIban = !!(ibanEntry.present || ibanEntry.needsReview);
  const toggleRow = el('div', '', 'iban-toggle-row'), toggleLabel = el('label', '', 'check-row'), ibanCheck = el('input');
  ibanCheck.type = 'checkbox'; ibanCheck.id = 'pf-iban-check';
  toggleLabel.append(ibanCheck, el('span', '使用 IBAN 自动扣款'), el('span', '选填', 'opt')); toggleRow.append(toggleLabel);
  const ibanNote = el('p', '网络合同需要 IBAN，用于每月自动扣款。', 'required-note');
  bank.append(toggleRow, ibanNote);
  const iban = editor(bank, 'iban', 'iban', ibanEntry, { title: 'IBAN', placeholder: 'DE89 3704 0044 0532 0130 00' });
  ibanCheck.addEventListener('change', () => { if (!ibanCheck.checked) iban.clear(); refresh(); });
  formFields.append(bank);

  const consentBlock = el('div', '', 'profile-consent');
  const consentLabel = el('label', '', 'check-row'), consent = el('input'); consent.type = 'checkbox'; consent.id = 'pf-consent';
  consentLabel.append(consent, el('span', '同意保存并复用资料（含银行账户），用于合同办理。'));
  const consentError = el('div', '', 'profile-field-error');
  consent.addEventListener('change', () => { consentError.textContent = ''; });
  editors.set('consent', { input: consent, error: consentError, wrap: consentBlock, title: '同意', tipText: '请勾选同意保存资料',
    focus: () => consent.focus(), mark() {}, clear() { consent.checked = false; } });
  consentBlock.append(consentLabel, consentError); formFields.append(consentBlock);
  frame.append(form); mount();
  actions.hidden = false; retryButton.hidden = true; checkButton.hidden = true; againButton.hidden = true;
  submitButton.hidden = submitNote.hidden = false;
  root.setAttribute('aria-busy', 'false');
  refresh = updateSelection; updateSelection();
  const onLeave = () => {
    departed = true; session.forgetValues();
    for (const item of editors.values()) item.clear();
    formFields.disabled = true; submitButton.disabled = true;
  };
  window.addEventListener('pagehide', onLeave);
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

  function selected() { return type === 'network' ? ['network'] : ['strom', 'gas'].filter(s => chosen.has(s)); }
  function updateSelection() {
    for (const [kind, node] of Object.entries(cards)) pressed(node, kind === type);
    const network = type === 'network';
    contract.hidden = network;
    for (const service of ['strom', 'gas']) {
      pressed(serviceButtons.get(service), chosen.has(service));
      parts.get(service).part.hidden = !chosen.has(service);
      parts.get(service).switchRows.hidden = scenario !== 'switch';
    }
    for (const [value, node] of scenarioButtons) pressed(node, value === scenario);
    moveIn.wrap.hidden = scenario !== 'movein';
    toggleRow.hidden = network || savedIban;
    ibanNote.style.display = network ? 'block' : 'none';
    iban.wrap.hidden = !(network || savedIban || ibanCheck.checked);
  }
  async function submit() {
    if (busy || frozen || departed || !formFields) return;
    const data = { services: selected(), previews, common: {}, energy: {}, companyFields: {}, business, consent: consent.checked,
      moveInDate: moveIn.input.value.trim() };
    for (const name of COMMON) data.common[name] = editors.get(name).read();
    // A hidden IBAN box (energy without 「使用 IBAN」) never sends what was typed while 网络 was picked.
    if (iban.wrap.hidden) data.common.iban = { keep: false, value: '' };
    if (business) for (const name of COMPANY) data.companyFields[name] = editors.get(name).read();
    for (const service of ['strom', 'gas']) {
      data.energy[service] = { supplyScenario: scenario };
      for (const name of ENERGY) data.energy[service][name] = editors.get(service + '.' + name).read();
    }
    const { plan, errors } = buildPlan(data);
    for (const item of editors.values()) { item.error.textContent = ''; item.mark(false); }
    pick.node.classList.remove('is-invalid'); pick.error.textContent = '';
    if (!plan) {
      if (errors.services) {
        pick.node.classList.add('is-invalid'); pick.error.textContent = '请选择电费还是燃气';
        tip('请选择办电费还是燃气'); serviceButtons.get('strom').focus(); return;
      }
      let first;
      for (const [key, item] of editors) {
        if (!errors[key]) continue;
        item.error.textContent = errors[key]; item.mark(true);
        if (!first) first = { item, message: errors[key] };
      }
      if (first) {
        tip(first.item.tipText || first.item.title + '：' + first.message);
        first.item.wrap.scrollIntoView({ behavior: 'smooth', block: 'center' }); first.item.focus();
      } else tip('请检查标红的格子');
      return;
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
        try { renderReceipt(session.snapshot()); } catch { frozen = true; submitButton.hidden = submitNote.hidden = true; }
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
