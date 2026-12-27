'use strict';
// Drive the real extension message handler with isolated tabs, fake DOM and no network.
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const folder='auto-order-client/pc-runner/manual/extension/';
async function simulate(scenario,n){
 const profile={id:1,login:'shop@example.invalid',mall:'CPKR',pc:'TEST',profile:'test'};
 const mismatch=scenario==='landing-five';
 const qty=mismatch?1:1+n%3;
 const item={product_name:'신라면 120g, 30개',pi_ii_vi:'7958974_366125737_3000260905',quantity:qty};
 if(mismatch){item.pi_ii_vi='7958974_93553_3000207618';item.option_value=item.product_name;}
 let reports=0;
 const delivery={receiver_name:'가상'+n,phone:'01000000000',receiver_zipcode:'00000',receiver_address1:'테스트로 '+n,receiver_address2:'시험용'};
 const job={id:n,order_no:'SIM-'+n,state:'CHECKING'};
 const view={profile,items:[item],job,delivery,automation:true};
 let listener,opens=0,adds=0,created=0,complete=0,halt=false,url,changed=false;
 const session={},local={},store=o=>({get:async()=>o,set:async v=>Object.assign(o,v),remove:async k=>delete o[k]});
 class Field{
  constructor(v=''){this.v=v;this.type='text';this.isConnected=true;this.dataset={};}
  get value(){return this.v} set value(v){this.v=v;if(adds&&scenario==='after-fill')changed=true}
  getClientRects(){return [1]} dispatchEvent(){} closest(){return doc} getAttribute(){return null}
 }
 const quantity=new Field('0'), fields=['#addressBookRecipient','#addressBookCellphone','name="zip"','address1','#addressBookAddressDetail'].map(s=>[s,new Field()]);
 if(scenario==='occupied')fields[0][1].value='existing';
 const button=(innerText,click)=>Object.assign(new Field(),{innerText,click,closest:()=>null,tagName:'BUTTON',type:'button'});
 const doc={body:{innerText:''},querySelector:()=>null,querySelectorAll(s){
  if(s.includes('data-login-id'))return [Object.assign(new Field(),{dataset:{loginId:scenario==='wrong-account'?'wrong':profile.login}})];
  if(s.includes('input[name="quantity"]'))return [quantity];
  if(s.includes('prod-buy-btn'))return [button(scenario==='pay'?'결제하기':n%2?'바로구매 무료배송':'주문서로 이동',()=>{opens++;url='https://order.coupang.com/checkout/test'})];
  if(s.includes('data-product-id'))return [Object.assign(new Field(),{dataset:{productId:'7958974',quantity:String(qty),vendorItemId:scenario==='sku'?'0':'3000260905',itemId:'366125737'}})];
  if(s.includes('total-payment-amount'))return [Object.assign(new Field(),{innerText:changed?'32,180원':'22,180원'})];
  if(s.includes('add-address'))return [button('새 배송지 추가',()=>{adds++;changed=scenario==='price-change';halt=scenario==='cancel'})];
  if(adds)for(const [selector,field] of fields)if(s.includes(selector))return [field];
  return [];
 }};
 const chrome={runtime:{onMessage:{addListener:fn=>listener=fn}},storage:{local:store(local),session:store(session)},
 tabs:{query:async()=>[],create:async t=>{created++;url=t.url;return {id:2}},get:async()=>({url,status:'complete'})},
 scripting:{executeScript:async({func,args})=>{
  const out=result=>[{result}];
  if(func.name==='request'){
   if(args[0]==='view')return out(structuredClone(view));
   const b=args[1];
   if(b.probe)return out({enabled:!halt});
   if(mismatch&&b.detail){
    reports++;assert.equal(b.detail.units,30);assert.equal(b.cost,22180);
    return out({detailApproved:b.cost<=8400});
   }
   if(b.detail)return out({detailApproved:b.cost===22180*qty&&scenario!=='overpaid'});
   if(b.estimate)return out({okToVerify:scenario!=='margin'});
   if(b.cost)complete++;
   return out({ok:true});
  }
  if(func.name==='displayComparison')return out(true);
  if(mismatch&&func.name==='readCoupangOffers'&&url.includes('itemId=93553'))
   return out({group:'7958974',item:'93553',vendor:'3000207618',title:'신라면 120g, 5개',details:['개당 중량: 120g','종류: 봉지','쿠팡상품번호: 7958974 - 93553'],section:'5개\n4,150원\n30개\n22,180원'});
  if(mismatch&&func.name==='selectPack'){
   assert.equal(args[3],30);
   url='https://www.coupang.com/vp/products/7958974?itemId=366125737&vendorItemId=3000260905';
   return out(true);
  }
  if(func.name==='readCoupangOffers')return out({group:'7958974',item:'366125737',vendor:'3000260905',title:'신라면 120g, 30개',details:['개당 중량: 120g','종류: 봉지','쿠팡상품번호: 7958974 - 366125737'],section:'30개\n22,180원'});
  c.location=new URL(url);
  return out(await func(...args));
 }}};
 const c=vm.createContext({chrome,document:doc,URL,Event,HTMLInputElement:Field,getComputedStyle:()=>({}),setTimeout:fn=>fn()});
 const load=file=>vm.runInContext(fs.readFileSync(folder+file,'utf8'),c,{filename:file});
 c.importScripts=(...files)=>files.forEach(load);load('worker.js');
 const origin=vm.runInContext('site',c);
 const fire=()=>new Promise(resolve=>listener({job:String(n)},{frameId:0,origin,url:origin+'/dispatch/',tab:{id:1}},resolve));
 await Promise.all([fire(),fire()]);
 assert.ok(opens<=1&&adds<=1&&complete<=1,'no duplicate checkout');
 const ok=scenario==='success';
 assert.equal(complete,Number(ok),scenario);
 if(ok){
  assert.equal(created,1);assert.equal(quantity.value,String(qty));assert.equal(local['prepared-'+n],'review');
  assert.deepEqual(fields.map(([,e])=>e.value),Object.values(delivery));
 }else if(scenario==='after-fill'){
  assert.ok(changed);assert.equal(local['prepared-'+n],'checkout');
 }else assert.deepEqual(fields.map(([,e])=>e.value),[scenario==='occupied'?'existing':'','','','','']);
 if(['wrong-account','pay','overpaid'].includes(scenario))assert.equal(opens,0);
 if(scenario==='overpaid')assert.equal(local['prepared-'+n],'hold');
 if(mismatch){assert.equal(reports,1);assert.equal(opens,0);assert.equal(local['prepared-'+n],'hold');}
 if(['sku','margin'].includes(scenario))assert.equal(adds,0);
}
for(const scenario of ['success','pay','wrong-account','sku','margin','cancel','occupied','price-change','after-fill','overpaid','landing-five']){
 test('unattended web runner: '+scenario,async()=>{for(let n=1;n<=10;n++)await simulate(scenario,n)});
}
