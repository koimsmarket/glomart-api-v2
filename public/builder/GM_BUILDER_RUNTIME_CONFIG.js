// GM_BUILDER_RUNTIME_CONFIG_UI_V005_FD_HS_6DEPTH_SPECIAL_PREP
// Central runtime-config UI only. SPECIAL order is managed by a dedicated ordered board.

function cfgEsc(v){return String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function cfgRowValue(items,key){const x=(items||[]).find(r=>r.config_key===key);return x?x.config_value:'-';}
function paintRuntimeSummary(items){
  const el=document.getElementById('runtimeVersionSummary');if(!el)return;
  el.innerHTML=`<tr><th>gm_v1</th><td>${cfgEsc(cfgRowValue(items,'gm_v1'))}</td></tr><tr><th>gm_v2</th><td>${cfgEsc(cfgRowValue(items,'gm_v2'))}</td></tr><tr><th>gm_v3</th><td>${cfgEsc(cfgRowValue(items,'gm_v3'))}</td></tr><tr><th>상품 마진율</th><td>${cfgEsc(cfgRowValue(items,'product_margin_rate'))}%</td></tr><tr><th>대표벡터 유사율</th><td>${cfgEsc(cfgRowValue(items,'image_vector_representative_similarity'))}</td></tr><tr><th>대표벡터 RUN</th><td>${cfgEsc(cfgRowValue(items,'image_vector_representative_run'))}</td></tr><tr><th>DEVICE_LANG</th><td>${cfgEsc(cfgRowValue(items,'device_lang_enabled'))}</td></tr><tr><th>생성모드</th><td>${cfgEsc(cfgRowValue(items,'device_lang_background_mode'))}</td></tr>`;
}
async function loadRuntimeConfig(){
  const tb=document.getElementById('runtimeConfigRows');if(!tb)return;
  try{
    const r=await fetch(`${API}/api/gm/builder/config?t=${Date.now()}`,{cache:'no-store'});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||`HTTP ${r.status}`);
    const items=j.items||[];paintRuntimeSummary(items);paintTranslationEnginePolicy(items,tb);
    const fillMode=document.getElementById('gmProductTranslationFill');
    const fillSave=document.getElementById('gmProductTranslationFillSave');
    const fillStatus=document.getElementById('gmProductTranslationFillStatus');
    if(fillMode&&fillSave&&fillStatus){
      const saved=cfgRowValue(items,'product_translation_fill');
      fillMode.value=['AUTO','REALTIME','NIGHT'].includes(saved)?saved:'OFF';
      fillMode.disabled=false;
      fillSave.disabled=false;
      fillStatus.textContent='현재 설정 조회 완료';
    }
    const badge=items.find(x=>x.config_key==='translation_badge_show');
    const badgeSelect=document.getElementById('gmTranslationBadgeShow'),badgeSave=document.getElementById('gmTranslationBadgeSave');
    if(badgeSelect){badgeSelect.value=badge&&String(badge.config_value)==='false'?'false':'true';badgeSelect.disabled=false;}
    if(badgeSave)badgeSave.disabled=false;
    const reward=items.find(x=>x.config_key==='gpay_reward_rate_pct');
    const rewardInput=document.getElementById('gmGpayRewardPercent');if(rewardInput)rewardInput.value=reward?String(reward.config_value):'2.5';
    document.querySelectorAll('[data-gpay-reward-pct]').forEach(el=>el.textContent=reward?String(reward.config_value):'2.5');
    tb.innerHTML=items.filter(x=>!['translation_engine_policy','product_translation_fill'].includes(x.config_key)).map(x=>{const protectedKey=x.config_key==='gm_v1'||x.config_key==='gm_v2'||x.config_key==='translation_badge_show';return `<tr data-key="${cfgEsc(x.config_key)}"><td>${cfgEsc(x.category)}</td><td><b>${cfgEsc(x.config_key)}</b></td><td><input class="c-val" value="${cfgEsc(x.config_value)}" ${protectedKey?'readonly':''}></td><td><input class="c-type" value="${cfgEsc(x.value_type)}" ${protectedKey?'readonly':''}></td><td><input class="c-mode" value="${cfgEsc(x.mode)}" ${protectedKey?'readonly':''}></td><td><input class="c-on" type="checkbox" ${x.enabled?'checked':''} ${protectedKey?'disabled':''}></td><td><input class="c-desc" value="${cfgEsc(x.description||'')}" ${protectedKey?'readonly':''}></td><td>${protectedKey?'-':`<button onclick="saveRuntimeRow(this)">저장</button>`}</td></tr>`;}).join('');
  }catch(e){tb.innerHTML=`<tr><td colspan="8">설정 조회 실패: ${cfgEsc(e&&e.message||e)}</td></tr>`;}
}
const productFillLangNames={
  en:'영어',uz:'우즈베크어',ne:'네팔어',km:'캄보디아어',mn:'몽골어',
  my:'미얀마어',kk:'카자흐어',si:'싱할라어',lo:'라오어'
};
const productFillStates={
  OFF:'자동 채우기 꺼짐',OUTSIDE_WINDOW:'심야 시간 대기 · 한국시간 00:00~06:00',
  COOLDOWN:'Google 요청 일시 대기',RUNNING:'번역 중',ERROR:'최근 번역 요청 실패',
  WAITING:'번역 대상 대기',WAITING_SEARCH:'실시간 검색 요청 대기'
};
let productFillStatusLoading=false;
let manualRequestPending=false;
let manualTaskState=null;
function updateManualButtons(){
  const canStop=manualTaskState==='RUNNING';
  const busy=canStop||manualTaskState==='STOPPING';
  document.getElementById('gmProductFillManualStart').disabled=manualRequestPending||busy;
  document.getElementById('gmProductFillManualStop').disabled=manualRequestPending||!canStop;
}
async function requestProductFillManual(action){
  if(manualRequestPending)return;
  const message=document.getElementById('gmProductFillManualMessage');
  manualRequestPending=true;
  updateManualButtons();
  try{
    const password=await window.GMBuilderAskAdminPassword();
    if(!password)return;
    const response=await fetch(`${API}/api/gm/builder/config/product-translation-fill/${action}`,{
      method:'POST',headers:{'x-gm-builder-admin-password':password}
    });
    const result=await response.json();
    if(!response.ok||!result.ok)throw Error(result.error||`HTTP ${response.status}`);
    manualTaskState=action==='start'?'RUNNING':result.stopping?'STOPPING':null;
    message.textContent=action==='start'?'시작 요청 완료':result.stopping?'중지 요청 완료':'진행 중인 수동 작업 없음';
    await loadProductFillProgress();
  }catch(error){
    message.textContent=error.message;
  }finally{
    manualRequestPending=false;
    updateManualButtons();
  }
}
function productFillTime(value){
  return new Date(value).toLocaleString('ko-KR',{timeZone:'Asia/Seoul'});
}
async function loadProductFillProgress(){
  const card=document.getElementById('runtimeConfigCard');
  const activity=document.getElementById('gmProductFillActivity');
  if(!card||!activity||!card.getClientRects().length||document.hidden||productFillStatusLoading)return;
  productFillStatusLoading=true;
  try{
    const response=await fetch(`${API}/api/gm/builder/config/product-translation-fill/status`,{cache:'no-store'});
    const data=await response.json();
    if(!response.ok||!data.ok)throw Error('STATUS_UNAVAILABLE');
    const progress=data.progress||{};
    const lang=productFillLangNames[progress.lang]||'—';
    const count=value=>Number(value||0).toLocaleString('ko-KR');
    const run=progress.trigger==='MANUAL'?'수동':progress.trigger==='NIGHT'?'심야':'실시간';
    const manual=data.manual||{};
    manualTaskState=manual.state||null;
    updateManualButtons();
    const manualLabels={RUNNING:'수동 한 묶음 실행 중',STOPPING:'현재 요청 완료 후 중지',STOPPED:'수동 번역 중지',
      DONE:'수동 실행 종료',FAILED:'수동 실행 실패'};
    const manualReasons={NO_CANDIDATES:'확인 범위에 미번역 항목 없음',BUSY:'서버가 다른 번역 처리 중',
      COOLDOWN:'Google 요청 일시 대기',DEADLINE:'수동 실행 시간 초과',WORKER_EXPIRED:'수동 작업 응답 만료'};
    const manualDetails=manual.state==='RUNNING'&&progress.trigger==='MANUAL'&&progress.state==='RUNNING'
      ?' · '+lang:'';
    document.getElementById('gmProductFillManualState').textContent=manual.state
      ?(manualLabels[manual.state]||manual.state)+manualDetails+
        (['DONE','STOPPED','FAILED'].includes(manual.state)?' · 저장 '+count(manual.saved)+'건':'')+
        (manual.reason?' · '+(manualReasons[manual.reason]||manual.reason):'')
      :'';

    const current=data.state==='RUNNING'?(' · 현재 언어 '+lang+' · '+run):'';
    activity.textContent=(productFillStates[data.state]||'상태 확인 중')+current+
      ' · 누적 저장 완료 '+count(progress.completed)+'건';
    const last=document.getElementById('gmProductFillLast');
    if(data.state==='COOLDOWN'){
      last.textContent='대기 종료 · '+productFillTime(data.cooldown)+(progress.error?' · '+progress.error:'');
    }else if(data.state!=='RUNNING'&&data.activityAt){
      last.textContent='최근 기록 · '+lang+' · '+run+' · '+count(progress.saved)+'건 저장 · '+
        productFillTime(data.activityAt)+(progress.error?' · '+progress.error:'');
    }else{
      last.textContent='';
    }
    const first=document.getElementById('gmProductFillFirstProduct');
    first.textContent=progress.firstProduct?
      (data.state==='RUNNING'?'현재':'최근')+' 묶음 첫 상품 · '+progress.firstProduct:'';
    const countsStatus=document.getElementById('gmProductFillCountsStatus');
    const rows=data.counts;
    countsStatus.textContent=data.counting?'잔량 구간 확인 중':data.countFailed?'잔량 추정 불가':
      '표본 기준 추정치 · 저장 완료 1,000건마다 차감'+
      (data.countedAt?' · 기준 '+productFillTime(data.countedAt)+' (KST)':'');
    const table=document.getElementById('gmProductFillCounts');
    if(!Array.isArray(rows)){
      table.innerHTML='<tr><td colspan="4">'+(data.countFailed?'추정치 없음':'표본 확인 중')+'</td></tr>';
      return;
    }
    const sum=rows.reduce((total,row)=>({
      products:total.products+row.products,options:total.options+row.options
    }),{products:0,options:0});
    const estimate=value=>value>0?count(value)+'+':'—';
    const rowHtml=(name,row)=>`<tr><th scope="row">${cfgEsc(name)}</th><td>${estimate(row.products)}</td><td>${estimate(row.options)}</td><td>${estimate(row.products+row.options)}</td></tr>`;
    table.innerHTML=rowHtml('추정 합계',sum)+rows.map(row=>rowHtml(productFillLangNames[row.lang]||row.lang,row)).join('');
  }catch(error){
    activity.textContent='진행 상태 조회 실패';
  }finally{
    productFillStatusLoading=false;
  }
}
window.addEventListener('DOMContentLoaded',()=>{
  loadProductFillProgress();
  setInterval(loadProductFillProgress,5000);
});
async function saveProductTranslationFill(){
  const mode=document.getElementById('gmProductTranslationFill');
  const button=document.getElementById('gmProductTranslationFillSave');
  const status=document.getElementById('gmProductTranslationFillStatus');
  const password=await window.GMBuilderAskAdminPassword();
  if(!password)return;
  const value=mode.value;
  mode.disabled=true;
  button.disabled=true;
  try{
    const response=await fetch(`${API}/api/gm/builder/config`,{
      method:'POST',
      headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},
      body:JSON.stringify({
        config_key:'product_translation_fill',config_value:value,value_type:'STRING',
        category:'TRANSLATION',mode:'FIXED',enabled:true,description:'상품·옵션 미번역 자동 채우기'
      })
    });
    const result=await response.json();
    if(!response.ok||!result.ok)throw Error(result.error||`HTTP ${response.status}`);
    status.textContent='저장 완료';
    void loadProductFillProgress();
  }catch(error){
    status.textContent='저장 실패 · '+error.message;
  }finally{
    mode.disabled=false;
    button.disabled=false;
  }
}
async function saveRuntimeRow(btn){
  const tr=btn.closest('tr');const body={config_key:tr.dataset.key,config_value:tr.querySelector('.c-val').value,value_type:tr.querySelector('.c-type').value,category:tr.children[0].textContent.trim(),mode:tr.querySelector('.c-mode').value,enabled:tr.querySelector('.c-on').checked,description:tr.querySelector('.c-desc').value};
  const r=await fetch(`${API}/api/gm/builder/config`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(!r.ok||!j.ok){alert(j.error||`HTTP ${r.status}`);return;}log({action:'runtime-config.saved',key:body.config_key,value:body.config_value});await loadRuntimeConfig();
}
async function saveTranslationBadgeSetting(){
  const el=document.getElementById('gmTranslationBadgeShow'),btn=document.getElementById('gmTranslationBadgeSave'),st=document.getElementById('gmTranslationBadgeStatus');if(!el||!btn)return;
  const value=el.value;if(!/^(true|false)$/.test(value))return;
  const password=await window.GMBuilderAskAdminPassword();if(!password)return;
  el.disabled=true;btn.disabled=true;
  try{
    const body={config_key:'translation_badge_show',config_value:value,value_type:'BOOLEAN',category:'SYSTEM',mode:'FIXED',enabled:true,description:'번역 배지 표시 여부 (Glomart/Guppy 공통)'};
    const r=await fetch(`${API}/api/gm/builder/config`,{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify(body)});
    const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||`HTTP ${r.status}`);
    if(st)st.textContent='저장 완료: '+(value==='true'?'표시':'숨김')+' · 앱 설정 갱신 시 적용';
    await loadRuntimeConfig();
  }catch(e){if(st)st.textContent='저장 실패: '+String(e&&e.message||e);el.disabled=false;btn.disabled=false;}
}
window.saveTranslationBadgeSetting=saveTranslationBadgeSetting;
async function saveGpayRewardPolicy(){
  const el=document.getElementById('gmGpayRewardPercent'),st=document.getElementById('gmGpayRewardPolicyStatus');if(!el)return;
  const v=String(el.value||'').trim();
  if(!/^\d+(?:\.\d{1,2})?$/.test(v)||Number(v)>100){if(st)st.textContent='0~100 사이 숫자(소수 2자리까지)를 입력하세요.';return;}
  try{
    const body={config_key:'gpay_reward_rate_pct',config_value:v,value_type:'NUMBER',category:'GPAY',mode:'FIXED',enabled:true,description:'G-PAY 구매확정 적립률(%) · 순상품 실결제금액 · 10원 미만 절사'};
    const r=await fetch(`${API}/api/gm/builder/config`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||`HTTP ${r.status}`);
    if(st)st.textContent='저장 완료: '+v+'% · 새 주문부터 적용';
    await loadRuntimeConfig();
  }catch(e){if(st)st.textContent='저장 실패: '+String(e&&e.message||e);}
}
async function addRuntimeConfig(){
  const body={config_key:document.getElementById('cfgKey').value.trim(),config_value:document.getElementById('cfgValue').value.trim(),category:document.getElementById('cfgCategory').value.trim(),value_type:document.getElementById('cfgType').value,mode:document.getElementById('cfgMode').value.trim(),description:document.getElementById('cfgDesc').value.trim(),enabled:true};
  if(!body.config_key){alert('config_key를 입력하세요.');return;}
  try{
    const r=await fetch(`${API}/api/gm/builder/config`,{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(body)});
    const j=await r.json();if(!r.ok||!j.ok){alert((j&&j.error)||`HTTP ${r.status}`);return;}
    try{log({action:'runtime-config.added',key:body.config_key});}catch(_e){}
    await loadRuntimeConfig();
  }catch(e){console.error('[GM_GPAY_REWARD_V005] addRuntimeConfig',e);alert('저장 실패: '+String(e&&e.message||e));}
}
async function nextGmV2(){const r=await fetch(`${API}/api/gm/builder/config/gm-v2/next`,{method:'POST'});const j=await r.json();if(!r.ok||!j.ok){alert(j.error||`HTTP ${r.status}`);return;}log({action:'gm_v2.next',value:j.item&&j.item.config_value});await loadRuntimeConfig();}

