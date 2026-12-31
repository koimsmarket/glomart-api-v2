(()=>{
'use strict';
const $=id=>document.getElementById(id),api='/api/gm/builder/shop-profile';
const langs='ko en zh vi ja tw th uz ne km id tl mn my kk si ru bn ur lo hi tr fa es fr'.split(' ');
const labels='한국어 영어 중국어 베트남어 일본어 대만중국어 태국어 우즈베크어 네팔어 캄보디아어 인도네시아어 필리핀어 몽골어 미얀마어 카자흐어 싱할라어 러시아어 벵골어 우르두어 라오어 힌디어 튀르키예어 페르시아어 스페인어 프랑스어'.split(' ');
const fields=['name','brief','detail'],msg=s=>$('status').textContent=s;
const code=l=>({zh:'zh-CN',tw:'zh-TW'})[l]||l;
let rows={},revision='',signature='',shop='',source='ko';
const read=()=>Object.fromEntries(fields.map(f=>[f,$(f).value.trim()]));
const complete=r=>fields.every(f=>r?.[f]?.trim());
function select(){
 const l=$('target').value,original=l===source,r=original?read():rows[l];
 $('manual').checked=!!r?.manual;$('manual').disabled=original;
 for(const f of fields){$('t'+f).value=r?.[f]||'';$('t'+f).readOnly=original||!r?.manual}
 $('preview').textContent=fields.map(f=>r?.[f]||'').join('\n\n')+'\n\n💬 G-Talk';
}
function stats(){
 langs.forEach((l,i)=>$('target').options[i].textContent=labels[i]+(l===source?' · 원본':rows[l]?.manual?' · 직접 수정':complete(rows[l])?' · 번역됨':' · 미완료'));
}
function invalidate(){
 signature='';for(const l of langs)if(!rows[l]?.manual)delete rows[l];
 stats();select();
}
$('src').onchange=()=>{
 const next=$('src').value;
 if(rows[next]?.manual&&!confirm('이 언어의 직접 수정본을 위의 원본으로 대체할까요?')){$('src').value=source;return}
 source=next;delete rows[next];invalidate();
};
for(const f of fields){
 $(f).oninput=invalidate;
 $('t'+f).oninput=()=>{const r=rows[$('target').value];r[f]=$('t'+f).value;$('preview').textContent=fields.map(k=>r[k]).join('\n\n')+'\n\n💬 G-Talk';stats()};
}
$('target').onchange=select;
$('manual').onchange=()=>{
 const l=$('target').value;
 if($('manual').checked)rows[l]={...rows[l],manual:true};else delete rows[l];
 select();stats();
};
async function translate(text,lang){
 const query=new URLSearchParams({client:'gtx',sl:code(source),tl:code(lang),dt:'t',q:text});
 const r=await fetch('https://translate.googleapis.com/translate_a/single?'+query,{credentials:'omit',signal:AbortSignal.timeout(15000)});
 if(!r.ok)throw Error('translation');
 return (await r.json())[0].map(s=>s[0]||'').join('').trim();
}
async function fill(){
 const base=read();if(!complete(base))throw Error('샵 이름과 간단소개, 상세소개를 모두 입력해 주세요.');
 const stamp=JSON.stringify([source,base]);
 if(signature!==stamp)invalidate();
 signature=stamp;rows[source]={...base,manual:false};
 const jobs=langs.filter(l=>!rows[l]?.manual&&!complete(rows[l]));
 let count=25-jobs.length;
 async function worker(){
  while(jobs.length){
   const l=jobs.shift();
   try{
    const parts=(await translate(fields.map(f=>base[f]).join('\n||| \n'),l)).split(/\s*\| *\| *\|\s*/);
    const r={manual:false};
    for(const [i,f] of fields.entries())r[f]=parts.length===3?parts[i].trim():await translate(base[f],l);
    if(complete(r)){rows[l]=r;count++}
   }catch{}
   msg('번역 완료 '+count+' / 25');stats();
  }
 }
 await Promise.all([worker(),worker(),worker()]);
 stats();const missing=langs.filter(l=>!complete(rows[l]));
 if(missing.length){$('target').value=missing[0];select();throw Error('저장 전 미완료 언어가 있습니다. 다시 번역하거나 직접 입력해 주세요. '+missing.join(', '))}
 select();
}
async function run(save){
 $('panel').disabled=true;
 try{
  if(save&&!$('pw').value)throw Error('관리자 비밀번호를 입력해 주세요.');
  await fill();
  if(!save)return msg('25개 언어가 준비됐습니다. 아직 저장되지 않았습니다.');
  const r=await fetch(api,{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':$('pw').value},body:JSON.stringify({shop,source,rows,revision})});
  if(!r.ok)throw Error(r.status===409?'다른 관리자가 수정했습니다. 다시 조회하세요.':'저장에 실패했습니다. 관리자 인증과 입력 길이를 확인하세요.');
  const saved=(await r.json()).profile;revision=saved.revision;
  const p=await get('?shop='+shop);
  if(p.profile?.revision!==revision||!langs.every(l=>complete(p.profile.rows[l])))throw Error('저장 후 확인이 필요합니다.');
  rows=p.profile.rows;stats();select();msg('25개 언어를 저장하고 다시 확인했습니다.');
 }catch(e){msg(e.message)}finally{$('pw').value='';$('panel').disabled=false}
}
$('save').onclick=()=>run(true);$('translate').onclick=()=>run(false);
async function get(q){const r=await fetch(api+q,{cache:'no-store'});if(!r.ok)throw Error();return r.json()}
async function load(){
 $('panel').disabled=true;$('pw').value='';
 try{
  const id=$('shop').value;if(!id)throw Error();
  const {profile:p}=await get('?shop='+id);shop=id;
  source=$('src').value=p?.source||'ko';rows=p?.rows||{};revision=p?.revision||'';
  for(const f of fields)$(f).value=rows[source]?.[f]||'';
  signature=JSON.stringify([source,read()]);$('target').value=source==='en'?'ko':'en';
  stats();select();msg(p?'저장된 소개를 불러왔습니다.':'등록 전에는 기존 샵 정보가 표시됩니다.');$('panel').disabled=false;
 }catch{msg('샵 정보를 읽을 수 없습니다. 로그인과 연결을 확인하세요.')}
}
$('shop').onchange=load;
langs.forEach((l,i)=>{for(const id of ['src','target'])$(id).add(new Option(labels[i],l))});
get('').then(({shops})=>{for(const s of shops)$('shop').add(new Option(s.shop+' · '+s.members,s.shop));return load()}).catch(()=>msg('관리자 로그인과 연결을 확인하세요.'));
})();
