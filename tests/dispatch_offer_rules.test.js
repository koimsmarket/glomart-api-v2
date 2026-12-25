'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {evaluate}=require('../auto-order-client/pc-runner/manual/extension/offer_rules');
function offer(n,price,size='120g',name='신라면',attr='포장형태: 봉지'){
 return {group:'7958974',item:String(n),vendor:'9'+n,title:name+' '+size+', '+n+'개',
  section:n+'개\n'+price+'원\n'+n+'개 사면 1,000원 절약',
  details:['개당 중량: '+size,attr,'쿠팡상품번호: 7958974 - '+n]};
}
const base=offer(30,'22,180'),more=offer(40,'19,520');
test('same size only, general coupon remains advisory, source unchanged',()=>{
 const b={...more,section:more.section+'\n쿠폰할인'};
 assert.deepEqual(evaluate(base,[b]),[{rule:'more_for_less',unit:'120g',from:30,to:40,extra:10,before:22180,after:19520,saving:2660,checkCoupon:true}]);
 assert.equal(base.title,'신라면 120g, 30개');
});
test('oil 200g x 5 never replaced by 2L x 1 or even 2L x 6, 250g x 6 or 200ml x 6',()=>{
 const oil=(n,size)=>offer(n,'45,000',size,'올리브유','포장형태: 병');
 const a=offer(5,'50,000','200g','올리브유','포장형태: 병');
 assert.deepEqual(evaluate(a,[oil(1,'2L'),oil(6,'2L'),oil(6,'250g'),oil(6,'200ml')]),[]);
 assert.equal(evaluate(a,[oil(6,'200g')]).length,1);
});
test('unverified or changed product, flavor, package, missing size, stale item and ambiguous price excluded',()=>{
 for(const b of [null,{...more,details:[]},{...more,details:more.details.slice(1)},{...more,item:'99'},
  {...more,group:'77'},offer(40,100,'120g','신라면 순한맛'),offer(40,100,'120g','신라면','포장형태: 컵'),
  offer(40,100,'100g'),{...more,details:['개당 중량: 110g',...more.details.slice(1)]},
  offer(40,0),offer(40,22180),offer(40,23000),offer(20,5000),
  ...['품절','웰컴백 쿠폰','1회 할인','첫 구매','20,000원'].map(tag=>({...more,section:more.section+'\n'+tag}))]){
  assert.deepEqual(evaluate(base,[b]),[]);
 }
 assert.deepEqual(evaluate({...base,section:base.section+'\n웰컴백 쿠폰'},[more]),[]);
});
