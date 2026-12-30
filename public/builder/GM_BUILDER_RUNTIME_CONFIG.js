// GM_BUILDER_RUNTIME_CONFIG_UI_V005_FD_HS_6DEPTH_SPECIAL_PREP
// Central runtime-config UI only. SPECIAL order is managed by a dedicated ordered board.

function cfgEsc(v){return String(v==null?'':v).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function cfgRowValue(items,key){const x=(items||[]).find(r=>r.config_key===key);return x?x.config_value:'-';}
function paintRuntimeSummary(items){
  const el=document.getElementById('runtimeVersionSummary');if(!el)return;
  el.innerHTML=`<tr><th>gm_v1</th><td>${cfgEsc(cfgRowValue(items,'gm_v1'))}</td></tr><tr><th>gm_v2</th><td>${cfgEsc(cfgRowValue(items,'gm_v2'))}</td></tr><tr><th>gm_v3</th><td>${cfgEsc(cfgRowValue(items,'gm_v3'))}</td></tr><tr><th>상품 마진율</th><td>${cfgEsc(cfgRowValue(items,'product_margin_rate'))}%</td></tr><tr><th>대표벡터 유사율</th><td>${cfgEsc(cfgRowValue(items,'image_vector_representative_similarity'))}</td></tr><tr><th>대표벡터 RUN</th><td>${cfgEsc(cfgRowValue(items,'image_vector_representative_run'))}</td></tr><tr><th>DEVICE_LANG</th><td>${cfgEsc(cfgRowValue(items,'device_lang_enabled'))}</td></tr><tr><th>생성모드</th><td>${cfgEsc(cfgRowValue(items,'device_lang_background_mode'))}</td></tr>`;
}
function paintGplayerFeatures(items){
  const panel=document.getElementById('gmPlayerFlags');
  if(!panel||panel.dataset.busy)return;
  const status=document.getElementById('gmPlayerResult');
  panel.disabled=true;
  try{
    const flags=JSON.parse(cfgRowValue(items,'gplayer_features'));
    for(const box of panel.querySelectorAll('input')){
      if(typeof flags[box.name]!=='boolean')throw Error();
      box.checked=flags[box.name];
    }
    panel.disabled=false;
    status.textContent='';
  }catch(_){status.textContent='영상 설정을 불러오지 못했습니다.';}
}
async function saveGplayerFeatures(){
  const panel=document.getElementById('gmPlayerFlags');
  if(panel.disabled)return;
  const status=document.getElementById('gmPlayerResult');
  panel.disabled=true;
  panel.dataset.busy='1';
  try{
    const password=await window.GMBuilderAskAdminPassword();
    if(!password)return;
    const flags={};
    for(const box of panel.querySelectorAll('input'))flags[box.name]=box.checked;
    const body={config_key:'gplayer_features',config_value:JSON.stringify(flags),value_type:'JSON',category:'SYSTEM',mode:'FIXED',enabled:true,description:'구피 영상 기능'};
    status.textContent='저장 중';
    const response=await fetch(API+'/api/gm/builder/config',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify(body)});
    const data=await response.json();
    if(!response.ok||!data.ok)throw Error(data.error||response.status);
    status.textContent='영상 설정 저장 완료';
  }catch(e){status.textContent='저장 실패 · '+e.message;}
  finally{delete panel.dataset.busy;panel.disabled=false;}
}
function webControls(){
  return ['gmWebMode','gmWebPromo','gmWebSave','gmWebStatus'].map(id=>document.getElementById(id));
}
window.saveWebAndroid=async function(){
  const [mode,promo,save,status]=webControls();
  const field=document.getElementById('gmWebTestUrl');
  const testing=['both','internal'].includes(mode.value);
  const url=field.value.trim();
  if(testing&&!/^https:\/\/play\.google\.com\/apps\/(testing\/com\.glomart\.app|internaltest\/[0-9]{1,32})\/?$/.test(url)){
    status.textContent='글로마트 Google Play 내부 테스트 참여 링크를 확인하세요.';
    field.focus();return;
  }
  const value=(mode.value==='both'?'apk':mode.value)+(mode.value!=='off'&&!promo.checked?'_quiet':'')+(testing?'|'+url:'');
  const password=await window.GMBuilderAskAdminPassword();if(!password)return;
  field.disabled=mode.disabled=promo.disabled=save.disabled=true;
  try{
    const body={config_key:'web_android_download',config_value:value,value_type:'STRING',category:'SYSTEM',mode:'FIXED',enabled:true,description:'웹 앱 다운로드 방식'};
    const r=await fetch(API+'/api/gm/builder/config',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify(body)});
    const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||r.status);
    status.textContent='저장 완료 · 다음 웹 접속부터 적용';
  }catch(e){status.textContent='저장 실패 · '+e.message;}
  finally{field.disabled=mode.disabled=save.disabled=false;promo.disabled=mode.value==='off';}
};
window.saveDispatchMode=async function(){
  const input=document.getElementById('dispatchMode'),btn=document.getElementById('dispatchModeSave'),out=document.getElementById('dispatchModeStatus');
  if(btn.disabled)return;
  btn.disabled=input.disabled=true;
  try{
    const password=await window.GMBuilderAskAdminPassword();if(!password)return;
    const body={config_key:'dispatch_execution_mode',config_value:input.value,value_type:'STRING',category:'SYSTEM',mode:'FIXED',enabled:true,description:'사업자 앱 발주 실행 방식'};
    const r=await fetch(API+'/api/gm/builder/config',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify(body)});
    if(!r.ok||!(await r.json()).ok)throw Error();
    out.textContent='저장 완료 · 다음 발주 접수부터 적용';
  }catch{out.textContent='저장하지 못했습니다. 관리자 인증과 연결을 확인하세요.';}
  finally{btn.disabled=input.disabled=false;}
};
window.saveDispatchReturn=async function(){
  const input=document.getElementById('dispatchReturnSeconds'),btn=document.getElementById('dispatchReturnSave'),out=document.getElementById('dispatchReturnStatus');
  if(btn.disabled||!input.reportValidity())return;
  const value=String(input.valueAsNumber);
  btn.disabled=input.disabled=true;
  try{
    const password=await window.GMBuilderAskAdminPassword();if(!password)return;
    const body={config_key:'dispatch_return_seconds',config_value:value,value_type:'NUMBER',category:'SYSTEM',mode:'FIXED',enabled:true,description:'사업자 앱 홈 대기 시간(초)'};
    const r=await fetch(API+'/api/gm/builder/config',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify(body)});
    if(!r.ok||!(await r.json()).ok)throw Error();
    out.textContent='저장 완료 · 다음 홈 진입 시 적용';
  }catch{out.textContent='저장하지 못했습니다. 관리자 인증과 연결을 확인하세요.';}
  finally{btn.disabled=input.disabled=false;}
};
async function loadRuntimeConfig(){
  const tb=document.getElementById('runtimeConfigRows');if(!tb)return;
  try{
    const r=await fetch(`${API}/api/gm/builder/config?t=${Date.now()}`,{cache:'no-store'});const j=await r.json();if(!r.ok||!j.ok)throw new Error(j.error||`HTTP ${r.status}`);
    const items=j.items||[];paintRuntimeSummary(items);paintGplayerFeatures(items);paintTranslationEnginePolicy(items,tb);
    const execution=document.getElementById('dispatchMode');
    if(execution){
      execution.value=items.some(r=>r.enabled&&r.config_key==='dispatch_execution_mode'&&r.config_value==='background')?'background':'foreground';
      execution.disabled=document.getElementById('dispatchModeSave').disabled=false;
    }
    const seconds=document.getElementById('dispatchReturnSeconds');
    if(seconds){
      seconds.value=items.find(r=>r.config_key==='dispatch_return_seconds')?.config_value??60;
      seconds.disabled=document.getElementById('dispatchReturnSave').disabled=false;
    }
    const [mode,promo,save]=webControls();
    if(mode&&promo&&save){
      const row=items.find(x=>x.config_key==='web_android_download');
      const value=row?(row.enabled?row.config_value:'off'):'apk';
      const [setting,url='']=value.split('|');
      const base=setting.split('_')[0];
      mode.value=base==='apk'&&url?'both':base;
      // Play Console opt-in URL for com.glomart.app. A saved link always takes precedence.
      document.getElementById('gmWebTestUrl').value=url||'https://play.google.com/apps/internaltest/4700159731795749553';
      promo.checked=['apk','play','internal'].includes(setting);
      mode.disabled=save.disabled=false;
      mode.onchange=()=>{
        document.getElementById('gmWebTestBox').hidden=!['internal','both'].includes(mode.value);
        promo.disabled=mode.value==='off';if(promo.disabled)promo.checked=false;
      };
      mode.onchange();
    }
    const timerRow=items.find(x=>x.config_key==='storefront_timers');
    const timers=timerRow?JSON.parse(timerRow.config_value):{detail:true,search:true};
    for(const [key,id] of [['detail','gmDetailTimerShow'],['search','gmSearchTimerShow']]){
      const el=document.getElementById(id);
      if(el){el.value=String(timers[key]!==false);el.disabled=false;}
    }
    const saveTimer=document.getElementById('gmTimerSave');
    if(saveTimer)saveTimer.disabled=false;
    const badge=items.find(x=>x.config_key==='translation_badge_show');
    const badgeSelect=document.getElementById('gmTranslationBadgeShow'),badgeSave=document.getElementById('gmTranslationBadgeSave');
    if(badgeSelect){badgeSelect.value=badge&&String(badge.config_value)==='false'?'false':'true';badgeSelect.disabled=false;}
    if(badgeSave)badgeSave.disabled=false;
    const reward=items.find(x=>x.config_key==='gpay_reward_rate_pct');
    const rewardInput=document.getElementById('gmGpayRewardPercent');if(rewardInput)rewardInput.value=reward?String(reward.config_value):'1.00';
    document.querySelectorAll('[data-gpay-reward-pct]').forEach(el=>el.textContent=reward?String(reward.config_value):'1.00');
    window.paintCommissionDraft?.(items);window.paintMonthlyPolicy?.(items);
    tb.innerHTML=items.filter(x=>!['dispatch_execution_mode','dispatch_return_seconds','storefront_timers','web_android_download','shop_monthly_policy','shop_commission_draft','gplayer_features','translation_engine_policy','product_translation_fill'].includes(x.config_key)).map(x=>{const protectedKey=x.config_key==='gm_v1'||x.config_key==='gm_v2'||x.config_key==='translation_badge_show';return `<tr data-key="${cfgEsc(x.config_key)}"><td>${cfgEsc(x.category)}</td><td><b>${cfgEsc(x.config_key)}</b></td><td><input class="c-val" value="${cfgEsc(x.config_value)}" ${protectedKey?'readonly':''}></td><td><input class="c-type" value="${cfgEsc(x.value_type)}" ${protectedKey?'readonly':''}></td><td><input class="c-mode" value="${cfgEsc(x.mode)}" ${protectedKey?'readonly':''}></td><td><input class="c-on" type="checkbox" ${x.enabled?'checked':''} ${protectedKey?'disabled':''}></td><td><input class="c-desc" value="${cfgEsc(x.description||'')}" ${protectedKey?'readonly':''}></td><td>${protectedKey?'-':`<button onclick="saveRuntimeRow(this)">저장</button>`}</td></tr>`;}).join('');
  }catch(e){tb.innerHTML=`<tr><td colspan="8">설정 조회 실패: ${cfgEsc(e&&e.message||e)}</td></tr>`;}
}
const productFillLangNames={
  en:'영어',uz:'우즈베크어',ne:'네팔어',km:'캄보디아어',mn:'몽골어',
  my:'미얀마어',kk:'카자흐어',si:'싱할라어',lo:'라오어',zh:'중국어 간체',tw:'중국어 번체',
  vi:'베트남어',ja:'일본어',th:'태국어',id:'인도네시아어',tl:'타갈로그어',ru:'러시아어',
  bn:'벵골어',ur:'우르두어',hi:'힌디어',tr:'튀르키예어',fa:'페르시아어',es:'스페인어',fr:'프랑스어'
};
let productFillStatusLoading=false;
let pcProductRun=null;
const pcProductRunLock='gm.product-translation.run';
const pcProductGroupNames={1:'영어 + 8개 언어',2:'나머지 언어'};
function pcProductCursorKey(priority,lang){
  return 'gm.product-translation.cursor.v8.'+priority+(lang?'.'+lang:'');
}
function readPcProductCursor(priority,lang){
  try{
    const value=JSON.parse(sessionStorage.getItem(pcProductCursorKey(priority,lang)));
    if(value&&value.priority===priority&&value.lang===lang&&Number.isInteger(value.slot)&&value.slot>=0&&value.slot<4&&
      typeof value.code==='string'&&typeof value.tie==='string')return value;
  }catch(_){}
  return {priority,lang,slot:0,code:'',tie:''};
}
function checkpointPcProductCursor(priority,cursor,lang){
  try{
    if(cursor)sessionStorage.setItem(pcProductCursorKey(priority,lang),JSON.stringify(cursor));
    else sessionStorage.removeItem(pcProductCursorKey(priority,lang));
  }catch(_){}
}

