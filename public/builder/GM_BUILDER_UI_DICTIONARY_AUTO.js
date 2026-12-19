const API=location.origin;function esc(v){return String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}function log(v){document.getElementById('log').textContent=typeof v==='string'?v:JSON.stringify(v,null,2);}// GM_UI_AUTO_V029: Reuse the existing server-side derzon admin login. No new auth bypass.
// One login dialog is shared by concurrent requests. Retry the original request only once.
let gmAdminLoginPending=null;
function gmAdminAuthRequired(r){
 if(r.status===401)return true;
 try{return r.redirected&&new URL(r.url).pathname==='/gm-admin-auth/login';}catch(_){return false;}
}
function gmAdminLoginDialog(){
 if(gmAdminLoginPending)return gmAdminLoginPending;
 const panel=document.getElementById('gmUiAdminLogin'),form=document.getElementById('gmUiAdminLoginForm');
 const password=document.getElementById('gmUiAdminPassword'),error=document.getElementById('gmUiAdminLoginError');
 const submit=document.getElementById('gmUiAdminLoginSubmit'),cancel=document.getElementById('gmUiAdminLoginCancel');
 gmAdminLoginPending=new Promise((resolve,reject)=>{
  let finished=false;
  const finish=(err)=>{
   if(finished)return;finished=true;form.removeEventListener('submit',onSubmit);cancel.removeEventListener('click',onCancel);
   password.value='';submit.disabled=false;const hint=document.getElementById('gmUiAdminPasswordHint');if(hint)hint.textContent='입력 대기';panel.hidden=true;panel.style.display='none';gmAdminLoginPending=null;
   if(err)reject(err);else resolve();
  };
  const onCancel=()=>finish(new Error('관리자 인증을 취소했습니다. 작업은 실행되지 않았습니다.'));
  const onSubmit=async(e)=>{
   e.preventDefault();if(finished)return;
   const p=password.value;if(!p)return;password.value='';
   submit.disabled=true;error.textContent='관리자 인증 확인 중...';
   try{
    const r=await fetch('/gm-admin-auth/login',{method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',cache:'no-store',body:JSON.stringify({password:p})});
    password.value='';
    if(r.ok){error.textContent='관리자 인증 성공 · 요청 재실행 중';finish();return;}
    if(r.status===429)error.textContent='인증 시도가 제한되었습니다. 잠시 후 다시 인증해 주세요.';
    else if(r.status===401)error.textContent='관리자 비밀번호가 일치하지 않습니다.';
    else error.textContent='인증 실패 (HTTP '+r.status+').';
   }catch(_){error.textContent='서버 연결에 실패했습니다.';}
   finally{submit.disabled=false;if(!finished)password.focus();}
  };
  panel.hidden=false;panel.style.display='flex';error.textContent='관리자 세션이 만료되었습니다. 인증하면 요청했던 작업을 이어서 진행합니다.';
  form.addEventListener('submit',onSubmit);cancel.addEventListener('click',onCancel);password.focus();
 });
 return gmAdminLoginPending;
}
async function jfetch(u,o,retried){
 const r=await fetch(u,{...o,credentials:'same-origin'});
 if(gmAdminAuthRequired(r)){
  if(retried)throw new Error('인증 후에도 접근이 거부되었습니다. 관리자 세션을 확인해 주세요.');
  await gmAdminLoginDialog();return jfetch(u,o,true);
 }
 const ct=String(r.headers.get('content-type')||'');
 if(!ct.includes('json'))throw new Error('JSON 응답이 아닙니다 (HTTP '+r.status+').');
 const j=await r.json();if(!r.ok||j.ok===false)throw new Error(j.error||('HTTP '+r.status));return j;
}async function loadAll(){try{const [s,p]=await Promise.all([jfetch(API+'/api/gm/builder/ui-dictionary-auto/status?t='+Date.now()),jfetch(API+'/api/gm/builder/ui-dictionary-auto/pending?t='+Date.now())]);document.getElementById('status').textContent='사전 '+s.dictionary.total+'건 · 활성 '+s.dictionary.active+' · 재번역 '+s.dictionary.recheck+' · pending '+(p.items||[]).length+'건';document.getElementById('rows').innerHTML=(p.items||[]).map(x=>'<tr><td><input type="checkbox" class="pchk" value="'+x.pending_id+'"></td><td><b>'+esc(x.change_type)+'</b><br><span class="small">'+esc(x.source_type)+'</span></td><td>'+esc(x.gm_code||'(자동발급)')+'</td><td>'+esc(x.previous_text_ko||'')+'</td><td>'+(x.review_hold?'<strong style="color:#a13814">승인 제외 · '+esc(({AUTHORED_CONVERSATION:'대화 본문 숨김',UI_VARIABLE_INSTANCE:'변수 분리 필요',ALREADY_IN_DICTIONARY:'기존 사전 중복',DUPLICATED_UI_LABEL:'중복 표시'})[x.review_hold]||x.review_hold)+'</strong><br>':'')+esc(x.source_text_ko||'')+'</td><td>'+esc(x.page_name||'')+'</td><td><span class="small">'+esc(x.source_locator||x.source_file||'')+'</span></td><td>'+esc(x.seen_count||0)+'</td><td>'+esc(x.last_seen_at||'')+'</td></tr>').join('')||'<tr><td colspan="9">pending 없음</td></tr>';log({status:s,pending_count:(p.items||[]).length});}catch(e){log(String(e));}}function ids(){return Array.from(document.querySelectorAll('.pchk:checked')).map(x=>Number(x.value));}function selectAll(v){document.querySelectorAll('.pchk').forEach(x=>x.checked=v);}async function approveSelected(btn){const a=ids();if(!a.length)return alert('선택하세요.');if(!confirm('선택 '+a.length+'건을 UI 사전에 반영할까요?'))return;const password=await gmUiAskAdminPassword('Pending 선택 승인');if(!password)return;btn.disabled=true;try{const j=await jfetch(API+'/api/gm/builder/ui-dictionary-auto/approve',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify({pending_ids:a})});gmPendingStatus('선택 승인 '+Number(j.applied||0)+'건 · 제외 '+Number(j.skipped_count||0)+'건');log(j);await loadAll();}catch(e){gmPendingStatus('선택 승인 실패: '+String(e));log(String(e));}finally{btn.disabled=false;}}async function ignoreSelected(btn){const a=ids();if(!a.length)return alert('선택하세요.');btn.disabled=true;try{log(await jfetch(API+'/api/gm/builder/ui-dictionary-auto/ignore',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({pending_ids:a})}));await loadAll();}catch(e){log(String(e));}finally{btn.disabled=false;}}
async function loadV2(){try{const j=await jfetch(API+'/api/gm/builder/ui-dictionary-auto/v2/status?t='+Date.now());const d=j.dictionary||{};document.getElementById('v2status').textContent='사전 '+(d.total||0)+'건 · 변수문구 '+(d.variable||0)+' · 사용 '+(d.use_count||0)+' · 번역미완성 '+(d.translation_pending||0);document.getElementById('v2rows').innerHTML=(j.recent||[]).map(x=>'<tr><td>'+esc(x.gm_code)+'</td><td>'+esc(x.kr)+'</td><td>'+esc(x.has_variable||'N')+'</td><td>'+esc(x.translation_status)+'</td><td>'+esc(x.use_count||0)+'</td><td>'+esc(x.last_used_at||'')+'</td><td>'+esc(x.updated_at||'')+'</td></tr>').join('')||'<tr><td colspan="7">V2 기록 없음</td></tr>';await loadAutomationStatus();return j;}catch(e){document.getElementById('v2status').textContent=String(e);await loadAutomationStatus();throw e;}}
async function retryV2(btn){return startClientTranslation(btn);}


