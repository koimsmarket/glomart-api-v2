'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const dir='auto-order-client/pc-runner/manual/extension/';
test('weight check requires exact live size, sku, quantity and one non-personal price',()=>{
 const c=vm.createContext({URL,chrome:{runtime:{onMessage:{addListener(){}}}}});
 const load=f=>vm.runInContext(fs.readFileSync(dir+f,'utf8'),c);
 c.importScripts=(...files)=>files.forEach(load);load('worker.js');
 const spec={product:'11',id:'22',vendor:'33',quantity:1};
 const line={name:'생굴, 1개, 1kg',option:'3kg × 1개'};
 const identity={mall:'CPKR',name:line.name,option:line.option,quantity:1};
 assert.ok(c.sameWeightLine(identity,{quantity:1,...line,mall:'CPKR'}));
 assert.ok(!c.sameWeightLine(identity,{...identity,option:'1kg × 1개'}));
 const entry={pi_ii_vi:'11_22_33',quantity:1,product_url:'https://www.coupang.com/vp/products/11?itemId=12&vendorItemId=13'};
 assert.throws(()=>c.weightSpec(entry,line));
 const target=c.weightSpec({...entry,product_url:entry.product_url+'&rank=3'},line);
 assert.equal(target.entryOnly,true);
 assert.equal(target.id,'22');assert.equal(target.vendor,'33');
 const el=innerText=>({innerText,getClientRects:()=>[1]});
 c.getComputedStyle=()=>({visibility:'visible'});
 function price(size,offer='24,400원',item='22'){
  const title='생굴, 1개, '+size;
  c.location={href:'https://www.coupang.com/vp/products/11?itemId='+item+'&vendorItemId=33'};
  c.document={title,body:{innerText:title+'\n'+offer+'\n총 수량'},querySelectorAll:q=>[el(q==='li'?'쿠팡상품번호: 11 - 22':title)]};
  return c.weightEvidence(spec,line).cost;
 }
 assert.equal(price('3kg'),24400);
 assert.equal(price('1kg'),undefined);
 assert.equal(price('3kg','24,400원 웰컴백'),undefined);
 assert.equal(price('3kg','24,400원 20,000원'),undefined);
 assert.equal(price('3kg','24,400원','23'),undefined);
 const header='생굴, 1개, 3kg';
 const live=extra=>{
   price('3kg');c.document.title='생굴, 3kg, 1개 - 굴 | 쿠팡';
   c.document.body.innerText=header+'\n66%\n20,400원 (100g당 680원) 60,000원 100원 할인 20,500원 배송비 4,000원 중량 × 수량 배송비 포함 1kg × 1개 10,800원 3kg × 1개 '+extra+' 100g당 813원 4kg × 1개 21,100원 첫구매 쿠폰 적용됨';
   return c.weightEvidence(spec,line).cost;
 };
 assert.equal(live('24,400원 할인'),24400);
 assert.equal(live('20,400원 할인'),undefined);
 assert.equal(live('24,400원 쿠폰할인'),undefined);
 spec.quantity=2;assert.equal(price('3kg'),undefined);
});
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

test('navigation only: implicit button outside a form, no payment, no duplicate or explicit submit',()=>{
 const c=vm.createContext({URL,location:{href:'https://www.coupang.com/vp/products/11?itemId=22&vendorItemId=33'},getComputedStyle:()=>({visibility:'visible'})});
 vm.runInContext(fs.readFileSync(dir+'checkout.js','utf8'),c);
 for(const scenario of ['safe','form','explicit','oneTouch','payment','duplicate']){
  let hits=0;
  const el={getClientRects:()=>[1],closest:()=>null,getAttribute:()=>null,hasAttribute:k=>scenario==='explicit'&&k==='type',form:scenario==='form'?{}:null,
   type:'submit',tagName:'BUTTON',innerText:scenario==='payment'?'결제하기':'바로구매',click:()=>hits++};
  c.document={body:{innerText:scenario==='oneTouch'?'원터치 결제':''},querySelectorAll:q=>q==='button'?(scenario==='duplicate'?[el,el]:[el]):q.includes('input[name=')?[{...el,value:'1'}]:q.includes('logout.pang')?[{...el,innerText:'로그아웃'}]:[]};
  c.checkoutStep({mall:'CPKR',product:'11',id:'22',vendor:'33',quantity:1},'open','buyer',true);
  assert.equal(hits,scenario==='safe'?1:0,scenario);
 }
});