function pcProductFetchError(error,stage){
  const detail=error.name==='TimeoutError'||error.name==='AbortError'
    ?'응답 시간 초과'
    :navigator.onLine===false?'PC 네트워크 연결 끊김':'브라우저가 응답을 받지 못했습니다 (CORS 가능 · HTTP 상태 미확인)';
  const failure=Error(stage+' · '+detail,{cause:error});
  failure.transient=true;
  if(error.name==='TypeError')failure.noRetry=true;
  return failure;
}

const productPcTranslation=(()=>{
  const LIMIT=4000,URL_LIMIT=12000;
  const norm=text=>String(text||'').trim().replace(/\s+/g,' ');
  const origin=text=>/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(text)?'ko':/^[ -~]+$/.test(text)?'en':null;
const TAG_DIGITS = '0-9０-９०-९٠-٩۰-۹০-৯๐-๙០-៩၀-၉໐-໙෦-෯᠐-᠙႐-႙';
const DIGIT_BASES = [0x30,0xFF10,0x0966,0x0660,0x06F0,0x09E6,0x0E50,0x17E0,0x1040,0x0ED0,0x0DE6,0x1810,0x1090];
const tagPattern = () => new RegExp(`[\\[［【]\\s*(?:GM\\s*)?([${TAG_DIGITS}]{1,4})\\s*[\\]］】]`, 'gi');
const tagText = phrases => phrases.map((phrase, i) => `[${1001 + i}] ${phrase.text}`).join('\n');

function googleUrl(text, lang, source='auto') {
  return 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=' + encodeURIComponent(source) + '&tl=' +
    encodeURIComponent(({zh:'zh-CN',tw:'zh-TW'})[lang]||lang) + '&dt=t&q=' + encodeURIComponent(text);
}

// Plain bracket numbers also occur in product names. Never infer an ID by line position.
const gmTag=new RegExp('GM[ \t]*(['+TAG_DIGITS+']{4})(?:[ \t]*[:：៖-]|[ \t]+)','gi');
const markedText=phrases=>phrases.map((p,i)=>'GM'+(1001+i)+': '+p.text).join('\n');
function parseMarked(data,count){
  if(!Array.isArray(data?.[0]))throw Error('GOOGLE_RESPONSE_SHAPE');
  const values=Array(count).fill(''),seen=new Set();
  const joined=data[0].map(p=>p?.[0]||'').join('').replace(/[\u00a0\u202f]/g,' ').replace(/[\u200b\u200e\u200f\u061c\u202a-\u202e\u2066-\u2069]/g,'');
  for(const line of joined.split(/\r?\n/)){
    const matches=[...line.matchAll(gmTag)];
    if(!matches.length)continue;
    for(const m of matches){
      const index=Number([...m[1]].map(c=>{
        const code=c.charCodeAt(0);
        return code-DIGIT_BASES.find(base=>code>=base&&code<base+10);
      }).join(''))-1001;
      if(index<0||index>=count)continue;
      const valid=matches.length===1&&!line.slice(0,m.index).trim()&&!seen.has(index);
      values[index]=valid?norm(line.slice(m.index+m[0].length)):'';
      seen.add(index);
    }
  }
  return values;
}
const preparedUrls=new WeakMap();
function productBatches(candidates, lang, explicitSource) {
  const marked=!explicitSource;
  const groups = new Map();
  for (const item of candidates) {
    const source = explicitSource || origin(item.source_text);
    if (!source || (item.type === 'OPTION' && source !== 'ko')) continue;
    if (!groups.has(source)) groups.set(source, new Map());
    const phrases = groups.get(source);
    if (!phrases.has(item.source_text)) phrases.set(item.source_text, []);
    phrases.get(item.source_text).push(item);
  }
  const result = [];
  const marker=marked?'GM1001: ':'[1001] ';
  function ready(batch,prefix){
    preparedUrls.set(batch,{lang,url:prefix+encodeURIComponent(marked?markedText(batch):tagText(batch))});
    result.push(batch);
  }
  for(const [source,phrases] of groups){
    const prefix=googleUrl('',lang,source);
    let batch=[],chars=0,size=prefix.length;
    for(const [text,items] of phrases){
      const length=marker.length+text.length, encoded=encodeURIComponent(marker+text).length;
      if(length>LIMIT||prefix.length+encoded>URL_LIMIT||(marked?text.match(gmTag):[...text.matchAll(tagPattern())].some(m=>m[1].length===4))){
        if(marked&&!items.some(i=>i.type==='DETAIL'))continue;
        if(batch.length)ready(batch,prefix);
        batch=[];chars=0;size=prefix.length;
        result.push([{text,items,standalone:true}]);
        continue;
      }
      if(batch.length&&(chars+1+length>LIMIT||size+3+encoded>URL_LIMIT)){
        ready(batch,prefix);
        batch=[];chars=0;size=prefix.length;
      }
      chars+=length+(batch.length?1:0);
      size+=encoded+(batch.length?3:0);
      batch.push({text,items});
    }
    if(batch.length)ready(batch,prefix);
  }
  return result;
}

function parseProductTags(data, count) {
  if (!Array.isArray(data?.[0])) throw Error('GOOGLE_RESPONSE_SHAPE');
  const joined = data[0].map(part => part?.[0] || '').join('');
  const flat = !joined.includes('\n');
  const markers = [];
  for (const match of joined.matchAll(tagPattern())) {
    if (flat ? match[1].length !== 4 : joined.slice(joined.lastIndexOf('\n', match.index - 1) + 1, match.index).trim()) continue;
    const digits = [...match[1]].map(char => {
      const code = char.charCodeAt(0);
      return code - DIGIT_BASES.find(base => code >= base && code < base + 10);
    });
    markers.push({
      index: digits.length === 4 ? Number(digits.join('')) - 1001 : -1,
      start: match.index, end: match.index + match[0].length
    });
  }
  const values = Array(count).fill('');
  if (!markers.length || joined.slice(0, markers[0].start).trim()) return values;
  const seen = new Set();
  let invalid = false;
  for (const [pos, marker] of markers.entries()) {
    const { index } = marker;
    const text = joined.slice(marker.end, markers[pos + 1]?.start).trim();
    if (index < 0 || index >= count || seen.has(index) || !text || /[\r\n]/.test(text)) {
      invalid = true;
      if (index >= 0 && index < count) values[index] = '';
    } else {
      values[index] = norm(text);
    }
    seen.add(index);
  }
  return flat && count > 1 && (invalid || values.some(value => !value)) ? Array(count).fill('') : values;
}


  async function translate(phrases,lang,source,{plain=false}={}){
    let response;
    const stage='Google 번역 · '+(productFillLangNames[lang]||lang);
    try{
      const ready=!plain&&source===undefined&&preparedUrls.get(phrases);
      const url=ready?.lang===lang?ready.url:googleUrl(plain?phrases[0].text:
        source?tagText(phrases):markedText(phrases),lang,source||origin(phrases[0].text));
      response=await fetch(url,{
        method:'GET',mode:'cors',credentials:'omit',signal:AbortSignal.timeout(10000)
      });
    }catch(error){
      throw pcProductFetchError(error,stage);
    }
    if(!response.ok){
      const error=Error(stage+' · HTTP '+response.status);
      error.status=response.status;
      throw error;
    }
    try{
      const data=await response.json();
      if(plain)return [Array.isArray(data?.[0])?norm(data[0].map(part=>part?.[0]||'').join('')):''];
      return source?parseProductTags(data,phrases.length):parseMarked(data,phrases.length);
    }catch(error){
      if(error.name==='TypeError'||error.name==='AbortError'||error.name==='TimeoutError'){
        throw pcProductFetchError(error,stage);
      }
      throw Error(stage+' · 번역 응답 형식 오류',{cause:error});
    }
  }
  // One FIFO gate shared by product, option and SmartFit PC Google calls.
  let active = 0;
  let lastStart=null, gapMs=0;
  let wake;
  const waiting = [];
  function bindGap(){
    const key='gm.builder.googleGapSeconds';
    const inputs=[...document.querySelectorAll('[data-gm-google-gap]')];
    if(!inputs.length)return;
    const read=v=>{
      const seconds=Number(v);
      const ticks=Math.round(seconds*10);
      return seconds>=0&&Number.isSafeInteger(ticks)&&ticks/10===seconds?ticks*100:null;
    };
    function apply(ms,note){
      gapMs=ms;
      for(const input of inputs)input.value=String(ms/1000);
      for(const el of document.querySelectorAll('[data-gm-gap-status]'))el.textContent=note;
      dispatch();
    }
    function store(ms){
      try{
        localStorage.setItem(key,String(ms/1000));
        apply(ms,'이 브라우저에 저장됨');
      }catch{apply(ms,'저장할 수 없어 현재 탭에만 적용됨');}
    }
    let saved;
    try{saved=localStorage.getItem(key);}catch{}
    if(saved==null||read(saved)===null)store(0);
    else apply(read(saved),'');
    for(const input of inputs){
      input.addEventListener('change',()=>{
        const ms=read(input.value);
        if(input.value===''||ms===null){apply(gapMs,'0초 이상 0.1초 단위로 입력하세요. 기존 값이 유지됩니다.');return;}
        store(ms);
      });
      input.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();input.blur();}});
    }
    window.addEventListener('storage',e=>{
      if(e.key===key||e.key===null)apply(read(e.newValue)??0,'다른 탭에서 변경됨');
    });
  }
  function haltedError(){
    const error=Error('Google HTTP 429 · 요청 제한 · 전체 PC 번역 중지 (수동 재시작 필요)');
    error.status=429;
    error.noRetry=true;
    return error;
  }
  function haltAllGoogleRuns(){
    holdGoogleRequests();
    for(const item of pcProductLanguageRuns.values()){
      item.stopping=true;
      item.cancelRetryWait?.();
    }
    if(pcProductRun){pcProductRun.stopping=true;pcProductRun.cancelRetryWait?.();}
    while(waiting.length)waiting.shift().reject(haltedError());
    document.querySelectorAll('[id^="gmProductFillLangStatus"], [data-pc-translation-status]').forEach(el=>{
      el.textContent='Google HTTP 429 · 요청 제한 · 전체 PC 번역 중지';
    });
  }
  function dispatch(){
    clearTimeout(wake);
    if(active || !waiting.length)return;
    if(pcGoogleTranslationHalted){
      while(waiting.length)waiting.shift().reject(haltedError());
      return;
    }
    const delay=lastStart===null?0:lastStart+gapMs-Date.now();
    if(delay>0){wake=setTimeout(dispatch,Math.min(delay,2147483647));return;}
    const {task,resolve,reject,run}=waiting.shift();
    if(run?.stopping){resolve(null);dispatch();return;}
    active=1;
    lastStart=Date.now(); // Zero gap still permits only one in-flight request.
    void Promise.resolve().then(task).then(resolve,error=>{
      if(error?.status===429)haltAllGoogleRuns();
      reject(error);
    }).finally(()=>{
      active=0;
      dispatch();
    });
  }
  function enqueue(task,run,urgent=false){
    return new Promise((resolve,reject)=>{
      if(pcGoogleTranslationHalted){reject(haltedError());return;}
      if(urgent)waiting.unshift({task,resolve,reject,run});else waiting.push({task,resolve,reject,run});
      dispatch();
    });
  }
  async function schedule(phrases,lang,source,options={}){
    const send=(group,from,opts)=>enqueue(()=>translate(group,lang,from,opts),options.run,options.urgent);
    if(phrases.length!==1||!phrases[0].standalone)return send(phrases,source,options);
    const text=phrases[0].text,from=source||origin(text);
    const value=await gmTranslateParts(text,s=>googleUrl(s,lang,from),async part=>{
      const response=await send([{text:part}],from,{plain:true});
      return response===null?null:response[0];
    });
    return value===null?null:[value];
  }
  return {batches:productBatches,translate:schedule,enqueue,bindGap};
})();