// GM_UI_AUTO_V030: manual translation updates DB only; JSON publish is an explicit separate action.
async function publishJsonV2(btn){
 if(!confirm('현재 DB 번역값으로 25개 언어 JSON을 준비할까요?\n공개 버전은 변경되지 않습니다. 관리자 버전 갱신은 별도 실행합니다.'))return;
 btn.disabled=true;
 try{
  const j=await jfetch(API+'/api/gm/builder/ui-dictionary-auto/v2/publish-json',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  log({action:'JSON_PREPARED_VERSION_UNCHANGED',...j});alert('25개 언어 JSON 준비 완료. 공개 버전은 변경하지 않았습니다.');await loadAutomationStatus();
 }catch(e){log('JSON 제작 실패: '+String(e));}
 finally{btn.disabled=false;}
}

async function manualUiVersionNext(){
 if(!confirm('관리자 승인: 준비된 UI 사전의 새 버전을 발행할까요?\n이 작업 후 단말에서 새 사전을 다운로드합니다.'))return;
 try{
  const j=await jfetch(API+'/api/gm/builder/ui-dictionary-auto/v2/version-next',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  log({action:'MANUAL_UI_VERSION_RELEASE',...j});alert('UI 사전 버전 처리 완료: '+(j.version||'-'));await loadAutomationStatus();
 }catch(e){log('UI 버전 갱신 실패: '+String(e));alert(String(e));}
}
function addManualUiVersionButton(){
 const old=document.querySelector('[onclick*="publishJsonV2"]');if(!old||document.getElementById('gmUiManualVersionNext'))return;
 const b=document.createElement('button');b.type='button';b.id='gmUiManualVersionNext';b.textContent='UI 사전 버전 갱신 (관리자)';b.onclick=manualUiVersionNext;
 old.insertAdjacentElement('afterend',b);
}
document.addEventListener('DOMContentLoaded',addManualUiVersionButton);
async function loadAutomationStatus(){try{const r=await jfetch(API+'/api/gm/builder/ui-dictionary-auto/v2/automation-status?t='+Date.now());const a=r.automation||{};const el=document.getElementById('autoRunStatus');if(el)el.textContent='자동화 '+(a.state||'IDLE')+' · 원인 '+(a.reason||'-')+' · 미완성 '+(a.remaining==null?'-':a.remaining)+' · 버전 '+(a.version||'-')+(a.error?' · 오류 '+a.error:'')+(a.remaining_cells==null?'':' · 남은 번역 셀 '+a.remaining_cells)+(a.retry_at?' · 재개 예정 '+a.retry_at:'')+(a.verified_languages?' · JSON 검증 '+a.verified_languages+'개 언어':'')+(a.upstream&&a.upstream.rate_limited?' · 번역 API 제한 ('+(a.upstream.last_http||'?')+')':'');}catch(e){const el=document.getElementById('autoRunStatus');if(el)el.textContent='자동화 상태 확인 실패: '+String(e);}}
loadAll();loadV2();

// V037: automatically start and resume client translation whenever the authorised
// Builder page is active. Persist translated text (never credentials) before upload.
const GM_CLIENT_LANG_TARGET={tw:'zh-TW'};
const GM_CLIENT_LANGS=['en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'];
const GM_CLIENT_QUEUE_KEY='gm_ui_auto_v037_pending_cells';
const GM_CLIENT_UPLOAD_BATCH=50;
const GM_CLIENT_BATCH_CHAR_LIMIT=1900; // product runtime V060 serial tags; leave room for markers
let gmClientRunning=false,gmClientStop=false,gmClientAutoTimer=null,gmClientNextAttemptAt=0;
let gmClientSuccess=0,gmClientFailed=0,gmClientSaved=0;
const gmClientSleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function gmClientStatus(message){const el=document.getElementById('clientTranslationStatus');if(el)el.textContent=message;}
function gmClientQueueRead(){
 try{const x=JSON.parse(localStorage.getItem(GM_CLIENT_QUEUE_KEY)||'[]');return Array.isArray(x)?x.filter(y=>y&&y.gm_code&&y.kr&&GM_CLIENT_LANGS.includes(y.lang)&&y.value).slice(0,500):[];}
 catch(_){return [];}
}
function gmClientQueueWrite(a){
 // localStorage holds translation text only: never the derzon password or session keys.
 localStorage.setItem(GM_CLIENT_QUEUE_KEY,JSON.stringify(a));
}
function gmClientQueueAdd(item){
 const a=gmClientQueueRead(),key=item.gm_code+':'+item.lang;
 const idx=a.findIndex(x=>x.gm_code+':'+x.lang===key);
 if(idx>=0)a[idx]=item;else a.push(item);
 gmClientQueueWrite(a);
}
function stopClientTranslation(){gmClientStop=true;gmClientStatus('중단 요청됨 · 이미 번역된 셀은 이 브라우저에 보관됩니다.');}
function gmClientProtect(text){
 const tokens=[];const safe=String(text||'').replace(/%[dsm]/g,m=>{tokens.push(m);return 'ZZGMKEEP'+(tokens.length-1)+'ZZ';});
 return {safe,restore(out){let x=String(out||'');for(let i=0;i<tokens.length;i++)x=x.replace(new RegExp('ZZGMKEEP\\s*'+i+'ZZ','g'),tokens[i]);return x;}};
}
async function gmClientTranslate(kr,lang){
 const target=GM_CLIENT_LANG_TARGET[lang]||lang,p=gmClientProtect(kr);
 const url='https://translate.googleapis.com/translate_a/single?client=gtx&sl=ko&tl='+encodeURIComponent(target)+'&dt=t&q='+encodeURIComponent(p.safe);
 let r;
 try{r=await fetch(url,{mode:'cors',credentials:'omit',cache:'no-store'});}
 catch(e){throw Error('BROWSER_CORS_OR_NETWORK_BLOCK: '+String(e&&e.message||e));}
 if(r.status===429||r.status===403)throw Error('GOOGLE_RATE_LIMIT_HTTP_'+r.status);
 if(!r.ok)throw Error('HTTP_'+r.status);
 const j=await r.json();let value='';for(const x of (j&&j[0])||[])if(x&&x[0])value+=x[0];
 value=p.restore(value).trim();
 if(!value||value===kr)throw Error('EMPTY_OR_UNTRANSLATED');
 if((kr.match(/%[dsm]/g)||[]).join('|')!==(value.match(/%[dsm]/g)||[]).join('|'))throw Error('PLACEHOLDER_MISMATCH');
 return value;
}
// GM_UI_BATCH_V001: isolated reuse of GM_PRODUCT_I18N_RUNTIME's serial-tag,
// ~2,000-character, partial-success/bisect method. Do NOT load product DOM/queues.
// Language groups are never mixed. No positional fallback is allowed.
function gmUiBatchTag(i){return 'GM'+String(i+1).padStart(3,'0');}
function gmUiBatchGroups(items){
 const groups=[];
 for(const lang of GM_CLIENT_LANGS){
  let current=[],length=0;
  for(const row of items){
   if(!(row.missing||[]).includes(lang))continue;
   const prepared=gmClientProtect(row.kr),text=prepared.safe;
   if(!text.trim()||text.length>1800)continue;
   const cost=text.length+15;
   if(current.length&&(length+cost>GM_CLIENT_BATCH_CHAR_LIMIT||current.length>=20)){
    groups.push({lang,rows:current});current=[];length=0;
   }
   current.push(row);length+=cost;
  }
  if(current.length)groups.push({lang,rows:current});
 }
 return groups;
}
async function gmUiBatchRequest(rows,lang){
 const entries=rows.map((row,i)=>({row,tag:gmUiBatchTag(i),protect:gmClientProtect(row.kr)}));
 const payload=entries.map(x=>x.tag+': '+x.protect.safe).join('\n');
 const target=GM_CLIENT_LANG_TARGET[lang]||lang;
 const url='https://translate.googleapis.com/translate_a/single?client=gtx&sl=ko&tl='+encodeURIComponent(target)+'&dt=t&q='+encodeURIComponent(payload);
 let r;try{r=await fetch(url,{mode:'cors',credentials:'omit',cache:'no-store'});}
 catch(e){throw Error('BROWSER_CORS_OR_NETWORK_BLOCK: '+String(e&&e.message||e));}
 if(r.status===403||r.status===429)throw Error('GOOGLE_RATE_LIMIT_HTTP_'+r.status);
 if(!r.ok)throw Error('GOOGLE_HTTP_'+r.status);
 const j=await r.json();const output=((j&&j[0])||[]).map(x=>String(x&&x[0]||'')).join('');
 // Read only explicit serial tags. Never infer output association by line position.
 const marker=/\bGM\s*0*(\d{1,3})\s*[:：.\-]?\s*/gi;
 const matches=[...output.matchAll(marker)],seen=new Map();
 for(let i=0;i<matches.length;i++){
  const index=Number(matches[i][1])-1;
  if(index<0||index>=entries.length||seen.has(index))continue;
  const value=output.slice(matches[i].index+matches[i][0].length,i+1<matches.length?matches[i+1].index:output.length).trim();
  const x=entries[index];const restored=x.protect.restore(value).trim();
  if(!restored||restored===x.row.kr)continue;
  if((x.row.kr.match(/%[dsm]/g)||[]).join('|')!==(restored.match(/%[dsm]/g)||[]).join('|'))continue;
  if(/ZZGMKEEP/i.test(restored))continue;
  seen.set(index,restored);
 }
 return seen;
}
async function gmUiTranslateGroup(rows,lang,onResult){
 if(!rows.length)return;
 // Small split-retries for damaged tags or partial Google responses.
 async function run(part,depth){
  if(gmClientStop||!part.length)return;
  let matched;
  try{matched=await gmUiBatchRequest(part,lang);}
  catch(e){if(/429|403|CORS|NETWORK/.test(String(e.message||e)))throw e;matched=new Map();}
  for(const [i,value] of matched)await onResult(part[i],lang,value);
  const missing=part.filter((_,i)=>!matched.has(i));
  if(!missing.length)return;
  if(missing.length===1){
   // Single cell fallback only for this failed tag; already committed cells never repeat.
   const row=missing[0];await onResult(row,lang,await gmClientTranslate(row.kr,lang));return;
  }
  if(depth>=3){for(const row of missing)await onResult(row,lang,await gmClientTranslate(row.kr,lang));return;}
  const half=Math.ceil(missing.length/2);
  await run(missing.slice(0,half),depth+1);
  await run(missing.slice(half),depth+1);
 }
 await run(rows,0);
}
// V043: automatically retry translation after transient server/session failures.
// Existing server-side derzon authorization remains the only upload permission.
// No per-cell password prompt or permanent client-side authentication block.
let dictionaryTicket=null;
async function gmClientAutoFetch(action,body){
  const r=await workRequest(dictionaryTicket.token,action,body);
  if(r.status===401||r.status===403){dictionaryTicket=null;throw Error('GM_UI_AUTO_SESSION_UNAVAILABLE_HTTP_'+r.status);}
  let j;try{j=await r.json();}catch(_){throw Error('GM_UI_AUTO_NON_JSON_HTTP_'+r.status);}
  if(!r.ok||!j.ok)throw Error(String(j.error||'HTTP_'+r.status)+': '+String(j.detail||r.status));
  return j;
}
async function gmClientUpload(items){
  return gmClientAutoFetch('save',{items});
}
async function gmClientFlush(){
 const a=gmClientQueueRead();if(!a.length)return true;
 const portion=a.slice(0,GM_CLIENT_UPLOAD_BATCH);
 gmClientStatus('서버에 자동 저장 중 · 대기 '+a.length+'셀');
 const result=await gmClientUpload(portion);
 // Remove only after server acknowledged a committed transaction.
 const signature=x=>JSON.stringify([x.gm_code,x.lang,x.kr,x.value]);
 const sigs=new Set(portion.map(signature));
 gmClientQueueWrite(gmClientQueueRead().filter(x=>!sigs.has(signature(x))));
 if(result.stale)console.info('[GM_UI_SOURCE_REFRESH]',{skipped:result.stale});
 gmClientSaved+=Number(result.saved||0);
 gmClientStatus('서버 DB 저장 '+gmClientSaved+'셀 · 브라우저 보관 '+gmClientQueueRead().length+'셀');
 console.log('[GM_UI_CLIENT_UPLOAD_ACK_V037]',JSON.stringify({saved:result.saved,already:result.already,waiting:gmClientQueueRead().length}));
 return true;
}
async function startClientTranslation(btn){
 if(gmClientRunning)return;
 gmClientRunning=true;gmClientStop=false;if(btn)btn.disabled=true;
 try{
  gmClientStatus('누락 번역 자동 조회 · 기기 번역 실행');
  dictionaryTicket??={token:await beginBuilderRun({type:'dictionary'})};
  // First upload any translations persisted before navigation/refresh.
  while(gmClientQueueRead().length&&!gmClientStop)await gmClientFlush();
  for(let round=0;round<200&&!gmClientStop;round++){
   const data=await gmClientAutoFetch('next',{});
   if(!data.items||!data.items.length){gmClientStatus('누락 셀 0건 · JSON 발행 상태 확인');break;}
   let produced=0,translationError=null;
   try{
    // All missing cells of one language are translated together; 20 UI rows
    // are no longer 20*24 separate Google requests.
    const groups=gmUiBatchGroups(data.items);
    for(const group of groups){
     if(gmClientStop)break;
     gmClientStatus('일괄 번역 '+group.lang+' · '+group.rows.length+'문구 · 서버 저장 '+gmClientSaved+'셀');
     await gmUiTranslateGroup(group.rows,group.lang,async(row,lang,value)=>{
      if(gmClientStop)return;
      if(gmClientQueueRead().some(x=>x.gm_code===row.gm_code&&x.lang===lang&&x.kr===row.kr))return;
      gmClientQueueAdd({gm_code:row.gm_code,kr:row.kr,lang,value});gmClientSuccess++;produced++;
      if(gmClientQueueRead().length>=GM_CLIENT_UPLOAD_BATCH)await gmClientFlush();
     });
    }
   }catch(e){gmClientFailed++;translationError=e;}
   if(gmClientQueueRead().length&&!gmClientStop)await gmClientFlush();
   if(translationError){
    const error=String(translationError.message||translationError);
    gmClientStatus('외부 번역 제한 · '+error+' · 재시도 예약 · 저장 '+gmClientSaved+'셀');
    console.warn('[GM_UI_CLIENT_TRANSLATION_RETRY_V037]',error);
    gmClientSchedule(15*60*1000);break;
   }
   if(!produced)break;
  }
  await loadV2();
 }catch(e){
  const message=String(e&&e.message||e);
  gmClientStatus('자동 처리 보류: '+message+' · 보관 '+gmClientQueueRead().length+'셀');
   // Failed uploads stay in localStorage until the server confirms DB commit.
   // A server restart must never permanently disable the background job.
   const authUnavailable=/GM_UI_AUTO_SESSION_UNAVAILABLE_HTTP_|ADMIN_LOGIN_REQUIRED|ADMIN_SESSION_REQUIRED|ORIGIN_REJECTED/.test(message);
   console.warn('[GM_UI_CLIENT_AUTO_PAUSED_V043]',JSON.stringify({reason:authUnavailable?'SESSION_RECHECK':'RETRYABLE_FAILURE',pending:gmClientQueueRead().length,error:message}));
   gmClientSchedule(authUnavailable?30000:60000);
 }finally{
   if(gmClientStop||!gmClientAutoTimer){finishBuilderRun(dictionaryTicket);dictionaryTicket=null;}
   gmClientRunning=false;if(btn)btn.disabled=false;}
}
function gmClientSchedule(delay){
 gmClientNextAttemptAt=Date.now()+delay;
 if(gmClientAutoTimer)clearTimeout(gmClientAutoTimer);
 gmClientAutoTimer=setTimeout(()=>{gmClientAutoTimer=null;if((dictionaryTicket||!document.hidden)&&navigator.onLine)void startClientTranslation();},delay);
}
function gmClientAutoBoot(){
 gmClientStatus('자동 실행 준비 · 관리자 클라이언트가 열리면 번역을 시작합니다.');
 gmClientSchedule(1500);
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!gmClientRunning&&Date.now()>=gmClientNextAttemptAt)gmClientSchedule(1500);});
 window.addEventListener('online',()=>{if(!gmClientRunning&&Date.now()>=gmClientNextAttemptAt)gmClientSchedule(1500);});
 // New dictionary rows are discovered server-side; query periodically only while open.
 setInterval(()=>{if(!document.hidden&&!gmClientRunning&&!gmClientAutoTimer&&Date.now()>=gmClientNextAttemptAt)gmClientSchedule(1500);},60000);
}
function gmClientResume(btn){void startClientTranslation(btn);}
gmClientAutoBoot();

