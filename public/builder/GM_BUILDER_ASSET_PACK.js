// Only Builder asset-pack requests: show the actual URL/status instead of an opaque JSON parse error.
async function assetPackReadJson(response){
  const type=response.headers.get('content-type')||'';
  const raw=await response.text();
  if(!/\bapplication\/json\b|\+json\b/i.test(type)){
    const preview=raw.slice(0,100).replace(/\s+/g,' ');
    console.error('[GM_BUILDER_ASSET_PACK_RESPONSE_NOT_JSON]',{url:response.url,status:response.status,contentType:type,preview});
    throw new Error('JSON 응답 아님: HTTP '+response.status+' · '+response.url+' · Content-Type '+(type||'없음')+' · '+preview);
  }
  try{return JSON.parse(raw);}catch(e){
    console.error('[GM_BUILDER_ASSET_PACK_INVALID_JSON]',{url:response.url,status:response.status,contentType:type,preview:raw.slice(0,100)});
    throw new Error('JSON 형식 오류: HTTP '+response.status+' · '+response.url+' · '+String(e.message||e));
  }
}
// GM_BUILDER_ASSET_PACK_UI_V005_SHOW_SERVER_DETAIL
function apEsc(v){return String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
async function loadAssetPack(){
  const box=document.getElementById('assetPackStatus');if(!box)return;
  try{
    const r=await fetch(`${API}/api/gm/builder/asset-pack?t=${Date.now()}`,{cache:'no-store'}),j=await assetPackReadJson(r);if(!r.ok||!j.ok)throw new Error(j.error||`HTTP ${r.status}`);
    const c=j.config||{},g=j.generator||{},m=j.category_meta||{},v=j.version||{},f=j.category_files||{},pending=j.pending||[];
    document.getElementById('assetPackMode').value=c.asset_pack_background_mode||'AUTO';
    document.getElementById('assetPackStart').value=c.asset_pack_auto_start||'00:00';
    document.getElementById('assetPackEnd').value=c.asset_pack_auto_end||'08:00';
    const bf=f.base_files||{},df=f.delta_files||{};
    const deltaFiles=(v.base_started_at&&v.last_updated_at&&v.base_started_at!==v.last_updated_at)?`${Number(df.ready||0)}/${Number(df.total||25)}`:'-';
    document.getElementById('assetPackVersions').innerHTML=`
      <tr><th>원본 시작일시</th><td><b>${apEsc(v.base_started_at||m.base_started_at||'-')}</b></td></tr>
      <tr><th>추가본 최종일시</th><td><b>${apEsc(v.last_updated_at||m.last_updated_at||'-')}</b></td></tr>
      <tr><th>원본 JSON</th><td>${apEsc(Number(bf.ready||0))}/${apEsc(Number(bf.total||25))}개 언어</td></tr>
      <tr><th>추가본 JSON</th><td>${apEsc(deltaFiles)}${deltaFiles==='-'?'':'개 언어'}</td></tr>
      <tr><th>원본 카테고리</th><td>${apEsc(v.base_category_count||0)}건</td></tr>
      <tr><th>최근 누적 변경</th><td>${apEsc(v.last_delta_count||0)}건</td></tr>`;
    const ps=document.getElementById('assetPackPendingSummary'),pr=document.getElementById('assetPackPendingRows');
    if(ps)ps.textContent=`추가본 대기 ${Number(j.pending_count||0)}건`;
    if(pr)pr.innerHTML=pending.length?pending.map(x=>`<tr><td>${apEsc(x.status)}</td><td>${apEsc(x.change_kind)}</td><td>${apEsc(x.gm_code)}</td><td>${apEsc(x.cp_code)}</td><td>${apEsc(x.name_ko)}</td><td>${apEsc(x.parent_gm_code||x.parent_cp_code)}</td><td>${apEsc(x.last_seen_at||'')}</td></tr>`).join(''):'<tr><td colspan="7">대기 카테고리 없음</td></tr>';
    box.textContent=`카테고리 JSON ${Number(bf.ready||0)===25?'원본 준비':'원본 미생성'} · 상태 ${g.state||'-'}${g.last_error?' · 오류 '+g.last_error:''}`;
  }catch(e){box.textContent='조회 실패: '+String(e&&e.message||e);}
}
async function saveAssetPackSchedule(){
  const body={mode:document.getElementById('assetPackMode').value,start:document.getElementById('assetPackStart').value,end:document.getElementById('assetPackEnd').value};
  const r=await fetch(`${API}/api/gm/builder/asset-pack/schedule`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),j=await assetPackReadJson(r);if(!r.ok||!j.ok){alert(j.error||`HTTP ${r.status}`);return;}await loadAssetPack();
}
async function nextAssetPackVersion(kind){
  const label={base:'카테고리 기준본',delta:'카테고리 누적본',ui:'UI 사전'}[kind]||kind;if(!confirm(`${label}의 준비된 JSON을 새 공개 버전으로 승인할까요?\n기존 단말에서 새 버전을 다운로드할 수 있습니다.`))return;
  const r=await fetch(`${API}/api/gm/builder/asset-pack/version/${kind}/next`,{method:'POST'}),j=await assetPackReadJson(r);if(!r.ok||!j.ok){alert(j.error||`HTTP ${r.status}`);return;}await loadAssetPack();
}
async function generateCategoryBaseNow(){
  if(!confirm('카테고리 원본(BASE) 25개 언어 JSON을 비공개로 준비할까요?\n버전은 변경되지 않으며 관리자 승인으로만 새 버전이 배포됩니다.'))return;
  const b=document.getElementById('assetPackBaseGenerateBtn');if(b)b.disabled=true;
  try{
    const r=await fetch(`${API}/api/gm/builder/asset-pack/category/base/generate`,{method:'POST'}),j=await assetPackReadJson(r);if(!r.ok||!j.ok)throw new Error(j.detail||j.error||`HTTP ${r.status}`);
    log({action:'category-pack.base.generate',result:j.result});
    alert(`원본 25개 언어 JSON 준비 완료\n공개 버전: 변경 없음\n카테고리: ${j.result.count}건\n파일: ${j.result.files_ready}/25`);
    await loadAssetPack();
  }catch(e){alert(String(e&&e.message||e));}finally{if(b)b.disabled=false;}
}
async function generateCategoryDeltaNow(){
  if(!confirm('카테고리 추가본(DELTA) 25개 언어 JSON을 비공개로 준비할까요?\n공개 버전은 변경되지 않습니다.'))return;
  const b=document.getElementById('assetPackDeltaGenerateBtn');if(b)b.disabled=true;
  try{
    const r=await fetch(`${API}/api/gm/builder/asset-pack/category/delta/generate`,{method:'POST'}),j=await assetPackReadJson(r);if(!r.ok||!j.ok)throw new Error(j.detail||j.error||`HTTP ${r.status}`);
    log({action:'category-pack.delta.generate',result:j.result});
    if(j.result&&j.result.state==='NO_CHANGES')alert('원본 이후 추가/변경 카테고리가 없습니다.\n최종 업데이트 시간은 변경하지 않았습니다.');
    else alert(`추가본 25개 언어 JSON 준비 완료\n공개 버전: 변경 없음\n누적 변경: ${j.result.count}건\n파일: ${j.result.files_ready}/25`);
    await loadAssetPack();
  }catch(e){alert(String(e&&e.message||e));}finally{if(b)b.disabled=false;}
}
// 기존 함수명 호환
async function publishNewBaseNow(){return generateCategoryBaseNow();}
async function publishAssetPackNow(){
  if(!confirm('기존 AUTO 대기 배포를 지금 실행할까요?'))return;
  const r=await fetch(`${API}/api/gm/builder/asset-pack/publish-now`,{method:'POST'}),j=await assetPackReadJson(r);if(!r.ok||!j.ok){alert(j.error||j.detail||`HTTP ${r.status}`);return;}await loadAssetPack();
}
window.addEventListener('DOMContentLoaded',()=>{loadAssetPack();catMount();});

// GM_CATEGORY_PC_V001 — isolated PC translation, no automatic start, no mobile worker.
const CAT_PC_API='/api/gm/builder/asset-pack/category/';
const CAT_PC_LANGS=['en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'];
let catRunning=false,catStop=false,catLoading=false,catRows=[],catDraftKind='',catSaved=0,catAlready=0,catFailed=0;
const catHangul=/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7af]/;
const catQueueKey='gm_category_pc_v001_upload';
function catStatus(t){document.getElementById('catPcStatus').textContent=t;}
function catQueue(){const a=JSON.parse(localStorage.getItem(catQueueKey)||'[]');if(!Array.isArray(a))throw Error('PC 저장 대기 자료 형식 오류');return a;}
function catWrite(a){localStorage.setItem(catQueueKey,JSON.stringify(a));}
function catButtons(){for(const id of ['catPcStart','catPcRefresh','catPcPrepare','catPcPublish']){const b=document.getElementById(id);if(b)b.disabled=catRunning||catLoading||(id==='catPcPrepare'&&catRows.length>0)||(id==='catPcPublish'&&(!catDraftKind||catRows.length>0));}document.getElementById('catPcStop').disabled=!catRunning;}
let categoryTicket=null;
async function catFetch(url,body){const r=categoryTicket&&(url===CAT_PC_API+'client-upload'||url===CAT_PC_API+'client-missing')?
 await workRequest(categoryTicket.token,body?'save':'next',body||{}):await fetch(url,{credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});const j=await assetPackReadJson(r);if(!r.ok||!j.ok)throw Error((j.error||'HTTP '+r.status)+(j.detail?' · '+j.detail:''));return j;}
