import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan, COMMON, ENERGY, SERVICES, validDate } from '../profile-form-fields.mjs';
const values = { firstName: 'Test', lastName: 'Fixture', gender: 'Frau', dateOfBirth: '01.02.1990',
  phone: '01701234567', email: 'synthetic@example.invalid', street: 'Testweg', houseNumber: '123',
  postalCode: '12345', city: 'Teststadt', iban: 'DE89370400440532013000' };
function data() {
  return { services: ['strom', 'gas'], consent: true, previews: Object.fromEntries(SERVICES.map((s, i) =>
    [s, Object.fromEntries([...COMMON, ...ENERGY].map(f => [f, { present: true, needsReview: false,
      revision: String(i + 1).repeat(24), display: '已保存' }]))])),
    common: Object.fromEntries(COMMON.map(f => [f, { keep: false, value: values[f] }])),
    energy: { strom: { supplyScenario: 'switch', meterNumber: { value: 'E123' } },
      gas: { supplyScenario: 'movein', meterNumber: { value: 'G456' } } }, moveInDate: '01.02.2027' };
}
test('same common values once entered become separate energy forms with own meters and scenario', () => {
  const { plan, errors } = buildPlan(data()); assert.deepEqual(errors, {});
  assert.deepEqual(plan.map(x => x.values.meterNumber), ['E123', 'G456']);
  assert.equal(plan[0].values.firstName, plan[1].values.firstName);
  assert.equal(plan[0].values.moveInDate, undefined); assert.equal(plan[1].values.moveInDate, '01.02.2027');
});
test('retained common fields use each service marker and never a mask as value', () => {
  const d = data(); d.common.iban = { keep: true, value: '****3000' };
  const { plan } = buildPlan(d);
  assert.deepEqual(plan.map(p => p.reuse.iban), ['1'.repeat(24), '2'.repeat(24)]);
  assert.ok(plan.every(p => !Object.hasOwn(p.values, 'iban')));
});
test('untrusted or missing reusable marker asks for input instead of silently clearing', () => {
  for (const entry of [undefined, { present: true, needsReview: true }, { present: false }, { present: true, revision: 'bad' }]) {
    const d = data(); d.common.email = { keep: true }; d.previews.gas.email = entry;
    const r = buildPlan(d); assert.equal(r.plan, null); assert.ok(r.errors.email);
  }
});
test('changing to new move-in excludes any previous supplier even when kept', () => {
  const d = data(); d.energy.gas.previousSupplier = { keep: true }; const gas = buildPlan(d).plan[1];
  assert.equal(gas.reuse.previousSupplier, undefined); assert.equal(gas.values.previousSupplier, undefined);
});
test('network never includes energy fields and requires bank account', () => {
  const d = data(); d.services = ['network']; let r = buildPlan(d);
  for (const f of [...ENERGY, 'supplyScenario', 'moveInDate']) assert.equal(r.plan[0].values[f], undefined);
  d.common.iban.value = ''; r = buildPlan(d); assert.ok(r.errors.iban); assert.equal(r.plan, null);
});
test('energy bank and meter can be missing, scenario cannot', () => {
  const d = data(); d.common.iban.value = ''; delete d.energy.strom.meterNumber;
  assert.ok(buildPlan(d).plan); d.energy.strom.supplyScenario = ''; assert.ok(buildPlan(d).errors['strom.supplyScenario']);
});
test('invalid dates do not create a submission; leap date is valid', () => {
  assert.ok(validDate('29.02.2024')); assert.ok(!validDate('29.02.2025')); assert.ok(!validDate('2024-02-29'));
  const d = data(); d.common.dateOfBirth.value = '31.02.1990'; d.moveInDate = '';
  const r = buildPlan(d); assert.equal(r.plan, null); assert.ok(r.errors.dateOfBirth && r.errors.moveInDate);
});
test('invalid selection or absent consent blocks whole batch', () => {
  for (const services of [[], ['mobile'], ['gas', 'gas']]) { const d = data(); d.services = services; assert.equal(buildPlan(d).plan, null); }
  const d = data(); d.consent = false; assert.equal(buildPlan(d).errors.consent, '请确认用途');
});
test('email postcode bank and MaLo are checked before reserving IDs', () => {
  const d = data(); d.common.email.value = 'invalid'; d.common.postalCode.value = 'abc12';
  d.common.iban.value = '****3000'; d.energy.gas.maloId = { value: '123' };
  const { errors, plan } = buildPlan(d); assert.equal(plan, null);
  assert.deepEqual(Object.keys(errors).sort(), ['email', 'gas.maloId', 'iban', 'postalCode']);
});
test('new input can replace a saved value without retaining old marker', () => {
  const d = data(); d.common.iban = { value: 'de89 3704 0044 0532 0130 00', keep: false };
  for (const p of buildPlan(d).plan) { assert.equal(p.values.iban, values.iban); assert.equal(p.reuse.iban, undefined); }
});
test('blank required common field blocks both, no partial plan', () => {
  const d = data(); d.common.firstName.value = ' '; const r = buildPlan(d);
  assert.equal(r.plan, null); assert.ok(r.errors.firstName);
});
