// Pure candidate form validation. Never persist, log or echo field values.
export const SERVICES = ['strom', 'gas', 'network'];
export const LABELS = { strom: '电费', gas: '燃气', network: '宽带' };
export const COMMON = ['lastName', 'firstName', 'gender', 'dateOfBirth', 'phone', 'email',
  'street', 'houseNumber', 'postalCode', 'city', 'iban'];
export const ENERGY = ['meterNumber', 'maloId', 'previousSupplier', 'previousCustomerNumber'];
export const COMPANY = ['legalForm', 'industry', 'taxNumber', 'vatId'];
export const LABEL = { lastName: '姓氏', firstName: '名字', gender: '称谓', dateOfBirth: '出生日期',
  phone: '手机号', email: '邮箱', street: '街道', houseNumber: '街道号', postalCode: '邮编', city: '城市',
  iban: '银行账户', meterNumber: '表号', maloId: '用能点号', previousSupplier: '原供应商',
  previousCustomerNumber: '原客户号', moveInDate: '入住日期', supplyScenario: '办理方式',
  legalForm: '公司类型', industry: '行业', taxNumber: '税号', vatId: '增值税号' };
export const MAX = { lastName: 100, firstName: 100, gender: 10, dateOfBirth: 10, phone: 60,
  email: 200, street: 200, houseNumber: 40, postalCode: 5, city: 120, iban: 40,
  meterNumber: 120, maloId: 11, previousSupplier: 120, previousCustomerNumber: 80, moveInDate: 10,
  legalForm: 100, industry: 200, taxNumber: 100, vatId: 100 };

export function validDate(value) {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(value);
  if (!match) return false;
  const [, d, m, y] = match.map(Number), date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function buildPlan({ services, previews, common, energy, moveInDate, consent, business = false, companyFields = {} }) {
  const errors = {};
  const allowedServices = business ? ['strom', 'gas'] : SERVICES;
  if (!Array.isArray(services) || !services.length || services.some(s => !allowedServices.includes(s)) ||
      new Set(services).size !== services.length) return { errors: { services: '请选择业务' }, plan: null };
  if (!consent) errors.consent = '请确认用途';
  const plan = services.map(service => {
    const values = { consent: true }, reuse = {};
    function field(name, source, required, key) {
      const item = source[name] || {}, entry = previews[service]?.[name];
      if (item.keep === true) {
        if (entry?.present && !entry.needsReview && /^[0-9a-f]{24}$/.test(entry.revision)) reuse[name] = entry.revision;
        else errors[key] = '请重新填写';
        return;
      }
      let value = typeof item.value === 'string' ? item.value.trim() : '';
      if (name === 'iban') value = value.replace(/\s/g, '').toUpperCase();
      if (value.length > MAX[name] || /\u0000/.test(value)) errors[key] = '请检查内容';
      else if (required && !value) errors[key] = '请填写';
      else if (value) {
        if (name === 'gender' && !['Herr', 'Frau'].includes(value)) errors[key] = '请选择';
        if (name === 'dateOfBirth' && !validDate(value)) errors[key] = '日期不正确';
        if (name === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) errors[key] = '邮箱不正确';
        if (name === 'postalCode' && !/^\d{5}$/.test(value)) errors[key] = '请输入5位';
        if (name === 'iban' && !/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value)) errors[key] = '账户不正确';
        if (name === 'maloId' && !/^\d{11}$/.test(value)) errors[key] = '请输入11位';
      }
      values[name] = value;
    }
    for (const name of COMMON) field(name, common, name !== 'iban' || service === 'network', name);
    if (business) {
      for (const name of COMPANY) field(name, companyFields, ['legalForm', 'industry'].includes(name), name);
      if (!['taxNumber', 'vatId'].some(name => reuse[name] || values[name])) errors.taxNumber = '两种税号填一项';
    }
    if (service !== 'network') {
      const own = energy[service] || {}, scenario = own.supplyScenario;
      if (!['switch', 'movein'].includes(scenario)) errors[service + '.supplyScenario'] = '请选择';
      values.supplyScenario = scenario || '';
      for (const name of ENERGY) {
        if (scenario === 'movein' && ['previousSupplier', 'previousCustomerNumber'].includes(name)) continue;
        field(name, own, false, service + '.' + name);
      }
      if (scenario === 'movein') {
        if (!validDate(moveInDate || '')) errors.moveInDate = '日期不正确';
        values.moveInDate = moveInDate || '';
      }
    }
    return { service, values, reuse };
  });
  return { errors, plan: Object.keys(errors).length ? null : plan };
}