async function catLoad(){if(catLoading)return;catLoading=true;catButtons();try{const j=await catFetch(CAT_PC_API+'client-missing');catRows=j.items||[];document.getElementById('catPcRows').innerHTML=catRows.map(r=>`<tr><td>${apEsc(r.category_id)}</td><td>${apEsc(r.gm_code)}</td><td>${apEsc(r.kr)}</td><td>${apEsc(r.depth)}</td><td>${apEsc(r.display_yn)}</td><td>${r.missing.length}</td><td>${apEsc(r.missing.join(', '))}</td></tr>`).join('')||'<tr><td colspan="7">미번역 카테고리 없음</td></tr>';catStatus(`미번역 ${j.count}개 · ${j.cells}셀 · PC 저장 대기 ${catQueue().length}셀`);return j;}catch(e){catDraftKind='';catStatus('조회 실패: '+e.message);throw e;}finally{catLoading=false;catButtons();}}
function catMount(){const host=document.getElementById('assetPackCard');if(!host||document.getElementById('catPcPanel'))return;const el=document.createElement('section');el.id='catPcPanel';el.innerHTML=`<hr><h3>카테고리 다국어 자동점검 (PC 전용)</h3><div class="small">기존 번역 유지 · 공란만 번역 · DB 저장 → TEMP JSON 제작 → 관리자 버전 갱신. 번역은 버튼을 눌렀을 때만 실행됩니다.</div><p id="catPcStatus" class="status">조회 중…</p><p><button type="button" class="green" id="catPcStart">PC 자동 번역</button> <button type="button" id="catPcStop" disabled>번역 중지</button> <button type="button" id="catPcRefresh">미번역 다시 조회</button></p><div style="max-height:450px;overflow:auto"><table><thead><tr><th>ID</th><th>GM CODE</th><th>한국어</th><th>단계</th><th>노출</th><th>누락</th><th>누락 언어</th></tr></thead><tbody id="catPcRows"></tbody></table></div><p><button type="button" class="green" id="catPcPrepare">카테고리 JSON 제작</button> <button type="button" class="green" id="catPcPublish" disabled>카테고리 버전 갱신 (관리자)</button></p><div class="small">BASE가 있으면 누적 DELTA 제작, 없으면 BASE 제작. 공개 버전은 버전 갱신 버튼에서만 변경합니다.</div>`;host.querySelector('h2').insertAdjacentElement('afterend',el);document.getElementById('catPcStart').onclick=catRun;document.getElementById('catPcStop').onclick=()=>{catStop=true;catStatus('중지 요청 · 완료된 번역은 저장합니다.');};document.getElementById('catPcRefresh').onclick=()=>catLoad().catch(()=>{});document.getElementById('catPcPrepare').onclick=catPrepare;document.getElementById('catPcPublish').onclick=catPublish;catLoad().catch(()=>{});}
function catProtect(kr){const tokens=[];return {safe:kr.replace(/%[dsm]/g,m=>{tokens.push(m);return 'ZZGMKEEP'+(tokens.length-1)+'ZZ';}),restore(v){return tokens.reduce((x,t,i)=>x.replace(new RegExp('ZZGMKEEP\\s*'+i+'ZZ','gi'),t),v);}};}
function catValid(kr,v){return !!v&&!/ZZGMKEEP/i.test(v)&&(!catHangul.test(kr)||v!==kr.trim())&&(kr.match(/%[dsm]/g)||[]).join('|')===(v.match(/%[dsm]/g)||[]).join('|');}
async function catGoogle(text,lang){const target=({zh:'zh-CN',tw:'zh-TW'})[lang]||lang;const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),15000);try{const url='https://translate.googleapis.com/translate_a/single?client=gtx&sl=ko&tl='+encodeURIComponent(target)+'&dt=t&q='+encodeURIComponent(text);const r=await fetch(url,{mode:'cors',credentials:'omit',cache:'no-store',signal:ctl.signal});if(!r.ok)throw Error('GOOGLE_HTTP_'+r.status);const j=await r.json();return ((j&&j[0])||[]).map(x=>String(x&&x[0]||'')).join('');}finally{clearTimeout(timer);}}
function catGroups(rows,lang){const out=[];let a=[],n=0;for(const r of rows){if(!r.missing.includes(lang))continue;const cost=catProtect(r.kr).safe.length+15;if(a.length&&(n+cost>1900||a.length>=20)){out.push(a);a=[];n=0;}a.push(r);n+=cost;}if(a.length)out.push(a);return out;}
async function catFlush(){while(catQueue().length){const a=catQueue(),part=a.slice(0,50);const j=await catFetch(CAT_PC_API+'client-upload',{items:part});if(Number(j.saved)+Number(j.already)!==part.length)throw Error('서버 저장 ACK 불일치');catWrite(a.slice(part.length));catSaved+=Number(j.saved);catAlready+=Number(j.already);}}
async function catAccept(r,lang,value){const a=catQueue();a.push({category_id:r.category_id,kr:r.kr,lang,value});catWrite(a);if(a.length>=50)await catFlush();}
async function catTranslateGroup(rows,lang){if(!rows.length||catStop)return;const pending=[];for(const r of rows){if(/^(?:R\.LUX|[0-9]+)$/.test(r.kr.trim()))await catAccept(r,lang,r.kr.trim());else pending.push(r);}if(!pending.length)return;const e=pending.map(r=>({r,p:catProtect(r.kr)}));if(e.length===1){const x=e[0],v=x.p.restore(await catGoogle(x.p.safe,lang)).trim();if(catValid(x.r.kr,v))await catAccept(x.r,lang,v);else catFailed++;return;}
 const text=e.map((x,i)=>'GM'+String(i+1).padStart(3,'0')+': '+x.p.safe).join('\n');const out=await catGoogle(text,lang),marks=[...out.matchAll(/\bGM\s*0*(\d{1,3})\s*[:：.\-]?\s*/gi)],counts=new Map(),values=new Map();for(let i=0;i<marks.length;i++){const idx=Number(marks[i][1])-1;counts.set(idx,(counts.get(idx)||0)+1);if(idx>=0&&idx<e.length)values.set(idx,e[idx].p.restore(out.slice(marks[i].index+marks[i][0].length,i+1<marks.length?marks[i+1].index:out.length)).trim());}const missing=[];for(let i=0;i<e.length;i++){const v=values.get(i);if(counts.get(i)===1&&catValid(e[i].r.kr,v))await catAccept(e[i].r,lang,v);else missing.push(e[i].r);}if(missing.length){const half=Math.ceil(missing.length/2);await catTranslateGroup(missing.slice(0,half),lang);await catTranslateGroup(missing.slice(half),lang);}}
