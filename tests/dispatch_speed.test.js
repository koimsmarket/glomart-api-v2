const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const worker=fs.readFileSync('auto-order-client/pc-runner/manual/extension/worker.js','utf8');
function setup(tab){
 const listeners=new Set();
 const onUpdated={addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)};
 const chrome={tabs:{onUpdated,get:async()=>tab}};
 const wait=vm.runInNewContext(worker.slice(worker.indexOf('async function waitForDispatchPage'),worker.indexOf('async function loaded(id)'))+';waitForDispatchPage',{chrome,setTimeout,clearTimeout});
 return {wait,listeners,emit:(id,t)=>listeners.forEach(fn=>fn(id,{},t))};
}
test('only the correct fully loaded tab wakes dispatch, no polling',async()=>{
 const {wait,listeners,emit}=setup({status:'complete',url:'old'});
 const ready=wait(1,t=>t.url==='new',1000);
 await Promise.resolve();
 emit(2,{status:'complete',url:'new'});
 emit(1,{status:'complete',url:'new',pendingUrl:'other'});
 emit(1,{status:'loading',url:'new'});
 assert.equal(listeners.size,1);
 emit(1,{status:'complete',url:'new'});
 await ready;
 assert.equal(listeners.size,0);
});
test('already loaded, rejected and timed out pages clean up listeners',async()=>{
 const {wait,listeners}=setup({status:'complete',url:'new'});
 await wait(1,t=>t.url==='new',100);
 await assert.rejects(wait(1,()=>{throw Error('mismatch')},100),/mismatch/);
 await assert.rejects(wait(1,()=>false,10),/지연/);
 assert.equal(listeners.size,0);
});

test('nested runner snapshots ignore property order but not changed values',()=>{
 const snap=vm.runInNewContext(worker.slice(worker.indexOf('function dispatchSnapshot'),worker.indexOf('async function previewPair'))+';dispatchSnapshot');
 assert.equal(snap({item:{a:1,b:2}}),snap({item:{b:2,a:1}}));
 assert.notEqual(snap({item:{a:1,b:2}}),snap({item:{b:3,a:1}}));
});
test('retain original tracking parameters only for matched orders',()=>{
 const link=vm.runInNewContext(worker.slice(worker.indexOf('function trackingLink'),worker.indexOf('async function lookupShipment'))+';trackingLink',{URL});
 const url='https://mc.coupang.com/ssr/desktop/shiptrack?vendorItemIds=124&orderId=456&invoiceNumber=123456789&context=store';
 assert.equal(link(url,{vendor:'456',item:'124'}),url);
 assert.equal(link(url,{vendor:'457',item:'124'}),undefined);
});

test('HTTP single and paired reservations match only when order fields agree',()=>{
 const {dispatchReservation:read,dispatchSnapshot:snap}=vm.runInNewContext(worker.slice(worker.indexOf('function dispatchReservation'),worker.indexOf('async function previewPair'))+';({dispatchReservation,dispatchSnapshot})');
 const reservation={revision:'v1',item:{quantity:1},delivery:{phone:'123'},margin:0,work:9};
 const single={...reservation,ok:true},pair={ok:true,current:{},reservation};
 assert.notEqual(snap(pair.reservation),snap(single));
 assert.equal(snap(read(pair)),snap(single));
 assert.equal(read(single),single);
 assert.throws(()=>read({...pair,ok:false}));
 for(const patch of [{work:10},{delivery:{phone:'456'}},{revision:'v2'},{margin:100},{item:{quantity:2}}])
  assert.notEqual(snap(read({...pair,reservation:{...reservation,...patch}})),snap(single));
});

test('restart only resumes one locally marked matching pending order and never opens checkout',async()=>{
 const key='preview-resume:7:order:revision';
 const o={order_no:'order',products:[{pi_ii_vi:'1_2_3'}],mall_code:'CPKR',assigned_shop:'s',operator_id:'u',total_payment_price:123};
 const tab={url:'https://checkout.coupang.com/direct/checkout/123456789?item%5B%5D=3%3A1'};
 let tabs=[tab],orders=[o],marker='checkout',resumes=0;
 const view={shopRunner:true,id:'u',shop:'s',job:{id:'j',state:'CHECKING'},profile:{id:7,mall:'CPKR'},payment:{preferred:'MONEY',money_profile:7}};
 const c={URL,previewCheckouts:async()=>tabs,chrome:{storage:{local:{getKeys:async()=>[key],get:async()=>({[key]:marker}),set:async row=>marker=row[key]}}},
  displayReview(){},displayDispatchTiming(){},request(){},
  inject:async(id,f,action,b)=>{
   if(action==='view')return view;
   if(action==='orders')return {orders};
   if(action==='prepareNext'){assert.equal(b.reserved,true);assert.equal(b.order,'order');assert.equal(b.revision,'revision');return {item:o.products[0]};}
  },resumePreview:async()=>{resumes++;return {ready:true,applied:true}}};
 const resume=vm.runInNewContext(worker.slice(worker.indexOf('async function recoverAutoCheckout'),worker.indexOf('async function resumePreview'))+';recoverAutoCheckout',c);
 tabs=[];await resume(1);tabs=[tab,tab];await resume(1);tabs=[tab];orders=[o,o];await resume(1);
 orders=[{...o,operator_id:'other'}];await resume(1);assert.equal(resumes,0);
 orders=[o];await resume(1);await resume(1);assert.equal(resumes,1);assert.equal(marker,'applied');
});
