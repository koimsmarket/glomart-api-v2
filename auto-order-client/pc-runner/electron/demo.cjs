const {productSpec}=require('../manual/extension/prepare');
const item={quantity:1,pi_ii_vi:'7958974_366125737_3000260905',
 product_url:'https://www.coupang.com/vp/products/7958974?itemId=366125737&vendorItemId=3000260905&q=신라면&searchId=fac49d262424416&sourceType=search&rank=3&itemsCount=35&searchRank=3&traceId=my2btdw5'};
const spec=productSpec('CPKR',item);
const delivery={receiver_name:'가상수령인',phone:'01000000000',receiver_address1:'테스트로 100',receiver_address2:'가상 101호',receiver_zipcode:'00000'};
const checkout='https://order.coupang.com/checkout/demo';
function fixture(url){
 const u=new URL(url);
 if(url===checkout)return '<h2>모의 주문서 · 전송 없음</h2><div data-product-id="7958974" data-item-id="366125737" data-vendor-item-id="3000260905" data-quantity="1">신라면 120g 30개 × 1</div><p id="totalPaymentAmount">22,180원</p><form>'+['recipientName','recipientCellphone','zip','address1','addressDetail'].map(n=>'<input name="'+n+'">').join('')+'</form>';
 if(u.pathname!=='/vp/products/7958974')throw Error('unknown fixture');
 const extra=u.searchParams.get('itemId')==='40001';
 return '<title>신라면 120g, '+(extra?40:30)+'개</title><h1>신라면 120g, '+(extra?40:30)+'개</h1><ul><li>개당 중량: 120g</li><li>종류: 봉지라면</li><li>쿠팡상품번호: 7958974-'+(extra?'40001':'366125737')+'</li></ul><section>총 수량 배송비 포함<div><span>30개</span><div>22,180원</div></div><div><span onclick="location.search=\'?itemId=40001&vendorItemId=40002\'">40개</span><div>19,520원 쿠폰할인</div></div>모든 옵션 보기</section><input name="quantity" value="2"><a href="https://login.coupang.com/login/logout.pang">로그아웃</a><button class="prod-buy-btn" type="button" onclick="setTimeout(()=>location.href=\''+checkout+'\',100)">주문서로 이동</button>';
}
module.exports={spec,delivery,checkout,fixture};
