'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function setup(){
 const ctx=vm.createContext({URL,window:{},document:{body:{innerText:'장바구니에 담은 상품이 없습니다.'}},location:new URL('https://cart.coupang.com/cartView.pang')});
 for(const file of ['CPKR_CART.js','prepare.js','multi.js','direct.js','expense.js'])vm.runInContext(fs.readFileSync('auto-order-client/pc-runner/manual/extension/'+file,'utf8'),ctx);
 return ctx;
}
test('cart checkout must keep all four seller ids, quantities, checkout and exact amount',()=>{
 const c=setup(),lines=c.multiSpecs(order);
 const url='https://checkout.coupang.com/cart/checkout/100?item%5B%5D='+lines.map(x=>x.vendor+':'+x.quantity).reverse().join('%2C');
 c.location=new URL(url);
 c.document.body.innerText=['주문/결제',...lines.map(x=>'수량 '+x.quantity+'개 / 무료배송'),'총 결제 금액','91,190원'].join('\n');
 const spec={cart:{url,lines},amount:121100,cost:91190};
 assert.equal(c.directPage(spec,'verify').cost,91190);
 for(const patch of [{cost:91191},{amount:91189},{cart:{url,lines:lines.slice(1)}},{cart:{url,lines:[...lines.slice(1),lines[1]]}}])
  assert.ok(c.directPage({...spec,...patch},'verify').error);
 c.location=new URL(url.replace('30001','30005'));
 assert.ok(c.directPage({...spec,cart:{url:c.location.href,lines}},'verify').error);
});
const order={stage:'PENDING',total_payment_price:121100,mall_code:'CPKR',products:[1,2,3,4].map(i=>({pi_ii_vi:'10000_20000_3000'+i,name:'test',link_source:'fallback',mall:'CPKR',quantity:i}))};
test('multi payment is bound to configured profile without fallback',()=>{
 const c=setup(),p={id:'1'},card={preferred:'CARD',card_profile:'1',issuer:'하나',last4:'1234'};
 assert.equal(c.multiPayment(card,p),card);
 for(const x of [null,{}, {...card,last4:''},{...card,card_profile:2},{preferred:'MONEY',money_profile:2}])
  assert.throws(()=>c.multiPayment(x,p));
});
test('four-line dry run uses only the assigned delivery, business receipt and a new unsaved address',async()=>{
 for(const mode of ['open','code','card','changed','noCertificate','noEntry']){
  const c=setup(),p={id:'1',mall:'CPKR'},steps=[],url='https://checkout.coupang.com/cart/checkout/123';
  const row={...order,order_no:'test',assigned_shop:'shop',operator_id:'runner'},lines=c.multiSpecs(row);
  let frame='',reads=0;
  Object.assign(c,{request(){},displayFollowing(){},delay:async()=>{},profileKey:x=>x.id,remembered:async()=>true,
   chrome:{tabs:{get:async()=>({url})},scripting:{executeScript:async({target,func,args})=>{
    if(target.allFrames)return frame?[{frameId:1,documentId:'doc',result:frame}]:[];
    let result;
    if(func===c.addressPicker){frame='/addressbook/new';result={opened:true};steps.push('new')}
    else if(func===c.addressPickerCheck)result={form:true};
    else if(func===c.prepare){assert.equal(args[0].delivery.receiver_name,'test');steps.push('address');result={ok:true}}
    else if(args.length){steps.push(args[0].mode);result={ok:true,access:mode!=='noEntry'}}
    else result={ready:true};
    return [{result}];
   }}},
   inject:async(id,fn,a,b)=>{
    if(fn===c.request){
     if(a==='view')return {payment:mode==='card'?{preferred:'CARD',card_profile:'1',issuer:'하나',last4:'1234'}:{preferred:'MONEY',money_profile:'1'},shopRunner:true,profile:p,id:'runner',shop:'shop',job:{id:9,state:'CHECKING'}};
     if(a==='certificateStatus')return {certificate:mode==='noCertificate'?null:{registration:'1234567891'}};
     assert.equal(a,'prepareNext');assert.equal(b.lines.length,4);assert.equal(b.multiPreview,true);
     return {revision:'r',margin:0,delivery:{receiver_name:mode==='changed'&&reads++?'other':'test',phone:'test',receiver_address1:'test',delivery_memo:'문 앞',entry:mode==='code'?{mode,code:'test'}:null}};
    }
    if(fn===c.directPage){if(b==='change')frame='/addressbook/picker';return {cost:91190}}
    if(fn===c.displayFollowing)return true;
    if(fn===c.selectCorporate){steps.push('card');return {ok:true}}
    if(fn===c.moneyOnly){steps.push('money');return {note:'쿠페이머니 선택됨'}}
    if(fn===c.applyExpense){steps.push('receipt');return {ok:true,note:'지출증빙 신청 선택 확인'}}
    return {ok:true};
   }});
  const run=c.multiCheckout(1,2,p,row,lines,url,91190,async()=>{});
  if(mode==='card'){await run;assert.deepEqual(steps,['card','new','address','open'])}
  else if(['open','code'].includes(mode)){
   await run;assert.deepEqual(steps,['money','receipt','new','address',mode]);
  }else{
   await assert.rejects(run);
   if(mode!=='noEntry')assert.deepEqual(steps,[]);
  }
 }
});
test('multi requires unique assigned supplier lines before any cart action',()=>{
 const ctx=setup();
 assert.equal(ctx.multiSpecs(order).length,4);
 for(const patch of [{stage:'CS'},{stage:'DONE'},{mall_order_no:'1'},{products:order.products.slice(0,1)},{products:[...order.products,order.products[0]]},{total_payment_price:0}])assert.throws(()=>ctx.multiSpecs({...order,...patch}));
});
test('cart must be explicitly empty or match all lines before checkout or cleanup',async()=>{
 const c=setup(),m=c.window.CPKR_CART,ls=c.multiSpecs(order);
 let rows=[],deleted=false;
 m.snapshot=()=>rows;m.clearAll=()=>{deleted=true};
 assert.ok((await c.multiCartPage('scan',[],0)).empty);
 c.document.body.innerText='loading';
 assert.ok((await c.multiCartPage('scan',[],0)).error);
 rows=ls.map((l,i)=>({...m.orderIdentity(l),quantity:l.quantity,row_id:'item_'+i}));
 assert.ok((await c.multiCartPage('verify',ls,0)).ok);
 rows[2].quantity++;
 assert.ok((await c.multiCartPage('checkout',ls,121100)).error);
 assert.ok((await c.multiCartPage('clear',ls,0)).error);
 assert.equal(deleted,false);
});
test('catalog alias requires exact seller option, matching title and every option including pack size',async()=>{
 const c=setup(),m=c.window.CPKR_CART,ls=c.multiSpecs(order);
 ls[0].name='빙그레 바나나맛 우유';ls[0].option='바나나우유 × 240ml × 1개';
 const rows=ls.map((l,i)=>({...m.orderIdentity(l),quantity:l.quantity,row_id:'item_'+i}));
 rows[0].pid='99999';m.snapshot=()=>rows;
 const a={innerText:'바나나우유(단지) 240ML빙그레 옵션: 바나나우유, 1개, 240ml'};
 c.document.getElementById=()=>({querySelector:()=>a});
 assert.ok((await c.multiCartPage('verify',ls,0)).ok);
 a.innerText=a.innerText.replace('240ml','200ml');
 assert.ok((await c.multiCartPage('verify',ls,0)).error);
});

