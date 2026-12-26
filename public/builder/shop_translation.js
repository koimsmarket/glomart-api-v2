'use strict';
const el=id=>document.getElementById(id);
const time=value=>value?new Date(value).toLocaleString('ko-KR'):'—';
const devices={pc:'PC',mobile:'휴대폰'};
let busy=false;
function add(root,tag,text=''){
 const node=document.createElement(tag);node.textContent=text;root.append(node);return node;
}
function choices(root,label,options,values){
 const group=add(root,'fieldset');add(group,'legend',label);
 const boxes=Object.entries(options).map(([value,name])=>{
  const line=add(group,'label'),box=add(line,'input');
  box.type='checkbox';box.value=value;box.checked=values.includes(value);line.append(' '+name);
  return box;
 });
 return ()=>boxes.filter(b=>b.checked).map(b=>b.value);
}
function paint(root,r){
 const section=add(root,'article');section.dataset.key=r.shop+' '+r.member;
 add(section,'h2',r.shop+' · '+r.member+' · 샵 운영');
 const roles=choices(section,'추가 역할',{fill:'누적 번역',dynamic:'Dynamic 번역'},r.roles);
 const kinds=choices(section,'허용할 기기',devices,r.devices);
 const save=add(section,'button','역할 저장');save.disabled=true;
 section.onchange=()=>{save.disabled=false;};
 save.onclick=()=>{
  if(Boolean(roles().length)!==Boolean(kinds().length)){
   el('message').textContent='역할과 기기를 함께 선택하거나 모두 해제하세요.';el('message').scrollIntoView();return;
  }
  load({shop:r.shop,member:r.member,devices:kinds(),roles:roles()});
 };
 const panel=add(section,'div');panel.className='connections';
 return section;
}
function filter(){
 for(const row of el('shops').children)row.hidden=!row.dataset.key.toLowerCase().includes(el('query').value.trim().toLowerCase());
}
async function load(body){
 if(busy){if(body)el('message').textContent='목록 갱신 중입니다. 잠시 후 다시 저장하세요.';return;}busy=true;
 try{
  const res=await fetch('/api/shop-translation/'+(body?'configure':'list'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body||{})});
  const data=await res.json();if(!res.ok)throw Error(data.error);
  const root=el('shops'),old=new Map([...root.children].map(node=>[node.dataset.key,node]));
  let online=0,total=0;
  for(const r of data.shops){
   const key=r.shop+' '+r.member,version=JSON.stringify([r.roles,r.devices]);
   let row=old.get(key);old.delete(key);
   if(!row||version!==row.dataset.version||body?.shop===r.shop){
    const fresh=paint(document.createDocumentFragment(),r);fresh.dataset.version=version;
    if(row)row.replaceWith(fresh);else root.append(fresh);
    row=fresh;
   }
   const panel=row.querySelector('.connections');panel.replaceChildren();
   for(const kind of r.devices){
    const d=r.connections.find(x=>x.device===kind);total++;
    if(['누적 번역 중','Dynamic 번역 중','작업 대기'].includes(d?.status))online++;
    const line=add(panel,'div');line.className='status';
    add(line,'strong',devices[kind]+' · '+(d?.status||'미연결'));
    add(line,'p','마지막 응답 '+time(d?.seen)+' · 저장 '+(d?.saved||0)+'건 · 마지막 저장 '+time(d?.last));
    for(const role of r.roles)add(line,'p',(role==='fill'?'누적':'Dynamic')+' · 작업 조회 '+time(d?.[role]?.checked)+' · 저장 '+(d?.[role]?.saved||0)+'건');
   }
   if(!r.devices.length)add(panel,'small','샵 운영 전용');
  }
  for(const row of old.values())row.remove();
  el('summary').textContent='사업자 '+data.shops.length+'곳 · 가동 및 작업 대기 '+online+' / '+total+'대 · '+time(Date.now())+' 기준 · 15초마다 갱신';
  el('message').textContent=body?'저장했습니다.':'';
  filter();
 }catch(e){el('message').textContent='조회 또는 저장 실패 · '+e.message+' · 이전 표시가 남아 있을 수 있습니다.';}
 finally{busy=false;}
}
el('query').oninput=filter;el('reload').onclick=()=>load();load();
setInterval(()=>{if(!document.hidden)load();},15000);
