'use strict';
const $=id=>document.getElementById(id);
function add(root,tag,text,cls=''){
 const e=document.createElement(tag);e.textContent=text;e.className=cls;root.append(e);return e;
}
function btn(root,text,fn,danger=false){
 const el=add(root,'button',text,danger?'warn':'');el.type='button';el.onclick=fn;
}
let busy=false;
async function api(action,body={}){
 const waiting=action==='poll'&&!body.stop;
 let r;
 try{
  r=await fetch('/api/dispatch/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store',
   ...(waiting?{signal:AbortSignal.timeout(30000)}:{})});
 }catch(e){
  if(waiting&&['TypeError','TimeoutError','AbortError'].includes(e.name))return {retryWait:true};
  throw e;
 }
 if(waiting&&(r.status>=500||[408,429].includes(r.status)))return {retryWait:true};
 if(r.status===401){window.dispatchEvent(new Event('gm-board-stop'));window.dispatchLive?.stop();$('auth').hidden=false;$('work').replaceChildren();}
 let data;
 try{data=await r.json();}catch(e){
  if(waiting&&r.ok)return {retryWait:true};
  throw e;
 }
 if(!r.ok)throw Error(data.error||'로그인과 권한을 확인하세요.');
 return data;
}
function mall(x){return x==='CPKR'?'쿠팡':'알리';}
function shop(code){return code==='AG000001'?'더존샵 · '+code:code;}
function reset(){
 window.dispatchEvent(new Event('gm-board-stop'));
 for(const k of ['work','who'])$(k).replaceChildren();
 $('auth').hidden=true;
}
async function refresh(action,body){
 if(busy)return;
 busy=true;$('msg').textContent='확인 중…';reset();
 try{
  if(action==='logout'||action==='login'){armed=null;window.dispatchLive?.stop();}
  if(action)await api(action,body);
  const me=await api('identity');
  const params=new URL(location.href).searchParams;
  const order=params.get('order'),vendor=params.get('mall'),expected=params.get('profile');
  const selected=params.has('order')||params.has('mall');
  if(selected&&(!/^[0-9]{8}-[A-Z]?[0-9]{6,12}$/.test(order)||!['CPKR','ALKR'].includes(vendor)))throw Error('주문번호와 주문처를 확인하세요.');
  $('who').textContent='발주 담당자 · '+me.id+' ';
  btn($('who'),'발주 로그아웃',()=>refresh('logout'));
  if(selected&&!expected)throw Error('발주센터에서 내 배정 주문을 확인하세요.');
  const view=await api('view',selected?{order,mall:vendor,profile:expected}:{});
  const {profiles}=await api('profiles');
  const launcher=add($('work'),selected?'section':'details','','accountSettings');
  if(!selected){
   add(launcher,'summary','발주 계정 및 결제 설정');
   launcher.open=!view.profile;
  }
  if(!selected)profilePicker(launcher,profiles,view.profile,view.job,expected);
  else add(launcher,'h2','선택한 주문 · '+order+' · '+mall(vendor));
  if(expected && expected!==String(view.profile?.id))throw Error('지정한 Chrome 프로필과 연결 정보가 다릅니다. 작업을 중단했습니다.');
  render(view,profiles.length,selected?order:null);
  if(!selected&&view.shopRunner)shopCertificatePanel(launcher,view);
  if(!selected&&view.shopRunner&&view.profile?.mall==='CPKR'){
   window.delegationPanel?.(launcher,view);
   const panel=add(launcher,'details','');
   add(panel,'summary','샵 결제수단 설정');
   paymentEditor(panel,{payers:[{shop:view.shop}],payments:view.payment?[{...view.payment,shop:view.shop}]:[],profiles:profiles.map(x=>({...x,shop:view.shop,member_id:view.id}))},'shopPayment');
  }
  if(view.payment?.preferred){
   if(view.payment.preferred==='TRANSFER'){
    const x=view.payment;
    $('work').prepend(add($('work'),'p','기본 결제수단 · 계좌이체 · '+x.bank+' · 끝 '+x.account_last4+' · 자동발주 중지'));
   }else{
   const x=view.payment,isCard=x.preferred==='CARD',key=isCard?x.card_profile:x.money_profile;
   const note=add($('work'),'p','기본 결제수단 · '+(isCard?x.issuer+' 법인카드 · 끝 '+x.last4+' · 일시불':'쿠페이머니 · 사업자 지출증빙 확인')+
     (String(key)===String(view.profile.id)?' · 결제는 직접 진행하세요.':' · 연결 프로필이 다릅니다. 결제 전 본사 확인 필요'));
   $('work').prepend(note);
   }
  }
  if(!selected){orderList(view.shop);window.dispatchEvent(new CustomEvent('gm-board-ready',{detail:me.id}));}
  window.dispatchLive?.start();
  $('msg').textContent=action==='done'?'공급처 주문번호와 금액을 기록했습니다. 내 배정 주문에서 대금 부담 확정 여부를 확인하세요.':'';
 }catch(e){$('msg').textContent=e.message+' · 상태 확인 전 중복 결제 금지';}
 finally{busy=false;}
}
function profilePicker(root,profiles,current,job,expected){
 add(root,'h2','등록된 발주 계정');
 const row=add(root,'div','','row');
 const select=add(row,'select','');
 select.id='dispatchProfile';
 select.setAttribute('aria-label','공급처 계정과 Chrome 프로필 선택');
 select.style.flex='1 1 300px';
 const prompt=add(select,'option',profiles.length?'발주 계정을 선택하세요':'등록된 계정이 없습니다');
 prompt.value='';
 select.disabled=!profiles.length;
 for(const p of profiles){
  const active=String(p.id)===String(current?.id);
  const option=add(select,'option',(active?'[현재] ':'')+[mall(p.mall),p.login,p.pc,p.profile,'#'+p.id].join(' · '));
  option.value=String(p.id);
  option.selected=active||(!current&&expected===String(p.id));
 }
 const launch=add(row,'button','프로필 열기');
 launch.type='button';
 const edit=add(row,'button','수정'),remove=add(row,'button','삭제','warn');
 edit.type=remove.type='button';
 const reconnect=add(row,'button','이 Chrome에 다시 연결');
 reconnect.type='button';
 const editor=add(root,'div','');
 const note=add(root,'small','');
 note.setAttribute('aria-live','polite');
 const update=()=>{
  const selected=profiles.find(x=>String(x.id)===select.value);
  const here=!!selected && String(current?.id)===select.value;
  editor.replaceChildren();
  const active=here&&job;
  edit.disabled=!selected||active?.state==='VERIFY';
  remove.disabled=!selected||!!active;
  const change=async(action,data={})=>{
   if(busy||!selected)return;
   busy=true;
   try{
    await api(action,{...data,id:selected.id,before:selected,confirmed:true});
   }catch(e){
    if(!$('auth').hidden) $('work').replaceChildren();
    note.style.color='#aa271b';
    note.textContent=e.message;
    $('msg').textContent=e.message;
    return;
   }finally{busy=false;}
   const url=new URL(location.href);
   if(action==='profileDelete'&&url.searchParams.get('profile')===String(selected.id)){
    url.searchParams.delete('profile');
    history.replaceState(history.state,'',url);
   }
   await refresh();
   if(!$('msg').textContent)$('msg').textContent=action==='profileReconnect'?'기존 주문과 이력을 유지하고 다시 연결했습니다.':action==='profileDelete'?'글로마트 발주 연결만 해제했습니다.':'발주 계정 정보를 수정했습니다.';
  };
  edit.onclick=()=>{
   if(!selected)return;
   editor.replaceChildren();
   add(editor,'p',mall(selected.mall)+' 구매 계정 · 이름을 바꿔도 실제 Chrome 프로필과 로그인은 그대로 유지됩니다.');
   const f=form(editor,{pc:'PC 식별명',profile:'Chrome 프로필명',login:'구매용 로그인 ID'},'저장',data=>{
    const msg=mall(selected.mall)+' 구매 ID를 '+data.login+'로 저장할까요?';
    if(active){
     if(confirm('주문 '+job.order_no+'의 공급처 주문 내역을 확인해 아직 주문·결제하지 않은 경우에만 진행하세요. 기존 작업은 유지됩니다.\n'+msg))
      change('profileEdit',{...data,job:job.id,order:job.order_no,noPurchase:true});
    }else if(confirm(msg))change('profileEdit',data);
   });
   for(const k of ['pc','profile','login'])f.elements.namedItem(k).value=selected[k];
   btn(f,'취소',()=>editor.replaceChildren());
  };
  remove.onclick=()=>{
   if(selected&&confirm(mall(selected.mall)+' · '+selected.login+' · '+selected.profile+' 연결을 삭제할까요? 공급처 계정과 기존 발주 이력은 유지됩니다.'))change('profileDelete');
  };
  reconnect.hidden=!!current||!selected||!!(expected&&expected!==select.value);
  reconnect.onclick=()=>{
   if(!selected||current||reconnect.hidden||busy)return;
   editor.replaceChildren();
   add(editor,'p',[mall(selected.mall),selected.login,selected.pc,selected.profile].join(' · ')+' 전용 Chrome인지 확인하세요. 이전 브라우저 연결은 해제되며 기존 주문과 이력은 유지됩니다.');
   btn(editor,'재연결 확정',()=>change('profileReconnect'));
   btn(editor,'취소',()=>editor.replaceChildren());
  };
  launch.disabled=!selected||here;
  launch.textContent=here?'현재 사용 중':'프로필 열기';
  note.textContent=here?'현재 창에 연결된 발주 계정입니다.':selected?'선택한 계정의 PC에서 열어 주세요. 현재 창의 발주 계정은 변경되지 않습니다.':profiles.length?'등록된 계정을 선택하거나 새 프로필을 연결하세요.':'아래에서 현재 Chrome 프로필을 처음 한 번만 연결하세요.';
  if(active)note.textContent=job.state==='CHECKING'?'상품 확인 중 · 공급처에 아직 주문하지 않았다면 등록 정보를 수정할 수 있습니다. 삭제는 잠겨 있습니다.':'결제 결과 확인 필요 · 처리 완료 전까지 수정과 삭제가 잠겨 있습니다.';
  const panel=$('dispatchPanel');
  if(panel)panel.hidden=!!selected&&!here;
 };
 select.onchange=update;
 launch.onclick=()=>{
  if(!launch.disabled && /^[1-9][0-9]*$/.test(select.value))location.href='glomart-dispatch://open/'+select.value;
 };
 update();
}
function form(root,fields,label,submit){
 const f=add(root,'form','');
 for(const [name,text] of Object.entries(fields)){
  const i=add(add(f,'label',text),'input','');i.name=name;i.required=true;i.autocomplete='off';
 }
 add(f,'button',label);
 f.onsubmit=e=>{e.preventDefault();submit(Object.fromEntries(new FormData(f)));};
 return f;
}
function orderList(code){
 const panel=add($('work'),'details','','liveOrders');
 add(panel,'summary','내 배정 주문 이력 · 정산 확인');
 const f=add(panel,'form','');
 const q=add(f,'input','');q.placeholder='주문번호 또는 상품명';q.maxLength=100;q.setAttribute('aria-label',q.placeholder);
 const filter=add(f,'select','');filter.setAttribute('aria-label','주문 상태');
 const labels={ALL:'전체 상태',PENDING:'발주 대기',ACTIVE:'발주 진행 중',DONE:'발주 완료',WAIT:'결제 확인 필요',CS:'취소·환불·교환·반품',OTHER:'기타'};
 for(const [v,t] of Object.entries(labels))add(filter,'option',t).value=v;
 add(f,'button','조회').type='submit';
 const note=add(panel,'small',''),list=add(panel,'div',''),pager=add(panel,'div','','row');
 let seq=0;
 panel.liveReload=()=>panel.open?load():Promise.resolve();
 async function load(page=1){
  const n=++seq;
  list.replaceChildren();pager.replaceChildren();note.textContent='조회 중…';
  try{
   const data=await api('orders',{page,query:q.value.trim(),filter:filter.value});
   if(n!==seq||!panel.isConnected)return;
   note.textContent='총 '+data.total+'건 · 최신순 · 조회 전용';
   if(!data.orders.length)add(list,'p','해당 주문이 없습니다.');
   for(const o of data.orders){
    const row=add(list,'div','','orderLine');
    add(row,'strong',o.order_no+' · '+labels[o.stage]);
    add(row,'small','판매 '+(o.sales_shop?shop(o.sales_shop):'미지정')+' · 배정 '+shop(o.assigned_shop)+' · 담당 '+o.operator_id+' · 대금 부담 '+(o.payer_shop?shop(o.payer_shop)+(o.confirmed_at?' (확정)':' (본사 확인 중)'):'미확정'));
    add(row,'small',[new Date(o.ordered_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}),Number(o.total_payment_price).toLocaleString('ko-KR')+'원',o.payment_status,o.order_status].filter(Boolean).join(' · '));
    if(o.mall_code==='CPKR'&&o.mall_order_no)add(row,'small','쿠팡 주문번호 '+o.mall_order_no+' · 도착 예정 '+(o.expected_arrival||'미확인'));
    for(const i of o.products||[])add(row,'div',[['CPKR','ALKR'].includes(i.mall)?mall(i.mall):i.mall,i.name,i.option,'수량 '+i.quantity].filter(Boolean).join(' · '));
   }
   if(page>1)btn(pager,'이전',()=>load(page-1));
   if(data.total)add(pager,'span',page+' / '+Math.ceil(data.total/25));
   if(page*25<data.total)btn(pager,'다음',()=>load(page+1));
  }catch(e){if(n===seq)note.textContent=e.message;}
 }
 f.onsubmit=e=>{e.preventDefault();load();};filter.onchange=()=>load();
 panel.ontoggle=()=>{if(panel.open)load()};
}
function render({shopRunner,salesShop,payers,automation,shop:code,profile:p,queue,job:j,delivery,items},count,order){
 const root=add($('work'),p?'section':'details','');
 root.id='dispatchPanel';
 if(!p)root.open=!count;
 add(root,p?'h2':'summary',p?'발주 진행 · '+shop(code):shop(code)+' · 새 프로필 등록');
 if(!p){
  add(root,'p','공급처 ID마다 Chrome 프로필을 따로 열고 해당 사이트에 직접 로그인하세요. PC와 프로필 이름은 관리용으로 입력합니다. 쿠키를 지우거나 PC를 교체하면 등록된 계정을 선택해 이 Chrome에 다시 연결하세요.');
  const f=form(root,{pc:'PC 식별명',profile:'Chrome 프로필명',login:'공급처 로그인 ID'},'현재 프로필 연결',data=>{
   if(confirm(mall(data.mall)+'에서 '+data.login+' 계정으로 로그인한 현재 프로필을 연결할까요?'))refresh('bind',{...data,confirmed:true});
  });
  const select=document.createElement('select');select.name='mall';select.setAttribute('aria-label','공급처');f.prepend(select);
  for(const k of ['CPKR','ALKR'])add(select,'option',mall(k)).value=k;
  return;
 }
 if(!order&&!new URL(location.href).searchParams.has('demo')&&!new URL(location.href).searchParams.has('receipts'))autoControls(root,p,shopRunner,!!j);
 const tools=add(root,'details','','supplierTools');
 add(tools,'summary',mall(p.mall)+' · '+p.profile+' · 계정 및 도구');
 add(tools,'p',[p.pc,p.profile,mall(p.mall),p.login].join(' · '));
 const link=add(tools,'a',mall(p.mall)+' 새 탭에서 열기');
 link.href=p.mall==='CPKR'?'https://www.coupang.com/':'https://www.aliexpress.com/';link.target='_blank';link.rel='noopener noreferrer';
 if(!j){
  if(order&&!queue.length){add(root,'p','선택한 주문은 현재 발주할 수 없습니다. 운영센터에서 상태를 확인하세요.');return;}
  if(!order&&p.mall==='CPKR'&&code==='AG000001'){
   if(new URL(location.href).searchParams.get('demo')==='1'){
    add(root,'h3','입력 시험 · 결제 금지');
    add(root,'p','실제 발주를 맡지 않습니다. 도우미에서 시험 상품을 열어 가상 수령 정보로 확인하세요. 주소를 저장하지 마세요.');
    add(root,'a','시험 종료').href='/dispatch/?profile='+p.id;
    return;
   }
   add(tools,'a','쿠팡 입력 시험').href='/dispatch/?profile='+p.id+'&demo=1';
  }
  if(!queue.length)return;
  const pending=add(root,'details','','manualQueue');pending.open=!!order;
  add(pending,'summary','수동 발주 가능 · '+queue.length+'건'+(queue.length===100?' (최대 100건)':''));
  for(const w of queue){
   const row=add(pending,'div',w.order_no+' · '+w.received_item_count+'개 품목 · '+new Date(w.requested_at).toLocaleString('ko-KR'),'row');
   btn(row,'발주 시작',()=>{
    const login=prompt('공급처에 현재 로그인된 ID를 입력하세요. 비밀번호는 입력하지 마세요.');
    if(login)refresh('claim',{work:w.work_id,profile:p.id,login,order,mall:p.mall});
   });
  }
  return;
 }
 add(root,'h3',j.order_no+' · '+(j.state==='VERIFY'?'결제 결과 확인 필요':automation?.held?'발주 중단':!delivery?'처리 중지':!automation?'수동 확인 대기':automation?.note?.startsWith('결제 대기')?'공급처 결제 대기':'상품 확인 중'));
 add(root,'p','판매 샵 '+(salesShop?shop(salesShop):'미지정')+' · 발주 배정 '+shop(j.shop)+' · 담당자 '+j.member_id+' · 대금 부담 사업자 미확정');
 if(automation?.held){add(root,'h3',automation.note+' · 발주가 '+Number(automation.quote).toLocaleString('ko-KR')+'원');return;}
 if(!delivery){add(root,'p','주문 상태 변경으로 처리가 중지됐습니다. 추가 결제 없이 본사에 문의하세요.');return;}
 const contents=add(root,'details','','jobContents');
 add(contents,'summary','상품 '+items.length+'건 · 배송지와 배송 요청사항 확인');
 contents.open=j.state==='VERIFY';
 for(const i of items)add(contents,'div',[i.product_name,...new Set([i.option_name,i.option_value].map(x=>String(x||'').trim())),'수량 '+i.quantity,'참고 판매가 '+Number(i.mall_sale_price).toLocaleString('ko-KR')+'원'].filter(Boolean).join(' · '),'row');
 add(contents,'p',Object.values(delivery).filter(Boolean).join(' '));
 const args={profile:p.id,login:p.login,job:j.id,confirmed:true};
 if(j.state==='CHECKING'){
  if(!automation)add(root,'small','수동 발주 시 발주 도우미에서 상품과 배송지를 입력하세요.');
  add(root,'p','공급처 계정과 상품, 옵션, 수량, 배송지, 가격을 확인하세요. 아직 결제하지 마세요.');
  if(automation)add(root,'h3',automation.note+(automation.quote?' · '+Number(automation.quote).toLocaleString()+'원':''));
  btn(root,'결제 직전 주문 상태 재확인',()=>{
   if(!confirm('공급처 계정, 전체 상품과 배송지가 일치합니까? 결제는 공급처에서 직접 진행합니다.'))return;
   const cost=automation?Number(prompt('최종 결제 총액을 원 단위로 확인하세요.',automation.quote||'')):undefined;
   if(!automation||cost>0)refresh('verify',{...args,cost});
  });
 }else{
  add(root,'p','먼저 공급처 주문 내역을 확인하세요. 이미 결제했거나 결과가 불분명하면 다시 결제하지 마세요. 주문 전체를 한 번에 결제한 뒤 실제 결과를 기록하세요.');
  const f=form(root,{vendor:'공급처 주문번호',cost:'실제 결제액(원)'},'발주 완료 기록',data=>{
   if(confirm('대금 부담 '+shop(data.payer)+' · '+data.vendor+' · '+data.cost+'원 결제를 확인했습니까?'))refresh('done',{...args,vendor:data.vendor,cost:Number(data.cost)});
  });
  const label=add(f,'label','실제 대금 부담 사업자'),select=add(label,'select','');
  f.prepend(label);select.name='payer';select.required=true;
  add(select,'option','결제 증빙과 대조 후 선택').value='';
  for(const x of payers||[])add(select,'option',shop(x.shop)).value=x.shop;
  add(root,'small','소속과 다른 사업자가 대금을 부담하면 본사 확인 후 실적에 반영됩니다.');
 }
}
$('login').onsubmit=e=>{e.preventDefault();const b=Object.fromEntries(new FormData(e.target));e.target.reset();refresh('login',b);};

