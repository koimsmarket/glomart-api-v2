'use strict';
const el=s=>document.querySelector(s),main=el('main'),modal=el('dialog'),msg=el('#msg'),auth=el('#auth');
let state,busy=false,key='',expired=0;
function add(p,tag,text=''){const x=document.createElement(tag);x.textContent=text;p.append(x);return x;}
function btn(p,text,fn,cls=''){const x=add(p,'button',text);x.onclick=fn;x.className=cls;return x;}
function reset(){main.replaceChildren();state=null;key='';auth.hidden=false;el('#who').textContent='';if(modal.open)modal.close('cancel');}
async function post(action,params={}){
 const res=await fetch('/api/business-devices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...params}),signal:AbortSignal.timeout(12000)});
 const data=await res.json();
 if(!res.ok){if(res.status===401)reset();throw Error(data.error||'확인할 수 없습니다.');}
 return data;
}
async function run(action='view',params={},auto=false){
 if(busy||modal.open)return;
 busy=true;
 try{
  if(!auto)msg.textContent='';
  const ans=await post(action,params);
  if(action==='logout'){reset();return;}
  const v=ans.id?ans:await post('view');
  expired=0;
  const k=JSON.stringify(v,(k,x)=>k==='seen'?undefined:x);
  if(k!==key||!auto){key=k;render(v);}
  if(ans.note!==undefined)add(main,'pre',ans.note).scrollIntoView({block:'nearest'});
  if(!auto&&action!=='view'&&!ans.note)msg.textContent='처리 완료';
  if(auto&&msg.textContent.startsWith('연결'))msg.textContent='';
 }catch(e){
  if(auto&&++expired>=2)reset();
  msg.textContent=e.name==='Error'?e.message:'연결을 확인하세요. 다시 조회 중입니다.';
 }finally{busy=false;}
}
function request(action,title,fields={},detail='',strong=false){
 if(busy||modal.open)return;
 const input=el('#again'),rev=state.rev;
 el('#title').textContent=title;el('#detail').textContent=detail;
 el('#verify').hidden=!strong;input.required=strong;input.value='';
 modal.returnValue='cancel';
 modal.onclose=()=>{const password=input.value;input.value='';if(modal.returnValue==='ok')run(action,{rev,...fields,password});};
 modal.showModal();
}
function render(v){
 auth.hidden=true;state=v;main.replaceChildren();
 el('#who').textContent=v.user+' · '+(v.master?'마스터':v.label);
 let card=add(main,'section');
 add(card,'h2','이 기기 · '+v.id.slice(-8));
 add(card,'p',v.paused?'다른 기기 전체 중지 중':v.canPair?'아래에서 기기 번호를 확인하고 첫 마스터를 지정하세요.':v.master?'다른 기기의 사용을 중지하고 다시 승인할 수 있습니다.':'최초 마스터 지정은 등록된 발주 PC에서 진행하세요.');
 btn(card,'새로고침',()=>run());btn(card,'관리 화면 로그아웃',()=>run('logout'));
 if(v.master)btn(card,v.paused?'전체 재사용 승인':'다른 기기 전체 중지',()=>request(v.paused?'resumeAll':'stopAll',v.paused?'전체 재사용 승인':'다른 기기 전체 중지',{},'이 ID의 기기 관리·사업자 번역·발주에 적용됩니다. 재사용 시 다시 로그인해야 하며 개별 차단은 유지됩니다.',v.paused),v.paused?'primary':'danger');
 if(v.devices){
  card=add(main,'section');add(card,'h2','로그인 기기 · '+v.devices.length);
  for(const d of v.devices){
   const row=add(card,'article'),name=(d.pc||d.label)+' · '+d.id.slice(-8),me=d.id===v.id;
   const info=add(row,'div');add(info,'b',name);add(info,'div',me?'이 기기':d.blocked?'개별 중지':v.paused?'전체 중지':d.signed?'로그인됨':'로그아웃');
   const ops=add(row,'div'),target=d.id;
   if(v.master&&!me)btn(ops,d.blocked?'재사용 승인':'중지',()=>request(d.blocked?'allow':'block',d.blocked?'재사용 승인':'기기 중지',{target},name,d.blocked),d.blocked?'primary':'danger');
   if(!v.paused&&!d.blocked&&d.connected&&(!me||v.canPair))btn(ops,'마스터 지정',()=>request('transfer','마스터 지정',{target},name+' 기기에 전체 관리 권한이 부여됩니다. 화면의 기기 번호를 대조하세요.',true));
  }
 }
 for(const a of v.shops){
  const shop=a.shop,s=add(main,'section');add(s,'h2',shop+' · '+(a.owner?'소유자':'샵 관리자'));
  add(s,'p',a.paused?'샵 업무 중지 중':a.stopped?'신규 자동발주 중지 중':'샵 업무 가능');
  for(const k of a.rights){
   if(k==='dispatch'){const t=a.stopped?'자동발주 제한 해제':'신규 자동발주 중지';btn(s,t,()=>request(k,t,{shop,stop:!a.stopped},shop+' · 실행센터의 기존 설정은 유지됩니다.',true));}
   else btn(s,v.rights[k],()=>run(k,{shop}));
  }
  if(!a.managers)continue;
  btn(s,a.paused?'샵 업무 재개':'샵 업무 중지',()=>request(a.paused?'resumeShop':'stopShop',a.paused?'샵 업무 재개':'샵 업무 중지',{shop},shop+' · 관리자 업무와 신규 발주에 적용됩니다.',a.paused),'danger');
  const list=add(s,'div');add(s,'h3','관리자 지정 및 권한 변경');
  const id=add(s,'input');id.placeholder='직원 회원 ID';id.maxLength=64;
  const boxes=Object.entries(v.rights).map(([k,name])=>{const l=add(s,'label'),c=add(l,'input');c.type='checkbox';c.value=k;l.append(name);return c;});
  for(const m of a.managers){
   const row=add(list,'article');add(row,'div',m.user+' · '+m.rights.map(k=>v.rights[k]).join(', '));
   btn(row,'수정',()=>{id.value=m.user;boxes.forEach(c=>c.checked=m.rights.includes(c.value));});
   btn(row,'해제',()=>request('revoke','관리자 해제',{shop,target:m.user},m.user),'danger');
  }
  btn(s,'권한 저장',()=>{
   const rights=boxes.filter(c=>c.checked).map(c=>c.value),target=id.value.trim();
   if(!target||!rights.length){msg.textContent='직원 ID와 권한을 선택하세요.';return;}
   request('grant','관리자 권한 저장',{shop,target,rights},shop+' · '+target+' · '+rights.map(k=>v.rights[k]).join(', '),true);
  },'primary');
 }
}
el('#login').onsubmit=e=>{e.preventDefault();const password=el('#pw').value;el('#pw').value='';run('login',{user:el('#user').value.trim(),password});};
el('#adopt').onclick=()=>run('adopt');
run();setInterval(()=>{if(state&&!document.hidden)run('view',{},true);},5000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&state)run('view',{},true);});