async function pcProductRequest(action,body,run,status){
  if(action==='next'&&body.cursor){
    let continuation;
    do{
      const page=await withProductLookup(run,status,()=>sendProductRequest(action,
        {...body,cursor:{...body.cursor,fillPhrases:true},pack100:true,packChars:true,gmTags:true,continuation},run,status));
      if(!page?.continuation||run.stopping)return page;
      continuation=page.continuation;
      status.textContent='미번역 문구 모으는 중 · '+page.phraseCount+'문구 · 4,000자 한도 · 누적 저장 '+run.saved+'건';
    }while(!run.stopping);
    return null;
  }
  const result=await sendProductRequest(action,body,run,status);
  if(action==='save'&&body.items&&result.saved>0){
    // A display error must never cause a committed save to be retried.
    try{showProductSave(body,result);}catch(error){console.warn('GM_SAVE_DISPLAY',error);}
  }
  return result;
}
let productLookups=0;
const lookupWaiters=[];
async function withProductLookup(run,status,work){
  if(productLookups>=3){
    if(!status.textContent?.startsWith('미번역 문구 모으는 중'))status.textContent='번역 대상 조회 대기 · 누적 저장 '+run.saved+'건';
    await new Promise(resolve=>lookupWaiters.push(resolve));
  }else productLookups++;
  try{return run.stopping?null:await work();}
  finally{
    if(lookupWaiters.length)lookupWaiters.shift()();
    else productLookups--;
  }
}
async function sendProductRequest(action,body,run,status){
  const stage=action==='next'?'서버 번역 대상 조회':'서버 번역 결과 저장';
  for(let attempt=0;attempt<3;attempt++){
    let failure;
    let response;
    try{
      response=await workRequest(run.token,action,body,AbortSignal.timeout(45000));
    }catch(error){
      failure=pcProductFetchError(error,stage);
    }
    if(response){
      if([502,503,504].includes(response.status)){
        failure=Error(stage+' · HTTP '+response.status);
      }else{
        let result;
        try{
          result=await response.json();
        }catch(error){
          if(error.name==='TypeError'||error.name==='AbortError'||error.name==='TimeoutError'){
            failure=pcProductFetchError(error,stage);
          }else{
            throw Error(stage+' · 서버 응답 형식 오류 (HTTP '+response.status+')',{cause:error});
          }
        }
        if(!failure){
          if(!response.ok||!result?.ok){
            const authError=pcAdminAuthError(response,result,stage);
            if(authError)throw authError;
            const error=Error(stage+' · HTTP '+response.status+(result?.error?' · '+result.error:''));
            error.status=response.status;error.noRetry=response.status>=400&&response.status<500;
            throw error;
          }
          return result;
        }
      }
    }
    if(run.lang||attempt===2||run.stopping)throw failure;
    status.textContent=stage+` · 통신 재시도 ${attempt+1}/2 · 저장 ${run.saved}건`;
    await new Promise(resolve=>setTimeout(resolve,1000*(attempt+1)));
    if(run.stopping)throw failure;
  }
}

async function retrySinglePcOperation(operation,run,status){
  const failures=new Map();
  while(!run.stopping){
    try{
      return await operation();
    }catch(error){
      if(run.stopping)break;
      if(error.noRetry||error.status===400||error.status===401||error.status===403)throw error;
      const key=error.message;
      const count=(failures.get(key)||0)+1;
      failures.set(key,count);
      // A confirmed 429 is shared across language workers: do not let other
      // languages continue hammering the same Google endpoint.
      if(error.status===429){
        holdGoogleRequests();
        for(const activeRun of pcProductLanguageRuns.values()){
          activeRun.stopping=true;
          activeRun.cancelRetryWait?.();
        }
        if(pcProductRun){pcProductRun.stopping=true;pcProductRun.cancelRetryWait?.();}
        const stopped=Error('Google HTTP 429 · 모든 PC 번역을 중단했습니다. 요청 제한 해제 후 수동으로 다시 시작하세요.');
        stopped.noRetry=true;
        throw stopped;
      }
      if(count>=3){
        const stopped=Error(key+` · 동일 오류 ${count}회 · 자동 중단 (수동 재시작 필요)`);
        stopped.noRetry=true;
        stopped.transient=error.status>=500||/통신|응답 시간|HTTP 50[234]|응답을 받지/.test(key);
        if(stopped.transient&&run.continuous)stopped.message=key;
        throw stopped;
      }
      status.textContent=key+` · 오류 ${count}/3회 · 60초 후 자동 재시도 · 저장 ${run.saved}건`;
      await new Promise(resolve=>{
        const timer=setTimeout(finish,60000);
        function finish(){
          clearTimeout(timer);
          run.cancelRetryWait=null;
          resolve();
        }
        run.cancelRetryWait=finish;
      });
    }
  }
  return null;
}

// Keep only identifiers and page positions. The server must authorize a fresh
// page before retrying: a run ticket never grants access to an older batch.
function prefetchPcBatch(batch,run,cursor=batch.cursor){
  if(!batch.packChars||batch.filter!=='missing'||run.stopping||!cursor)return null;
  return pcProductRequest('next',{cursor,prefetch:true},run,{}).then(page=>{
    if(!run.stopping&&page?.items?.length&&page.languages?.length===1){
      const lang=page.languages[0];
      page.preparedGroups=productPcTranslation.batches(page.items.filter(i=>i.missing.includes(lang)),lang);
    }
    return {page};
  }).catch(error=>({error}));
}
function takePcBatch(prepared,cursor,run,status){
  return retrySinglePcOperation(async()=>{
    if(!prepared)return pcProductRequest('next',{cursor},run,status);
    const buffered=await prepared;
    prepared=null;
    if(buffered.error)throw buffered.error;
    return buffered.page;
  },run,status);
}
function pcRetryKey(item){return JSON.stringify([item.type,item.mall_code,item.code]);}
async function retryPcPage(run,status,lang){
  const queue=run.deferred?.get(lang);
  if(!queue?.length||run.stopping)return false;
  const {cursor,filter}=queue[0];
  const page=await retrySinglePcOperation(()=>pcProductRequest('next',{cursor},run,status),run,status);
  if(run.stopping||!page)return false;
  if(!page.done&&page.filter===filter&&page.languages?.length===1&&page.languages[0]===lang){
    // The fresh lookup can cover misses from several previously saved pages.
    const available=new Set(page.items.map(pcRetryKey)),selected=new Set();
    for(const entry of queue){
      if(entry.filter!==filter)continue;
      for(const key of available)if(entry.keys.delete(key))selected.add(key);
      if(selected.size===available.size)break;
    }
    const items=page.items.filter(item=>selected.has(pcRetryKey(item)));
    if(items.length){
      await translatePcProductBatch({...page,items,firstProduct:items[0].source_text},run,status,cursor,true);
    }
  }
  if(run.stopping)return false;
  do{queue.shift();run.deferredPages--;}while(queue.length&&!queue[0].keys.size);
  if(!queue.length)run.deferred.delete(lang);
  return true;
}
async function drainPcRetries(run,status){
  while(!run.stopping&&run.deferred?.size){
    for(const lang of [...run.deferred.keys()]){
      if(!await retryPcPage(run,status,lang))return;
    }
  }
}
async function translatePcProductBatch(batch,run,status,cursor,retrying=false){
  for(const lang of batch.languages){
    if(run.stopping)break;
    const candidates=batch.items.filter(item=>item.missing.includes(lang));
    const missed=new Set();
    const groups=(!retrying&&batch.preparedGroups)||productPcTranslation.batches(candidates,lang);
    const pending=groups.slice();
    if(!retrying)run.unconfirmed+=candidates.length-pending.reduce((count,phrases)=>
      count+phrases.reduce((size,phrase)=>size+phrase.items.length,0),0);
    const translateGroup=group=>productPcTranslation.translate(group,lang,undefined,{run,plain:retrying&&group.length===1});
    let ahead=null,pageSaved=0;
    const phraseCount=groups.reduce((n,g)=>n+g.length,0);
    const reason=groups.length>1?'요청 길이 제한':
      {length:'요청 길이 제한',rows:'원본 건수 한도',window:'조회 범위 한도',end:'원문 언어별 마지막 묶음'}[batch.batchReason];
    const describe=group=> (retrying?'누락 재번역':'PC 번역')+' · '+(productFillLangNames[lang]||lang)+
      ' · 원본 '+candidates.length+'건 · 묶음 '+phraseCount+'문구 · 실제 요청 '+group.length+'문구'+
      ' · '+(retrying&&group.length===1?group[0].text.length:group.reduce((n,p)=>n+9+p.text.length,-1))+'/4,000자'+
      (!retrying&&reason?' ('+reason+')':'')+
      ' · 이번 묶음 저장 '+pageSaved+'건 · 누적 '+run.saved+'건 · 기존값 등 제외 '+(run.skipped-run.rejected)+
      '건 · 거절 '+run.rejected+'건 · 미확인 '+run.unconfirmed+'건';
    while(pending.length&&!run.stopping){
      const phrases=pending.shift();
      status.textContent=describe(phrases);
      let texts;
      try{
        texts=await retrySinglePcOperation(async()=>{
          if(!ahead)return translateGroup(phrases);
          const buffered=ahead;
          ahead=null;
          const response=await buffered;
          if(response.error)throw response.error;
          return response.texts;
        },run,status);
        if(!texts)break;
        try{if(typeof recordPhraseResult==='function')recordPhraseResult(lang,phrases,texts,retrying);}
        catch(error){console.warn('GM_REQUEST_DISPLAY',error);}
      }catch(error){
        if(error.status!==400)throw error;
        if(phrases.length===1){
          if(!retrying)run.unconfirmed+=phrases[0].items.length;
          continue;
        }
        const middle=Math.ceil(phrases.length/2);
        pending.unshift(phrases.slice(0,middle),phrases.slice(middle));
        continue;
      }
      const items=phrases.flatMap((phrase,index)=>{
        const text=texts[index];
        // Identical source/target text is a legitimate translation result.
        // Send it to pc-save so the DB can mark the language as translated.
        if(!text){
          if(!retrying){
            run.unconfirmed+=phrase.items.length;
            for(const item of phrase.items)missed.add(pcRetryKey(item));
          }
          return [];
        }
        return phrase.items.map(item=>({
          type:item.type,mall_code:item.mall_code,code:item.code,source_text:item.source_text,text
        }));
      });
      if(items.length){
        // A single phrase may fan out to many source rows. Keep the authorized
        // save limit and account for each successful chunk exactly once.
        const save=chunk=>pcProductRequest('save',{lang,items:chunk,firstProduct:batch.firstProduct,filter:batch.filter},run,status);
        // Apply the same bounded save retry to single-language and group runs.
        // DB save is idempotent for already translated language values.
        // Avoid a separate 1–3 row write for e.g. 101 or 203 results.
        const size=items.length%100>0&&items.length%100<10?
          Math.ceil(items.length/Math.ceil(items.length/100)):100;
        const saving=retrySinglePcOperation(()=>save(items.slice(0,size)),run,status);
        const next=pending[0];
        if(next&&!run.stopping){
          // Attach both handlers immediately, even if saving fails or is cancelled.
          ahead=Promise.resolve().then(()=>run.stopping?null:translateGroup(next))
            .then(texts=>({texts}),error=>({error}));
          status.textContent=describe(next)+' · 이전 결과 '+items.length+'건 저장 중';
        }else if(!run.stopping)status.textContent=describe(phrases)+' · '+items.length+'건 저장 중';
        for(let i=0;i<items.length;i+=size){
          const result=await (i===0?saving:retrySinglePcOperation(()=>save(items.slice(i,i+size)),run,status));
          if(!result)return;
          run.saved+=Number(result.saved||0);
          pageSaved+=Number(result.saved||0);
          if(retrying)run.unconfirmed=Math.max(0,run.unconfirmed-Number(result.saved||0));
          run.skipped+=Number(result.skipped||0);
          run.rejected+=Number(result.rejected||0);
          if(!run.stopping)status.textContent=describe(next||phrases);
          if(result.rejectReasons&&Object.keys(result.rejectReasons).length){
            run.rejectReasons??={};
            for(const [code,value] of Object.entries(result.rejectReasons))
              run.rejectReasons[code]=(run.rejectReasons[code]||0)+Number(value||0);
            status.textContent+=' · 저장 제외 사유 '+Object.entries(run.rejectReasons).map(([code,n])=>code+':'+n).join(', ');
          }
        }
      }
    }
    if(missed.size&&!run.stopping&&cursor){
      run.deferred??=new Map();
      run.deferredPages??=0;
      // Bound tab memory. Overflow remains missing on the server for the next sweep.
      if(run.deferredPages<1000){
        if(!run.deferred.has(lang))run.deferred.set(lang,[]);
        run.deferred.get(lang).push({cursor:{...cursor,missingCutoff:batch.cursor?.missingCutoff},keys:missed,filter:batch.filter});
        run.deferredPages++;
      }
    }
  }
}

