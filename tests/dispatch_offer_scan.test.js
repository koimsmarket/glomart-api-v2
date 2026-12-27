'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const folder='auto-order-client/pc-runner/manual/extension/';
function fixture(n,size=120){
 return {group:'7958974',item:String(n),vendor:'9'+n,title:'신라면 '+size+'g, '+n+'개',
  details:['개당 중량: '+size+'g','포장형태: 봉지','쿠팡상품번호: 7958974 - '+n],
  section:'20개\n4,000원\n30개\n22,180원\n40개\n19,520원 쿠폰할인\n40개 사면 13,680원 절약\n50개\n23,000원\n60개\n1,000원 웰컴백 쿠폰'};
}
test('automatic scan selects only the larger cheaper option in the same background tab and restores the original',async()=>{
 for(const scenario of ['match','different','cancel','navigation','incomplete']){
  const actions=[];
  let selected=false,restored=false;
  const url='https://www.coupang.com/vp/products/7958974?itemId=30&vendorItemId=930';
  const chrome={tabs:{
   get:async id=>({url:selected?url.replaceAll('30','40'):url,active:false,status:'complete'}),
   update:async(id,opts)=>{assert.equal(id,1);assert.equal(opts.url,url);actions.push('restore');selected=false;restored=true;},
   create:async()=>assert.fail('extra tab')
  },scripting:{executeScript:async({target,func,args})=>{
   if(func.name==='selectPack'){
    assert.equal(target.tabId,1);assert.equal(args[3],40);
    actions.push('choose40');selected=true;return [{result:true}];
   }
   assert.equal(func.name,'readCoupangOffers');
   if(target.tabId===1&&selected)return [{result:scenario==='incomplete'?null:fixture(40,scenario==='different'?100:120)}];
   return [{result:fixture(restored&&scenario==='navigation'?50:30)}];
  }}};
  const c=vm.createContext({URL,chrome,setTimeout:fn=>fn()});
  for(const f of ['offer_rules','offer_scan'])vm.runInContext(fs.readFileSync(folder+f+'.js','utf8'),c);
  const run=()=>c.scanPacks(1,{product:'7958974',id:'30',vendor:'930',quantity:1},async()=>{if(restored&&scenario==='cancel')throw Error('cancelled');});
  if(scenario==='navigation')await assert.rejects(run,/복구 실패/);
  else if(scenario==='cancel')await assert.rejects(run,/cancelled/);
  else {
   const result=await run();
   assert.equal(result.includes('2,660원'),scenario==='match');
   if(scenario==='incomplete'){
    assert.match(result,/비교 보류.*40개 상세 검증/);
    assert.doesNotMatch(result,/후보가 없습니다/);
   }
  }
  assert.deepEqual(actions,['choose40','restore']);
 }
});