test('existing checkout must match exactly one vendor, weight, unit and total',()=>{
 const ctx=vm.createContext({URL,location:{href:'https://checkout.coupang.com/direct/checkout/123?item%5B%5D=33%3A1'},document:{}});
 vm.runInContext(fs.readFileSync(dir+'direct.js','utf8'),ctx);
 const p={vendor:'33',name:'생굴, 1개, 1kg',option:'3kg × 1개',amount:29280};
 const body='주문/결제\n생굴, 1개, 3kg\n수량 1개 / 배송비 4,000원\n총 결제 금액\n24,400원';
 ctx.document.body={innerText:body};
 const check=over=>ctx.directPage({...p,...over},'verify');
 assert.equal(check().cost,24400);
 for(const bad of [{vendor:'34'},{option:'4kg × 1개'},{amount:24000},{cost:22000},{amount:NaN}])assert.ok(check(bad).error);
 for(const text of [body+body,body.replace('수량 1개','수량 2개'),body.replace('생굴','김')]){
  ctx.document.body.innerText=text;assert.ok(check().error);
 }
});
test('explicit resume is bound to one existing job and checkout, never creates an order',async()=>{
 for(const mode of ['missing','login','opening','checkout','hold','review','duplicate','changed','reassigned','lost','held','wrongItem']){
  const p={id:'1',mall:'CPKR',login:'buyer'},order='20261224-A0000002';
  const line={mall:p.mall,name:'생굴, 1개, 1kg',option:'3kg × 1개',quantity:1};
  const view={profile:p,automation:{held:mode==='held'},job:{id:'7',state:'CHECKING',order_no:order},delivery:{receiver_name:'test'},items:[{product_name:line.name,option_value:line.option,quantity:1,pi_ii_vi:'11_22_33'}]};
  if(mode==='lost')view.job=null;
  if(mode==='reassigned')view.job.id='8';
  if(mode==='wrongItem')view.items[0].option_value='4kg × 1개';
  let verified=0,opened=0,reads=0;
  const c=vm.createContext({URL,importScripts(){},chrome:{runtime:{onMessage:{addListener(){}}},storage:{local:{get:async()=>({'prepared-7':['login','opening','checkout','hold','review'].includes(mode)?mode:undefined})}},tabs:{create(){opened++;throw Error()},query:async({url})=>url.includes('biz.glomart.kr')?[{id:1}]:mode==='duplicate'?[{},{}]:[{id:2,url:'https://checkout.coupang.com/direct/checkout/'+(mode==='changed'?++reads:123)}]}}});
  vm.runInContext(fs.readFileSync(dir+'worker.js','utf8'),c);
  c.remembered=async()=>true;c.profileKey=x=>x.id;
  c.inject=async(id,fn,k)=>fn===c.displayWatch?k:k==='view'?view:{orders:[{order_no:order,mall_code:'CPKR',total_payment_price:29280,products:[line]}]};
  c.finishDirect=async(center,id,p,v,amount,verify,review)=>{await verify();assert.equal(review,mode==='review');verified++};
  if(mode==='review')await c.addressOnly({order,amount:29280,profile:p,center:1,line});
  const note=await c.addressOnly({order,amount:29280,profile:p,center:1,line,resumeJob:'7'});
  assert.equal(opened,0);assert.equal(verified,['missing','login','opening','checkout','review'].includes(mode)?1:0,mode+' '+note);
 }
});

