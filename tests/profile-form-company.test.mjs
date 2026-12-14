import {test} from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto, createHash} from 'node:crypto';
import {createProfileSession, normalizeCompany} from '../profile-form-client.mjs';
import {COMMON, ENERGY, COMPANY, buildPlan} from '../profile-form-fields.mjs';
const REF='synthetic_company_form_102', NAME='Synthetic Company GmbH', REV='a'.repeat(24);
const plan=(service='strom')=>({service,reuse:{iban:REV},values:{consent:true,legalForm:'GmbH',
  industry:'Synthetic',taxNumber:'TEST-102',supplyScenario:'switch',meterNumber:service+'-TEST'}});
const response=(status='accepted',code=200)=>new Response(JSON.stringify({ok:true,status}),{status:code});
const reject=(promise,code)=>assert.rejects(promise,e=>e.code===code);
function setup(handler=()=>response()) {
  const values=new Map(),calls=[],held=new Set();
  const config={formRef:REF,company:NAME,cryptoImpl:webcrypto,
    storage:{getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)},
    locks:{async request(k,o,cb){if(held.has(k))return cb(null);held.add(k);try{return await cb({});}finally{held.delete(k);}}},
    fetchImpl:async(url,init)=>{const call={url,body:JSON.parse(init.body),init};calls.push(call);return handler(call,calls.length);}};
  return {values,calls,config,session:overrides=>createProfileSession({...config,...overrides})};
}
test('company identity is normalized without truncation or mask acceptance',async()=>{
  assert.equal(normalizeCompany('  Synthetic \n Company GmbH '),NAME);
  for(const company of ['',null,'X'.repeat(81),'****','Name\0'])await reject(createProfileSession({company}),'invalid');
});
test('company submits both energies only through commercial endpoints with exact name and separate IDs',async()=>{
  const h=setup(),s=await h.session();assert.equal((await s.submit([plan(),plan('gas')])).complete,true);
  assert.ok(h.calls.every(c=>c.url==='https://jidingding.cn/forms/profile/business/submit'&&c.body.company===NAME));
  assert.notEqual(h.calls[0].body.requestId,h.calls[1].body.requestId);
  assert.deepEqual(h.calls.map(c=>c.body.values.meterNumber),['strom-TEST','gas-TEST']);
});
test('stored receipt contains no company name, company hash, masks, bank, values or reference',async()=>{
  const h=setup();await(await h.session()).submit([plan()]);const raw=JSON.stringify([...h.values]);
  for(const value of [NAME,createHash('sha256').update(NAME).digest('hex'),REF,'TEST-102','iban',REV])assert.equal(raw.includes(value),false);
});
test('fresh company session cannot claim cached acceptance before verifying typed identity',async()=>{
  let outage=false;const h=setup(()=>outage?response('pending',503):response());
  await(await h.session()).submit([plan()]);outage=true;
  const fresh=await h.session();assert.equal(fresh.snapshot().complete,false);
  assert.equal((await fresh.recover()).complete,false);assert.equal(h.calls[1].url.endsWith('/business/status'),true);
  outage=false;assert.equal((await fresh.recover()).complete,true);
});
test('different company cannot see prior success or submit a second batch using the same sent link',async()=>{
  const h=setup(c=>c.body.company===NAME?response():response('unknown'));
  await(await h.session()).submit([plan()]);const other=await h.session({company:'Other Synthetic GmbH'});
  assert.equal(other.snapshot().complete,false);assert.equal((await other.recover()).complete,false);
  await reject(other.submit([plan()]),'existing_submission');await reject(other.retry(),'needs_review');
  assert.equal((await(await h.session()).recover()).complete,true);
  assert.equal(h.calls.filter(c=>c.url.endsWith('/submit')).length,1);
});
test('business refresh performs only scoped status reads; no new IDs or form resubmission',async()=>{
  const h=setup();await(await h.session()).submit([plan(),plan('gas')]);const ids=h.calls.map(c=>c.body.requestId);
  await(await h.session()).recover();assert.deepEqual(h.calls.slice(2).map(c=>c.body.requestId),ids);
  for(const c of h.calls.slice(2))assert.deepEqual(Object.keys(c.body).sort(),['company','formRef','requestId','service']);
});
test('private and company receipts cannot substitute for each other',async()=>{
  const h=setup();await(await h.session()).submit([plan()]);const p=await h.session({company:undefined});
  assert.equal(p.snapshot().hasSubmission,false);await reject(p.submit([plan()]),'invalid');
});
test('business rejects network and identity fields in values before any request or receipt',async()=>{
  const h=setup(),s=await h.session();await reject(s.preview('network'),'invalid');await reject(s.submit([plan('network')]),'invalid');
  for(const key of ['company','uid','contractType','businessProduct']){const p=plan();p.values[key]='invalid';await reject(s.submit([p]),'invalid');}
  assert.equal(h.calls.length,0);assert.equal(h.values.size,0);
});
test('business preview strips arbitrary values and rejects raw phone or bank values',async()=>{
  let raw=false;const h=setup(c=>new Response(JSON.stringify({ok:true,service:c.body.service,
    fields:Object.fromEntries([...COMMON,...ENERGY,...COMPANY].map(f=>[f,{present:true,needsReview:false,revision:REV,
      display:['phone','iban'].includes(f)?raw?'RAW-SYNTHETIC':'****1234':'RAW-SYNTHETIC'}]))})));
  const s=await h.session(),fields=await s.preview('gas');assert.equal(fields.legalForm.display,'已保存');assert.equal(fields.company,undefined);
  assert.equal(JSON.stringify(fields).includes('RAW-SYNTHETIC'),false);raw=true;await reject(s.preview('gas'),'unavailable');
  assert.equal(h.values.size,0);
});
test('business partial retry keeps original company and exactly the original remaining form',async()=>{
  const h=setup((c,n)=>n===2?response('pending',503):response()),s=await h.session(),gas=plan('gas');
  await s.submit([plan(),gas]);gas.values.taxNumber='CHANGED';await s.retry();
  assert.equal(h.calls.length,3);assert.deepEqual(h.calls[1].body,h.calls[2].body);
});
test('two company tabs share one reservation even with different company input',async()=>{
  let finish;const h=setup(()=>new Promise(r=>finish=r));const a=await h.session(),b=await h.session({company:'Other GmbH'});
  const sending=a.submit([plan()]);await reject(b.submit([plan()]),'busy');finish(response());await sending;
  await reject(b.submit([plan()]),'existing_submission');assert.equal(h.calls.length,1);
});
function data(){return {business:true,services:['strom','gas'],consent:true,common:Object.fromEntries(COMMON.map(f=>[f,{keep:true}])),
  companyFields:Object.fromEntries(COMPANY.map(f=>[f,{keep:true}])),
  previews:Object.fromEntries(['strom','gas'].map((s,i)=>[s,Object.fromEntries([...COMMON,...COMPANY,...ENERGY].map(f=>[f,{present:true,needsReview:false,revision:String(i+1).repeat(24)}]))])),
  energy:{strom:{supplyScenario:'switch',meterNumber:{value:'E-TEST'}},gas:{supplyScenario:'movein',meterNumber:{value:'G-TEST'}}},moveInDate:'01.02.2027'};}