let pcGoogleTranslationHalted=false,pcGoogleResumeAt=0;
const pcProductLanguageRuns=new Map();
function stopPcProductRun(run,stop,message){
  if(!run||run.stopping)return;
  run.stopping=true;
  run.cancelRetryWait?.();
  stop.disabled=true;
  message.textContent='현재 요청과 저장을 마친 뒤 중지합니다.';
}

// One missing-only page per language per round. A fresh cutoff starts after exhaustion.
function pcAutoPause(run,ms){
  return new Promise(resolve=>{
    const timer=setTimeout(finish,ms);
    function finish(){clearTimeout(timer);run.cancelRetryWait=null;resolve();}
    run.cancelRetryWait=finish;
    if(run.stopping)finish();
  });
}
async function pcAutoStatus(run){
  const res=await workRequest(run.token,'status',{},AbortSignal.timeout(20000));
  if(res.status===401||res.status===403)throw Object.assign(Error('관리자 로그인 후 다시 시작하세요.'),{status:res.status});
  if(!res.ok)throw Error('집계 조회 HTTP '+res.status);
  const data=await res.json();
  if(!data.ok||!data.scan||!Array.isArray(data.counts))throw Error('집계 응답 확인 필요');
  return data;
}
async function pcAutoLoop(run,status,first){
  const cursors=new Map(),retryAt=new Map(),exhausted=new Set();
  const languages=Object.keys(productFillLangNames);
  let baseline=null;
  while(!run.stopping){
    let data;
    try{data=await pcAutoStatus(run);}
    catch(e){
      if([401,403].includes(e.status))throw e;
      status.textContent=e.message+' · 30초 후 재조회';
      await pcAutoPause(run,30000);
      continue;
    }
    const {scan,counts}=data;
    if(run.stopping)break;
    if(!scan.enabled||!scan.last_full||scan.requested||scan.running==='full'||scan.error){
      const reason=scan.error?'집계 오류 '+scan.error:!scan.enabled?'자동 카운트를 켜주세요':
        !scan.last_full&&!scan.requested&&!scan.running?'최초 전체 재카운트 필요':'전체 집계 완료 대기';
      status.textContent='연속 번역 대기 · '+reason;
      await pcAutoPause(run,15000);
      continue;
    }
    if(baseline!==scan.last_full){baseline=scan.last_full;cursors.clear();retryAt.clear();exhausted.clear();run.deferred?.clear();run.deferredPages=0;}
    if(counts.length!==languages.length||!languages.every(lang=>counts.some(c=>c.lang===lang&&
      c.products!=null&&c.options!=null&&Number.isFinite(Number(c.products)+Number(c.options)))))
      throw Error('24개 언어의 미번역 집계가 불완전합니다. 전체 재카운트를 확인하세요.');
    const pending=new Map(counts.map(c=>[c.lang,Number(c.products)+Number(c.options)+Number(c.details||0)]));
    let worked=false;
    let checkedAt=Date.now(),preparedNext=null;
    for(const [i,lang] of languages.entries()){
      if(run.stopping)break;
      if(Date.now()-checkedAt>15000){
        const latest=await pcAutoStatus(run).catch(e=>{if(e.status)throw e;return null;});
        if(!latest)break;
        if(!latest.scan.enabled||latest.scan.requested||latest.scan.running==='full'||latest.scan.error||latest.scan.last_full!==baseline)break;
        checkedAt=Date.now();
      }
      if(run.stopping)break;
      if(!pending.get(lang)){
        cursors.delete(lang);retryAt.delete(lang);exhausted.delete(lang);
        if(run.deferred?.has(lang)){run.deferredPages-=run.deferred.get(lang).length;run.deferred.delete(lang);}
        continue;
      }
      if(exhausted.has(lang)){
        if(await retryPcPage(run,status,lang)){worked=true;continue;}
        exhausted.delete(lang);
        retryAt.set(lang,Date.now()+60000);
      }
      if(Date.now()<(retryAt.get(lang)||0))continue;
      const priority=i<9?1:2;
      const cursor=cursors.get(lang)||{priority,lang,filters:['missing'],slot:0,code:'',tie:''};
      status.textContent='연속 번역 · '+productFillLangNames[lang]+' 조회 중 · 저장 '+run.saved+'건';
      const batch=await takePcBatch(preparedNext,cursor,run,status);
      preparedNext=null;
      if(run.stopping)break;
      if(batch?.done===true){
        cursors.delete(lang);
        if(run.deferred?.has(lang)){exhausted.add(lang);worked=true;continue;}
        // The counter can lag a save. Don't spin on rejected rows.
        retryAt.set(lang,Date.now()+60000);
        continue;
      }
      if(batch?.done!==false||batch.filter!=='missing'||batch.cursor?.lang!==lang||
        batch.cursor.priority!==priority||batch.priority!==priority||batch.languages?.length!==1||
        batch.languages[0]!==lang||!Array.isArray(batch.items)||(!batch.items.length&&!batch.scanning)||
        (batch.cursor.detailAfter===(cursor.detailAfter??'0')&&(!batch.cursor.missingPosition||(batch.cursor.missingSource===cursor.missingSource&&
        JSON.stringify(batch.cursor.missingPosition)===JSON.stringify(cursor.missingPosition)))))
        throw Error('연속 번역 응답 오류 · '+lang);
      if(batch.scanning){cursors.set(lang,batch.cursor);worked=true;continue;}
      first.textContent='현재 번역 대상 · '+(batch.firstProduct||'');
      // Continuous runs rotate languages on a single ticket.
      const following=languages[i+1];
      if(following&&pending.get(following)&&!exhausted.has(following)&&Date.now()>=(retryAt.get(following)||0)){
        const nextCursor=cursors.get(following)||{priority:i+1<9?1:2,lang:following,filters:['missing'],slot:0,code:'',tie:''};
        preparedNext=prefetchPcBatch(batch,run,nextCursor);
      }
      try{await translatePcProductBatch(batch,run,status,cursor);}
      finally{if(preparedNext)await preparedNext;}
      if(run.stopping)break;
      cursors.set(lang,batch.cursor);
      run.batches++;
      worked=true;
    }
    if(!worked&&!run.stopping){
      status.textContent='연속 번역 대기 · 신규 집계 자동 확인 · 저장 '+run.saved+'건 · 미확인 '+run.unconfirmed+'건 · 제외 '+run.skipped+'건';
      await pcAutoPause(run,15000);
    }
  }
}

function selectedProductFilters(){
  return Array.from(document.querySelectorAll('#gmProductFillFilters input:checked'),box=>box.value);
}
let productGroupApproving=false;
async function startAllProductLanguages(rows,updateButtons){
  if(productGroupApproving)return;
  const status=document.getElementById('gmProductFillAllStatus');
  if(pcProductRun&&!pcProductRun.smartFit){status.textContent='진행 중인 상품 번역을 먼저 중지하세요.';return;}
  const langs=Array.from(rows.keys()).filter(lang=>!pcProductLanguageRuns.has(lang));
  if(!langs.length)return;
  const filters=selectedProductFilters();
  if(!filters.length){status.textContent='번역 대상을 하나 이상 선택하세요.';return;}
  productGroupApproving=true;
  updateButtons();
  try{
    status.textContent=langs.length+'개 언어 일괄 승인 대기';
    const tickets=await beginBuilderRun({type:'product-group',langs,filters});
    if(!tickets){status.textContent='일괄 시작 취소';return;}
    status.textContent=langs.length+'개 언어 승인 완료';
    await Promise.allSettled(langs.map(async lang=>{
      const approved={token:tickets[lang],filters};
      try{await requestProductFillManual(lang,rows.get(lang),approved);}
      finally{finishBuilderRun(approved);}
    }));
  }catch(error){status.textContent='일괄 시작 실패 · '+error.message;}
  finally{productGroupApproving=false;updateButtons();}
}
// Mirror Web Locks only. Never take over a job or unlock a local worker's controls.
function watchOtherBuilderTabs(dynamicStart,dynamicStatus,ownsDynamic){
  const locks=navigator.locks;
  if(!locks?.query)return;
  const productButtons=['gmProductFillContinuous','gmProductFillManualStart','gmProductFillSecondaryStart']
    .map(id=>document.getElementById(id)).filter(Boolean);
  const note=document.getElementById('gmProductOtherTab');
  const state=document.getElementById('gmProductFillManualState');
  const blocked=new Set();
  function update(buttons,label,message,busy,local){
    for(const button of buttons){
      if(local){blocked.delete(button);continue;}
      if(busy&&!button.disabled){button.disabled=true;blocked.add(button);}
      if(!busy&&blocked.delete(button))button.disabled=false;
    }
    if(!label)return;
    if(busy&&!local)label.textContent=message;
    else if(label.textContent===message)label.textContent='';
  }
  let checking=false;
  async function refresh(){
    if(checking||document.hidden)return;
    checking=true;
    try{
      const {held}=await locks.query();
      const names=new Set(held.map(lock=>lock.name));
      const product=names.has(pcProductRunLock)||names.has(pcProductRunLock+'.groups');
      const local=!!pcProductRun||pcProductLanguageRuns.size>0;
      update(productButtons,note,'다른 빌더 탭에서 실행 중',product,local);
      if(!product&&state?.textContent==='다른 빌더 탭에서 상품 번역을 실행 중입니다.')state.textContent='';
      update([dynamicStart],dynamicStatus,'다른 빌더 탭에서 작업을 받고 있습니다.',
        names.has('gm.dynamic-translation.run'),ownsDynamic());
    }catch(_){/* The original ifAvailable check remains authoritative. */}
    finally{checking=false;}
  }
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',refresh);
  setInterval(refresh,2000);
  return refresh;
}
function holdGoogleRequests(){
  pcGoogleTranslationHalted=true;
  pcGoogleResumeAt=Date.now()+300000;
  try{window.localStorage?.setItem('gmGoogleRetryTime',String(pcGoogleResumeAt));}catch{}
}
function readGoogleCooldown(){
  try{
    const until=Number(window.localStorage?.getItem('gmGoogleRetryTime'));
    if(until>Date.now()&&until<=Date.now()+300000){
      pcGoogleResumeAt=Math.max(pcGoogleResumeAt,until);
      pcGoogleTranslationHalted=true;
    }
  }catch{}
}
const continuousPauseKey='gmContinuousPaused';
let continuousPaused=false, continuousStarting=false, continuousRetryAt=0;
function isContinuousPaused(){
  try{return continuousPaused||window.localStorage?.getItem(continuousPauseKey)==='yes';}
  catch{return continuousPaused;}
}
function continuousRetry(){
  if(continuousStarting||isContinuousPaused()||pcProductRun||pcProductLanguageRuns.size||
     Date.now()<continuousRetryAt||navigator.onLine===false)return;
  readGoogleCooldown();
  if(pcGoogleTranslationHalted){
    if(Date.now()<pcGoogleResumeAt){
      document.getElementById('gmProductFillManualState').textContent='요청 제한 · '+Math.ceil((pcGoogleResumeAt-Date.now())/1000)+'초 후 자동 재연결';
      return;
    }
    pcGoogleTranslationHalted=false;
  }
  continuousStarting=true;
  void requestProductFillManual('auto',null,null,true).finally(()=>{continuousStarting=false;});
}
async function requestProductFillManual(action,controls,approved,automatic=false){
  const lang=controls?action:undefined;
  const status=controls?.status||document.getElementById('gmProductFillManualState');
  if(!controls&&!automatic&&(action==='stopContinuous'||action==='auto')){
    continuousPaused=action==='stopContinuous';
    continuousRetryAt=0;
    try{
      if(continuousPaused)window.localStorage?.setItem(continuousPauseKey,'yes');
      else window.localStorage?.removeItem(continuousPauseKey);
    }catch{}
  }
  if(action==='stop'||action==='stopContinuous'){
    const auto=action==='stopContinuous';
    if(pcProductRun&&!pcProductRun.smartFit&&pcProductRun.continuous===auto)stopPcProductRun(pcProductRun,
      document.getElementById(auto?'gmProductFillContinuousStop':'gmProductFillManualStop'),
      document.getElementById('gmProductFillManualMessage'));
    return;
  }
  const continuous=action==='auto'&&!controls;
  if(lang?pcProductLanguageRuns.has(lang):pcProductRun||(!continuous&&![1,2].includes(action)))return;
  if((lang&&pcProductRun&&!pcProductRun.smartFit)||(!lang&&pcProductLanguageRuns.size)){
    status.textContent='진행 중인 상품 번역을 먼저 중지하세요.';return;
  }
  const priority=lang?(Object.keys(productFillLangNames).slice(0,9).includes(lang)?1:2):action;
  const lockName=lang?pcProductRunLock+'.'+lang:pcProductRunLock;
  try{
    const start=()=>continuous&&isContinuousPaused()?undefined:runPcProductGroup(continuous?1:priority,lang,controls,continuous,approved);
    if(navigator.locks?.request){
      const busy=()=>{status.textContent='다른 빌더 탭에서 상품 번역을 실행 중입니다.';};
      await navigator.locks.request(pcProductRunLock+'.groups',{mode:lang?'shared':'exclusive',ifAvailable:true},gate=>{
        if(!gate)return busy();
        return navigator.locks.request(lockName,{ifAvailable:true},lock=>lock?start():busy());
      });
    }else{
      await start();
    }
  }catch(error){
    if(continuous)continuousRetryAt=Date.now()+30000;
    status.textContent='PC 번역 시작 실패 · '+error.message+(continuous?' · 30초 후 재시도':'');
  }
}

