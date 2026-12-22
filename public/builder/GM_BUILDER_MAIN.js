(function(){
 'use strict';
 const languages=[["koKR","한국어","신라면 햇반 도시락김 참치캔 계란 삼겹살 포기김치 사과 고구마 만두 현미 두유 생수 화장지 세탁세제 주방세제 키친타월 물티슈 위생장갑"],
  ["enUS","영어","김스낵 불닭볶음면 초코파이 유자차 허니버터아몬드 떡볶이 바나나맛우유 약과 비빔면 김자반 고추장 김치 김밥김 마스크팩 선크림 핸드크림 여행용파우치 텀블러 샴푸"],
  ["zhCN","중국어간체","훠궈 마라탕 당면 두반장 건두부 양꼬치 흑초 라오간마 즈마장 청경채 쌀국수 만두 대파 소고기 물티슈 세탁세제 주방세제 전기밥솥 화장지"],
  ["viVN","베트남어","베트남쌀국수 라이스페이퍼 피쉬소스 느억맘 베트남커피 월남쌈 고수 쌀국수면 재스민쌀 숙주 코코넛밀크 냉동망고 삼겹살 바게트 세탁세제 주방세제 화장지 고무장갑 샴푸"],
  ["jaJP","일본어","조미김 김자반 약과 유자차 허니버터아몬드 떡볶이 김치 불닭볶음면 참기름 비빔면 초코파이 고추장 감자칩 마스크팩 핸드크림 립밤 선크림 여행용파우치 텀블러"],
  ["twTW","중국어번체","떡볶이 바나나맛우유 김스낵 허니버터칩 유자차 약과 김자반 라면 김치 만두 아몬드 초코파이 미역 마스크팩 수분크림 샴푸 선크림 핸드크림 립밤"],
  ["thTH","태국어","태국쌀 팟타이 똠얌 코코넛밀크 피쉬소스 스위트칠리소스 태국라면 재스민쌀 쌀국수 망고 새우 고수 숙주 물티슈 세탁세제 주방세제 화장지 수건 치약"],
  ["uzUZ","우즈베크어","우즈벡 양고기 장립종 바스마티 큐민 건포도 병아리콩 호두 해바라기유 토마토 당근 소고기 밀가루 요구르트 작업장갑 세탁세제 화장지 샴푸 주방세제"],
  ["neNP","네팔어","네팔 바스마티 렌틸콩 가람마살라 카레가루 병아리콩 홍차 강황가루 커민 고수 밀가루 감자 닭고기 버터 작업장갑 화장지 치약 세탁세제 전기밥솥"],
  ["kmKH","크메르어","캄보디아 향미쌀 피쉬소스 쌀국수 코코넛밀크 망고 장립종 고수 냉동새우 바나나 삼겹살 숙주 마늘 생수 고무장갑 주방세제 세탁세제 화장지 샴푸"],
  ["idID","인도네시아어","인도미 삼발소스 미고랭 코코넛밀크 인도네시아 나시고랭 땅콩버터 장립종 바나나 커피 칠리소스 계란 닭고기 두부 치약 샴푸 주방세제 세탁세제 화장지"],
  ["tlPH","필리핀어","필리핀망고 판싯 코코넛밀크 바나나케찹 콘비프 파인애플 참치캔 바나나 건망고 간장 식초 장립종 커피 우유 주방세제 세탁세제 화장지 키친타월 수건"],
  ["mnMN","몽골어","몽골 양고기 소고기 밀가루 버터 우유 치즈 홍차 감자 당근 양파 요구르트 만두 귀리 방한장갑 보온병 세탁세제 화장지 주방세제"],
  ["myMM","미얀마어","미얀마 쌀국수 장립종 홍차 땅콩 병아리콩 피쉬소스 양파 마늘 건새우 고춧가루 계란 참깨 바나나 작업장갑 전기밥솥 세탁세제 샴푸 화장지"],
  ["kkKZ","카자흐어","카자흐스탄 양고기 해바라기유 건포도 밀가루 홍차 소고기 호두 감자 장립종 버터 치즈 당근 우유 보온병 세탁세제 화장지 작업장갑 치약"],
  ["siLK","싱할라어","실론티 스리랑카 코코넛밀크 렌틸콩 카레가루 바스마티 고춧가루 강황가루 시나몬 홍차 참치캔 닭고기 바나나 감자 작업장갑 주방세제 샴푸 화장지 전기밥솥"],
  ["ruRU","러시아어","메밀 해바라기씨 사워크림 버터 홍차 소고기 감자 치즈 오트밀 꿀 만두 양배추 블루베리 우유 보온병 세탁세제 치약 주방세제 샴푸"],
  ["bnBD","벵골어","방글라데시 바스마티 렌틸콩 강황가루 가람마살라 겨자유 병아리콩 홍차 양파 감자 닭고기 마늘 생강 밀가루 작업장갑 화장지 세탁세제 전기밥솥 주방세제"],
  ["urPK","우르두어","파키스탄 바스마티 병아리콩 가람마살라 홍차 대추야자 렌틸콩 밀가루 양고기 커민 감자 토마토 우유 요구르트 작업장갑 세탁세제 화장지 주방세제 보온병"],
  ["loLA","라오어","찹쌀 피쉬소스 라오스 쌀국수 라이스페이퍼 고수 숙주 청양고추 마늘 망고 코코넛밀크 건새우 삼겹살 바나나 고무장갑 전기밥솥 주방세제 세탁세제 샴푸"],
  ["hiIN","힌디어","인도커리 바스마티 가람마살라 병아리콩 강황가루 렌틸콩 홍차 커민 버터 우유 토마토 양파 밀가루 요거트 보온병 세탁세제 주방세제 샴푸 화장지"],
  ["trTR","튀르키예어","튀르키예 터키커피 올리브유 홍차 헤이즐넛 피스타치오 요구르트 토마토 병아리콩 렌틸콩 치즈 꿀 약과 김스낵 텀블러 핸드크림 수건 마스크팩 치약"],
  ["faIR","페르시아어","이란 사프란 피스타치오 대추야자 바스마티 건포도 호두 홍차 오이 토마토 양고기 꿀 요거트 유자차 텀블러 샴푸 수건 보온병 핸드크림"],
  ["esES","스페인어","김스낵 초코파이 떡볶이 유자차 불닭볶음면 허니버터칩 약과 감자칩 김치 고추장 도시락김 녹차 아몬드 망고 선크림 립밤 마스크팩 여행용파우치 텀블러"],
  ["frFR","프랑스어","약과 녹차 유자차 김자반 참기름 고추장 초코파이 김스낵 꿀 아몬드 현미차 미역 떡볶이 김치 핸드크림 마스크팩 수분크림 선크림 텀블러"]];
 const box=document.getElementById('gmMainDisplay');
 const field=k=>box.querySelector('[name="'+k+'"]');
 const status=box.querySelector('output'),body=box.querySelector('tbody');
 const selected=box.querySelector('#gmMainSelected'),terms=box.querySelector('#gmMainTerms');
 const lang=field('language'),term=field('term'),uid=field('uid'),rank=field('position');
 for(const [code,name] of languages)lang.add(new Option(name+' · '+code.slice(2),code));
 lang.add(new Option('전체 언어 공통',''));
 for(let i=1;i<=9;i++)rank.add(new Option(i+'위',i));
 let writing=false,active=null,menuRequest=0,category='',page=0;
 const pathBox=box.querySelector('#gmMainPath'),levels=box.querySelector('#gmMainLevels');
 const mode=field('mode'),pager=box.querySelector('#gmMainPager');
 const chosen=[],branches=new Map();
 function resetSelection(){
  uid.value='';selected.textContent='';rank.value='1';
  body.querySelector('.selected')?.classList.remove('selected');
 }
 function cancelRead(){
  if(active){active.abort();active=null;}
 }
 function clear(){
  cancelRead();page=0;pager.hidden=true;
  body.replaceChildren();resetSelection();
  status.textContent=category?'하위 분류를 포함합니다. 상품 검색을 누르세요.':'카테고리를 선택하거나 검색어를 입력하세요.';
 }
 function showPath(){
  category=chosen.at(-1)?.gm_code||'';
  pathBox.textContent=chosen.map(x=>x.name_ko).join(' › ')||'전체 카테고리';
 }
 async function branch(parent){
  const seq=++menuRequest;
  const note=box.querySelector('#gmMainMenuNote');
  note.replaceChildren();
  if(parent&&!parent.has_children)return;
  const code=parent?.gm_code||'';
  try{
   let items=branches.get(code);
   if(!items){
    note.textContent='분류 조회 중…';
    const q=new URLSearchParams({lang:'ko',levels:'1',gm_source:'builder_main',parent_code:code});
    const res=await fetch('/api/gm/category/menu?'+q,{signal:AbortSignal.timeout(15000)});
    const data=await res.json();
    if(!res.ok||!data.ok||!Array.isArray(data.items))throw Error();
    items=data.items;branches.set(code,items);
   }
   if(seq!==menuRequest)return;
   note.replaceChildren();
   if(!items.length)return;
   const level=chosen.length,select=document.createElement('select');
   select.setAttribute('aria-label','카테고리 '+(level+1)+'단계');
   select.add(new Option(level?'하위 전체':'전체 카테고리',''));
   for(const x of items)select.add(new Option(x.name_ko||x.name,x.gm_code));
   select.onchange=()=>{
    chosen.length=level;
    while(select.nextElementSibling)select.nextElementSibling.remove();
    const item=items.find(x=>x.gm_code===select.value);
    if(item)chosen.push(item);
    showPath();clear();
    if(item){branch(item);if(!item.has_children)run('search');}
    else{menuRequest++;note.replaceChildren();}
   };
   select.disabled=writing;levels.append(select);
  }catch(e){
   if(seq!==menuRequest)return;
   const retry=document.createElement('button');retry.type='button';retry.textContent='분류 다시 불러오기';
   retry.onclick=()=>branch(parent);note.replaceChildren(retry);
  }
 }
 box.querySelector('#gmMainReset').onclick=()=>{
  chosen.length=0;levels.replaceChildren();term.value='';mode.value='keyword';showPath();clear();branch();
 };
 box.querySelector('#gmMainMenu').ontoggle=e=>{
  if(e.target.open&&!levels.children.length)branch();
 };
 function suggestions(){
  terms.replaceChildren();clear();term.value='';mode.value='keyword';
  const item=languages.find(x=>x[0]===lang.value);
  if(!item)return;
  for(const word of item[2].split(' ')){
   const button=document.createElement('button');
   button.type='button';button.textContent=word;
   button.onclick=()=>{mode.value='keyword';term.value=word;run('search');};
   terms.append(button);
  }
 }
 lang.onchange=suggestions;
 for(const key of ['shop','section'])field(key).oninput=clear;
 uid.oninput=()=>{selected.textContent='';body.querySelector('.selected')?.classList.remove('selected');};
 term.oninput=clear;mode.onchange=clear;
 term.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();run('search');}};
 box.addEventListener('click',e=>{if(e.target.dataset.action)run(e.target.dataset.action);});
 pager.querySelector('[name=prev]').onclick=()=>run('search',page-1);
 pager.querySelector('[name=next]').onclick=()=>run('search',page+1);
 suggestions();
 async function run(action,target=0){
  if(writing||target<0)return;
  const data={action,market:lang.value.slice(2),lang:lang.value.slice(0,2),shop:field('shop').value.trim(),
   section:field('section').value,uid:uid.value.trim(),position:Number(rank.value),term:term.value.trim(),
   category,mode:mode.value,offset:target*50};
  const reading=action==='list'||action==='search';
  if(!reading&&!data.uid){status.textContent='상품을 선택하세요.';return;}
  if(action==='search'&&!data.term&&!category){status.textContent='카테고리를 선택하거나 검색어를 입력하세요.';return;}
  cancelRead();
  const controller=reading?new AbortController():null;
  active=controller;writing=!reading;
  const controls=()=>box.querySelectorAll('input,button,select');
  let seconds=0,timer;
  if(reading){
   body.replaceChildren();resetSelection();pager.hidden=true;
   const label=action==='list'?'후보·지정 목록':(data.term||pathBox.textContent);
   status.textContent=label+' 조회 중…';
   timer=setInterval(()=>{
    status.textContent=label+' 조회 중 · '+(++seconds)+'초';
    if(seconds>=45)controller.abort();
   },1000);
   controller.signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
  }else{
   controls().forEach(x=>x.disabled=true);
   status.textContent='관리자 인증 및 반영 중…';
  }
  try{
   const res=await fetch('/api/gm/builder/main-display'+(reading?'/query':''),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:controller?.signal});
   const out=await res.json();
   if(reading&&active!==controller)return;
   if(res.status===409)throw Error('이미 지정한 순위입니다. 후보·지정 목록에서 기존 상품을 해제하거나 다른 순위를 선택하세요.');
   if(!out.ok)throw Error([401,403].includes(res.status)?'관리자 인증을 확인하세요.':res.status===400?(reading?'검색 조건과 샵을 확인하세요.':'상품의 판매 상태, 샵, 상품 UID와 순위를 확인하세요.'):'진열 DB 상태를 확인하세요.');
   body.replaceChildren();resetSelection();
   for(const x of out.rows){
    const tr=body.insertRow(),button=document.createElement('button');
    button.type='button';button.textContent=x.product_uid;
    button.onclick=()=>{
     resetSelection();tr.classList.add('selected');uid.value=x.product_uid;
     rank.value=String(x.position>=1&&x.position<=9?x.position:1);
     selected.textContent=x.product_name;rank.focus();
    };
    tr.insertCell().append(button);
    const name=tr.insertCell();name.textContent=x.product_name;
    if(x.localized&&x.localized!==x.product_name){
     const label=document.createElement('small');label.textContent=x.localized;name.append(document.createElement('br'),label);
    }
    for(const value of [Number(x.normal_price).toLocaleString('ko-KR')+'원',x.last_seen_at?new Date(x.last_seen_at).toLocaleDateString('ko-KR'):'—',
     x.soldout_yn==='Y'?'품절':x.sale_status==='active'?'판매 중':x.sale_status,x.exposures||0,x.recent||0,x.total||0,
     x.enabled==null?'자동':x.enabled?'지정 '+x.position+'위':'제외'])tr.insertCell().textContent=value;
   }
   if(action==='search'){
    page=target;
    pager.hidden=!target&&!out.more;
    field('prev').disabled=!target;field('next').disabled=!out.more;
    status.textContent=out.rows.length?
     (target*50+1)+'–'+(target*50+out.rows.length)+'번째 상품'+(out.more?' · 다음 페이지 있음':' · 마지막 페이지'):
     '일치하는 상품이 없습니다. 상위 카테고리를 선택하거나 검색어를 바꿔 보세요.';
   }else{
    pager.hidden=true;
    status.textContent=(reading?'후보·지정 목록':'반영 완료 · 후보·지정 목록')+' '+out.rows.length+'건 (최대 300건)';
   }
   body.parentElement.parentElement.scrollTop=0;
  }catch(err){
   if(!reading||active===controller)status.textContent=controller?.signal.aborted?'조회 시간이 초과됐습니다. 검색 조건을 좁혀 다시 시도하세요.':err.message;
  }finally{
   clearInterval(timer);
   if(reading){if(active===controller)active=null;}
   else{writing=false;controls().forEach(x=>x.disabled=false);}
  }
 }
})();
