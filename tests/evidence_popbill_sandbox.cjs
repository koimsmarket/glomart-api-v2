'use strict';
// Standalone test process only. No order DB, production configuration or customer input.
const assert = require('node:assert/strict');
if(process.env.GM_RUN_POPBILL_SANDBOX!=='1')throw Error('Sandbox test requires explicit opt-in');
const popbill = require('popbill');
const {issue:build,revoke}=require('../services/evidence_cashbill');
const corp = process.env.POPBILL_TEST_CORP_NUM;
assert(/^\d{10}$/.test(corp));
const prefix = 'GM' + require('node:crypto').randomBytes(8).toString('hex');
assert(process.env.POPBILL_LINK_ID && process.env.POPBILL_SECRET_KEY);
popbill.config({LinkID:process.env.POPBILL_LINK_ID, SecretKey:process.env.POPBILL_SECRET_KEY,
  IsTest:true, IPRestrictOnOff:true, UseLocalTimeYN:false, defaultErrorHandler:fail});
const api = popbill.CashbillService();
function fail(err) {
  console.error('Sandbox error',err.code, String(err.message).slice(0,200));
  process.exitCode=1;
}
function call(method,...args) {
  assert.equal(api.ServiceID,'POPBILL_TEST');
  assert.equal(api.ServiceURL,'popbill-test.linkhub.co.kr');
  return new Promise((resolve,reject)=>api[method](corp,...args,resolve,reject));
}
async function check(key, result, amount) {
  assert.equal(result.code,1);
  const info=await call('getInfo',key,'');
  assert.ok(result.confirmNum && result.tradeDate);
  assert.equal(info.confirmNum,result.confirmNum);
  assert.equal(info.tradeDate,result.tradeDate);
  assert.equal(Math.abs(Number(info.totalAmount)),amount);
  console.log('verified',key,amount,info.stateCode);
}
async function run(type,partial) {
  const key=prefix+(partial?'P':'F');
  const doc=build(key,corp,{kind:type,number:partial?'1234567890':'0101112222'},
    {type:'TAXABLE',total:11000,supply:10000,tax:1000});
  const issue=await call('registIssue',doc,'','','');
  await check(key,issue,11000);
  for(const [i,amount] of (partial?[4400,6600]:[11000]).entries()){
    const id=key+i;
    const result=await call('revokeRegistIssue',...revoke(id,{...issue,total:11000,remaining:i?6600:11000},
      {action:partial&&!i?'PARTIAL':'FULL',amount},{supply:amount*10/11,tax:amount/11}));
    await check(id,result,amount);
  }
}
run('income',false).then(()=>run('expense',true)).catch(fail);

