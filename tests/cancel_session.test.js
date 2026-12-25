'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),guard=require('../routes/gm_member_access_guard');
process.env.GM_MEMBER_ACCESS_TOKEN_SECRET=require('crypto').randomBytes(48).toString('hex');
const req=t=>({get:()=> 'Bearer '+t});
const no='20261023-A0000002';
test('cancel login is isolated from read, profile, withdrawal and expires',()=>{
 const one=req(guard.issueSingleCancel('buyer',no));
 for(const r of [one]){
  assert.equal(guard.validateCancel(r,no),'buyer');
  assert.equal(guard.validateShopRead(r),null);
  assert.equal(guard.validateWithdrawal(r,{}),null);
 }
 assert.equal(guard.validateCancel(one,'20261023-A0000001'),null);
 assert.equal(guard.validateCancel(req(guard.issueShopRead('buyer')),no),null);
 assert.equal(guard.validateCancel(req(guard.issueSingleCancel('buyer',no)+'x'),no),null);
 const now=Date.now;
 try{
  Date.now=()=>now()+960000;
  assert.equal(guard.validateCancel(one,no),null);
 }finally{Date.now=now;}
});
test('different member and invalid bridge origin fail before mutation',async()=>{
 // Photo storage is unrelated to a request rejected before the order service.
 const key=require.resolve('../services/r2');
 require.cache[key]={exports:{},loaded:true};
 const router=require('../routes/order_history');
 const body={member_id:'other',order_no:no,action:'direct_cancel'};
 for(const [path,status] of [['action',401],['session',403]]){
  const route=router.stack.find(x=>x.route?.path==='/api/gm/order-cs/'+path);
  let code;
  await route.route.stack[0].handle({...req(guard.issueSingleCancel('buyer',no)),body},{set(){},status(v){code=v;return this;},json(){}});
  assert.equal(code,status);
 }
});
test('login is revocable, no 24 hour cutoff, no balance or payout authority',async()=>{
 const s=require('../services/order_login_session');let saved;
 const pool={query:async(sql,params)=>{
  if(sql.startsWith('CREATE'))return {};
  if(sql.startsWith('INSERT')){saved=params[0];return {rowCount:1};}
  if(sql.startsWith('DELETE')&&params[0]===saved)saved=null;
  return {rowCount:saved===params[0]?1:0,rows:[{member_id:'buyer'}]};
 }};
 const token=await s.issue(pool,'buyer','fixture'),r=req(token);
 assert.notEqual(token,saved);assert.equal(guard.validateShopRead(r),null);assert.equal(guard.validateWithdrawal(r,{}),null);
 const now=Date.now;
 try{Date.now=()=>now()+86400000*2;assert.equal(await s.owner(r,()=>pool),'buyer');}finally{Date.now=now;}
 await s.revoke(pool,r);assert.equal(await s.owner(r,()=>pool),null);
});