async function runPcProductGroup(priority,lang,controls,continuous=false,approved){
  if(lang?pcProductLanguageRuns.has(lang)||(pcProductRun&&!pcProductRun.smartFit):pcProductRun||pcProductLanguageRuns.size)return;
  const message=controls?.message||document.getElementById('gmProductFillManualMessage');
  const status=controls?.status||document.getElementById('gmProductFillManualState');
  const first=controls?.first||document.getElementById('gmProductFillFirstProduct');
  const stop=controls?.stop||document.getElementById(continuous?'gmProductFillContinuousStop':'gmProductFillManualStop');
  const startButtons=controls?[controls.start]:[
    document.getElementById('gmProductFillContinuous'),
    document.getElementById('gmProductFillManualStart'),
    document.getElementById('gmProductFillSecondaryStart'),
    document.getElementById('gmSmartFitPcSpace'),
    document.getElementById('gmSmartFitPcTemplate')
  ];
  const group=continuous?'24개 언어 연속 번역':lang?productFillLangNames[lang]:pcProductGroupNames[priority];
  const filters=approved?approved.filters:continuous?['missing']:selectedProductFilters();
  if(!filters.length){status.textContent='번역 대상을 하나 이상 선택하세요.';return;}
  let cursor=readPcProductCursor(priority,lang);
  if((cursor.filters||[]).join(',')!==filters.join(','))cursor={priority,lang,filters,slot:0,code:'',tie:''};
  const filterLabel={missing:'미번역',refresh:'번역 갱신',offline:'오프라인 교체'};
  let found=0;
  const run={lang,continuous,stopping:false,saved:0,skipped:0,rejected:0,unconfirmed:0,batches:0};
  if(lang)pcProductLanguageRuns.set(lang,run);
  else pcProductRun=run;
  if(controls)controls.updateAllButtons();
  startButtons.forEach(button=>{if(button)button.disabled=true;});
  message.textContent='';
  try{
    if(continuous){stop.disabled=false;status.textContent='연속 번역 시작 중';}
    run.token=approved?approved.token:await beginBuilderRun({type:continuous?'continuous':'product',priority,lang,filters});
    if(!run.token||run.stopping){
      if(continuous)status.textContent='연속 번역 중단';
      return;
    }
    stop.disabled=false;
    if(continuous&&pcGoogleTranslationHalted)throw Object.assign(Error('요청 제한 해제 대기'),{status:429});
    if(continuous){
      while(!run.stopping){
        try{await pcAutoLoop(run,status,first);}
        catch(error){
          if(run.stopping||error.status===429||[400,401,403].includes(error.status)||
            (!error.transient&&error.status!==409&&!(error.status>=500)))throw error;
          status.textContent=error.message+' · 연속 번역 60초 후 재확인';
          await pcAutoPause(run,60000);
        }
      }
    }
    let preparedNext=null;
    while(!continuous&&!run.stopping){
      const names=Object.keys(productFillLangNames).slice(priority===1?0:9,priority===1?9:24);
      const target=lang||cursor.target||names[0];
      status.textContent=`${productFillLangNames[target]||group} · ${filterLabel[filters[cursor.phase??0]]} 조회 중 · 대상 발견 ${found.toLocaleString()}건 · 저장 ${run.saved}건 · 미확인 ${run.unconfirmed}건 · 저장 제외 ${run.skipped}건`;
      const batch=await takePcBatch(preparedNext,cursor,run,status);
      preparedNext=null;
      if(run.stopping||!batch)break;
      if(typeof batch.done!=='boolean'||!Array.isArray(batch.items)||
          (!batch.done&&(batch.cursor?.priority!==priority||batch.cursor?.lang!==lang))||
          (batch.items.length&&batch.languages?.length!==1)||
          (batch.items.length&&batch.priority!==priority)){
        throw Error('선택한 언어 그룹의 서버 응답을 확인할 수 없습니다.');
      }
      if(batch.done){
        await drainPcRetries(run,status);
        if(run.stopping)break;
        checkpointPcProductCursor(priority,null,lang);
        break;
      }
      found+=Number(batch.found??batch.items.length);
      if(batch.items.length){
        first.textContent=batch.firstProduct?'현재 번역 대상 · '+batch.firstProduct:'';
        const before=run.saved;
        preparedNext=prefetchPcBatch(batch,run);
        await translatePcProductBatch(batch,run,status,cursor);
        if(run.stopping)break;
        if(run.saved>before)run.batches++;
      }
      cursor=batch.cursor;
      checkpointPcProductCursor(priority,cursor,lang);
      if(batch.scanning&&!batch.packChars)await new Promise(resolve=>setTimeout(resolve,250));
    }
    const summary=` · ${run.batches}저장 묶음 · 저장 ${run.saved}건`+
      (run.unconfirmed?` · 번역 미확인 ${run.unconfirmed}건`:'')+
      (run.skipped?` · 저장 제외 ${run.skipped}건`:'')+
      (run.rejected?`(저장 거절 ${run.rejected}건 · ${Object.entries(run.rejectReasons||{}).map(([code,n])=>code+':'+n).join(', ')})`:'');
    status.textContent=group+(run.stopping?' · PC 번역 중지':run.unconfirmed||run.rejected?' · 순회 종료, 미번역 남음':' · 전체 순회 완료')+summary;
  }catch(error){
    status.textContent=group+' · '+(error.status===429?'Google HTTP 429 · 요청 제한 · 전체 PC 번역 중지':run.stopping?'PC 번역 중지':'PC 번역 중단')+' · 저장 '+run.saved+'건 · '+error.message;
  }finally{
    if(continuous&&!isContinuousPaused()){
      continuousRetryAt=Math.max(Date.now()+30000,pcGoogleResumeAt);
      status.textContent=group+' · 저장 '+run.saved+'건 · '+(pcGoogleTranslationHalted?'요청 제한 해제 대기':status.textContent)
        +' · '+Math.ceil((continuousRetryAt-Date.now())/1000)+'초 후 자동 재연결';
    }
    if(!approved)finishBuilderRun(run);
    if(lang)pcProductLanguageRuns.delete(lang);
    else pcProductRun=null;
    if(controls)controls.updateAllButtons();
    message.textContent='';
    startButtons.forEach(button=>{if(button)button.disabled=false;});
    stop.disabled=true;
    void loadProductFillProgress();
  }
}

const smartFitPcCursorKeys={space:'gm.smartfit.pc.space',template:'gm.smartfit.pc.template'};

function readSmartFitPcCursor(kind){
  try{
    const value=sessionStorage.getItem(smartFitPcCursorKeys[kind]);
    return /^[1-9]\d{0,18}$/.test(value||'')?value:'0';
  }catch(_){return '0';}
}
function saveSmartFitPcCursor(kind,after){
  try{
    if(after)sessionStorage.setItem(smartFitPcCursorKeys[kind],after);
    else sessionStorage.removeItem(smartFitPcCursorKeys[kind]);
  }catch(_){}
}

async function translateSmartFitPcText(source,target,text,run){
  const alias=lang=>({zh:'zh-CN',tw:'zh-TW'})[lang]||lang;
  const prefix='https://translate.googleapis.com/translate_a/single?client=gtx&dt=t&sl='+
    encodeURIComponent(alias(source))+'&tl='+encodeURIComponent(alias(target))+'&q=';
  const stage='Google 번역 · '+(productFillLangNames[target]||target);
  if(pcGoogleTranslationHalted)throw Error('Google HTTP 429 · 전체 번역 중지 (페이지 새로고침 후 수동 재시작)');
  const chunks=[];
  let chunk='',length=prefix.length;
  for(const char of text){
    const size=encodeURIComponent(char).length;
    if(length+size>12000){
      // Prefer a word or line boundary while allowing long unbroken text.
      const boundary=Math.max(chunk.lastIndexOf(' '),chunk.lastIndexOf('\n'));
      const end=boundary>=chunk.length*0.7?boundary+1:chunk.length;
      chunks.push(chunk.slice(0,end));
      chunk=chunk.slice(end);
      length=prefix.length+encodeURIComponent(chunk).length;
    }
    chunk+=char;
    length+=size;
  }
  if(chunk)chunks.push(chunk);
  const translated=[];
  for(const part of chunks){
    if(run.stopping)return '';
    if(!part.trim()){
      translated.push(part);
      continue;
    }
    let response,data;
    try{
      data=await productPcTranslation.enqueue(async()=>{
        let googleResponse;
        try{
          googleResponse=await fetch(prefix+encodeURIComponent(part),{
            method:'GET',mode:'cors',credentials:'omit',signal:AbortSignal.timeout(10000)
          });
        }catch(error){throw pcProductFetchError(error,stage);}
        if(!googleResponse.ok){
          const failure=Error(stage+' · HTTP '+googleResponse.status);
          failure.status=googleResponse.status;
          throw failure;
        }
        return googleResponse.json();
      },run);
    }catch(error){
      if(['TypeError','AbortError','TimeoutError'].includes(error.name))throw pcProductFetchError(error,stage);
      if(error.name==='SyntaxError')throw Error(stage+' · 번역 응답 형식 오류',{cause:error});
      throw error;
    }
    const value=Array.isArray(data?.[0])?data[0].map(entry=>entry?.[0]||'').join('').trim():'';
    if(!value)return '';
    translated.push((part.match(/^\s*/)?.[0]||'')+value+(part.match(/\s*$/)?.[0]||''));
  }
  return translated.join('');
}