let specialPlanAll=[];
let specialPlanSelected=[];
function specialPlanEsc(v){return cfgEsc(v);}
function specialPlanByPrefix(prefix){return specialPlanAll.find(x=>x.prefix===prefix)||null;}
function paintSpecialOrderPreview(){
  const el=document.getElementById('specialCategoryPlanPreview');if(!el)return;
  el.textContent=specialPlanSelected.length?'실행순서: '+specialPlanSelected.map((x,i)=>`${i+1}. ${x.name_ko}(${x.prefix})`).join(' → '):'실행순서: 선택된 카테고리 없음';
}
function renderSpecialPlan(){
  const selectedEl=document.getElementById('specialSelectedList'),availableEl=document.getElementById('specialAvailableList');
  if(!selectedEl||!availableEl)return;
  selectedEl.innerHTML=specialPlanSelected.length?specialPlanSelected.map((x,i)=>`<div data-prefix="${specialPlanEsc(x.prefix)}" style="display:grid;grid-template-columns:42px 1fr auto;gap:8px;align-items:center;border:1px solid #d7d7d7;border-radius:9px;padding:8px 10px;background:#fff"><b>${i+1}</b><span><b>${specialPlanEsc(x.name_ko)}</b> <span class="small">${specialPlanEsc(x.prefix)}</span></span><span style="white-space:nowrap"><button onclick="moveSpecialCategory('${specialPlanEsc(x.prefix)}',-1)" ${i===0?'disabled':''}>↑</button> <button onclick="moveSpecialCategory('${specialPlanEsc(x.prefix)}',1)" ${i===specialPlanSelected.length-1?'disabled':''}>↓</button> <button class="gray" onclick="removeSpecialCategory('${specialPlanEsc(x.prefix)}')">제외</button></span></div>`).join(''):'<div class="status">선택된 SPECIAL 카테고리가 없습니다.</div>';
  const selectedSet=new Set(specialPlanSelected.map(x=>x.prefix));
  const available=specialPlanAll.filter(x=>!selectedSet.has(x.prefix));
  availableEl.innerHTML=available.length?available.map(x=>`<div style="display:grid;grid-template-columns:1fr auto;gap:8px;align-items:center;border:1px solid #d7d7d7;border-radius:9px;padding:8px 10px;background:#fff"><span><b>${specialPlanEsc(x.name_ko)}</b> <span class="small">${specialPlanEsc(x.prefix)}</span></span><button onclick="addSpecialCategory('${specialPlanEsc(x.prefix)}')">추가</button></div>`).join(''):'<div class="status">모든 대분류가 실행 순서에 들어 있습니다.</div>';
  paintSpecialOrderPreview();
}
window.moveSpecialCategory=function(prefix,delta){
  const i=specialPlanSelected.findIndex(x=>x.prefix===prefix);if(i<0)return;const j=i+Number(delta||0);if(j<0||j>=specialPlanSelected.length)return;
  [specialPlanSelected[i],specialPlanSelected[j]]=[specialPlanSelected[j],specialPlanSelected[i]];renderSpecialPlan();
};
window.removeSpecialCategory=function(prefix){specialPlanSelected=specialPlanSelected.filter(x=>x.prefix!==prefix);renderSpecialPlan();};
window.addSpecialCategory=function(prefix){const x=specialPlanByPrefix(prefix);if(!x||specialPlanSelected.some(y=>y.prefix===prefix))return;specialPlanSelected.push(x);renderSpecialPlan();};
async function loadSpecialCategoryPlan(){
  const st=document.getElementById('specialCategoryPlanStatus'),ym=document.getElementById('specialApplyYm');if(!ym)return;
  try{
    const r=await fetch(`${API}/api/gm/builder/config/special-category-plan?t=${Date.now()}`,{cache:'no-store'});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||`HTTP ${r.status}`);
    ym.value=j.apply_ym||'';
    specialPlanAll=(j.categories||[]).map(x=>({prefix:String(x.prefix||''),name_ko:String(x.name_ko||''),sort_order:x.sort_order,no:x.no==null?null:Number(x.no)}));
    specialPlanSelected=specialPlanAll.filter(x=>Number.isInteger(x.no)&&x.no>0).sort((a,b)=>a.no-b.no||a.prefix.localeCompare(b.prefix));
    if(st)st.textContent=`적용연월 ${j.apply_ym||'-'} · 실행 ${specialPlanSelected.length}개 · 제외 ${Math.max(0,specialPlanAll.length-specialPlanSelected.length)}개`;
    renderSpecialPlan();
  }catch(e){if(st)st.textContent='SPECIAL 순서 조회 실패: '+String(e&&e.message||e);const pv=document.getElementById('specialCategoryPlanPreview');if(pv)pv.textContent='실행순서 조회 실패';}
}
async function saveSpecialCategoryPlan(){
  const ym=document.getElementById('specialApplyYm');if(!ym)return;
  if(!/^\d{4}-\d{2}$/.test(ym.value)){alert('적용연월을 선택하세요.');return;}
  if(!specialPlanSelected.length){alert('SPECIAL에서 처리할 대분류를 최소 1개 선택하세요.');return;}
  const categories=specialPlanSelected.map((x,i)=>({prefix:x.prefix,no:i+1}));
  const r=await fetch(`${API}/api/gm/builder/config/special-category-plan`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({apply_ym:ym.value,categories})});const j=await r.json();
  if(!r.ok||!j.ok){alert(j.error||`HTTP ${r.status}`);return;}
  log({action:'special-category-plan.saved',apply_ym:ym.value,order:j.order||categories});
  const st=document.getElementById('specialCategoryPlanStatus');if(st)st.textContent=`저장 완료 · ${ym.value} · ${(j.order||categories).length}개`;
  await loadSpecialCategoryPlan();
}


