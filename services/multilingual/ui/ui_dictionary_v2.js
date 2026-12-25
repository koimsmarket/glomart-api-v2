'use strict';
// GM_UI_DICTIONARY_V011_DYNAMIC_NON_UI_FILTER
// Reuses the existing gm_ui_dictionary + GM_MATCH_ENGINE slot contract (%d/%m/%s).
// V2 policy: Korean UI phrase -> normalize safe dynamic values -> reuse/create GM_CODE
// -> accumulate source/use counters -> fill missing 24 translations. Never auto-remove.

const LANGS=['kr','en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr'];
const FOREIGN=LANGS.filter(x=>x!=='kr');
const MAX_SOURCE_LOCATORS=120;
function whenIdle(){return Promise.resolve();}

function s(v){return String(v==null?'':v).replace(/\s+/g,' ').trim();}
function hasKo(v){return /[가-힣]/.test(String(v||''));}
function safeApp(v){v=s(v).toUpperCase();return v==='GUPPY'?'GUPPY':'GLOMART';}
function safeSurface(v){return s(v).replace(/[^A-Za-z0-9_\-/.]/g,'_').slice(0,120)||'UNKNOWN';}
function safeLocator(v){return s(v).slice(0,500);}
function safePage(v){return s(v).slice(0,240);}
function cleanText(v){let x=s(v).replace(/<[^>]+>/g,' ').replace(/\{\$[^}]+\}/g,' ').replace(/\s+/g,' ').trim();return x.length>500?'':x;}
function needsTranslation(row){return !row || s(row.translation_status)!=='READY' || FOREIGN.some(l=>!s(row[l]));}