async function requestSmartFitPcTranslation(kind){
  const status=document.getElementById('gmSmartFitPcStatus');
  if(kind==='stop'){
    if(pcProductRun?.smartFit){
      pcProductRun.stopping=true;
      document.getElementById('gmSmartFitPcStop').disabled=true;
      status.textContent='현재 요청을 마친 뒤 중지합니다.';
    }
    return;
  }
  if(pcProductRun||!Object.hasOwn(smartFitPcCursorKeys,kind))return;
  try{
    if(navigator.locks?.request){
      await navigator.locks.request(pcProductRunLock,{ifAvailable:true},lock=>{
        if(!lock){status.textContent='다른 빌더 탭에서 번역 작업 중입니다.';return;}
        return runSmartFitPcTranslation(kind,status);
      });
    }else{
      await runSmartFitPcTranslation(kind,status);
    }
  }catch(error){
    status.textContent='PC 번역 시작 실패 · '+error.message;
  }
}

async function runSmartFitPcTranslation(kind,status){
  if(pcProductRun)return;
  const run={smartFit:true,stopping:false,saved:0,skipped:0};
  pcProductRun=run;
  const starts=['gmSmartFitPcSpace','gmSmartFitPcTemplate','gmProductFillContinuous','gmProductFillManualStart','gmProductFillSecondaryStart']
    .map(id=>document.getElementById(id));
  const stop=document.getElementById('gmSmartFitPcStop');
  const label=kind==='space'?'공간':'템플릿';

  starts.forEach(button=>button.disabled=true);
  try{
    run.token=await beginBuilderRun({type:'smartfit',kind});
    if(!run.token||run.stopping)return;
    stop.disabled=false;
    let after=readSmartFitPcCursor(kind);
    while(!run.stopping){
      status.textContent=`${label} 미번역 조회 중 · 저장 ${run.saved}건`;
      const page=await pcProductRequest('next',{kind,after},run,status);
      for(const item of page.items){
        if(run.stopping)break;
        const languages=new Set(Object.values(item.fields).flatMap(field=>field.missing));
        for(const lang of languages){
          if(run.stopping)break;
          status.textContent=`${label} · ${item.title} · ${productFillLangNames[lang]||lang} · 저장 ${run.saved}건`;
          const fields={};
          for(const [name,field] of Object.entries(item.fields)){
            if(run.stopping)break;
            if(!field.missing.includes(lang))continue;
            if(field.text.length>4000){run.skipped++;continue;}
            const text=await translateSmartFitPcText(item.sourceLang,lang,field.text,run);
            if(text.trim()&&text.trim()!==field.text.trim())fields[name]={source:field.text,text};
            else if(!run.stopping)run.skipped++;
          }
          if(Object.keys(fields).length){
            const result=await pcProductRequest('save',{
              kind,id:item.id,sourceLang:item.sourceLang,lang,fields
            },run,status);
            run.saved+=Number(result.saved||0);
            run.skipped+=Number(result.skipped||0);
          }
        }
        if(!run.stopping)saveSmartFitPcCursor(kind,item.id);
      }
      if(run.stopping)break;
      if(page.done){saveSmartFitPcCursor(kind,null);break;}
      if(page.after===after)throw Error('SmartFit 번역 조회 위치가 진행되지 않았습니다.');
      after=page.after;
      saveSmartFitPcCursor(kind,after);
    }
    status.textContent=`${label} ${run.stopping?'번역 중지':'순회 완료'} · 저장 ${run.saved}건 · 미저장 ${run.skipped}건`;
  }catch(error){
    status.textContent=`${label} 번역 중단 · 저장 ${run.saved}건 · ${error.status===429?'Google HTTP 429 · 요청 제한 · ':''}${error.message}`;
  }finally{
    finishBuilderRun(run);
    pcProductRun=null;
    stop.disabled=true;
    starts.forEach(button=>button.disabled=false);
  }
}

function productFillTime(value){
  if(!value || value==='PERSISTED')return 'DB 저장값';
  const date=new Date(value);
  return Number.isNaN(date.getTime())?'시각 미확인':date.toLocaleString('ko-KR',{timeZone:'Asia/Seoul'});
}
function pcAdminAuthError(response,result,stage){
  if(response.status===401 && result?.error==='ADMIN_LOGIN_REQUIRED'){
    const error=new Error(stage+' · 관리자 로그인이 만료되었습니다. 관리자 로그인 후 다시 시작하세요.');
    error.code='ADMIN_LOGIN_REQUIRED';error.status=401;error.noRetry=true;
    return error;
  }
  return null;
}
let productSaveVersion=0,productCompleted=0;
const recentProductSaves=[];
const phraseResults=[];
function recordPhraseResult(lang,phrases,texts,retrying){
  const now=Date.now();
  phraseResults.push({now,lang,retrying,total:phrases.length,matched:texts.filter(Boolean).length});
  renderPhraseResults(now);
}
function renderPhraseResults(now){
  while(phraseResults.length&&phraseResults[0].now<=now-60000)phraseResults.shift();
  const el=document.getElementById('gmProductRequestStats');
  if(!el)return;
  const last=phraseResults.at(-1);
  if(!last){el.textContent='V012 · 최근 60초 번역 응답 0회';return;}
  const {lang,retrying}=last;
  const sum=k=>phraseResults.reduce((n,p)=>n+p[k],0);
  el.textContent='V012 · 최근 60초 응답 '+phraseResults.length+'회 · 요청 '+sum('total')+'문구 · 번호 확인 '+sum('matched')+
    '문구 · 마지막 '+(retrying?'재요청 ':'요청 ')+(productFillLangNames[lang]||lang)+' '+last.total+'문구 중 '+last.matched+'문구 확인';
}
function recentProductRate(saved=0,now=Date.now()){
  if(saved>0)recentProductSaves.push({now,saved:Number(saved)});
  while(recentProductSaves.length&&recentProductSaves[0].now<=now-60000)recentProductSaves.shift();
  const total=recentProductSaves.reduce((sum,entry)=>sum+entry.saved,0);
  return ' · 이 탭 최근 60초 저장 '+total.toLocaleString('ko-KR')+'건';
}
const shownCounts=new Map();
const countFields=['translatedProducts','translatedOptions','products','options','refreshProducts','refreshOptions','translatedDetails','details'];
function reconcileShownCounts(rows,scan){
  for(const item of rows){
    const prior=shownCounts.get(item.lang);
    const row={...item};
    if(prior&&scan.saved_pending&&prior.pending){
      for(const key of ['products','options','refreshProducts','refreshOptions','details']){
        const translated=key==='details'?'translatedDetails':key.toLowerCase().includes('product')?'translatedProducts':'translatedOptions';
        if(prior.pending.has(key)&&Number(row[key])>Number(prior[key])){
          const delta=Number(row[key])-Number(prior[key]);
          row[key]=prior[key];
          row[translated]=Number(row[translated])+delta;
          (row.pending??=new Set()).add(key);
        }
      }
    }
    shownCounts.set(item.lang,row);
  }
}
function showProductSave(body,result){
  const {lang,filter}=body;
  productSaveVersion++;
  productCompleted=Math.max(productCompleted,Number(result.completed??(productCompleted+result.saved)));
  document.getElementById('gmProductFillActivity').textContent='PC에서 번역 · 누적 저장 완료 '+productCompleted.toLocaleString('ko-KR')+'건'+recentProductRate(result.saved);
  if(result.activityAt)document.getElementById('gmProductFillLast').textContent=
    '최근 DB 저장 1회 · '+(productFillLangNames[lang]||lang)+' · '+result.saved+'건 · '+productFillTime(result.activityAt);
  const row=shownCounts.get(lang);
  if(!row||!result.byType||!['missing','refresh'].includes(filter))return;
  for(const [type,suffix] of [['PRODUCT','Products'],['OPTION','Options'],['DETAIL','Details']]){
    const key=filter==='refresh'?'refresh'+suffix:suffix.toLowerCase();
    const n=Math.min(Number(row[key]),Number(result.byType[type]));
    if(!(n>0))continue;
    row[key]=Number(row[key])-n;
    row['translated'+suffix]=Number(row['translated'+suffix])+n;
    (row.pending??=new Set()).add(key);
  }
  const cells=document.querySelector('#gmProductFillCounts tr[data-lang="'+lang+'"]')?.querySelectorAll('td');
  if(cells)countFields.forEach((key,i)=>{if(row[key]!=null)cells[i+4].textContent=Number(row[key]).toLocaleString('ko-KR');});
  document.getElementById('gmProductFillCountsStatus').textContent='저장 성공분 즉시 반영 · 서버 집계 확인 중';
}
async function loadProductFillProgress(){
  const card=document.getElementById('runtimeConfigCard');
  const activity=document.getElementById('gmProductFillActivity');
  if(!card||!activity||!card.getClientRects().length||document.hidden||productFillStatusLoading)return;
  productFillStatusLoading=true;
  const version=productSaveVersion;
  try{
    const active=pcProductRun?.token&&!pcProductRun.smartFit?pcProductRun:
      Array.from(pcProductLanguageRuns.values()).find(task=>task.token);
    const response=active?await workRequest(active.token,'status',{},AbortSignal.timeout(20000)):
      await fetch(API+'/api/gm/builder/config/product-translation-fill/status',{cache:'no-store'});
    const data=await response.json();
    if(!response.ok||!data.ok){
      const code=data?.error||'STATUS_UNAVAILABLE';
      if(code==='MIGRATION_154_REQUIRED'){
        document.getElementById('gmOptionRescanState').textContent='DB 마이그레이션 154 적용 필요';
      }
      throw Error('HTTP '+response.status+' · '+code+(data?.detail?' · '+data.detail:''));
    }
    renderPhraseResults(Date.now());
    const progress=data.progress||{};
    const count=value=>Number(value||0).toLocaleString('ko-KR');
    productCompleted=Math.max(productCompleted,Number(progress.completed||0));
    activity.textContent='PC에서 번역 · 누적 저장 완료 '+count(productCompleted)+'건'+recentProductRate();
    const last=document.getElementById('gmProductFillLast');
    if(version===productSaveVersion)last.textContent=progress.trigger==='PC'&&data.activityAt?
      '최근 DB 저장 1회 · '+(productFillLangNames[progress.lang]||progress.lang)+' · '+count(progress.saved)+'건 · '+productFillTime(data.activityAt):'';
    const first=document.getElementById('gmProductFillFirstProduct');
    if(!pcProductRun)first.textContent=progress.trigger==='PC'&&progress.firstProduct?
      '최근 저장 묶음 첫 상품 · '+progress.firstProduct:'';
    const scan=data.scan||{};
    const scanStatus=document.getElementById('gmProductFillScanStatus');
    const totals=scan.byType||{};
    const p=totals.PRODUCT||{},o=totals.OPTION||{};
    const fmt=value=>value==null?'—':count(value);
    const when=v=>v?productFillTime(v):'없음';
    const progressRow=scan.progress||{};
    const state=document.getElementById('gmOptionRescanState');
    const auto=document.getElementById('gmScanAuto');
    const seconds=document.getElementById('gmScanSeconds');
    const button=document.getElementById('gmOptionRescanButton');
    if(!scanPosting){
      auto.checked=!!scan.enabled;
      seconds.value=String(scan.seconds);
      auto.disabled=seconds.disabled=false;
      button.disabled=scan.running==='full'||!!scan.requested;
    }
    scanStatus.textContent='최근 전체 완료 '+when(scan.last_full)+' · 최근 자동 확인 '+when(scan.last_auto);
    const busy={full:'전체 재카운트',auto:'자동 카운트',save:'번역 저장 반영'};
    const current=scan.running?busy[scan.running]+' 중 · 상품 '+count(progressRow.PRODUCT)+'건 / 옵션 '+count(progressRow.OPTION)+'건':'';
    state.textContent=[current,scan.requested&&scan.running!=='full'?'전체 재카운트 대기 중':'',
      scan.error?'최근 오류 '+scan.error:'',
      !scan.running&&!scan.requested?(scan.last_full?(scan.enabled?'자동 대기':'수동 모드'):'최초 전체 재카운트 필요'):''
    ].filter(Boolean).join(' · ');
    const inFlight=version!==productSaveVersion||scan.saved_pending;
    document.getElementById('gmProductFillCountsStatus').textContent=scan.last_full?
      '상품 '+fmt(p.total)+'건 / 옵션 '+fmt(o.total)+'건 / 상세 텍스트 '+fmt(scan.detail?.total)+'블록'+(scan.detail?.ready?'':' (집계 중)')+' · '+(inFlight?'저장 성공분 즉시 반영 · 서버 집계 확인 중':'서버 집계 반영 완료'):
      '전체 재카운트를 완료하면 미번역 작업 목록과 집계가 표시됩니다.';
    const rows=data.counts;
    const table=document.getElementById('gmProductFillCounts');
    reconcileShownCounts(Array.isArray(rows)?rows:[],{...scan,saved_pending:inFlight});
    const keys=countFields;
    table.innerHTML=Object.entries(productFillLangNames).map(([lang,name])=>{
      const item=shownCounts.get(lang)||{};
      const excluded=(total,a,b,c)=>[total,a,b,c].some(x=>x==null)?null:Number(total)-a-b-c;
      const values=[p.total,o.total,p.scanned,o.scanned,...keys.map(key=>item[key]),
        excluded(p.total,item.translatedProducts,item.products,item.refreshProducts),
        excluded(o.total,item.translatedOptions,item.options,item.refreshOptions)];
      return `<tr data-lang="${lang}"><th scope="row">${cfgEsc(name)}</th>`+
        values.map(value=>`<td>${fmt(value)}</td>`).join('')+'</tr>';
    }).join('');
  }catch(error){
    activity.textContent=(productCompleted?'누적 저장 완료 '+productCompleted.toLocaleString('ko-KR')+'건 · ':'')+
      '진행 상태 조회 실패 · '+(error?.message||'서버 오류');
  }finally{
    productFillStatusLoading=false;
  }
}
let scanPosting=false;
async function submitScan(settings){
  if(scanPosting)return;
  scanPosting=true;
  const state=document.getElementById('gmOptionRescanState');
  const auto=document.getElementById('gmScanAuto');
  const seconds=document.getElementById('gmScanSeconds');
  const button=document.getElementById('gmOptionRescanButton');
  auto.disabled=seconds.disabled=button.disabled=true;
  state.textContent=settings?'설정 저장 중':'전체 재카운트 요청 중';
  try{
    const action=settings?'scan-settings':'rescan';
    const response=await fetch(`${API}/api/gm/builder/config/product-translation-fill/${action}`,{
      method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(settings?{enabled:auto.checked,seconds:Number(seconds.value)}:{})
    });
    const data=await response.json();
    if(!response.ok||!data.ok)throw Error(data.error||'HTTP '+response.status);
    state.textContent=settings?'설정 저장 완료':'전체 재카운트 접수 완료';
  }catch(error){
    state.textContent='요청 실패 · '+error.message;
    auto.disabled=seconds.disabled=button.disabled=false;
    return;
  }finally{scanPosting=false;}
  await loadProductFillProgress();
}
window.addEventListener('DOMContentLoaded',()=>{
  productPcTranslation.bindGap();
  document.getElementById('gmOptionRescanButton')?.addEventListener('click',()=>submitScan(false));
  for(const id of ['gmScanAuto','gmScanSeconds'])document.getElementById(id)?.addEventListener('change',()=>submitScan(true));
  const singleStarts=document.getElementById('gmProductFillSingleStarts');
  if(singleStarts){
    const all=document.getElementById('gmProductFillAllLanguages');
    const stopAll=document.getElementById('gmProductFillStopAllLanguages');
    const languages=Object.entries(productFillLangNames);
    const updateAllButtons=()=>{
      all.disabled=productGroupApproving||pcProductLanguageRuns.size===languages.length;
      stopAll.disabled=pcProductLanguageRuns.size===0;
    };
    const rows=new Map();
    for(const [lang,name] of languages){
      const row=document.createElement('div');
      row.setAttribute('role','group');
      row.setAttribute('aria-label',name);
      row.innerHTML=`<button type="button">${cfgEsc(name)} 시작</button>
        <button type="button" disabled>중지</button>
        <span class="small" role="status"></span>
        <div class="small" role="status"></div><div class="small"></div>`;
      const [start,stop,message,status,first]=row.children;
      const controls={start,stop,message,status,first,updateAllButtons};
      rows.set(lang,controls);
      start.addEventListener('click',()=>requestProductFillManual(lang,controls));
      stop.addEventListener('click',()=>stopPcProductRun(pcProductLanguageRuns.get(lang),stop,message));
      singleStarts.append(row);
    }
    all.addEventListener('click',()=>startAllProductLanguages(rows,updateAllButtons));
    stopAll.addEventListener('click',()=>{
      for(const [lang,controls] of rows)
        stopPcProductRun(pcProductLanguageRuns.get(lang),controls.stop,controls.message);
    });
  }
  loadProductFillProgress();
  setInterval(loadProductFillProgress,5000);
});
async function saveRuntimeRow(btn){
  const tr=btn.closest('tr');const body={config_key:tr.dataset.key,config_value:tr.querySelector('.c-val').value,value_type:tr.querySelector('.c-type').value,category:tr.children[0].textContent.trim(),mode:tr.querySelector('.c-mode').value,enabled:tr.querySelector('.c-on').checked,description:tr.querySelector('.c-desc').value};
  const r=await fetch(`${API}/api/gm/builder/config`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});const j=await r.json();if(!r.ok||!j.ok){alert(j.error||`HTTP ${r.status}`);return;}log({action:'runtime-config.saved',key:body.config_key,value:body.config_value});await loadRuntimeConfig();
}
window.saveStorefrontTimers=async function(){
  const [detail,search,btn,status]=['gmDetailTimerShow','gmSearchTimerShow','gmTimerSave','gmTimerStatus'].map(id=>document.getElementById(id));
  if(btn.disabled)return;
  const password=await window.GMBuilderAskAdminPassword();if(!password)return;
  btn.disabled=detail.disabled=search.disabled=true;
  try{
    const settings={detail:detail.value==='true',search:search.value==='true'};
    const body={config_key:'storefront_timers',config_value:JSON.stringify(settings),value_type:'JSON',category:'SYSTEM',mode:'FIXED',enabled:true,description:'상품 상세 및 검색 결과 타이머 표시'};
    const response=await fetch(API+'/api/gm/builder/config',{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify(body)});
    if(!response.ok||!(await response.json()).ok)throw Error('설정을 저장하지 못했습니다');
    status.textContent='저장 완료';
  }catch(e){status.textContent='저장 실패 · '+e.message;}
  finally{btn.disabled=detail.disabled=search.disabled=false;}
};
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