// GM_CATEGORY_BATCH_BUILDER_V002: existing SPECIAL order is unchanged; persist exact leaf IDs separately.
let specialLeafNodes=[],specialLeafSelected=new Set(),specialLeafLoaded=false;
const specialLeafMap=new Map(),specialLeafKids=new Map(),specialLeafDescCache=new Map();
function specialLeafChildren(id){return specialLeafKids.get(String(id))||[];}
function specialLeafDesc(code,seen=new Set()){
  if(specialLeafDescCache.has(code))return specialLeafDescCache.get(code);
  if(seen.has(code))return [];seen.add(code);
  const n=specialLeafMap.get(code);if(!n)return [];
  const ids=String(n.leaf_yn||'').toUpperCase()==='Y'?[Number(n.category_id)]:specialLeafChildren(code).flatMap(c=>specialLeafDesc(c.gm_code,new Set(seen)));
  specialLeafDescCache.set(code,ids);return ids;
}
function specialLeafAll(){return specialLeafNodes.filter(n=>String(n.leaf_yn||'').toUpperCase()==='Y');}
function specialLeafCount(){
  const el=document.getElementById('specialLeafSummary');if(el)el.textContent='선택한 최말단 '+specialLeafSelected.size+'개 / 전체 '+specialLeafAll().length+'개 · 선택한 대상만 수집합니다.';
}
function specialLeafNodeMarkup(n,depth=0){
  if(depth>12)return '';
  const code=String(n.gm_code||''),leaf=String(n.leaf_yn||'').toUpperCase()==='Y';
  const descendants=specialLeafDesc(code);const total=descendants.length;
  const checked=total>0&&descendants.every(id=>specialLeafSelected.has(id));
  const label=`<span class="gm-special-leaf-title">${specialPlanEsc(n.name_ko||code)}</span><small class="gm-special-leaf-code">${specialPlanEsc(code)}</small>`;
  const box=`<input type="checkbox" data-special-leaf="${specialPlanEsc(code)}" ${checked?'checked':''} ${!total?'disabled':''}>`;
  const row=`<label class="gm-special-leaf-row" onclick="event.stopPropagation()">${box}<span class="gm-special-leaf-label">${label}${!leaf?`<small class="gm-special-leaf-count">(${total})</small>`:''}</span></label>`;
  if(leaf)return `<div class="gm-special-node gm-special-leaf" data-name="${specialPlanEsc((n.name_ko||'')+' '+code)}">${row}</div>`;
  const kids=specialLeafChildren(code).map(x=>specialLeafNodeMarkup(x,depth+1)).join('');
  return `<details class="gm-special-node gm-special-branch" data-name="${specialPlanEsc((n.name_ko||'')+' '+code)}" ${depth===0?'open':''}><summary>${row}</summary><div class="gm-special-children">${kids}</div></details>`;
}
function renderSpecialLeafTree(){
  const el=document.getElementById('specialLeafTree');if(!el)return;
  const codes=new Set(specialLeafNodes.map(x=>String(x.gm_code||'')));
  const roots=specialLeafNodes.filter(n=>!codes.has(String(n.gm_parent_code||'')));
  el.innerHTML=roots.map(n=>specialLeafNodeMarkup(n)).join('')||'카테고리 없음';
  el.onchange=e=>{const t=e.target;if(!t.matches('input[data-special-leaf]'))return;
    const ids=specialLeafDesc(t.getAttribute('data-special-leaf'));ids.forEach(id=>t.checked?specialLeafSelected.add(id):specialLeafSelected.delete(id));
    // Preserve the expanded tree while updating checkbox states.
    el.querySelectorAll('input[data-special-leaf]').forEach(c=>{const a=specialLeafDesc(c.dataset.specialLeaf);c.checked=a.length>0&&a.every(id=>specialLeafSelected.has(id));});
    specialLeafCount();
  };
  specialLeafCount();filterSpecialLeafTree();
}
async function loadSpecialLeafTree(){
  const status=document.getElementById('specialLeafSummary');if(status)status.textContent='서버 카테고리 트리 조회 중…';
  try{
    const r=await fetch(`${API}/api/gm/builder/config/special-category-leaves?t=${Date.now()}`,{cache:'no-store'});
    const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||'HTTP '+r.status);
    specialLeafNodes=j.categories||[];specialLeafMap.clear();specialLeafKids.clear();specialLeafDescCache.clear();
    specialLeafNodes.forEach(n=>{specialLeafMap.set(String(n.gm_code),n);const p=String(n.gm_parent_code||'');if(!specialLeafKids.has(p))specialLeafKids.set(p,[]);specialLeafKids.get(p).push(n);});
    specialLeafSelected=new Set(j.selected_ids||[]);specialLeafLoaded=true;
    renderSpecialLeafTree();
    if(!j.configured&&status)status.textContent+=' · 선택 설정 미등록: 앱 배정은 안전하게 중지됩니다.';
  }catch(e){specialLeafLoaded=false;if(status)status.textContent='트리 조회 실패: '+String(e.message||e);}
}
function filterSpecialLeafTree(){
  const input=document.getElementById('specialLeafFilter'),q=String(input&&input.value||'').trim().toLowerCase();
  document.querySelectorAll('#specialLeafTree .gm-special-node').forEach(el=>{
    // Keep ancestors of matches; do not change any saved checkbox selection.
    const own=String(el.dataset.name||'').toLowerCase().includes(q);
    const child=!!(q&&Array.from(el.querySelectorAll('.gm-special-node')).some(x=>String(x.dataset.name||'').toLowerCase().includes(q)));
    el.style.display=(!q||own||child)?'':'none';
    if(q&&child&&el.tagName==='DETAILS')el.open=true;
  });
}
function specialLeafClear(){specialLeafSelected.clear();renderSpecialLeafTree();}
async function saveSpecialLeafTree(){
  if(!specialLeafLoaded)return alert('먼저 트리를 조회하세요.');
  const ids=Array.from(specialLeafSelected).sort((a,b)=>a-b);
  if(!confirm(ids.length?`최말단 카테고리 ${ids.length}개만 SPECIAL 수집 대상으로 저장할까요?`:'수집 대상 0개입니다. SPECIAL 앱 수집을 중지하도록 저장할까요?'))return;
  const password=await window.GMBuilderAskAdminPassword();
  if(password===null||!password)return;
  const st=document.getElementById('specialLeafSummary');
  try{
    const r=await fetch(`${API}/api/gm/builder/config/special-category-leaves`,{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify({category_ids:ids})});
    const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||'HTTP '+r.status);
    await loadSpecialLeafTree();if(st)st.textContent='저장 완료 · 최말단 '+j.selected_count+'개 · 저장된 대상만 앱에 배정됩니다.';
  }catch(e){if(st)st.textContent='저장 실패: '+String(e.message||e);}
}
window.loadSpecialLeafTree=loadSpecialLeafTree;window.filterSpecialLeafTree=filterSpecialLeafTree;
window.specialLeafClear=specialLeafClear;window.saveSpecialLeafTree=saveSpecialLeafTree;

