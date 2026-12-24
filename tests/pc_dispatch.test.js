'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {productSpec,prepare}=require('../auto-order-client/pc-runner/manual/extension/prepare');
const cp=productSpec('CPKR',{pi_ii_vi:'123_234_345',source_uid:'CPKR_123_234_345',quantity:2});
const ali=productSpec('ALKR',{source_uid:'ALKR_1234567',quantity:1});
class Field{
 constructor(v=''){this.data=v;this.type='text';this.isConnected=true;}
 get value(){return this.data;}
 set value(v){this.data=v;}
 getClientRects(){return [1];}
 dispatchEvent(){}
 closest(){return form;}
}
const elements=new Map();
const form={querySelectorAll(selector){for(const [s,el] of elements)if(selector.includes(s))return [el];return [];},querySelector(){return null;}};
global.HTMLInputElement=Field;
global.document=form;
global.getComputedStyle=()=>({visibility:'visible'});
test('reject ambiguous purchase identifiers and invalid quantities',()=>{
 assert.throws(()=>productSpec('CPKR',{pi_ii_vi:'1_2_3',source_uid:'CPKR_4_5_6',quantity:1}));
 assert.throws(()=>productSpec('CPKR',{pi_ii_vi:'1_2_3',quantity:0}));
 assert.throws(()=>productSpec('ALKR',{source_uid:'https://example.org',quantity:1}));
});
test('exact product, SKU and quantity, ambiguous options stop',async()=>{
 global.location=new URL(cp.url);
 const qty=new Field('1');
 elements.set('input[name="quantity"]',qty);
 assert.equal((await prepare(cp)).ok,true);
 assert.equal(qty.value,'2');
 global.location.searchParams.set('vendorItemId','999');
 assert.equal((await prepare(cp)).ok,false);
 global.location=new URL(ali.url);
 assert.equal((await prepare({...ali,option:'red'})).ok,false);
 assert.equal((await prepare(ali)).ok,true);
 assert.equal(qty.value,'1');
});
test('new shipping address only, no writes to existing addresses or wrong sites',async()=>{
 for(const mall of ['CPKR','ALKR']){
  const cp=mall==='CPKR';
  elements.clear();
  const keys=[cp?'#addressBookRecipient':'contactPerson',cp?'#addressBookCellphone':'mobileNo',cp?'#addressBookAddressDetail':'address2','address1','name="zip"'];
  for(const key of keys)elements.set(key,new Field());
  const spec={mall,delivery:{receiver_name:'Demo',phone:'01000000000',receiver_zipcode:'12345',receiver_address1:'Test Road 1',receiver_address2:'101'}};
  global.location=new URL('https://example.com/checkout');
  assert.equal((await prepare(spec)).ok,false);
  global.location=new URL(cp?'https://order.coupang.com/order/checkout':'https://www.aliexpress.com/p/trade/confirm.html');
  elements.get(keys[1]).value='other';
  assert.equal((await prepare(spec)).ok,false);
  assert.equal(elements.get(keys[0]).value,'');
  elements.get(keys[1]).value='';
  const result=await prepare(spec);
  assert.equal(result.ok,true,result.message);
  assert.deepEqual([...elements.values()].map(x=>x.value),['Demo','01000000000','101','Test Road 1','12345']);
 }
});

test('preserve order URL and allow changed item only for the same product and vendor',async()=>{
 const url='https://www.coupang.com/vp/products/7958974?itemId=29106215288&vendorItemId=72742507245&q=a%26b&rank=3';
 const row={product_url:url,pi_ii_vi:'7958974_1084656771_72742507245',quantity:1};
 const spec=productSpec('CPKR',row);
 assert.equal(spec.url,url);
 assert.equal(spec.id,'29106215288');
 for(const bad of [url.replace('7958974','1234'),url.replace('72742507245','1234'),url.replace('.com/','.com.example/'),url+'&itemId=123',url.replace('https:','http:')]){
  assert.throws(()=>productSpec('CPKR',{...row,product_url:bad}));
 }
 elements.clear();
 global.location=new URL(url);
 elements.set('input[name="quantity"]',new Field('1'));
 assert.equal((await prepare(spec)).ok,true);
 global.location.searchParams.set('itemId','1084656771');
 assert.equal((await prepare(spec)).ok,false);
});