test('multi waits only for owned cart transitions and fails closed on changed tabs',async()=>{
 const c=setup(),cart=c.location.href,checkout='https://checkout.coupang.com/direct/checkout/123';
 let t={status:'loading',url:cart,pendingUrl:checkout},slot=15;
 c.chrome={tabs:{get:async()=>t},storage:{session:{get:async k=>({[k]:{id:slot}})}}};
 c.delay=async()=>{t={status:'complete',url:checkout}};
 await assert.rejects(c.multiReady(15,cart,false),/주소 변경/);
 assert.equal(await c.multiReady(15,cart,true),checkout);
 for(const change of [{active:true},{pinned:true},{pendingUrl:'https://example.org/'},{url:'https://checkout.coupang.com.example.org/'}]){
  t={status:'complete',url:cart,...change};
  await assert.rejects(c.multiReady(15,cart,true),/작업 탭/);
 }
 t={status:'complete',url:cart};slot=16;
 await assert.rejects(c.multiReady(15,cart,true),/연결 변경/);
 slot=15;t.status='loading';c.delay=async()=>{};
 await assert.rejects(c.multiReady(15,cart,true),/전환 지연/);
});
test('ordinary purchase only when the non-membership total matches',()=>{
 const c=setup(),d=c.document;
 let clicks=0;
 d.body.innerText='잠깐, 와우로 더 할인받을 수 있어요 와우쿠폰할인 적용';
 d.getElementById=()=>({innerText:'91,190원'});
 const btn={innerText:'바로구매',parentElement:{innerText:'와우할인 없이 구매 91,190원 바로구매'},children:[],getClientRects:()=>[1],closest:()=>null,click:()=>clicks++};
 d.querySelectorAll=()=>[btn];
 c.multiRegular(72190);assert.equal(clicks,0);
 c.multiRegular(91190);assert.equal(clicks,1);
 btn.parentElement.innerText='와우쿠폰할인 적용 91,190원 바로구매';
 c.multiRegular(91190);assert.equal(clicks,1);
});
test('full batch verification requires correct quantities, checked items and in-budget total',async()=>{
 const c=setup(),m=c.window.CPKR_CART,ls=c.multiSpecs(order);
 const rows=ls.map((l,i)=>({...m.orderIdentity(l),quantity:l.quantity,row_id:'item_'+i}));
 m.snapshot=()=>rows;
 let clicks=0;
 c.document.querySelectorAll=()=>[{getClientRects:()=>[1],innerText:'총 4개 상품 구매하기',click:()=>clicks++}];
 c.document.getElementById=id=>id==='finalOrderPrice'?{innerText:'91,190 원'}:{querySelector:()=>({value:rows.find(x=>x.row_id===id).quantity})};
 assert.ok((await c.multiCartPage('checkout',ls,90000)).error);assert.equal(clicks,0);
 assert.equal((await c.multiCartPage('checkout',ls,121100)).total,91190);assert.equal(clicks,1);
});


test('multi uses exact search parameters, resolves sibling entry separately, never silently downgrades',()=>{
 const c=setup(),copy=structuredClone(order),item=copy.products[0];
 const url='https://www.coupang.com/vp/products/10000?itemId=20000&vendorItemId=30001&q=%ED%95%9C%26a&rank=5&searchId=ab%2Bcd';
 Object.assign(item,{product_url:url,link_source:'order'});
 assert.equal(c.multiSpecs(copy)[0].url,url);
 item.entry_only=true;item.product_url=url.replace('30001','90000');
 const spec=c.multiSpecs(copy)[0];
 assert.equal(spec.url,item.product_url);assert.equal(spec.entryOnly,true);assert.equal(spec.vendor,'30001');
 assert.equal(c.multiSpecs(copy)[1].url,'https://www.coupang.com/vp/products/10000?itemId=20000&vendorItemId=30002');
 item.product_url='';assert.throws(()=>c.multiSpecs(copy));
 item.product_url=url.replace('10000','10001');assert.throws(()=>c.multiSpecs(copy));
});