window.addEventListener('DOMContentLoaded',()=>{loadRuntimeConfig();loadSpecialCategoryPlan();loadSpecialLeafTree();});

function currentKoreaYm(){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Seoul',year:'numeric',month:'2-digit'}).formatToParts(new Date());
  const y=(parts.find(x=>x.type==='year')||{}).value,m=(parts.find(x=>x.type==='month')||{}).value;
  return y&&m?`${y}-${m}`:'';
}
async function prepareFdHs6DepthSpecial(){
  const ym=document.getElementById('specialApplyYm');if(!ym)return;
  if(!specialPlanAll.length)await loadSpecialCategoryPlan();
  const fd=specialPlanByPrefix('FD'),hs=specialPlanByPrefix('HS');
  if(!fd||!hs){alert('FD/HS 대분류 root를 gm_category에서 찾지 못했습니다. 6단계 카테고리 업로드 상태를 먼저 확인하세요.');return;}
  const rest=specialPlanSelected.filter(x=>x.prefix!=='FD'&&x.prefix!=='HS');
  specialPlanSelected=[fd,hs,...rest];
  ym.value=currentKoreaYm();
  renderSpecialPlan();
  if(!confirm(`FD/HS 6단계 전환용 SPECIAL 준비를 저장합니다.\n적용연월: ${ym.value}\n실행 시작: 1. 식품(FD) → 2. 생활용품(HS)\n\n현재월을 기준연월로 잡아 구조변경 직후 updated_at 때문에 대상이 빠지는 것을 방지합니다. 저장할까요?`))return;
  await saveSpecialCategoryPlan();
  const st=document.getElementById('specialCategoryPlanStatus');if(st)st.textContent=`FD/HS 6단계 SPECIAL 준비 완료 · ${ym.value} · FD → HS 우선`;
}