// GM_TRANSLATE_V068: Builder language-engine routing policy only.
// NO server-side translation dispatcher is modified in this version.
const GM_ENGINE_8_FIXED = Object.freeze({
  ne:'indictrans2', km:'small100', kk:'small100', si:'small100', lo:'small100',
  uz:'hplt', mn:'argos', my:'mytranslation300m'
});
function gmBuilderLangEngineRows(){
 const names={ne:'네팔어',km:'캄보디아어',kk:'카자흐어',si:'싱할라어',lo:'라오어',uz:'우즈베크어',mn:'몽골어',my:'미얀마어'};
 const labels={indictrans2:'IndicTrans2',small100:'SMaLL-100',hplt:'HPLT v2 / CTranslate2',argos:'Argos / CTranslate2',mytranslation300m:'MyTranslation 300M'};
 return Object.keys(GM_ENGINE_8_FIXED).map(c=>'<div style="display:flex;gap:12px;justify-content:space-between;padding:6px 0;border-bottom:1px solid #eee"><span>'+names[c]+'</span><strong>'+labels[GM_ENGINE_8_FIXED[c]]+'</strong></div>').join('');
}
function paintTranslationEnginePolicy(items,tb){
 const key='translation_engine_policy';let p={google:true,android:true,model:'off'};
 try{const x=items.find(r=>r.config_key===key);if(x)p=Object.assign(p,JSON.parse(x.config_value)||{});}catch(e){return;}
 let el=document.getElementById('gmTranslationPolicyPanel');if(!el){el=document.createElement('div');el.id='gmTranslationPolicyPanel';const table=tb.closest('table');const scroll=table.parentNode;scroll.parentNode.insertBefore(el,scroll);}
 // Retain the retrieved policy so saving preserves unrelated existing fields.
 el.gmStoredEnginePolicy=p;
 el.innerHTML='<h3>Glomart / Guppy 공통 번역 엔진</h3>'+
  '<label>Google <select id="gmEngineGoogle"><option value="true">ON</option><option value="false">OFF</option></select></label> '+
  '<label>Android <select id="gmEngineAndroid"><option value="true">ON</option><option value="false">OFF</option></select></label>'+
  '<div style="margin:12px 0;padding:12px;border:1px solid #ddd;border-radius:8px">'+
  '<strong>힌디어·우르두어 — 언어별 개별 선택</strong><p style="margin:6px 0">두 언어는 각각 A-pack 또는 IndicTrans2 중 하나를 선택합니다.</p>'+
  ['hi','ur'].map(c=>'<label style="display:block;margin:8px 0">'+({hi:'힌디어',ur:'우르두어'}[c])+' <select id="gmIndicLang_'+c+'"><option value="apack">A-pack (기본)</option><option value="indictrans2">IndicTrans2</option></select></label>').join('')+'</div>'+
  '<div style="margin:12px 0;padding:12px;border:1px solid #ddd;border-radius:8px"><strong>8개 언어 — 전용 엔진 고정 배정</strong>'+gmBuilderLangEngineRows()+'</div>'+
  '<p><strong>그 외 Guppy 언어</strong>: 해당 언어 A-pack 언어팩 (기본). 실제 기기에서 지원하지 않는 언어는 자동 준비 완료로 표시하지 않습니다.</p>'+
  '<p>기존 M2M-100 선택은 제거했습니다. 전용 엔진은 Google Play 선택 설치 + 별도 모델팩 설치가 필요할 수 있습니다.</p>'+
  '<p style="color:#a15f08">주의: 현재는 빌더 설정값 저장 단계입니다. 우즈베크어·몽골어·미얀마어의 실제 모델 추론과 서버 실행기 연결은 아직 완료되지 않았습니다.</p>'+
  '<button onclick="saveTranslationEnginePolicy(this)">저장</button> <span id="gmEnginePolicyStatus"></span>';
 document.getElementById('gmEngineGoogle').value=String(p.google);
 document.getElementById('gmEngineAndroid').value=String(p.android);
 ['hi','ur'].forEach(c=>{const v=(p.indic_languages&&p.indic_languages[c])||(p.language_engines&&p.language_engines[c]);document.getElementById('gmIndicLang_'+c).value=(v==='indictrans2'?'indictrans2':'apack');});
}
async function saveTranslationEnginePolicy(btn){
 const status=document.getElementById('gmEnginePolicyStatus');
 const password=await window.GMBuilderAskAdminPassword();if(!password)return;btn.disabled=true;
 try{
  const panel=document.getElementById('gmTranslationPolicyPanel');
  const old=(panel&&panel.gmStoredEnginePolicy)||{};
  const hi=document.getElementById('gmIndicLang_hi').value;
  const ur=document.getElementById('gmIndicLang_ur').value;
  const p=Object.assign({},old,{
    google:document.getElementById('gmEngineGoogle').value==='true',
    android:document.getElementById('gmEngineAndroid').value==='true',
    model:'off', // legacy global additional-model switch: removes M2M-100 selection
    default_engine:'apack',
    language_engines:Object.assign({},old.language_engines||{},GM_ENGINE_8_FIXED,{hi,ur}),
    indic_languages:Object.assign({},old.indic_languages||{},{hi,ur,ne:'indictrans2'})
  });
  const r=await fetch(`${API}/api/gm/builder/config`,{method:'POST',headers:{'Content-Type':'application/json','x-gm-builder-admin-password':password},body:JSON.stringify({config_key:'translation_engine_policy',config_value:JSON.stringify(p),value_type:'JSON',category:'TRANSLATION',mode:'FIXED',enabled:true,description:'Glomart/Guppy 언어별 번역 엔진 설정'})});
  const j=await r.json();if(!r.ok||!j.ok)throw Error(j.error||`HTTP ${r.status}`);
  if(panel)panel.gmStoredEnginePolicy=p;
  status.textContent='설정 저장 완료 · 실제 실행기 연결/언어팩 검증은 별도';
 }catch(e){status.textContent='저장 실패: '+String(e.message||e);}finally{btn.disabled=false;}
}