// GM_UI_PENDING_CLEAN_V003: read-only backup, human-readable CSV, explicit DELETE actions.
let gmPendingLastBackup=null;
function gmPendingFileDownload(content,mime,name){
 const blob=new Blob([content],{type:mime});const url=URL.createObjectURL(blob),a=document.createElement('a');
 a.href=url;a.download=name;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),30000);
}

// One-operation password dialog; the server continues to verify derzon's hash.
function gmUiAskAdminPassword(purpose){
 return new Promise(resolve=>{
  const cover=document.createElement('div');cover.style.cssText='position:fixed;inset:0;z-index:100001;background:rgba(0,0,0,.57);display:flex;align-items:center;justify-content:center;padding:16px';
  const form=document.createElement('form');form.style.cssText='max-width:430px;width:100%;box-sizing:border-box;border-radius:12px;background:white;color:#222;padding:22px';
  const title=document.createElement('h3');title.textContent=purpose+' · 관리자 비밀번호';
  const label=document.createElement('div');label.textContent='승인 계정: derzon';label.style.marginBottom='10px';
  const input=document.createElement('input');input.type='password';input.maxLength=256;input.autocomplete='off';input.autocapitalize='off';input.spellcheck=false;input.setAttribute('lang','en');input.style.cssText='display:block;width:100%;box-sizing:border-box;padding:12px;border:1px solid #999;border-radius:5px';
  const hint=document.createElement('div');hint.style.cssText='font-size:12px;color:#555;margin-top:6px';hint.textContent='입력 대기';
  input.addEventListener('input',()=>{let v=input.value;hint.textContent=!v?'입력 대기':(/[\u3131-\u318e\uac00-\ud7a3]/.test(v)?'한글 포함 입력됨 · 한/영 확인':'입력됨 · '+v.length+'자 (한글 문자 없음)');});
  const ok=document.createElement('button');ok.type='submit';ok.textContent='비밀번호 인증 후 실행';
  const cancel=document.createElement('button');cancel.type='button';cancel.textContent='취소';cancel.className='gray';cancel.style.marginLeft='8px';
  function finish(v){input.value='';cover.remove();resolve(v);}
  form.addEventListener('submit',e=>{e.preventDefault();finish(input.value||null);});cancel.addEventListener('click',()=>finish(null));
  form.append(title,label,input,hint,ok,cancel);cover.append(form);document.body.append(cover);input.focus();
 });
}

