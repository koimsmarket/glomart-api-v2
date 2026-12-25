'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const dir='auto-order-client/pc-runner/manual/extension/';
test('watch only the assigned order once, skip unrelated and held orders',async()=>{
 const order='20261225-A0000001',profile={id:1,mall:'CPKR',login:'test@example.invalid'};
 for(const stage of ['PENDING','OTHER','ACTIVE']){
  const c=vm.createContext({URL,setTimeout:f=>f(),chrome:{runtime:{onMessage:{addListener(){}}},tabs:{query:async()=>[{id:1}]}}});
  const load=f=>vm.runInContext(fs.readFileSync(dir+f,'utf8'),c);
  c.importScripts=(...files)=>files.forEach(load);load('worker.js');
  let polls=0,calls=0;
  c.remembered=async()=>true;
  c.inject=async(id,fn,action)=>{
   if(action==='view')return {profile};
   if(action==='orders'){
    const row={order_no:order,mall_code:'CPKR',stage,products:[{}],total_payment_price:8400};
    return {orders:++polls===1?[{...row,order_no:order+'2'}]:[row]};
   }
   assert.equal(fn.name,'displayWatch');
  };
  c.priceOnly=async arg=>{assert.equal(arg.order,order);assert.equal(arg.amount,8400);calls++;return 'done'};
  await c.watchAssigned({order,profile,center:1});
  assert.equal(polls,2);assert.equal(calls,stage==='PENDING'?1:0);
 }
});
test('use ordered pack rather than landing pack, never substitute an unrelated SKU or a promotion',async()=>{
 for(const mode of ['ok','wrong-size','wrong-product','changed','missing','coupon','conflict','different-vendor-only']){
  let clicked=false,reloaded=0;
  const c=vm.createContext({URL,setTimeout:f=>f(),chrome:{runtime:{onMessage:{addListener(){}}},tabs:{get:async()=>({status:'complete',active:false})}}});
  if(mode==='ok'){
   c.chrome.tabs.get=async()=>({status:'complete',active:false,url:'https://www.coupang.com/vp/products/7958974?itemId=366125737&vendorItemId=3000260905'});
   c.chrome.tabs.reload=async()=>{reloaded++};
  }
  const load=f=>vm.runInContext(fs.readFileSync(dir+f,'utf8'),c);
  c.importScripts=(...files)=>files.forEach(load);load('worker.js');
  c.inject=async(id,fn,...args)=>{
   if(fn.name==='selectPack'){
    assert.deepEqual(args,['7958974','93553','3000207618',30,22180]);
    clicked=true;return true;
   }
   assert.equal(fn.name,'readCoupangOffers');
   if(mode==='ok'&&clicked&&!reloaded)return null;
   const next=clicked&&mode!=='missing';
   const item=next&&mode!=='different-vendor-only'?'366125737':'93553';
   const size=next&&mode==='wrong-size'?100:120;
   return {group:'7958974',item,vendor:next?'3000260905':'3000207618',title:(next&&mode==='wrong-product'?'진라면':'신라면')+' '+size+'g, '+(next?30:5)+'개',
    details:['개당 중량: '+size+'g','종류: 봉지','쿠팡상품번호: 7958974 - '+item],
    section:'5개\n4,150원\n30개\n'+(mode==='coupon'?'웰컴백 2,180원':next&&mode==='changed'?'25,000원':'22,180원')+'\n40개\n19,520원'};
  };
  const run=()=>c.detailPrice(2,{quantity:1,product:'7958974',id:'93553',vendor:'3000207618'},{name:'신라면 120g, 30개',option:mode==='conflict'?'5개':'신라면 120g, 30개',quantity:1});
  if(mode==='ok'){
   const q=await run();assert.equal(q.cost,22180);assert.equal(q.detail.units,30);
   assert.equal(reloaded,1);
   assert.equal(q.detail.observedSku,'7958974_366125737_3000260905');
  }else await assert.rejects(run);
 }
});