// Dynamic jobs use the same Google batch transport as the manual PC modes.
window.addEventListener('DOMContentLoaded',()=>{
  const start=document.getElementById('gmDynamicStart');
  if(!start)return;
  const stop=document.getElementById('gmDynamicStop');
  const slots=document.getElementById('gmDynamicSlots');
  const status=document.getElementById('gmDynamicStatus');
  const summary=document.getElementById('gmDynamicSummary');
  if(summary&&typeof MutationObserver==='function'){
    new MutationObserver(()=>{summary.textContent=status.textContent||'자동 연결 중';})
      .observe(status,{childList:true,characterData:true,subtree:true});
  }
  let stopRequested=false;
  let run=null;
  let wakeRetry=null;
  let ticket=null;
  async function call(action,body,signal){
    const response=await workRequest(ticket.token,action,body,
      signal?AbortSignal.any([signal,AbortSignal.timeout(18000)]):AbortSignal.timeout(18000));
    let result;
    try{result=await response.json();}
    catch(cause){
      if(response.ok)throw cause;
      throw Object.assign(new Error('HTTP '+response.status,{cause}),{status:response.status});
    }
    if(!response.ok||!result.ok){
      const error=new Error(result.error||'HTTP '+response.status);
      error.status=response.status;
      throw error;
    }
    return result;
  }
  async function settleTask(workerId,task,result){
    const ack=await call('settle',{workerId,id:task.id,token:task.token,...result});
    return {saved:Boolean(result.text&&ack.completed),error:result.error||(ack.expired?'배정 만료':ack.completed?'':'저장 미확인')};
  }
  async function processBatch(workerId,phrases,lang,source){
    let texts;
    let failure;
    const urgent=lang==='ko'&&phrases.every(p=>p.items.every(i=>String(i.task.id).startsWith('kw-')));
    try{texts=await productPcTranslation.translate(phrases,lang,source,{urgent,plain:urgent&&phrases.length===1});}
    catch(error){failure=String(error.message||error);}
    return await Promise.allSettled(phrases.flatMap((phrase,index)=>{
      const text=texts?.[index];
      const result=text&&text!==phrase.text?{text}:{error:failure||'GOOGLE_TRANSLATION_EMPTY'};
      return phrase.items.map(item=>settleTask(workerId,item.task,result));
    }));
  }
  async function processTasks(workerId,tasks){
    const groups=new Map();
    for(const task of tasks){
      const key=task.lang+'|'+task.sourceLang;
      if(!groups.has(key))groups.set(key,[]);
      groups.get(key).push({type:'PRODUCT',source_text:task.text,task});
    }
    const work=[];
    for(const [key,items] of groups){
      const [lang,source]=key.split('|');
      const batches=productPcTranslation.batches(items,lang,source);
      const covered=new Set(batches.flatMap(batch=>batch.flatMap(phrase=>phrase.items)));
      for(const batch of batches)work.push(processBatch(workerId,batch,lang,source));
      for(const item of items){
        if(!covered.has(item))work.push(Promise.allSettled([
          settleTask(workerId,item.task,{error:'DYNAMIC_REQUEST_TOO_LONG_OR_UNSUPPORTED'})
        ]));
      }
    }
    return (await Promise.all(work)).flat();
  }
  function pauseDynamic(){
    if(wakeRetry){stopRequested=true;wakeRetry();return;}
    if(!run){stopRequested=true;stop.disabled=true;return;}
    stopRequested=true;stop.disabled=true;
    run.claim.abort();
    void call('release',{workerId:run.workerId}).catch(()=>{});
  }
  const pauseKey='gmDynamicPaused';
  function paused(){try{return window.localStorage?.getItem(pauseKey)==='yes';}catch{return false;}}
  stop.addEventListener('click',()=>{
    try{window.localStorage?.setItem(pauseKey,'yes');}catch{}
    pauseDynamic();
  });
  window.addEventListener('storage',event=>{
    if(event.key!==pauseKey)return;
    if(event.newValue==='yes')pauseDynamic();
    else if(!event.newValue){stopRequested=false;void startDynamic();}
  });
  let retryDelay=2000,connecting=false;
  async function receive(){
    if(!slots.reportValidity()||start.disabled)return;
    if(typeof readGoogleCooldown==='function')readGoogleCooldown();
    if(pcGoogleTranslationHalted){
      if(Date.now()<pcGoogleResumeAt){status.textContent='Google 요청 제한 · 자동 재시도 대기';return;}
      pcGoogleTranslationHalted=false;
    }
    const count=Number(slots.value);
    if(!Number.isInteger(count)||count<1||count>30)return;
    const workerId=ticket?.workerId||crypto.randomUUID();
    start.disabled=true;slots.disabled=true;stop.disabled=false;stopRequested=false;
    const controller=new AbortController();
    if(!ticket){
      status.textContent='작업 요청 중';
      try{ticket={workerId,token:await beginBuilderRun({type:'dynamic',workerId,count})};}
      catch(error){
        if(stopRequested||error.status===400){
          status.textContent=stopRequested?'중지':error.message;stopRequested=true;
          start.disabled=false;slots.disabled=false;stop.disabled=true;return;
        }
        if([401,403,409].includes(error.status))retryDelay=60000;
        return waitRetry(error);
      }
      if(stopRequested){
        finishBuilderRun(ticket);ticket=null;start.disabled=false;slots.disabled=false;status.textContent='중지';return;
      }
    }
    run={workerId,claim:controller};
    let saved=0, active=0, failure=null, renewing=false, missed=0, lastError='';
    const batches=new Set();
    function paint(){
      status.textContent=(active?'번역 중 '+active+'건':'즉시 배정 대기')+' · 완료 '+saved+'건 · 미완료 '+missed+'건'+(lastError?' · '+lastError:'');
    }
    const heartbeat=setInterval(async()=>{
      if(renewing||stopRequested)return;
      renewing=true;
      try{await call('heartbeat',{workerId});}
      catch(error){failure=error;controller.abort();}
      finally{renewing=false;}
    },2000);
    try{
      paint();
      while(!stopRequested&&!failure){
        if(active>=count){await Promise.race(batches);continue;}
        const {tasks}=await call('claim',{workerId,count},controller.signal);
        if(stopRequested||failure)break;
        retryDelay=2000;
        if(!tasks.length)continue;
        active+=tasks.length;
        paint();
        const batch=processTasks(workerId,tasks).then(results=>{
          for(const r of results){
            if(r.status!=='fulfilled')continue;
            if(r.value.saved)saved++;
            else{missed++;lastError=r.value.error;}
          }
          if(pcGoogleTranslationHalted){
            failure=Object.assign(new Error('PC Google 429 · 자동 재시도 대기'),{status:429,noRetry:true});
            controller.abort();
          }
          const rejected=results.find(r=>r.status==='rejected');
          if(rejected)throw rejected.reason;
        }).catch(error=>{
          failure=error;controller.abort();
        }).finally(()=>{
          active-=tasks.length;
          batches.delete(batch);
          if(!stopRequested&&!failure)paint();
        });
        batches.add(batch);
      }
    }catch(error){if(!stopRequested&&!failure)failure=error;}
    finally{
      clearInterval(heartbeat);
      await Promise.allSettled(batches);
      await call('release',{workerId},AbortSignal.timeout(2000)).catch(()=>{});
      run=null;
    }
    if(!stopRequested&&(failure?.message==='RUN_ENDED'||[401,403,409].includes(failure?.status))){
      finishBuilderRun(ticket);ticket=null;retryDelay=60000;return waitRetry(failure);
    }
    const transient=failure&&(!failure.status||failure.status===408||failure.status===429||failure.status>=500);
    if(!stopRequested&&transient&&(!failure.noRetry||pcGoogleTranslationHalted))return waitRetry(failure);
    if(failure)stopRequested=true;
    finishBuilderRun(ticket);ticket=null;
    status.textContent=failure?'연결 중단 · '+failure.message:`중지 · 완료 ${saved}건`;
    start.disabled=false;slots.disabled=false;stop.disabled=true;
  }
  async function waitRetry(failure){
      const delay=Math.max(retryDelay,pcGoogleResumeAt-Date.now(),failure.status===429?300000:0);
      retryDelay=Math.min(60000,retryDelay*2);
      status.textContent=(failure.status===429?'요청 제한':'연결 복구 대기')+' · '+Math.ceil(delay/1000)+'초 후 자동 재시도';
      stop.disabled=false;
      await new Promise(resolve=>{
        const timer=setTimeout(resolve,delay);
        wakeRetry=()=>{clearTimeout(timer);resolve();};
      });
      wakeRetry=null;
      if(!stopRequested){start.disabled=false;return true;}
      finishBuilderRun(ticket);ticket=null;
      status.textContent='중지';
      start.disabled=false;slots.disabled=false;stop.disabled=true;
  }
  async function receiveUntilStopped(){
    while(await receive()){ /* retain the worker ticket and tab lock on retry */ }
  }
  let ownsLock=false;
  async function startDynamic(){
    if(start.disabled||connecting||stopRequested)return;
    if(paused()){status.textContent='일시정지 · 다시 시작을 눌러 주세요.';return;}
    connecting=true;
    try{
      if(!navigator.locks?.request)return await receiveUntilStopped();
      await navigator.locks.request('gm.dynamic-translation.run',{ifAvailable:true},lock=>{
        if(lock){
          ownsLock=true;
          start.disabled=false;
          return receiveUntilStopped().finally(()=>{ownsLock=false;});
        }
        if(!start.disabled)status.textContent='다른 빌더 탭에서 작업을 받고 있습니다.';
      });
    }catch(error){status.textContent='작업 시작 실패 · '+error.message;}finally{connecting=false;}
  }
  const refreshLocks=watchOtherBuilderTabs(start,status,()=>ownsLock);
  start.addEventListener('click',()=>{
    try{window.localStorage?.removeItem(pauseKey);}catch{}
    stopRequested=false;void startDynamic();
  });
  // Reclaim a closed tab's lock. A live owner or an explicit pause always wins.
  setInterval(async function refresh(){
    if(connecting||stopRequested)return;
    await refreshLocks?.();
    if(!stopRequested)void startDynamic();
  },2000);
  void startDynamic();
  refreshLocks?.();
},{once:true});

window.addEventListener('DOMContentLoaded',()=>{
  if(!document.getElementById('gmProductFillContinuous'))return;
  window.addEventListener('storage',event=>{
    if(event.key!==continuousPauseKey)return;
    continuousPaused=event.newValue==='yes';
    if(continuousPaused&&pcProductRun?.continuous){
      stopPcProductRun(pcProductRun,document.getElementById('gmProductFillContinuousStop'),
        document.getElementById('gmProductFillManualMessage'));
    }else if(!continuousPaused)continuousRetry();
  });
  window.addEventListener('online',continuousRetry);
  window.addEventListener('pageshow',continuousRetry);
  if(isContinuousPaused())document.getElementById('gmProductFillManualState').textContent='연속 번역 일시정지 · 연속 시작을 눌러 주세요.';
  setInterval(continuousRetry,5000);
  continuousRetry();
},{once:true});