test('company form uses company field revisions separately for electricity and gas',()=>{
  const r=buildPlan(data());assert.deepEqual(r.errors,{});assert.deepEqual(r.plan.map(p=>p.reuse.legalForm),['1'.repeat(24),'2'.repeat(24)]);
  assert.deepEqual(r.plan.map(p=>p.values.meterNumber),['E-TEST','G-TEST']);assert.ok(r.plan.every(p=>p.values.company===undefined));
});
test('company form requires company type, industry, and at least one of the two tax IDs',()=>{
  for(const field of ['legalForm','industry']){const d=data();d.companyFields[field]={value:''};assert.equal(buildPlan(d).plan,null);}
  const d=data();d.companyFields.taxNumber={value:''};d.companyFields.vatId={value:''};assert.equal(buildPlan(d).plan,null);
  d.companyFields.vatId={value:'SYNTHETIC-VAT'};assert.ok(buildPlan(d).plan);
});
test('company field conflict requires refilling; private builder never adds company fields',()=>{
  const d=data();d.previews.gas.industry.needsReview=true;assert.equal(buildPlan(d).plan,null);
  d.business=false;const r=buildPlan(d);assert.ok(r.plan.every(p=>COMPANY.every(f=>!Object.hasOwn(p.reuse,f)&&!Object.hasOwn(p.values,f))));
});
test('company form refuses network and explicitly replaced fields do not retain old markers',()=>{
  const d=data();d.services=['network'];assert.equal(buildPlan(d).plan,null);d.services=['gas'];
  d.companyFields.taxNumber={value:'NEW-SYNTHETIC'};assert.equal(buildPlan(d).plan[0].reuse.taxNumber,undefined);
});
