'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
test('only previously confirmed profile can reuse signed state, invalidated on logout, mismatch, unknown and switched profile',async()=>{
 const cache={};
 const c=vm.createContext({chrome:{storage:{session:{get:async()=>cache,set:async r=>Object.assign(cache,r),remove:async k=>delete cache[k]}}}});
 vm.runInContext(fs.readFileSync('auto-order-client/pc-runner/manual/extension/recovery.js','utf8'),c);
 const p={id:1,pc:'shop',profile:'p',login:'demo',mall:'CPKR'};
 for(const state of ['expired','unknown','mismatch']){
  assert.equal(await c.accountState(p,'signed'),'signed');
  assert.equal(await c.accountState(p,'signed',true),'matched');
  assert.equal(await c.accountState(p,'signed'),'matched');
  assert.equal(await c.accountState(p,state,true),state);
  assert.equal(await c.remembered(p),false);
 }
 for(const key of ['id','login','pc','profile']){
  await c.accountState(p,'matched');
  assert.equal(await c.accountState({...p,[key]:'other'},'signed'),'signed');
  assert.equal(await c.remembered(p),false);
 }
});

test('checkout without email requires confirmation and visible logout; mismatch and payment stop',()=>{
 const step=require('../auto-order-client/pc-runner/manual/extension/checkout');
 const spec={mall:'CPKR',product:'1',id:'2',vendor:'3',quantity:1};
 global.location={href:'https://www.coupang.com/vp/products/1?itemId=2&vendorItemId=3'};
 let clicks=0,users=[],links=[];
 const el={dataset:{},getClientRects:()=>[1],closest:()=>null,getAttribute:()=>null,tagName:'BUTTON',type:'button',value:'1',innerText:'주문서로 이동',click(){clicks++;}};
 global.document={querySelectorAll:s=>s.startsWith('[data-login-id]')?users:s.includes('logout.pang')?links:s.includes('login.pang')?[]:[el]};
 global.getComputedStyle=()=>({});
 try{
  step(spec,'open','shop',true);
  links=[{...el,innerText:'로그아웃'}];
  step(spec,'open','shop',false);
  users=[{...el,dataset:{loginId:'other'}}];
  assert.ok(step(spec,'open','shop',true).invalidate);
  users=[];assert.equal(clicks,0);
  step(spec,'open','shop',true);
  el.innerText='결제하기';step(spec,'open','shop',true);
  assert.equal(clicks,1);
 }finally{delete global.document;delete global.location;delete global.getComputedStyle;}
});
