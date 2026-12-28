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
