'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function setup(){
 const ctx=vm.createContext({window:{},document:{body:{innerText:'장바구니에 담은 상품이 없습니다.'}},location:new URL('https://cart.coupang.com/cartView.pang')});
 for(const file of ['CPKR_CART.js','prepare.js','multi.js'])vm.runInContext(fs.readFileSync('auto-order-client/pc-runner/manual/extension/'+file,'utf8'),ctx);
 return ctx;
}
const order={stage:'PENDING',total_payment_price:121100,mall_code:'CPKR',products:[1,2,3,4].map(i=>({pi_ii_vi:'10000_20000_3000'+i,name:'test',mall:'CPKR',quantity:i}))};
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

