'use strict';
(()=>{
 const host=document.getElementById('dispatchBoard'),hq=host.dataset.role==='hq';
 const root=host.attachShadow({mode:'open'});
 function el(parent,tag,text='',cls=''){
  const n=document.createElement(tag);n.className=cls;n.textContent=text;parent.append(n);return n;
 }
 el(root,'style',`
 :host{display:block;min-width:0;margin:12px 0;color:#18334c;font:14px/1.5 system-ui,sans-serif}
 :host([hidden]),[hidden]{display:none!important}
 *{box-sizing:border-box}article{background:white;border:1px solid #dbe5ef;border-radius:12px;padding:16px}
 .row{display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin:10px 0}
 .title{font-size:18px;margin-right:auto}small{color:#536a80}button,select,input,a{font:inherit;color:inherit;background:white;border:1px solid #cedae6;border-radius:7px;padding:7px 11px;max-width:100%}
 button,summary,a{cursor:pointer}button:hover,a:hover{background:#edf5fd}button:disabled{opacity:.5;cursor:default}
 button[aria-pressed=true]{background:#145ba0;color:white;border-color:#145ba0}
 .danger{color:#a33617;background:#fff6ed;border-color:#f4c49d;font-weight:650}
 .yes{color:#08714a;font-weight:bold}.no{color:#996016}.muted{color:#667888}
 .scroll{overflow:auto;max-height:55vh;border:1px solid #e1e7ed;border-radius:8px}
 table{width:100%;font-size:13px;text-align:left;border-spacing:0}
 td,th{padding:9px 10px;white-space:nowrap;border-bottom:1px solid #e4eaf1;vertical-align:top}
 th{background:#edf4fb;position:sticky;top:0;z-index:1}tbody tr:hover{background:#f8fbfe}
 .order+.order{border-top:1px solid #dbe5ef}
 .order summary{display:grid;grid-template-columns:16px 1.45fr 2fr 1.25fr 1fr 1fr;align-items:center;gap:10px;padding:14px 12px;font-size:13px}
 .order summary::-webkit-details-marker{display:none}
 .order summary::before{content:'›';font-size:22px;color:#145ba0;text-align:center}
 .order[open] summary::before{transform:rotate(90deg)}
 .order summary:hover,.order[open] summary{background:#edf5fd}
 .order small{display:block;font-size:12px;font-weight:400;margin-top:3px}
 .order span,.order strong,dd{min-width:0;overflow-wrap:anywhere}
 .product strong{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
 .amount{text-align:right}.badge{display:inline-block;border-radius:6px;padding:4px 7px;background:#edf2f9;color:#195791}
 .badge.attention{background:#fff0eb;color:#a53315}.badge.yes{background:#e1f6ed;color:#086445}.badge.muted{background:#eee;color:#586674}
 .detail{padding:4px 16px 16px}.item{display:grid;grid-template-columns:1fr auto;gap:12px;padding:9px 0;border-top:1px solid #dee8f1}
 dl{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;background:#f5f8fb;padding:12px;border-radius:8px;margin:8px 0 0}
 dt{color:#526b85;font-size:12px}dd{margin:2px 0 0}
 @media(max-width:850px){
 .order summary{grid-template-columns:12px minmax(0,1fr) auto;gap:6px;padding:12px 8px}
 .order summary::before{grid-row:1/4}.product{grid-column:2/4;grid-row:2}.handler{grid-row:3;grid-column:2}
 .amount{grid-row:3;grid-column:3}.order summary>span:last-child{grid-column:3;grid-row:1;text-align:right}
 dl{grid-template-columns:repeat(2,minmax(0,1fr))}.detail{padding:4px 10px 10px}
 }
 .spacer{margin-left:auto}summary{font-weight:600}a{display:inline-block;padding:3px 7px;text-decoration:none;color:#145ba0}
 .empty{padding:20px;text-align:center;color:#586c80}input[type=search]{width:215px}
 @media(max-width:640px){article{padding:9px}button,select,input{padding:7px;font-size:13px}.title{width:100%}input[type=search]{width:100%}}
 `);
 const box=el(root,'article'),row=()=>el(box,'div','','row'),header=row();
 const title=el(header,'strong','자동주문 현황','title'),stamp=el(header,'small');
 let query={period:'today',state:'pending',section:'period',page:1,q:'',shop:''},ticket=0,active=hq,running=false;
 function button(parent,text,fn,cls=''){const b=el(parent,'button',text,cls);b.type='button';b.onclick=fn;return b}
 function set(patch){expanded.clear();list.scrollTop=0;Object.assign(query,{page:1},patch);load()}
 if(hq){const manage=el(header,'a','담당자 관리');manage.href='./dispatch_admin.html'}
 button(header,'새로고침',()=>load());
 const ledger=el(box,'details'),caption=el(ledger,'summary','결제 원장 · 쿠페이머니 / 계좌이체 / 카드');
 const tools=el(ledger,'div','','row'),account=el(tools,'select'),method=el(tools,'select'),term=el(tools,'input');
 account.setAttribute('aria-label','샵 · 담당자 · 쿠팡 ID');method.setAttribute('aria-label','결제수단');
 term.placeholder='발주번호 · 주문번호 · 쿠팡 주문번호';term.style.width='260px';term.type='search';
 const methods={'':'전체 수단',MONEY:'쿠페이머니',TRANSFER:'계좌이체',CARD:'카드'};
 for(const [v,label] of Object.entries(methods))el(method,'option',label).value=v;
 let pg=1,seq=0;
 const refreshLedger=()=>{pg=1;loadLedger()};
 button(tools,'원장 조회',refreshLedger);
 const msg=el(ledger,'small'),stats=el(ledger,'div','','row'),history=el(ledger,'div','','scroll'),nav=el(ledger,'div','','row');
 if(!hq){
  const sync=button(tools,'쿠팡 내역 동기화',()=>{});
  sync.id='gm-ledger-sync';
  sync.onclick=()=>{msg.textContent='발주 도우미에서 확인 중입니다. 응답이 없으면 도우미를 업데이트하세요.'};
  window.addEventListener('gm-ledger-result',e=>{if(active){msg.textContent=String(e.detail);refreshLedger()}});
  el(ledger,'small','전용 Chrome에서 쿠페이 사용내역을 열고 동기화하세요. 화면에 조회된 기간만 반영합니다.');
 }
 el(ledger,'small',' 계좌에서 머니로 같은 시각·금액이 이동한 건은 충전 후보로 표시하고 순지출에서 제외합니다. 잔액은 쿠페이머니 기준입니다.');
 
 async function loadLedger(){
  if(!active||!ledger.open)return;
  const rev=++seq;
  stats.replaceChildren();history.replaceChildren();nav.replaceChildren();
  try{
   const r=await fetch('/api/dispatch/'+(hq?'hqLedger':'ledger'),{method:'POST',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({wallet:account.value,method:method.value,q:term.value,page:pg})});
   if(!r.ok)throw Error();
   const data=await r.json();if(rev!==seq||!active)return;
   account.replaceChildren();
   for(const a of data.accounts)el(account,'option',[a.shop,a.member_id,a.login].join(' · ')).value=a.id;
   const w=data.accounts.find(x=>x.id===data.wallet);
   if(!w){el(stats,'span','동기화된 계정이 없습니다.');return}
   account.value=w.id;
   const {opening,movement,gaps}=data.money;
   el(stats,'b','최근 쿠페이 잔액 '+won(w.balance));
   if(opening!=null){
    const expected=Number(opening)+Number(movement);
    el(stats,'span','기초 '+won(opening)+' · 증감 '+won(movement)+' · 계산 '+won(expected));
    const good=!Number(gaps)&&expected===Number(w.balance);
    el(stats,'b',good?'잔액 일치':'거래 누락 또는 잔액 차이 확인',good?'yes':'danger');
   }else el(stats,'span','대조할 머니 거래 없음');
   el(stats,'small',w.checked+' 기준');
   const body=table(history,'일시 (한국)|수단|거래|입출금|거래 후 잔액|발주번호|발주 ID|주문번호|쿠팡 주문번호|출처');
   const labels={TOPUP:'충전',PAY:'결제',REFUND:'환불',CANCEL:'취소',WITHDRAW:'인출'};
   for(const x of data.rows){
    const tr=el(body,'tr');
    for(const v of [x.stamp,methods[x.method],x.funding?'충전 이체 후보':labels[x.kind],won(x.delta),x.remaining==null?'—':won(x.remaining),x.auto_order_no,x.job,x.order_no,x.vendor,x.source])el(tr,'td',v??'—');
   }
   const first=data.rows[0];
   el(nav,'b',(first?.total||0)+'건 · 순지출 '+won(first?.net||0));
   button(nav,'이전',()=>{pg--;loadLedger()}).disabled=pg<=1;
   el(nav,'span',pg+'쪽');
   button(nav,'다음',()=>{pg++;loadLedger()}).disabled=pg*100>=Number(first?.total||0);
  }catch{if(rev===seq){account.replaceChildren();el(stats,'span','원장 조회 실패 · 로그인 및 연결을 확인하세요.','danger')}}
 }
 account.onchange=method.onchange=refreshLedger;
 term.onkeydown=e=>{if(e.key==='Enter')refreshLedger()};
 ledger.ontoggle=refreshLedger;
 const dates=row(),choices=[],states=row(),alerts=row();
 const month=el(dates,'input');month.type='month';month.hidden=true;month.setAttribute('aria-label','조회 월');
 const today=()=>new Date(Date.now()+32400000).toISOString().slice(0,7);
 month.value=today();month.onchange=()=>{if(month.value)set({month:month.value})};
 function choice(parent,label,key,value,count){
  const b=button(parent,label,()=>set({section:'period',[key]:value,...(value==='month'?{month:month.value||today()}:{})}));
  choices.push({b,label,key,value,count});
 }
 for(const [k,t] of [['today','오늘'],['yesterday','어제'],['week','최근 7일'],['month','월별']])choice(dates,t,'period',k);
 dates.append(month);
 for(const [k,t,c] of [['pending','미발주','pending'],['done','발주완료','done'],['all','전체','total']])choice(states,t,'state',k,c);
 choice(alerts,'이전 미처리','section','earlier','earlier');choice(alerts,'취소 요청','section','cancel','cancel');
 const filter=row(),shops=el(filter,'select'),search=el(filter,'input');
 shops.setAttribute('aria-label','주관 또는 배정 샵');shops.onchange=()=>set({shop:shops.value});
 search.type='search';search.placeholder='주문번호 · 담당자 · 공급처';search.setAttribute('aria-label',search.placeholder);
 button(filter,'조회',()=>set({q:search.value.trim()}));search.onkeydown=e=>{if(e.key==='Enter')set({q:search.value.trim()})};
 button(filter,'기본 조회',()=>{search.value='';month.value=today();set({period:'today',state:'pending',section:'period',shop:'',q:''})});
 const info=el(box,'small'),list=el(box,'div','','scroll'),pages=row();
 const prev=button(pages,'이전',()=>set({page:query.page-1})),page=el(pages,'span'),next=button(pages,'다음',()=>set({page:query.page+1}));
 const live=el(box,'details');live.style.marginTop='14px';
 const summary=el(live,'summary'),people=el(live,'div','','scroll');
 if(!hq){
  const probe=button(live,'내 휴대폰 주문·취소 시험 알림',async()=>{
   probe.disabled=true;status.textContent='시험 알림 전송 중';
   try{
    const response=await fetch('/api/dispatch/pushProbe',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({test:true}),redirect:'error'});
    const d=await response.json();
    status.textContent=d.ok?'본사 + 더존샵 · '+d.results.map(r=>(r.kind==='paid'?'주문':'취소')+' '+r.sent+'대 ('+r.lang+')').join(' · ')+' 전송 접수':'권한 또는 1분 재시도 간격을 확인하세요.';
   }catch{status.textContent='전송 결과 확인 필요'}finally{probe.disabled=false}
  });
  const status=el(live,'small');probe.hidden=true;
  window.addEventListener('gm-board-ready',e=>{probe.hidden=e.detail!=='derzon'});
  window.addEventListener('gm-board-stop',()=>{probe.hidden=true;status.textContent=''});
 }
 el(live,'small','로그인은 유효한 발주 세션, 화면은 실행센터 실시간 연결, 실행기는 90초 이내 통신 기준입니다. 쿠팡 로그인 여부는 별도입니다.');
 const name=x=>x==='AG000001'?'더존샵 · '+x:x||'—';
 const won=x=>x==null?'—':Number(x).toLocaleString('ko-KR')+'원';
 function table(container,labels){
  const t=document.createElement('table'),tr=el(el(t,'thead'),'tr');
  labels.split('|').forEach(s=>el(tr,'th',s));
  container.replaceChildren(t);return el(t,'tbody');
 }
 function status(o){
  if(o.closed)return '취소·종료';if(o.cancel)return '취소 요청';if(o.done)return '발주완료';
  if(!o.paid)return '입금·결제 대기';if(o.job==='VERIFY')return '결제 확인 필요';
  if(o.manual_check&&o.work==='RUNNING')return '수동 확인 대기';
  if(o.hold_reason==='주문서 준비 중 · 결제 금지')return '주문서 준비 예약';
  if(o.waiting)return '공급처 결제 대기';if(o.held||o.work==='FAILED')return '발주 중단';
  if(o.job==='CHECKING'||o.work==='RUNNING')return '발주 진행';
  if(!o.operator)return '미배정';
  return '발주 대기';
 }
 const expanded=new Set();
 function render(d){
  pages.hidden=false;title.textContent='자동주문 · '+d.scope;
  stamp.textContent=new Date().toLocaleTimeString('ko-KR',{timeZone:'Asia/Seoul'})+' 갱신';
  month.hidden=query.period!=='month'||query.section!=='period';
  for(const {b,label,key,value,count} of choices){
   b.setAttribute('aria-pressed',String(query[key]===value&&(key==='section'||query.section==='period')));
   b.textContent=label+(count?' '+d[count]+'건':'');
   b.className=key==='section'&&+d[count]?'danger':'';
  }
  const codes=new Set([...d.shops,...d.people.map(p=>p.shop),query.shop].filter(Boolean));
  shops.replaceChildren(new Option('전체 샵',''),...[...codes].sort().map(c=>new Option(name(c),c)));shops.value=query.shop;
  info.textContent=(query.section==='earlier'?'오늘 이전 미발주':query.section==='cancel'?'전체 기간 취소 요청':'조회 기간 기준')+' · 주문일 오름차순 · 한국시간 · 발주서 '+d.matches+'건';
  const scrollTop=list.scrollTop,focus=root.activeElement,focused=focus?.closest('.order')?.dataset.key;
  const rowsFragment=document.createDocumentFragment();
  for(const o of d.orders||[]){
   const key=o.auto_order_no,items=o.items||[];
   const fold=el(rowsFragment,'details','','order');fold.dataset.key=key;
   const top=el(fold,'summary'),identity=el(top,'span');
   el(identity,'strong',o.order_no);el(identity,'small',o.ordered);
   const product=el(top,'span','','product');
   el(product,'strong',(items[0]?.[0]||'상품 확인 필요')+(items.length>1?' 외 '+(items.length-1)+'건':''));
   if(items.length)el(product,'small',[items[0][1],'주문 수량 '+items[0][2]].filter(Boolean).join(' · '));
   const handler=el(top,'span','','handler');
   el(handler,'span',name(o.sales));el(handler,'small',(o.manager?'본사 · ':'')+(o.operator||'미배정'));
   el(top,'strong',won(o.amount),'amount');
   const flags=el(top,'span');
   el(flags,'span',status(o),'badge '+(o.closed?'muted':o.cancel||o.held||o.job==='VERIFY'||o.work==='FAILED'?'attention':o.done?'yes':''));
   if(o.pending&&o.hold_reason)el(flags,'small',o.hold_reason,'no');
   const seen=d.people.some(p=>p.member_id===o.operator&&p.shop===o.assigned&&p.mall===o.mall_code&&p.online);
   if(o.pending&&o.operator&&d.people.some(p=>p.member_id===o.operator)&&!seen)el(flags,'small','실행기 미접속','no');
   const detail=el(fold,'div','','detail');
   const bar=el(detail,'div','','row');
   el(bar,'strong','주문 품목 '+items.length+'건');
   if(hq&&o.pending&&o.work==='READY'){
    const a=el(bar,'a','배정 관리','spacer');a.href='./dispatch_admin.html?order='+encodeURIComponent(o.order_no)+'&mall='+encodeURIComponent(o.mall_code);
   }
   for(const [n,opt,qty] of items){
    const item=el(detail,'div','','item'),label=el(item,'span');
    el(label,'strong',n||'상품명 미등록');
    if(opt)el(label,'small','선택 옵션 · '+opt);
    el(item,'strong','수량 '+qty);
   }
   const fields=el(detail,'dl');
   for(const [label,value] of [['주관샵',name(o.sales)],['상위샵',name(o.parent)],['배정샵',name(o.assigned)],['담당자',(o.manager?'본사 · ':'')+(o.operator||'미배정')],['주문액',won(o.amount)],['발주액',won(o.cost)],['대금 부담샵',name(o.payer)],['공급처',({CPKR:'쿠팡',ALKR:'알리익스프레스'})[o.mall_code]||o.mall_code],['공급처 주문번호',o.vendor||'—']]){
    const field=el(fields,'div');el(field,'dt',label);el(field,'dd',value);
   }
   if(o.done&&o.mall_code==='CPKR'&&o.vendor&&!o.closed){
    const step=({shipped:'배송시작',in_transit:'배송중',delivered:'배송완료'})[o.shipping_status]||(o.seller_status==='PREPARING'?'배송준비중':'확인 필요');
    for(const [label,value] of [['배송 상태',step],['택배사',o.shipment?.carrier],['송장번호',o.shipment?.invoice],['배송완료',o.shipment?.delivered],['도착 예정일',o.shipment?.arrival]]){
     if(value){const field=el(fields,'div');el(field,'dt',label);el(field,'dd',value);}
    }
    if(hq&&items.length===1&&!o.cancel){
     const a=el(bar,'a','배송 반영','spacer');
     a.href='./dispatch_admin.html?order='+encodeURIComponent(o.order_no)+'&mall=CPKR&shipment='+encodeURIComponent(o.vendor);
    }
   }
   fold.open=expanded.has(key);
   fold.ontoggle=()=>{
    if(!fold.isConnected)return;
    if(fold.open){
     for(const other of list.querySelectorAll('details[open]'))if(other!==fold)other.open=false;
     expanded.clear();expanded.add(key);
    }else expanded.delete(key);
   };
  }
  if(!d.orders?.length)el(rowsFragment,'div','해당 발주서가 없습니다.','empty');
  list.replaceChildren(rowsFragment);list.scrollTop=scrollTop;
  if(focused)Array.from(list.children).find(n=>n.dataset.key===focused)?.querySelector(focus.tagName==='A'?'a':'summary')?.focus({preventScroll:true});
  const max=Math.max(1,Math.ceil(d.matches/50));page.textContent=query.page+' / '+max;prev.disabled=query.page<=1;next.disabled=query.page>=max;
  pages.hidden=max===1;
  summary.textContent='접속 현황 · 실행기 '+d.people.filter(p=>p.online).length+'대 연결 · 자동발주 '+(d.enabled?'ON':'OFF');
  const rows=table(people,'샵|상위샵|구분|담당자|구매 프로필|로그인|실행센터|실행기|마지막 통신');
  for(const p of d.people){
   const tr=el(rows,'tr');
   for(const s of [name(p.shop),name(p.parent),p.kind==='HQ'?'본사 관리자':'사업자',p.member_id,p.profile?p.mall+' #'+p.profile:'미등록'])el(tr,'td',s);
   for(const flag of [p.logged,p.connected,p.online])el(tr,'td',flag?'연결':'미접속',flag?'yes':'muted');
   el(tr,'td',p.seen||'—');
  }
 }
 async function load(){
  if(!active)return;
  const id=++ticket;running=true;
  try{
   const r=await fetch('/api/dispatch/'+(hq?'hqBoard':'board'),{method:'POST',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(query),signal:AbortSignal.timeout(12000)});
   if(!r.ok)throw Error(r.status);
   const d=await r.json();if(id!==ticket)return;
   if(query.page>1&&!d.orders?.length)return set({page:1});
   render(d);
  }catch(e){
   if(id!==ticket)return;
   title.textContent='자동주문 현황';shops.replaceChildren();pages.hidden=true;
   for(const {b,label} of choices)b.textContent=label;
   stamp.textContent=['401','403'].includes(e.message)?'로그인 필요':'조회 실패 · 재시도 중';
   list.replaceChildren();people.replaceChildren();info.textContent='';summary.textContent='접속 확인 필요';
  }finally{if(id===ticket)running=false}
 }
 function stop(){active=false;seq++;account.replaceChildren();history.replaceChildren();stats.replaceChildren();nav.replaceChildren();msg.textContent='';term.value='';ledger.open=false;ticket++;host.hidden=true;running=false;list.replaceChildren();people.replaceChildren();expanded.clear()}
 if(hq)load();
 else{
  window.addEventListener('gm-board-ready',()=>{host.hidden=false;active=true;load()});
  window.addEventListener('gm-live-auth',stop);window.addEventListener('gm-board-stop',stop);
 }
 window.addEventListener(hq?'gm-hq-refresh':'gm-dispatch-live',()=>load());
 window.addEventListener('gm-presence-tick',()=>{if(document.hidden&&!running)load()});
 setInterval(()=>{if(!document.hidden&&!running)load()},15000);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)load()});
})();