// GM_BUILDER_VERSION_MANUAL_V003: six independently controlled version stamps.
const GM_VERSION_KEYS=['gm_v1','gm_v2','gm_v3','ui_dictionary','category_base','category_delta'];
const GM_VERSION_LABELS={
  gm_v1:['실행 JS (미연결)','빌더 보관값만 변경 · 실제 JS는 layout/main/api'],
  gm_v2:['gm_v2 설정','운영 설정값 변경 · UI 사전과 별개'],
  gm_v3:['gm_v3 설정','운영 설정값 변경 · 카테고리와 별개'],
  ui_dictionary:['UI 사전','실제 JSON 발행 버전과 별도 · 미발행 수동 승인값'],
  category_base:['카테고리 BASE','실제 BASE JSON 버전과 별도 · 미발행 수동 승인값'],
  category_delta:['카테고리 DELTA','실제 DELTA JSON 버전과 별도 · 미발행 수동 승인값']
};
async function loadBuilderVersions(){
  const tb=document.getElementById('builderVersionRows'),st=document.getElementById('builderVersionStatus');if(!tb)return;
  try{
    const r=await fetch(`${API}/api/gm/builder/config/version-control?t=${Date.now()}`,{cache:'no-store'});
    const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||`HTTP ${r.status}`);
    tb.innerHTML=GM_VERSION_KEYS.map(k=>{
      const x=j.versions&&j.versions[k]||{},label=GM_VERSION_LABELS[k];
      return `<tr><td><b>${cfgEsc(label[0])}</b></td><td>${cfgEsc(x.live_value||'-')}</td><td>${cfgEsc(x.value||'-')}</td><td>${cfgEsc(label[1])}</td><td><button type="button" onclick="updateBuilderVersion('${k}',this)">현재시각으로 갱신</button></td></tr>`;
    }).join('');
    if(st)st.textContent='조회 완료 · KST · UI 사전/카테고리는 실제 발행 버전과 관리자 수동값을 구분';
  }catch(e){tb.innerHTML=`<tr><td colspan="5">조회 실패: ${cfgEsc(e.message||e)}</td></tr>`;if(st)st.textContent='조회 API 또는 관리자 인증 상태를 확인하세요.';}
}
async function updateBuilderVersion(key,btn){
  if(!GM_VERSION_KEYS.includes(key))return;
  const st=document.getElementById('builderVersionStatus');
  const staged=['ui_dictionary','category_base','category_delta'].includes(key);
  const msg=key==='gm_v1'?'실제 JS 버전은 유지하며 빌더 보관값만 변경합니다.':staged?'실제 JSON/카테고리 팩 버전은 그대로 유지하고 관리자 수동 승인값만 변경합니다. 파일 발행은 별도 작업입니다.':`${key} 운영 설정값을 KST 현재시각으로 변경합니다. JSON은 발행하지 않습니다.`;
  if(!confirm(`${GM_VERSION_LABELS[key][0]}: ${msg}\n진행하시겠습니까?`))return;
  const password=await window.GMBuilderAskAdminPassword();
  if(password===null||!password)return;
  if(btn)btn.disabled=true;
  try{
    const r=await fetch(`${API}/api/gm/builder/config/version-control/${key}`,{method:'POST',headers:{'x-gm-builder-admin-password':password}});
    const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||`HTTP ${r.status}`);
    await loadBuilderVersions();
    if(st)st.textContent=`${GM_VERSION_LABELS[key][0]} 수동값 변경: ${j.previous||'-'} → ${j.value}${staged?' · 실제 발행 버전 유지':''}`;
  }catch(e){if(st)st.textContent=`${GM_VERSION_LABELS[key][0]} 변경 실패: ${String(e.message||e)}`;}
  finally{if(btn)btn.disabled=false;}
}
window.loadBuilderVersions=loadBuilderVersions;
window.updateBuilderVersion=updateBuilderVersion;

