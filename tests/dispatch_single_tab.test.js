'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const src=fs.readFileSync('auto-order-client/pc-runner/manual/extension/recovery.js','utf8');
const p={id:1,login:'shop',mall:'CPKR'},home='https://www.coupang.com/',product=home+'vp/products/123';
function setup(){
 const data={},tab={id:51,active:false,status:'complete'},actions=[];
 const ctx=vm.createContext({URL,chrome:{storage:{session:{get:async()=>data,set:async x=>Object.assign(data,x)}},tabs:{
  query:async()=>[],get:async()=>tab,
  create:async x=>{actions.push('create');return Object.assign(tab,x);},
  update:async(id,x)=>{assert.equal(id,51);actions.push(x.url);return Object.assign(tab,x);}
 }}});
 vm.runInContext(src,ctx);
 return {ctx,tab,data,actions};
}
test('login, history and two products share one managed tab across worker restarts',async()=>{
 const {ctx,actions}=setup();
 const history='https://mc.coupang.com/ssr/desktop/order/list';
 for(const url of [home,history,product,product+'4']){
  const fresh=vm.createContext({URL,chrome:ctx.chrome});
  vm.runInContext(src,fresh);assert.equal((await fresh.orderTab(p,url)).id,51);
 }
 assert.deepEqual(actions,['create',history,product,product+'4']);
});
test('never overwrite checkout, active page, redirected tab, different profile or pending receipt',async()=>{
 for(const change of [{active:true},{pendingUrl:home},{url:'https://checkout.coupang.com/direct/checkout/123'},{url:home+'my'},{pinned:true},{status:'loading'}]){
  const {ctx,tab,data,actions}=setup();
  await ctx.orderTab(p,product);
  await assert.rejects(ctx.orderTab({...p,id:2},home));
  data['receipt:51']={};await assert.rejects(ctx.orderTab(p,home));delete data['receipt:51'];
  Object.assign(tab,change);await assert.rejects(ctx.orderTab(p,home));
  assert.deepEqual(actions,['create']);
 }
});

test('already open checkout blocks allocation even without a remembered tab',async()=>{
 const {ctx,actions}=setup();
 ctx.chrome.tabs.query=async()=>[{id:9,url:'https://checkout.coupang.com/direct/checkout/123'}];
 await assert.rejects(ctx.orderTab(p,product),/주문서/);
 assert.deepEqual(actions,[]);
});