function gmPendingStatus(text){const el=document.getElementById('gmPendingOperationStatus');if(el)el.textContent=text;}
async function gmPendingExport(btn,format){
 btn.disabled=true;
 try{
  const password=await gmUiAskAdminPassword('후보 전체 다운로드');if(!password)return;
  const r=await fetch(API+'/api/gm/builder/ui-dictionary-auto/pending-clean/export',{cache:'no-store',credentials:'same-origin',headers:{'x-gm-builder-admin-password':password}});
  const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||'HTTP '+r.status);
  const date=new Date().toISOString().slice(0,19).replace(/[:-]/g,'');
  if(format==='csv'){
   const fields=[['pending_id','ID'],['change_type','구분'],['source_text_ko','한국어 문구'],['previous_text_ko','기존 문구'],['page_name','페이지'],['source_locator','출처'],['source_type','수집형태'],['seen_count','수집횟수'],['last_seen_at','마지막 발견']];
   const cell=v=>{let text=String(v==null?'':v);if(/^[\s]*[=+@-]/.test(text))text="'"+text;return '"'+text.replace(/"/g,'""')+'"';};
   const content='\ufeff'+[fields.map(x=>cell(x[1])).join(','),...(j.items||[]).map(x=>fields.map(f=>cell(x[f[0]])).join(','))].join('\r\n');
   gmPendingFileDownload(content,'text/csv;charset=utf-8','GM_UI_PENDING_REVIEW_'+date+'.csv');
   gmPendingStatus('후보 CSV 생성 완료 · '+j.snapshot.count+'건 · 브라우저 다운로드 요청됨');log({action:'PENDING_REVIEW_CSV',count:j.snapshot.count});
  }else{
   gmPendingFileDownload(JSON.stringify(j,null,2),'application/json;charset=utf-8','GM_UI_PENDING_BACKUP_'+date+'.json');
   gmPendingLastBackup={count:j.snapshot.count,sha256:j.snapshot.sha256};
   gmPendingStatus('후보 JSON 백업 생성 완료 · '+j.snapshot.count+'건 · 다운로드 요청됨');log({action:'PENDING_BACKUP_JSON',count:j.snapshot.count,sha256:j.snapshot.sha256});
  }
 }catch(e){gmPendingStatus('후보 다운로드 실패 · '+String(e));log('후보 다운로드 실패: '+String(e));}finally{btn.disabled=false;}
}
// GM_PENDING_PROMOTE_V001: single-action promotion; server does authoritative validation.
async function promotePendingOnce(btn){
 if(!confirm('서버에서 Pending 후보를 재조회하여 정상 NEW/CHANGED 문구만 정식 UI 사전에 등록합니다.\\n오류·중복·REMOVED는 건너뜁니다. 계속할까요?'))return;
 const password=await gmUiAskAdminPassword('Pending → UI 사전 일괄 등록');
 if(!password)return;
 btn.disabled=true;gmPendingStatus('Pending 검증 및 정식 UI 사전 등록 중...');
 try{
  const r=await fetch(API+'/api/gm/builder/ui-dictionary-auto/approve',{
    method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},
    body:JSON.stringify({auto_only:true})
  });
  const j=await r.json();
  if(!r.ok||!j.ok)throw Error((j.error||'HTTP '+r.status)+(j.detail?' · '+j.detail:''));
  const msg='정식 사전 등록 '+Number(j.applied||0)+'건 · 제외 '+Number(j.skipped_count||0)+'건 · Pending 남은 건수는 아래 상태를 새로고침해 확인';
  gmPendingStatus(msg);log({action:'PENDING_PROMOTE',...j});await loadAll();await loadV2();
 }catch(e){gmPendingStatus('정식 사전 등록 실패 · '+String(e));log('PENDING_PROMOTE_FAILED: '+String(e));}
 finally{btn.disabled=false;}
}
async function gmPendingDeleteSelected(btn){
 const selected=ids();if(!selected.length)return alert('삭제할 후보를 먼저 체크하세요.');
 if(!confirm('체크한 대기 후보 '+selected.length+'건을 삭제할까요?\n정식 UI 사전과 번역 JSON에는 영향이 없습니다.'))return;
 const password=await gmUiAskAdminPassword('선택삭제');if(!password)return;
 btn.disabled=true;
 try{
  const r=await fetch(API+'/api/gm/builder/ui-dictionary-auto/pending-clean/delete-selected',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify({pending_ids:selected})});
  const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||'HTTP '+r.status);
  gmPendingLastBackup=null;gmPendingStatus('선택삭제 서버 처리 완료 · 실제 결과 '+JSON.stringify(j));log({action:'PENDING_DELETE_SELECTED',...j});await loadAll();
 }catch(e){gmPendingStatus('선택삭제 실패 · '+String(e));log('선택삭제 실패: '+String(e));}finally{btn.disabled=false;}
}
async function gmPendingDeleteAll(btn){
 if(!gmPendingLastBackup)return alert('전체삭제 전에 위의 [전체 JSON 백업]을 먼저 다운로드하세요.');
 if(!confirm('대기 후보 '+gmPendingLastBackup.count+'건을 모두 삭제합니다.\n정식 UI 사전은 삭제하지 않습니다.\n백업 JSON 파일을 보관했습니까?'))return;
 
 const password=await gmUiAskAdminPassword('전체삭제');if(!password)return;
 btn.disabled=true;
 try{
  const r=await fetch(API+'/api/gm/builder/ui-dictionary-auto/pending-clean/delete-all',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify({snapshot:gmPendingLastBackup})});
  const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||'HTTP '+r.status);
  gmPendingLastBackup=null;gmPendingStatus('전체삭제 서버 처리 완료 · 실제 결과 '+JSON.stringify(j));log({action:'PENDING_DELETE_ALL',...j});await loadAll();
 }catch(e){gmPendingStatus('전체삭제 실패 · '+String(e));log('전체삭제 실패: '+String(e)+' (백업 이후 신규 수집이 있었다면 백업을 다시 받으세요)');}finally{btn.disabled=false;}
}