$('refresh').onclick=()=>refresh();
window.addEventListener('pagehide',reset);
window.addEventListener('pageshow',()=>refresh());

window.addEventListener('gm-live-auth',()=>{armed=null;clearTimeout(liveTimer);liveTimer=null;$('auth').hidden=false;$('work').replaceChildren();});
window.addEventListener('gm-runner-tick',()=>{
 if(!document.hidden)return;
 document.querySelector('.liveControls')?.livePoll();
 window.dispatchEvent(new Event('gm-presence-tick'));
});
window.addEventListener('gm-dispatch-live',()=>{
 if(liveTimer)return;
 function update(){
  if(busy||checking){liveTimer=setTimeout(update,100);return;}
  liveTimer=null;
  $('work').querySelector('.liveControls')?.livePoll();
  $('work').querySelector('.liveOrders')?.liveReload();
 }
 liveTimer=setTimeout(update,100);
});
window.addEventListener('pagehide',()=>{clearTimeout(liveTimer);liveTimer=null;});
let armed=null,checking=false,runningJob=null,liveTimer;
function autoControls(root,p,shopRunner,hasJob=false){
 const key=JSON.stringify([p.id,p.login,p.mall]);
 if(armed&&armed!==key)armed=null;
 const controls=add(root,'div','','row liveControls'),line=add(controls,'span',shopRunner?'샵 우선 준비':'본사 모니터링 · 인계 대기');
 const preference='gm_auto168_'+p.id;
 const supported=()=>document.documentElement.hasAttribute('data-dispatch-168');
 const start=()=>{
  if(!started&&controls.isConnected&&supported()&&shopRunner&&!armed&&localStorage.getItem(preference)!=='off'){
   started=true;armed=key;draw();poll();
  }
 };
 const toggle=add(controls,'button','');
 const reconnect=add(controls,'button','실행기 재연결');
 const health=add(controls,'span','');
 let lastBeat=0,started=false;
 const draw=()=>{reconnect.disabled=!armed;toggle.textContent=armed?'자동 준비 중지':'이 계정 자동 준비 시작';};
 draw();
 const args={profile:p.id,login:p.login};
 toggle.onclick=async()=>{
  if(armed){
   localStorage.setItem(preference,'off');armed=null;draw();health.textContent='';line.textContent='중지됨';
   try{await api('poll',{...args,stop:true});}catch(e){line.textContent=e.message;}
   return;
  }
  if(!document.documentElement.hasAttribute('data-dispatch-168'))return alert('발주 도우미 1.1.0을 다시 로드하세요.');
  if(!confirm(mall(p.mall)+'에서 '+p.login+' 계정으로 로그인했습니까? 이 탭을 열어 두면 배정된 상품과 배송지를 준비합니다. 결제는 직접 합니다.'))return;
  if(window.Notification&&Notification.permission==='default')Notification.requestPermission().catch(()=>{});
  localStorage.removeItem(preference);started=true;armed=key;draw();poll();
 };
 const poll=async(heartbeat=false)=>{
  if(!controls.isConnected||armed!==key||checking)return;
  if(localStorage.getItem(preference)==='off'){armed=null;draw();health.textContent='';line.textContent='중지됨';return;}
  if(!supported()){health.textContent='도우미 연결 대기 중';return;}
  checking=true;
  const previewOnly=!heartbeat&&!runningJob&&hasJob&&document.documentElement.getAttribute?.('data-dispatch-preview')==='1';
  const beatOnly=heartbeat||!!runningJob||hasJob&&!previewOnly;
  try{
   const data=await api('poll',beatOnly?{...args,heartbeat:true}:previewOnly?{...args,previewOnly:true,nextWhileManual:shopRunner&&document.documentElement.hasAttribute('data-dispatch-next')}:args);
   if(!controls.isConnected||armed!==key)return;
   health.textContent='';
   if(data.registrationRequired){line.textContent=data.note;return;}
   if(data.retryWait){
    if(controls.isConnected&&armed===key)line.textContent='연결 대기 중 · 15초마다 주문 대기 상태를 다시 확인합니다.';
    return;
   }
   if(data.disabled){armed=null;line.textContent='본사 자동발주 중지';draw();return;}
   lastBeat=Date.now();
   health.textContent='실행기 연결 · '+new Date().toLocaleTimeString('ko-KR');
   if(previewOnly){
    if(!data.busy)hasJob=false;
    if(data.preview){
     line.textContent=data.preview.order+' · 예약 주문 중복 확인 및 결제 전 준비';
     window.dispatchEvent(new CustomEvent('gm-preview-resume',{detail:JSON.stringify(data.preview)}));
    }else line.textContent=data.blocked|| (data.busy?'기존 주문 확인 대기 · 다음 예약 감시 중':'배정 주문 대기 중');
    return;
   }
   if(data.heartbeat){
    if(hasJob&&!data.busy)hasJob=false;
    if(!runningJob)line.textContent=data.busy?'진행 건 완료 후 다음 주문을 준비합니다.':'배정 주문 대기 중';
    return;
   }
   if(data.jobId){
    if(armed!==key){await refresh();return;}
    runningJob=String(data.jobId);
    line.textContent='상품 준비 중';
    window.dispatchEvent(new CustomEvent('gm-prepare',{detail:runningJob}));
    setTimeout(()=>{if(runningJob===String(data.jobId)){runningJob=null;refresh();}},120000);
   }else line.textContent=data.busy?'진행 건 완료 후 다음 주문을 준비합니다.':'배정 주문 대기 중';
  }catch(e){if(controls.isConnected&&armed===key){armed=null;draw();health.textContent='';line.textContent=e.message;}}
  finally{checking=false;}
 };
 reconnect.onclick=()=>poll(true);
 controls.livePoll=()=>{if(!runningJob)return poll();};
 controls.heartbeat=()=>{
  if(!armed)return;
  if(Date.now()-lastBeat>=14000)return poll(true);
 };
 const timer=setInterval(()=>{if(!controls.isConnected)clearInterval(timer);else if(armed)poll();else if(!started)start();},15000);
 if(armed){started=true;poll();}else if(shopRunner){start();setTimeout(start,1500);}
}
window.addEventListener('gm-prepared',async e=>{
 if(!runningJob||e.detail!==runningJob)return;
 runningJob=null;await refresh();
 document.title='발주 확인 필요 | Glomart';
 if(window.Notification&&Notification.permission==='granted')new Notification('글로마트 발주 준비 결과를 확인하세요.',{tag:'gm-dispatch-'+e.detail});
});
window.addEventListener('pagehide',()=>{armed=null;});