/* GM_GPAY_REWARD_V005: keep legacy inline callbacks globally visible. */
window.addRuntimeConfig=addRuntimeConfig;
window.saveGpayRewardPolicy=saveGpayRewardPolicy;

function paintTranslationEnginePolicy(items,tb){
 const key='translation_engine_policy';let p={google:true,android:true,model:'off'};
 try{const x=items.find(r=>r.config_key===key);if(x)p=JSON.parse(x.config_value);}catch(e){return;}
 let el=document.getElementById('gmTranslationPolicyPanel');if(!el){el=document.createElement('div');el.id='gmTranslationPolicyPanel';const table=tb.closest('table');const scroll=table.parentNode;scroll.parentNode.insertBefore(el,scroll);}
 el.innerHTML='<h3>Glomart / Guppy 공통 번역 엔진</h3><label>Google <select id="gmEngineGoogle"><option value="true">ON</option><option value="false">OFF</option></select></label> <label>Android <select id="gmEngineAndroid"><option value="true">ON</option><option value="false">OFF</option></select></label> <label>추가 모델 <select id="gmEngineModel"><option value="off">사용 안 함</option><option value="m2m100">M2M-100</option><option value="small100">SMaLL-100</option></select></label> <div id="gmIndicPolicyRows" style="margin:12px 0;padding:12px;border:1px solid #ddd;border-radius:8px"><strong>언어별 오프라인 모델</strong><p style="margin:6px 0">힌디어 · 우르두어 · 네팔어에만 적용합니다. 모델 파일 다운로드와 실제 번역 가능 여부는 별개입니다.</p>'+['hi','ur','ne'].map(function(c){return '<label style="display:block;margin:8px 0">'+({hi:'힌디어',ur:'우르두어',ne:'네팔어'}[c])+' <select id="gmIndicLang_'+c+'">' + (c==='ne'?'<option value="m2m100">M2M-100</option><option value="small100">SMaLL-100</option><option value="indictrans2">IndicTrans2 (실험)</option>':'<option value="apack">A-pack (기본)</option><option value="indictrans2">IndicTrans2 (실험)</option>')+'</select></label>'}).join('')+'</div> <button onclick="saveTranslationEnginePolicy(this)">저장</button> <span id="gmEnginePolicyStatus"></span><p>추가 모델은 실제 단말 실행기가 준비된 경우에만 사용합니다.</p>';
 document.getElementById('gmEngineGoogle').value=String(p.google);document.getElementById('gmEngineAndroid').value=String(p.android);document.getElementById('gmEngineModel').value=p.model;['hi','ur','ne'].forEach(function(c){document.getElementById('gmIndicLang_'+c).value=(c==='ne'?(['m2m100','small100','indictrans2'].indexOf(p.indic_languages&&p.indic_languages.ne)>=0?p.indic_languages.ne:(p.model==='small100'?'small100':'m2m100')):(p.indic_languages&&p.indic_languages[c]==='indictrans2'?'indictrans2':'apack'));});
}
async function saveTranslationEnginePolicy(btn){
 const status=document.getElementById('gmEnginePolicyStatus');const password=await window.GMBuilderAskAdminPassword();if(!password)return;btn.disabled=true;
 try{const p={google:document.getElementById('gmEngineGoogle').value==='true',android:document.getElementById('gmEngineAndroid').value==='true',model:document.getElementById('gmEngineModel').value,indic_languages:{hi:document.getElementById('gmIndicLang_hi').value,ur:document.getElementById('gmIndicLang_ur').value,ne:document.getElementById('gmIndicLang_ne').value}};
 const r=await fetch(`${API}/api/gm/builder/config`,{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify({config_key:'translation_engine_policy',config_value:JSON.stringify(p),value_type:'JSON',category:'TRANSLATION',mode:'FIXED',enabled:true,description:'Glomart/Guppy 번역 엔진 통합 설정'})});const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||`HTTP ${r.status}`);status.textContent='저장 완료 · 앱 재진입 후 확인';}catch(e){status.textContent='저장 실패: '+String(e.message||e);}finally{btn.disabled=false;}
}
