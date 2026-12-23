const test=require('node:test'),assert=require('node:assert/strict'),guard=require('../routes/gm_member_access_guard');
test('read and profile tokens cannot authorize payouts; proof matches only one request',()=>{
 process.env.GM_MEMBER_ACCESS_TOKEN_SECRET=require('crypto').randomBytes(48).toString('hex');
 const req=t=>({get:()=> 'Bearer '+t});
 const x={amount:35,method:'cash',request_id:require('crypto').randomUUID()};
 for(const token of [guard.issue('buyer'),guard.issueShopRead('buyer')]){
  assert.equal(guard.validateShopRead(req(token)),'buyer');
  assert.equal(guard.validateWithdrawal(req(token),x),null);
 }
 assert.equal(guard.validate(req(guard.issueShopRead('buyer'))),null);
 const r=req(guard.issueWithdrawal('buyer',x));
 assert.equal(guard.validateShopRead(r),null);
 assert.equal(guard.validateWithdrawal(r,x),'buyer');
 for(const change of [{amount:36},{method:'gpay'},{request_id:'different'}])assert.equal(guard.validateWithdrawal(r,{...x,...change}),null);
 const now=Date.now;
 try{Date.now=()=>now()+62000;assert.equal(guard.validateWithdrawal(r,x),null);}finally{Date.now=now;}
});