function shopCertificatePanel(root,view){
 const panel=add(root,'details','');
 panel.open=location.hash==='#business';
 const title=add(panel,'summary','사업자등록번호 · 지출증빙 설정');
 const status=add(panel,'p','등록 정보 확인 중…');status.setAttribute('role','status');
 const f=add(panel,'form','');f.hidden=true;
 const field=add(add(f,'label',shop(view.shop)+' 사업자등록번호'),'input','');
 field.required=true;field.type='text';field.maxLength=12;field.inputMode='numeric';
 field.placeholder='000-00-00000';field.autocomplete='off';
 add(f,'small','이 샵이 대금을 부담하는 쿠페이머니 발주의 지출증빙 신청에 사용합니다. 하이픈은 생략할 수 있습니다.');
 const save=add(f,'button','등록');save.type='submit';
 let revision;
 function render(c){
  revision=String(c?.revision||0);
  const number=String(c?.registration||'').replace(/^(\d{3})(\d{2})(\d{5})$/,'$1-$2-$3');
  title.textContent='사업자등록번호 · '+(c?'등록됨 '+(number||'(끝 '+c.ending+')'):'미등록');
  status.textContent=c?'변경하려면 새 번호 전체를 입력하세요.':'쿠페이머니 발주 전 사업자등록번호를 입력하세요.';
  save.textContent=c?'사업자등록번호 변경':'사업자등록번호 등록';f.hidden=false;
 }
 f.onsubmit=async e=>{
  e.preventDefault();if(save.disabled)return;
  const digits=field.value.trim().replace(/-/g,'');
  if(!/^\d{10}$/.test(digits)){status.textContent='사업자등록번호 10자리를 입력하세요.';return;}
  save.disabled=true;
  try{
   const data=await api('shopCertificate',{shop:view.shop,number:digits,revision});
   field.value='';render(data.certificate);status.textContent='저장했습니다. 다음 발주부터 적용됩니다.';
   $('work').querySelector('.liveControls')?.livePoll();
  }catch(err){status.textContent=err.message;}finally{save.disabled=false;}
 };
 api('certificateStatus',{shop:view.shop,showRegistration:true}).then(r=>render(r.certificate)).catch(e=>status.textContent=e.message);
}