// GM_UI_PENDING_CSV_V003: visible file upload directly into EXISTING gm_ui_dictionary_pending.
function gmUiCsvParse(src){
 src=String(src||'').replace(/^\uFEFF/,'');const lines=[];let row=[],field='',inQuote=false;
 for(let i=0;i<src.length;i++){
  const ch=src[i];
  if(inQuote){if(ch==='"'&&src[i+1]==='"'){field+='"';i++;}else if(ch==='"')inQuote=false;else field+=ch;}
  else if(ch==='"'){if(field)throw Error('CSV 인용부호 오류');inQuote=true;}
  else if(ch===','){row.push(field);field='';}
  else if(ch==='\r'||ch==='\n'){if(ch==='\r'&&src[i+1]==='\n')i++;row.push(field);if(row.some(c=>c!==''))lines.push(row);row=[];field='';}
  else field+=ch;
 }
 if(inQuote)throw Error('CSV 닫히지 않은 인용부호');if(field||row.length){row.push(field);lines.push(row);}
 if(!lines.length)throw Error('CSV가 비었습니다');const keys=lines.shift().map(c=>c.trim());
 if(new Set(keys).size!==keys.length)throw Error('CSV 중복 컬럼');
 return lines.map((r,i)=>{if(r.length!==keys.length)throw Error('CSV 컬럼 수 불일치: '+(i+2)+'행');return Object.fromEntries(keys.map((k,j)=>[k,r[j]]));});
}
// V013: report ALL CSV rows (including held entries) with original Korean and reason.
function gmUiPendingReconcileReport(data,stage){
 const columns=['row','pending_id','source_text_ko','canonical','result','reason','new_pending_id'];
 const csv='\ufeff'+columns.join(',')+'\r\n'+(data.report||[]).map(r=>columns.map(k=>'"'+String(r[k]??'').replace(/"/g,'""')+'"').join(',')).join('\r\n');
 gmPendingFileDownload(csv,'text/csv;charset=utf-8','gm_ui_pending_'+stage+'_V013.csv');
}
// GM_UI_PENDING_FULL_V012: all rows, including approved history, are counted and reconciled.
// V014: bounded reconcile prevents one large CSV from holding a DB transaction
// or exceeding reverse-proxy timeouts. Report every row and its HELD reason.
async function gmUiUploadPendingCsv(btn){
 const input=document.getElementById('gmUiPendingCsvFile'),file=input&&input.files&&input.files[0];
 if(!file)return alert('CSV 파일을 선택하세요.');btn.disabled=true;
 try{
  if(file.size>8*1024*1024)throw Error('CSV 파일이 너무 큽니다');
  const rows=gmUiCsvParse(await file.text());if(!rows.length)throw Error('CSV에 데이터가 없습니다');
  if(!rows.every(r=>['pending_id','source_text_ko','change_type','status'].every(k=>k in r)))
   throw Error('PENDING CSV 필수 컬럼이 없습니다.');
  const password=await gmUiAskAdminPassword('PENDING CSV 전체 검증');if(!password)return;
  const url=API+'/api/gm/builder/ui-dictionary-auto/pending-csv/reconcile';
  const STEP=40;
  const keys=['verified_approved','verified_pending','matched_existing','inserted','would_insert','dictionary_reused','invalid','held'];
  async function call(part,apply){
   const r=await fetch(url,{method:'POST',credentials:'same-origin',cache:'no-store',
    headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify({rows:part,apply})});
   let j;try{j=await r.json();}catch(_){throw Error('서버 JSON 응답 오류 HTTP '+r.status);}
   if(!r.ok||!j.ok)throw Error((j.error||'HTTP '+r.status)+' '+String(j.detail||''));
   if(j.accounted!==part.length||!j.all_rows_accounted)throw Error('CSV 검증 수량 불일치');
   return j;
  }
  async function phase(apply){
   const result={ok:true,received:rows.length,accounted:0,report:[]};for(const k of keys)result[k]=0;
   for(let off=0;off<rows.length;off+=STEP){
    const part=rows.slice(off,off+STEP);
    gmPendingStatus((apply?'업로드':'사전 검증')+' '+Math.min(off+STEP,rows.length)+'/'+rows.length+'건');
    const j=await call(part,apply);
    for(const k of keys)result[k]+=Number(j[k]||0);
    result.accounted+=Number(j.accounted||0);
    for(const item of j.report||[])result.report.push({...item,row:Number(item.row||2)+off});
   }
   result.all_rows_accounted=result.accounted===rows.length;
   return result;
  }
  const check=await phase(false);
  gmUiPendingReconcileReport(check,'dryrun');
  const stats='전체 '+rows.length+'건 · 보류 '+check.held+'건 · 기존 승인 '+check.verified_approved+
   ' · 기존 대기 '+check.verified_pending+' · 사전 재사용 '+check.dictionary_reused+' · 신규 예정 '+check.would_insert;
  gmPendingStatus('검증 완료 · '+stats+' · 검토 CSV 다운로드됨');log(check);
  if(check.held){
   // Do not silently turn a partial/invalid CSV into an apparently successful import.
   alert('보류 '+check.held+'건이 있습니다. 다운로드된 검증 CSV의 reason을 확인하세요. 정상 후보만 적용할 수도 있습니다.');
  }
  if(!confirm(stats+'\n검증 결과를 확인했습니다. 정상 신규 후보를 반영할까요?'))return;
  const applied=await phase(true);
  gmUiPendingReconcileReport(applied,'apply');
  const done='총 '+rows.length+'건 · 신규 등록 '+applied.inserted+'건 · 보류 '+applied.held+'건 · 적용 보고서 다운로드됨';
  gmPendingStatus(done);log(applied);await loadAll();alert(done);
 }catch(e){gmPendingStatus('PENDING CSV 검증/업로드 실패: '+String(e));log(String(e));alert('검증/업로드 실패: '+String(e));}
 finally{btn.disabled=false;}
}