// V011: runtime capture is for reusable UI copy only.
// Product/search/option/seller values are business data and must never create GM_CODE rows.
// Do not block merely because a phrase contains words such as "상품" or "옵션"; fixed UI copy
// like "상품정보 확인중" and "옵션을 선택해주세요" must continue to be captured.
function appLikeGuppyDynamic(input,locator){
  const app=s(input.source_app||input.sourceApp).toUpperCase();
  if(app!=='GUPPY')return false;
  const loc=String(locator||'').toLowerCase();
  // Restrict filtering to actual authored content containers, not generic UI controls
  // such as .gm-message-delete, #member-settings or .conversation-close-button.
  return /(?:^|[.#\s>])(?:chat-bubble|chat-message|message-item|gm-message-content|gm-chat-bubble|conversation-message|message-body|transcript-text|translation-output|profile-value|nickname-value|contact-name|history-item|text-content)(?=$|[.#\s>:])/.test(loc);
}

function dynamicNonUiReason(input,norm){
  input=input||{};
  const explicit=s(input.gm_code||input.gmCode).toUpperCase();
  const raw=s((norm&&norm.raw)||input.source_text_ko||input.text||input.kr||input.value||'');
  if(!raw) return '';
  const page=s(input.page_name||input.page||input.pathname||'').toLowerCase();
  const surface=s(input.source_surface||input.sourceSurface||'').toLowerCase();
  const locator=s(input.source_locator||input.locator||input.selector||'').toLowerCase();
  const meta=[input.source_type,input.sourceType,input.kind,input.role,input.field,input.field_name,input.fieldName,input.semantic,input.value_type,input.valueType].map(s).join(' ').toLowerCase();
  const context=[page,surface,locator,meta].join(' ');

  // Never collect the message payload. The overlay title and action buttons are UI.
  // The speech editor uses buttons for user-authored recognition alternatives.
  if(/gmstt(?:choice|original)|data-gm-stt-result/.test(locator) ||
     (/→/.test(raw) && /[·•]\s*confidence\s+[01](?:\.\d+)?\s*$/i.test(raw)))
    return 'AUTHORED_CONVERSATION';
  if(/gmdirectlong(?:part|content)|gmrt(?:bubble|msg\b|messages?\b)|data-gm-authored-content/.test(locator))
    return 'AUTHORED_CONVERSATION';
  // Concrete instances must not create one dictionary entry per runtime value.
  // Allow authored templates (%d, %s) and labels such as "8개 언어 엔진·모델".
  if(/^(?:미설치\s*\d+개\s*전체 다운로드|더보기\s*·\s*현재\s*\d+개|다운로드 중\s*\(?\s*\d+|(?:번역 미완료\s*[:：]\s*)?\d+개 영역(?:\s*번역 실패|\s*·)|원본 유지 페이지\s*[:：]\s*\d+|\d+일 내 배송 예정|[a-z]{2,3}(?:[-_][a-z]{2,4})?\s*→\s*[a-z]{2,3}(?:[-_][a-z]{2,4})?\s*번역 방식 선택|[a-z]{2,3}(?:[-_][a-z]{2,4})?\s+언어팩\s*(?:삭제|다운로드)|(?:M2M-100|SMaLL-100|IndicTrans2)\s+삭제$)/iu.test(raw)||
     /^[^%\n]+\s+ML Kit 언어팩을\s*삭제/u.test(raw))
    return 'UI_VARIABLE_INSTANCE';
  if(/^이미지 검색\s+이미지 검색$/.test(raw))return 'DUPLICATED_UI_LABEL';

  // GM_UI_CAPTURE_GUARD_V001: a positional calendar/order value is not a UI label.
  // Restrict rules by page/locator so static copy containing numerals stays valid.
  const guppyPage=/^\/guppy\/?/.test(page);
  const orderformPage=/^\/order\/orderform\.html$/.test(page);
  if(guppyPage){
    if(/gmchatv004levelheader/.test(locator)&&/^(?:\d{4}년|\d{1,2}월)$/.test(raw))return 'DYNAMIC_CALENDAR_YEAR_MONTH';
    if(/gmchatv002header/.test(locator)&&/^\d{1,2}일\s+\d+건$/.test(raw))return 'DYNAMIC_CALENDAR_DAY_COUNT';
  }
  if(orderformPage){
    if(/^수량\s*[:：]\s*\d+\s*개$/.test(raw))return 'DYNAMIC_ORDER_QUANTITY';
    if(/^상품중량\s*[:：]\s*(?:\d+(?:\.\d+)?\s*)?kg\s*[x*×]\s*(?:\d+\s*)?개\s*=\s*(?:\d+(?:\.\d+)?\s*)?kg$/i.test(raw))return 'DYNAMIC_ORDER_WEIGHT';
    if(/^(?:에 자동 저장됩니다|필수\] 개인정보 수집·이용 동의)$/.test(raw)||
      /^개인정보 제3자 제공 동의\s*\(해외배송 상품\s*$/.test(raw)||
      /^주문을 완료하면\s+및\s+에 동의하게 됩니다/.test(raw)||
      /^적립금은\s+기준으로 관리됩니다/.test(raw)||
      /^인증 요청 후\s+지나 결제하면/.test(raw)||
      /^이 경우 이메일 인증 절차 없이 자동으로 주문이 처리됩니다\. 갱신하시려면\s+에서/.test(raw)||
      /^할 수 있으며, 본인확인은 서비스 재개 후 자동 처리됩니다/.test(raw))return 'INCOMPLETE_ORDERFORM_FRAGMENT';
  }

  // V012: A GM_CODE is NOT proof that rendered content is static.
  // Smartfit space/category titles are data even inside button/label elements.
  // Keep this rule ahead of the explicit-code allowance and ahead of every DB write.
  // Unknown Smartfit runtime phrases fail closed; vetted immutable UI labels remain capturable.
  const smartfitContext=/(?:^|[\s/#._-])smartfit(?:[\s/#._-]|$)/.test(context);
  if(smartfitContext){
    // V005: Only verified fixed SmartFit UI copy; never accept user-entered
    // template/space/category names or product labels via a broad page exemption.
    if(/(?:sf-card-main|sf-card-product|sf-space-detail-template-row|gm-smartfit-user-content|smartfit-content|data-gm-authored-content|data-gm-smartfit-content|data-gm-content-translate|data-gm-product-translate|data-gm-option-translate)/.test(locator))
      return 'DYNAMIC_SMARTFIT_CONTENT_LOCATOR';
    const fixedSmartfitLabels=new Set([
      '상품 목록 펼치기', '상품 목록 접기', '공간 없음',
      '조회', '취소', '확인', '저장', '삭제', '수정', '닫기', '뒤로가기',
      '내가 만든 템플릿', '가져온 템플릿', '등록된 템플릿이 없습니다.',
      '공간에 지정되지 않은 템플릿', '내 템플릿 전체',
      '공간 수정', '공간 추가', '공간 생성', '공간 조회',
      '템플릿 수정', '템플릿 조회', '템플릿 생성',
      '삭제된 항목', '저장됨', '선택됨', '장바구니 상품 가져오기',
      '기존 자료를 불러왔습니다.', '공간 상세보기',
      '공간 상세 및 관리', '공간 조회 및 관리',
      '템플릿을 불러오지 못했습니다.', '공간 화면을 불러오지 못했습니다.',
      // V001: immutable server validation messages shown to SmartFit users.
      // Do not relax the dynamic template/product/name/content guards.
      '다운로드/실행 파일 링크는 등록할 수 없습니다',
      '소개글에는 HTML 태그를 입력할 수 없습니다',
      '소개글에는 광고/구매 유도 문구를 입력할 수 없습니다',
      '소개글에는 연락처를 입력할 수 없습니다',
      '소개글에는 이메일 주소를 입력할 수 없습니다',
      '소개글에는 인터넷 주소(URL)를 입력할 수 없습니다'
    ]);
    // The SmartFit UI emitter marks only immutable controls/headings, after excluding
    // authored/product/content regions. Do not open an unrestricted page exemption.
    // Existing DB pending.source_type accepts only STATIC/RUNTIME.
    // Reject legacy SMARTFIT_FIXED_UI requests before a DB write; no migration.
    if(s(input.source_type||input.sourceType).toUpperCase()==='SMARTFIT_FIXED_UI')
      return 'DYNAMIC_SMARTFIT_LEGACY_TYPE';
    // A locator, marker, or GM_CODE is never evidence of static content.
    // Only audited immutable SmartFit labels may reach the existing pending flow.
    if(s(input.source_app||input.sourceApp).toUpperCase()!=='GLOMART'
       || !/^\/smartfit\//.test(page)
       || !fixedSmartfitLabels.has(raw))
      return 'DYNAMIC_SMARTFIT_UNVERIFIED';
  }

  // Explicit code may select a dictionary row only AFTER dynamic-data screening.
  // If the capture producer already identifies the semantic value, trust that strong signal.
  if(/(?:^|[\s_.:-])(product[_ -]?name|mall[_ -]?product[_ -]?name|option[_ -]?name|option[_ -]?value|search[_ -]?keyword|keyword[_ -]?value|seller[_ -]?name|vendor[_ -]?name)(?:$|[\s_.:-])/.test(meta)){
    return 'DYNAMIC_SEMANTIC_VALUE';
  }

  // Glomart product/search pages expose changing search/history/recommendation terms as bare
  // positional anchors (a:11, a:13, ...). They are data, not reusable UI labels.
  const productLikePage = !page || page==='/' || /\/product\/(?:gm_search|gm_detail)\.html|\/order\/basket\.html/.test(page);
  if(/(?:^|[#\s>])a(?:\.[a-z0-9_-]+)*:\d+$/.test(locator)) return 'DYNAMIC_POSITIONAL_LINK';
  if(productLikePage && /(?:search|keyword|recent|history|recommend|product|item|prd|goods|category)[_\-.]/.test(locator) && /(?:^|[#\s>])a(?:\.|:)/.test(locator)) return 'DYNAMIC_SEARCH_LINK';

  // Guppy chat and user-generated data must not become UI dictionary entries.
  if(appLikeGuppyDynamic(input,locator)) return 'DYNAMIC_GUPPY_CONTENT';

  // Product titles are dynamic. Keep this selector list deliberately narrow to title nodes.
  if(/(?:^|[#.\s>])(h1\.name|h1\.product-title|h1\.product_title|\.product-title|\.product_title|\.prdname|\.prd-name|#product_name|#prdname)(?::\d+)?(?:$|[\s>])/.test(locator)){
    return 'DYNAMIC_PRODUCT_TITLE';
  }
  // Known external/browser title-shaped product text.
  if(/\|\s*(?:쿠팡|coupang)\s*$/i.test(raw) || /^null\s*-\s*.+\|\s*(?:쿠팡|coupang)\s*$/i.test(raw)) return 'DYNAMIC_PRODUCT_TITLE';

  // Seller/vendor actual values (not labels such as "판매자") when they come from seller fields.
  if(/(?:seller|vendor|supplier)[-_ .]*(?:name|value|text)/.test(context)) return 'DYNAMIC_SELLER_VALUE';

  // Option value rows: block concrete quantity/size/price combinations only when captured from
  // option/value/item nodes. Static guidance such as "최대 10개" outside option rows is allowed.
  const optionContext=/(?:option|옵션)[-_ .]*(?:value|item|row|choice|selected|name)|(?:sku|variant)/.test(context);
  const concreteOption=/\d+(?:\.\d+)?\s*(?:kg|g|mg|ml|l|cm|mm|m|개|팩|봉|병|박스|세트|매|입)\b/i.test(raw)
    || /\d+\s*[x×]\s*\d+/i.test(raw)
    || /\b\d{1,3}(?:,\d{3})+\s*원\b/.test(raw);
  if(optionContext && concreteOption) return 'DYNAMIC_OPTION_VALUE';

  // Search boxes/history may send the current query value with semantic locator names.
  if(/(?:search|keyword|검색)[-_ .]*(?:input|value|term|word|query)/.test(context)) return 'DYNAMIC_SEARCH_VALUE';

  return '';
}

// Important: do not normalize every number. Existing static UI numbers such as 1:1,
// 10초/30초, 24시간 can be semantic controls. Only clearly dynamic patterns become slots.
function normalizeTemplate(raw){
  let text=cleanText(raw);
  if(!text||!hasKo(text)) return {ok:false,reason:'NO_KO',raw:text,template:''};
  let changed=false;

  // Money: GM_MATCH_ENGINE %m preserves and restores the complete money token.
  text=text.replace(/(?:[₩￦]\s*)?\d{1,3}(?:,\d{3})+(?:\.\d+)?\s*원|(?:[₩￦]\s*)?\d+(?:\.\d+)?\s*원/g,function(){changed=true;return '%m';});

  // Korean dates - units stay translatable, only numeric values become slots.
  text=text.replace(/(20\d{2})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/g,function(){changed=true;return '%d년 %d월 %d일';});
  text=text.replace(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/g,function(){changed=true;return '%d월 %d일';});

  // Korean weekday abbreviations/full names are variable, never literal (금)/(수).
  // %s denotes one complete weekday token for the existing template matcher.
  text=text.replace(/\((월|화|수|목|금|토|일)(?:요일)?\)/g,function(){changed=true;return '(%s)';});

  // Time with a real minute field. 1:1 is intentionally not matched.
  text=text.replace(/\b(?:[01]?\d|2[0-3]):[0-5]\d\b/g,function(){changed=true;return '%s';});

  // Integer percentages.
  text=text.replace(/\b\d{1,3}\s*%/g,function(){changed=true;return '%d%';});

  // Clearly variable counters only. Seconds/minutes/hours are intentionally excluded.
  text=text.replace(/\b\d+\s*(?=(?:개|명|건|회|쪽|페이지|번째)(?:\s|의|이|가|을|를|은|는|$))/g,function(){changed=true;return '%d';});

  text=s(text);
  // If unclassified digits remain, keep the exact phrase only when it has an explicit GM code.
  // Caller decides whether an ambiguous auto-code phrase is safe to create.
  return {ok:true,raw:cleanText(raw),template:text,changed,has_variable:changed||/%[dsm]/.test(text),has_unclassified_digit:/\d/.test(text)};
}

function sourceKey(row){
  return [safeApp(row.source_app),safeSurface(row.source_surface),safePage(row.page_name||row.page),safeLocator(row.source_locator||row.locator)].join('|');
}
function mergeSourceMap(current,row,increment){
  let map={};
  try{map=(current&&typeof current==='object'&&!Array.isArray(current))?JSON.parse(JSON.stringify(current)):{};}catch(_e){map={};}
  const app=safeApp(row.source_app),surface=safeSurface(row.source_surface),page=safePage(row.page_name||row.page),locator=safeLocator(row.source_locator||row.locator),now=new Date().toISOString();
  if(!map[app]||typeof map[app]!=='object')map[app]={};
  if(!map[app][surface]||typeof map[app][surface]!=='object')map[app][surface]={count:0,last_used_at:null,locations:{}};
  const bucket=map[app][surface];
  bucket.count=Number(bucket.count||0)+(increment?1:0);
  if(increment)bucket.last_used_at=now;
  if(!bucket.locations||typeof bucket.locations!=='object')bucket.locations={};
  const key=(page||'')+'#'+(locator||'');
  if(key!=='#'){
    if(!bucket.locations[key]&&Object.keys(bucket.locations).length<MAX_SOURCE_LOCATORS)bucket.locations[key]={count:0,last_used_at:null};
    if(bucket.locations[key]){
      bucket.locations[key].count=Number(bucket.locations[key].count||0)+(increment?1:0);
      if(increment)bucket.locations[key].last_used_at=now;
    }
  }
  return map;
}

function upstreamStatus(){
  return {state:'PC_TRANSLATION_REQUIRED',last_http:null,last_error:'',last_lang:'',last_at:null,
    blocked_until:null,rate_limited:false,success:0,failed:0};
}
function upstreamRateLimited(){return false;}
async function fillTranslations(){return {ok:false,error:'CLIENT_TRANSLATION_REQUIRED',missing:FOREIGN};}
function queueTranslations(){}

async function nextCode(client){
  await client.query(`SELECT pg_advisory_xact_lock(hashtext('gm_ui_dictionary_code')::bigint)`);
  const r=await client.query(`SELECT COALESCE(MAX(NULLIF(regexp_replace(gm_code,'\\D','','g'),'')::bigint),0)+1 AS n FROM gm_ui_dictionary WHERE gm_code ~ '^GM_[0-9]+$'`);
  return 'GM_'+String(r.rows[0].n).padStart(4,'0');
}
async function observe(db,input,opt={}){
  const norm=normalizeTemplate(input.source_text_ko||input.text||input.kr||input.value||'');
  if(!norm.ok)return {skip:true,reason:norm.reason};
  const nonUiReason=dynamicNonUiReason(input,norm);
  if(nonUiReason)return {skip:true,reason:nonUiReason,text:norm.raw};
  const explicit=s(input.gm_code||input.gmCode).toUpperCase();
  if(!explicit && norm.has_unclassified_digit)return {skip:true,reason:'AMBIGUOUS_NUMBER',text:norm.raw};
  const app=safeApp(input.source_app||input.sourceApp),surface=safeSurface(input.source_surface||input.sourceSurface||input.page_name||input.page),page=safePage(input.page_name||input.page),locator=safeLocator(input.source_locator||input.locator);
  const increment=opt.incrementUsage!==false;
  const variableYn=norm.has_variable?'Y':'N';
  const client=await db.connect();
  try{
    await client.query('BEGIN');
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`,['gm_ui_dictionary_phrase:'+norm.template]);
    let row=null;
    if(/^GM_\d{4,}$/.test(explicit))row=(await client.query(`SELECT * FROM gm_ui_dictionary WHERE gm_code=$1 FOR UPDATE`,[explicit])).rows[0]||null;
    if(!row)row=(await client.query(`SELECT * FROM gm_ui_dictionary WHERE kr=$1 ORDER BY gm_code LIMIT 1 FOR UPDATE`,[norm.template])).rows[0]||null;
    let code='',created=false,changed=false;
    if(!row){
      code=(/^GM_\d{4,}$/.test(explicit)&&!(await client.query(`SELECT 1 FROM gm_ui_dictionary WHERE gm_code=$1`,[explicit])).rowCount)?explicit:await nextCode(client);
      const sm=mergeSourceMap({}, {source_app:app,source_surface:surface,page_name:page,source_locator:locator},increment);
      await client.query(`INSERT INTO gm_ui_dictionary(gm_code,page_name,kr,active_yn,translation_status,source_map,use_count,last_used_at,has_variable) VALUES($1,$2,$3,'Y','NEW',$4::jsonb,$5::bigint,CASE WHEN $5::bigint>0 THEN now() END,$6)`,[code,page,norm.template,JSON.stringify(sm),increment?1:0,variableYn]);
      created=true;
    }else{
      code=s(row.gm_code).toUpperCase();
      if(/^GM_\d{4,}$/.test(explicit)&&code===explicit&&s(row.kr)!==norm.template){
        await client.query(`INSERT INTO gm_ui_dictionary_history(gm_code,old_kr,new_kr,change_type,source_file,source_locator,source_type) VALUES($1,$2,$3,'CHANGED',$4,$5,$6)`,[code,row.kr||'',norm.template,page,locator,'RUNTIME_V2']);
        const clear=FOREIGN.map(l=>`${l}=''`).join(',');
        await client.query(`UPDATE gm_ui_dictionary SET kr=$2,${clear},translation_status='RECHECK',active_yn='Y',has_variable=$3,updated_at=now() WHERE gm_code=$1`,[code,norm.template,variableYn]);
        row.kr=norm.template;row.has_variable=variableYn;changed=true;
      }else if(s(row.has_variable)!==variableYn){
        await client.query(`UPDATE gm_ui_dictionary SET has_variable=$2 WHERE gm_code=$1`,[code,variableYn]);
        row.has_variable=variableYn;
      }
      const sm=mergeSourceMap(row.source_map||{}, {source_app:app,source_surface:surface,page_name:page,source_locator:locator},increment);
      await client.query(`UPDATE gm_ui_dictionary SET source_map=$2::jsonb,use_count=use_count+$3::bigint,last_used_at=CASE WHEN $3::bigint>0 THEN now() ELSE last_used_at END WHERE gm_code=$1`,[code,JSON.stringify(sm),increment?1:0]);
    }
    await client.query('COMMIT');
    return {ok:true,gm_code:code,template:norm.template,has_variable:variableYn,created,changed,needs_translation:created||changed||needsTranslation(row)};
  }catch(e){await client.query('ROLLBACK').catch(()=>{});throw e;}finally{client.release();}
}

async function captureMany(db,items,opt={}){
  const stats={received:items.length,created:0,changed:0,reused:0,skipped:0,ambiguous_number:0,dynamic_non_ui:0,dynamic_non_ui_reasons:{},translate_codes:[]};
  for(const item of items){
    const r=await observe(db,item,opt);
    if(r.skip){stats.skipped++;if(r.reason==='AMBIGUOUS_NUMBER')stats.ambiguous_number++;if(/^DYNAMIC_/.test(r.reason||'')){stats.dynamic_non_ui++;stats.dynamic_non_ui_reasons[r.reason]=(stats.dynamic_non_ui_reasons[r.reason]||0)+1;}continue;}
    if(r.created)stats.created++;else if(r.changed)stats.changed++;else stats.reused++;
    if(r.needs_translation)stats.translate_codes.push(r.gm_code);
  }
  stats.translate_codes=Array.from(new Set(stats.translate_codes));
  return stats;
}
async function retryPending(db,limit=20){
  limit=Math.max(1,Math.min(100,Number(limit||20)));
  const where=FOREIGN.map(l=>`COALESCE(${l},'')=''`).join(' OR ');
  const r=await db.query(`SELECT gm_code FROM gm_ui_dictionary WHERE active_yn='Y' AND (translation_status<>'READY' OR ${where}) ORDER BY updated_at ASC LIMIT $1`,[limit]);
  const out=[];for(const x of r.rows){
    if(upstreamRateLimited())break;
    const result=await fillTranslations(db,x.gm_code);out.push({gm_code:x.gm_code,result});
    if(result.rateLimited)break;
  }return out;
}

function isIdle(){return true;}
module.exports={LANGS,FOREIGN,normalizeTemplate,dynamicNonUiReason,observe,captureMany,queueTranslations,fillTranslations,retryPending,sourceKey,whenIdle,isIdle,upstreamStatus,upstreamRateLimited};