async function catRun(){if(catRunning||catLoading)return;catRunning=true;catStop=false;catDraftKind='';catSaved=catAlready=catFailed=0;catButtons();let error='';try{categoryTicket={token:await beginBuilderRun({type:'category'})};await catFlush();const j=await catFetch(CAT_PC_API+'client-missing');for(const lang of CAT_PC_LANGS){for(const rows of catGroups(j.items||[],lang)){if(catStop)break;catStatus(`PC 번역 ${lang} · ${rows.length}개 · DB 저장 ${catSaved}셀 · 실패 ${catFailed}셀`);await catTranslateGroup(rows,lang);await catFlush();}if(catStop)break;}}catch(e){error=e.message;}finally{try{if(categoryTicket)await catFlush();}catch(e){error+=(error?' / ':'')+e.message;}finishBuilderRun(categoryTicket);categoryTicket=null;catRunning=false;try{const j=await catLoad();catStatus(`저장 ${catSaved}셀 · 기존 ${catAlready}셀 · 실패 ${catFailed}셀 · 남음 ${j.cells}셀 · PC 저장 대기 ${catQueue().length}셀${catStop?' · 중지':''}${error?' · 오류 '+error:''}`);}catch(e){catStatus('작업 종료 · '+(error||e.message));}catButtons();}}
async function catPrepare(){if(catRunning||catLoading)return;catRunning=true;catDraftKind='';catButtons();try{const j=await catFetch(CAT_PC_API+'client-missing');if(j.cells||catQueue().length)throw Error('미번역 또는 PC 저장 대기 자료가 있습니다.');const state=await catFetch('/api/gm/builder/asset-pack');const kind=state.version&&state.version.base_started_at?'delta':'base';const r=await catFetch(CAT_PC_API+kind+'/generate',{});if(!r.result||r.result.files_ready!==25)throw Error('25개 언어 JSON 검증 실패');catDraftKind=kind;catStatus(`${kind.toUpperCase()} JSON 25개 준비 완료 · ${r.result.count}건 · 공개 버전 변경 없음`);}catch(e){catStatus('JSON 제작 실패: '+e.message);}finally{catRunning=false;catButtons();}}
async function catPublish(){if(catRunning||catLoading||!catDraftKind)return;if(!confirm('준비된 카테고리 JSON을 공개 버전으로 갱신할까요?'))return;catRunning=true;catButtons();try{const j=await catFetch(CAT_PC_API+'client-missing');if(j.cells||catQueue().length)throw Error('미번역 또는 PC 저장 대기 자료가 있습니다.');const r=await catFetch('/api/gm/builder/asset-pack/version/'+catDraftKind+'/next',{});catDraftKind='';catStatus(r.result&&r.result.state==='NO_CHANGES'?'변경 없음 · 버전 유지':'공개 버전 갱신 완료 · '+(r.result&&r.result.last_updated_at||''));await loadAssetPack();}catch(e){catStatus('버전 갱신 실패: '+e.message);}finally{catRunning=false;catButtons();}}