test('explicit review preserves the marker and does not touch an open form',async()=>{
 let writes=0,changes=0;
 const c=vm.createContext({chrome:{storage:{local:{set(){writes++}}},scripting:{executeScript:async()=>[{frameId:1,documentId:'a',result:'/addressbook/new'}]}},displayWatch(){},remembered:async()=>true,inject:async(id,fn,arg,op)=>{if(op==='change')changes++;return id===1?arg:{cost:24400}}});
 vm.runInContext(fs.readFileSync(dir+'direct.js','utf8'),c);
 const result=await c.finishDirect(1,2,{}, {job:{id:7},items:[{pi_ii_vi:'11_22_33'}]},29280,async()=>{},true);
 assert.match(result,/이미 열린/);assert.equal(writes+changes,0);
});

test('address edit requires the exact pinned path and never selects a default or deletes',async()=>{
 let clicks=0;
 const location={origin:'https://id.coupang.com',pathname:'/addressbook/picker'};
 const row={innerText:'test 010-0000-0000'};
 const b={innerText:'수정',getClientRects:()=>[1],parentElement:row,closest:()=>null,click(){clicks++}};
 const c=vm.createContext({URL,location,document:{querySelectorAll:()=>[b,{...b,innerText:'삭제'},{...b,innerText:'선택'}]}});
 vm.runInContext(fs.readFileSync(dir+'direct.js','utf8'),c);
 const selection={i:0,phone:'010-0000-0000'};
 c.editSlot({...selection,phone:'010-0000-0001'});
 row.innerText+=' 기본 배송지';c.editSlot(selection);assert.equal(clicks,0);
 row.innerText='test 010-0000-0000';c.editSlot(selection);assert.equal(clicks,1);
 location.pathname='/addressbook/12/edit';
 assert.equal(c.addressPickerCheck('/addressbook/13/edit').form,false);
 assert.equal(c.addressPickerCheck('/addressbook/12/edit').form,true);
 location.href=location.origin+location.pathname;
 vm.runInContext(fs.readFileSync(dir+'prepare.js','utf8'),c);
 assert.match((await c.prepare({mall:'CPKR',delivery:{},slotId:'13'})).message,/번호 불일치/);
});
test('separate gram pack requires selected count, ordinary price, quantity and free shipping',()=>{
 const src=fs.readFileSync(dir+'worker.js','utf8');
 const name='닭조림 2kg (500*4팩)',option='500g × 4개';
 const body=name+' 와우 가입 쿠폰할인가 0원 일반판매가 34% 22,900원 14,900원 (100g당 745원) 무료배송 개당 중량 × 수량: '+option+' 1 수량빼기 수량더하기 장바구니 담기';
 const ctx=vm.createContext({URL,location:{href:'https://www.coupang.com/vp/products/11?itemId=22&vendorItemId=33'},getComputedStyle:()=>({visibility:'visible'}),document:{body:{innerText:body},querySelectorAll:()=>[{innerText:name,value:'1',getClientRects:()=>[1]}]}});
 vm.runInContext(src.slice(src.indexOf('function weightQuote('),src.indexOf('async function absentFromOrders')),ctx);
 const cost=()=>ctx.weightQuote({product:'11',id:'22',vendor:'33',quantity:1},{name,option}).cost;
 assert.equal(cost(),14900);
 for(const text of [body.replace('4개','3개'),body.replace('무료배송','유료배송'),body.replace('일반판매가','쿠폰가'),body.replace('무료배송','무료배송 품절')]){
  ctx.document.body.innerText=text;assert.equal(cost(),undefined);
 }
});
test('checkout accepts reversed pack label only with identical weight and count',()=>{
 const ctx=vm.createContext({URL,location:{href:'https://checkout.coupang.com/direct/checkout/123?item%5B%5D=33%3A1'},document:{body:{}}});
 vm.runInContext(fs.readFileSync(dir+'direct.js','utf8'),ctx);
 const p={vendor:'33',name:'닭조림',option:'500g × 4개',quantity:1,amount:17880,cost:14900};
 const check=label=>{
  ctx.document.body.innerText='주문/결제\n닭조림, '+label+'\n수량 1개 / 무료배송\n총 결제 금액\n14,900원';
  return ctx.directPage(p,'verify');
 };
 assert.equal(check('4개, 500g').cost,14900);
 for(const label of ['2kg, 1개','3개, 500g','4개, 400g'])assert.ok(check(label).error);
});
