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
 const r=await fetch('/api/dispatch/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),cache:'no-store'});
 if(r.status===401)$('auth').hidden=false;
 const data=await r.json();
 if(!r.ok)throw Error(data.error||'로그인과 권한을 확인하세요.');
 return data;
}
function mall(x){return x==='CPKR'?'쿠팡':'알리';}
function shop(code){return code==='AG000001'?'더존샵 · '+code:code;}
function reset(){
 for(const k of ['work','who','management'])$(k).replaceChildren();
 $('admin').hidden=$('auth').hidden=true;
}
async function refresh(action,body){
 if(busy)return;
 busy=true;$('msg').textContent='확인 중…';reset();
 try{
  if(action)await api(action,body);
  const me=await api('identity');
  const params=new URL(location.href).searchParams;
  const order=params.get('order'),vendor=params.get('mall'),expected=params.get('profile');
  const selected=params.has('order')||params.has('mall');
  if(selected&&(!/^[0-9]{8}-[A-Z]?[0-9]{6,12}$/.test(order)||!['CPKR','ALKR'].includes(vendor)))throw Error('주문번호와 주문처를 확인하세요.');
  $('who').textContent=(me.hq?'본사 총괄 · ':'샵 발주 · ')+me.id+' ';
  if(me.operator)btn($('who'),'발주 로그아웃',()=>refresh('logout'));
  else if(me.hq)add($('who'),'a','본사 대시보드').href='/auto-order/';
  if(selected&&!expected){
   if(!me.hq)throw Error('본사 운영센터에서 주문을 선택하세요.');
   const target=await api('selection',{order,mall:vendor});
   const panel=add($('work'),'section','');
   add(panel,'h2',shop(target.shop)+' · '+mall(vendor)+' · '+order);
   add(panel,'p','발주할 전용 Chrome을 선택하세요. 창을 여는 것만으로는 주문이 배정되지 않습니다.');
   if(!target.profiles.length)add(panel,'p','해당 샵에 승인된 발주 계정이 없습니다.');
   for(const p of target.profiles){
    const row=add(panel,'div',[p.pc,p.profile,p.member_id,'#'+p.id].join(' · '),'row');
    if(p.busy_order){
     add(row,'strong',p.busy_order+' 진행 중');
     add(row,'small','공급처 미주문이 확인될 때만 아래 본사 관리에서 기존 배정을 해제하세요. 해제 후 새로고침하세요.');
    }else{
     const link=add(row,'a','선택 주문으로 전용 Chrome 열기');
     link.href='glomart-dispatch://open/'+p.id+'/'+vendor+'/'+order;
    }
   }
   if(target.profiles.some(p=>p.busy_order)){management(await api('admin'));$('admin').open=true;}
   $('msg').textContent='';
   return;
  }
  if(me.hq&&!selected)management(await api('admin'));
  const view=await api('view',selected?{order,mall:vendor,profile:expected}:{});
  const {profiles}=await api('profiles');
  const launcher=add($('work'),'section','');
  if(!selected)profilePicker(launcher,profiles,view.profile,view.job);
  else add(launcher,'h2','선택한 주문 · '+order+' · '+mall(vendor));
  if(expected && expected!==String(view.profile?.id))throw Error('지정한 Chrome 프로필과 연결 정보가 다릅니다. 작업을 중단했습니다.');
  if(!selected)orderList(view.shop);
  render(view,profiles.length,selected?order:null);
  $('msg').textContent=action==='done'?'공급처 주문번호와 금액을 기록했습니다.':'';
 }catch(e){$('msg').textContent=e.message+' · 상태 확인 전 중복 결제 금지';}
 finally{busy=false;}
}
function profilePicker(root,profiles,current,job){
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
  option.selected=active;
 }
 const launch=add(row,'button','프로필 열기');
 launch.type='button';
 const edit=add(row,'button','수정'),remove=add(row,'button','삭제','warn');
 edit.type=remove.type='button';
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
   if(!$('msg').textContent)$('msg').textContent=action==='profileDelete'?'글로마트 발주 연결만 해제했습니다.':'발주 계정 정보를 수정했습니다.';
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
  launch.disabled=!selected||here;
  launch.textContent=here?'현재 사용 중':'프로필 열기';
  note.textContent=here?'아래에서 바로 발주할 수 있습니다.':selected?'선택한 계정의 PC에서 열어 주세요. 현재 창의 발주 계정은 변경되지 않습니다.':profiles.length?'등록된 계정을 선택하거나 새 프로필을 연결하세요.':'아래에서 현재 Chrome 프로필을 처음 한 번만 연결하세요.';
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
function openLink(root,p){
 const link=add(root,'a','#'+p.id+' · '+p.pc+' · '+p.profile+' · '+mall(p.mall)+' 열기');
 link.href='glomart-dispatch://open/'+p.id;
}
function management(data){
 $('admin').hidden=false;
 const root=$('management');
 add(root,'h2','담당자');
 for(const g of data.grants){
  const row=add(root,'div',[shop(g.shop),g.member_id,g.kind==='HQ'?'본사 지정':'등록사업자',g.enabled?'승인':'중지'].join(' · '),'row');
  if(g.enabled)btn(row,'권한 중지',()=>confirm(g.member_id+' 발주 권한을 중지할까요?')&&refresh('grant',{member:g.member_id,shop:g.shop,kind:g.kind,enabled:false}),true);
 }
 add(root,'h2','연결된 Chrome 프로필');
 for(const p of data.profiles){
  const row=add(root,'div',['#'+p.id,shop(p.shop),p.member_id,mall(p.mall),p.login,p.pc,p.profile].join(' · '),'row');
  openLink(row,p);
  btn(row,'연결 해제',()=>confirm('진행 중인 건이 없으면 연결을 해제합니다.')&&refresh('disable',{id:p.id}),true);
 }
 add(root,'h2','진행 중 · '+data.jobs.length+'건');
 for(const j of data.jobs){
  const row=add(root,'div',[j.order_no,shop(j.shop),mall(j.mall),j.member_id,'#'+j.profile_id,j.state==='VERIFY'?'결제 결과 확인 필요':'상품 확인 중'].join(' · '),'row');
  if(j.state==='VERIFY')btn(row,'기결제 확인 기록',()=>{
   if(prompt('공급처에서 이미 결제한 내역을 대조한 경우에만 글로마트 주문번호를 입력하세요.')!==j.order_no)return;
   const vendor=prompt('공급처 주문번호'),cost=Number(prompt('실제 결제액(원)')),reason=prompt('대조 근거를 적어 주세요. 개인정보는 제외하세요.');
   if(reason&&vendor&&cost&&confirm(vendor+' · '+cost+'원 발주 완료를 기록할까요?'))refresh('reconcile',{job:j.id,profile:j.profile_id,order:j.order_no,confirmed:true,vendor,cost,reason});
  });
  btn(row,'미발주 확인 후 해제',()=>{
   if(prompt('담당자의 작업 중단과 공급처 미주문을 모두 확인한 경우에만 글로마트 주문번호를 입력하세요.')!==j.order_no)return;
   const reason=prompt('미발주 확인 근거를 적어 주세요. 개인정보는 제외하세요.');
   if(reason)refresh('release',{id:j.id,order:j.order_no,noPurchase:true,reason});
  },true);
 }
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
 const panel=add($('work'),'details','');panel.open=true;
 add(panel,'summary',shop(code)+' · 담당 샵 주문');
 const f=add(panel,'form','');
 const q=add(f,'input','');q.placeholder='주문번호 또는 상품명';q.maxLength=100;q.setAttribute('aria-label',q.placeholder);
 const filter=add(f,'select','');filter.setAttribute('aria-label','주문 상태');
 const labels={ALL:'전체 상태',PENDING:'발주 대기',ACTIVE:'발주 진행 중',DONE:'발주 완료',WAIT:'결제 확인 필요',CS:'취소·환불·교환·반품',OTHER:'기타'};
 for(const [v,t] of Object.entries(labels))add(filter,'option',t).value=v;
 add(f,'button','조회').type='submit';
 const note=add(panel,'small',''),list=add(panel,'div',''),pager=add(panel,'div','','row');
 let seq=0;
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
    add(row,'small',[new Date(o.ordered_at).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'}),Number(o.total_payment_price).toLocaleString('ko-KR')+'원',o.payment_status,o.order_status].filter(Boolean).join(' · '));
    for(const i of o.products||[])add(row,'div',[['CPKR','ALKR'].includes(i.mall)?mall(i.mall):i.mall,i.name,i.option,'수량 '+i.quantity].filter(Boolean).join(' · '));
   }
   if(page>1)btn(pager,'이전',()=>load(page-1));
   if(data.total)add(pager,'span',page+' / '+Math.ceil(data.total/25));
   if(page*25<data.total)btn(pager,'다음',()=>load(page+1));
  }catch(e){if(n===seq)note.textContent=e.message;}
 }
 f.onsubmit=e=>{e.preventDefault();load();};filter.onchange=()=>load();
 load();
}
function render({shop:code,profile:p,queue,job:j,delivery,items},count,order){
 const root=add($('work'),p?'section':'details','');
 root.id='dispatchPanel';
 if(!p)root.open=!count;
 add(root,p?'h2':'summary',shop(code)+(p?'':' · 새 프로필 등록'));
 if(!p){
  add(root,'p','공급처 ID마다 Chrome 프로필을 따로 열고 해당 사이트에 직접 로그인하세요. PC와 프로필 이름은 관리용으로 입력합니다. 쿠키를 지우거나 PC를 교체하면 본사에서 연결 해제 후 다시 등록하세요.');
  const f=form(root,{pc:'PC 식별명',profile:'Chrome 프로필명',login:'공급처 로그인 ID'},'현재 프로필 연결',data=>{
   if(confirm(mall(data.mall)+'에서 '+data.login+' 계정으로 로그인한 현재 프로필을 연결할까요?'))refresh('bind',{...data,confirmed:true});
  });
  const select=document.createElement('select');select.name='mall';select.setAttribute('aria-label','공급처');f.prepend(select);
  for(const k of ['CPKR','ALKR'])add(select,'option',mall(k)).value=k;
  return;
 }
 add(root,'p',[p.pc,p.profile,mall(p.mall),p.login].join(' · '));
 const link=add(root,'a',mall(p.mall)+' 새 탭에서 열기');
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
   add(root,'a','쿠팡 입력 시험').href='/dispatch/?profile='+p.id+'&demo=1';
  }
  add(root,'h3',queue.length?'발주 대기 · 최대 100건':'지금 발주할 주문이 없습니다.');
  for(const w of queue){
   const row=add(root,'div',w.order_no+' · '+w.received_item_count+'개 품목 · '+new Date(w.requested_at).toLocaleString('ko-KR'),'row');
   btn(row,order?'선택 주문 담당하기':'담당하기',()=>{
    const login=prompt('공급처에 현재 로그인된 ID를 입력하세요. 비밀번호는 입력하지 마세요.');
    if(login)refresh('claim',{work:w.work_id,profile:p.id,login,order,mall:p.mall});
   });
  }
  return;
 }
 add(root,'h3',j.order_no+' · '+(j.state==='VERIFY'?'결제 결과 확인 필요':'상품 확인 중'));
 if(!delivery){add(root,'p','주문 상태 변경으로 처리가 중지됐습니다. 추가 결제 없이 본사에 문의하세요.');return;}
 for(const i of items)add(root,'div',[i.product_name,i.option_name,i.option_value,i.quantity+'개','참고 판매가 '+Number(i.mall_sale_price).toLocaleString('ko-KR')+'원',i.pi_ii_vi,i.source_uid].filter(Boolean).join(' · '),'row');
 add(root,'p',Object.values(delivery).filter(Boolean).join(' '));
 const args={profile:p.id,login:p.login,job:j.id,confirmed:true};
 if(j.state==='CHECKING'){
  add(root,'small','Chrome의 Glomart 발주 도우미에서 상품을 선택하고, 주문서의 새 배송지 화면에서 도우미를 다시 여세요.');
  add(root,'p','공급처 계정과 상품, 옵션, 수량, 배송지, 가격을 확인하세요. 아직 결제하지 마세요.');
  btn(root,'결제 직전 주문 상태 재확인',()=>confirm('공급처 정보와 주문이 일치합니까? 결제는 공급처에서 직접 진행합니다.')&&refresh('verify',args));
 }else{
  add(root,'p','먼저 공급처 주문 내역을 확인하세요. 이미 결제했거나 결과가 불분명하면 다시 결제하지 마세요. 주문 전체를 한 번에 결제한 뒤 실제 결과를 기록하세요.');
  form(root,{vendor:'공급처 주문번호',cost:'실제 결제액(원)'},'발주 완료 기록',data=>{
   if(confirm(data.vendor+' · '+data.cost+'원 결제를 확인했습니까?'))refresh('done',{...args,vendor:data.vendor,cost:Number(data.cost)});
  });
 }
}
$('login').onsubmit=e=>{e.preventDefault();const b=Object.fromEntries(new FormData(e.target));e.target.reset();refresh('login',b);};
$('approval').onsubmit=e=>{e.preventDefault();const b=Object.fromEntries(new FormData(e.target));if(confirm(b.member+' / '+b.shop+' / '+b.kind+' 권한을 승인할까요?'))refresh('grant',{...b,enabled:true});};
$('refresh').onclick=()=>refresh();
window.addEventListener('pagehide',reset);
window.addEventListener('pageshow',()=>refresh());
