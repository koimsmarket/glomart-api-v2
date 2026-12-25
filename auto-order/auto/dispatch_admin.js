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
 if(r.status===401)throw Error('본사 관리자 로그인과 권한을 확인하세요.');
 const data=await r.json();
 if(!r.ok)throw Error(data.error||'로그인과 권한을 확인하세요.');
 return data;
}
function mall(x){return x==='CPKR'?'쿠팡':'알리';}
function shop(code){return code==='AG000001'?'더존샵 · '+code:code;}
async function refresh(action,body){
 if(busy)return;
 busy=true;
 const msg=$('msg'),root=$('work');
 msg.textContent='확인 중…';root.replaceChildren();$('management').replaceChildren();
 try{
  if(action)await api(action,body);
  const params=new URL(location.href).searchParams;
  const order=params.get('order'),vendor=params.get('mall');
  if(order){
   const x=await api('selection',{order,mall:vendor});
   const panel=add(root,'section','');
   add(panel,'h2',order+' · '+mall(vendor));
   add(panel,'p','판매 귀속  '+shop(x.shop)+'　│　현재 담당자  '+(x.assignee||'미배정'));
   const row=add(panel,'div','','row');
   const sel=add(row,'select','');sel.setAttribute('aria-label','발주 담당자 선택');
   add(sel,'option','발주 담당자 선택').value='';
   for(const p of x.people){
    const label=[shop(p.shop),p.member_id,p.kind==='HQ'?'본사 지정':'등록사업자',Number(p.profiles)?'계정 '+p.profiles+'개':'계정 연결 필요'].join(' · ');
    add(sel,'option',label).value=p.member_id;
   }
   const save=(person)=>{
    const dest=person?shop(person.shop)+' · '+person.member_id:'미배정';
    if(!confirm(order+' · '+mall(vendor)+'\n'+(x.assignee||'미배정')+' → '+dest+'\n판매 귀속은 유지됩니다. 담당자를 변경할까요?'))return;
    refresh('assign',{order,mall:vendor,work:x.work,revision:x.revision,confirmed:true,member:person?.member_id||null,shop:person?.shop});
   };
   btn(row,x.assignee?'재배정':'배정',()=>{
    const p=x.people.find(p=>p.member_id===sel.value);
    if(!p){sel.focus();msg.textContent='담당자를 선택하세요.';return;}
    save(p);
   });
   if(x.assignee)btn(row,'배정 취소',()=>save(null),true);
   add(panel,'small','배정 후 담당자가 발주센터에 로그인해 시작합니다. 다른 샵을 선택하면 그 담당자에게 발주에 필요한 배송지가 제공됩니다.');
  }
  management(await api('admin'));
  msg.textContent=action==='assign'?'담당자 배정을 저장했습니다.':action?'변경 사항을 저장했습니다.':'';
 }catch(e){msg.textContent=e.message;}
 finally{busy=false;}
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
$('approval').onsubmit=e=>{e.preventDefault();const b=Object.fromEntries(new FormData(e.target));if(confirm(b.member+' / '+b.shop+' / '+b.kind+' 권한을 승인할까요?'))refresh('grant',{...b,enabled:true});};
$('refresh').onclick=()=>refresh();
window.addEventListener('pagehide',()=>{$('work').replaceChildren();$('management').replaceChildren();});
window.addEventListener('pageshow',()=>refresh());
