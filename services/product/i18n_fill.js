'use strict';
const optionTextSql=require('./i18n_option_text');


const { LANGS, norm, origin } = require('./i18n_source_sync');
const { save } = require('./i18n_upload');
const detail=require('./detail_i18n');
const missingScan = require('./i18n_missing_scan');
const display = require('./i18n_search_display');

const KEY = 'product_translation_fill';
const MODES = ['AUTO', 'REALTIME', 'NIGHT', 'OFF'];
const TARGETS = ['uz', 'ne', 'km', 'mn', 'my', 'kk', 'si', 'lo'];
const PRIMARY_TARGETS = ['en', ...TARGETS];
const SECONDARY_TARGETS = LANGS.filter(lang => lang !== 'ko' && !PRIMARY_TARGETS.includes(lang));
const ESTIMATE_TARGETS = [...PRIMARY_TARGETS, ...SECONDARY_TARGETS];
const COOLDOWN = KEY + '_cooldown';
const PROGRESS = KEY + '_progress';
const MANUAL = KEY + '_manual';
const SOURCES = [
  { type: 'PRODUCT', table: 'gm_product', code: 'product_id', text: 'product_name', translation: 'gm_product_translation', key: 'product_id', join: 's.product_id', active: '' },
  { type: 'OPTION', table: 'gm_product_option', code: 'pi_ii_vi', text: 'option_display_name', translation: 'gm_option_translation', key: 'pi_vi', join: "s.product_id||'_'||s.vendor_item_id", active: "AND COALESCE(s.active_yn,'Y')='Y' AND s.vendor_item_id <> ''" }
];

function validMode(mode) {
  return MODES.includes(mode);
}

const skipCodes = new Set([
  'SOURCE_NOT_FOUND_OR_AMBIGUOUS', 'SOURCE_TEXT_MISMATCH', 'SOURCE_NOT_UNIQUE',
  'PID_VID_NOT_PROVABLE', 'PID_VID_COLLISION', 'OPTION_NO_HANGUL', 'SOURCE_LANGUAGE_CANNOT_BE_TRANSLATED'
]);

async function recordProgress(db, activity, saved, byType = { PRODUCT: 0, OPTION: 0 }) {
  const productKey = activity.lang + ':PRODUCT';
  const optionKey = activity.lang + ':OPTION';
  try {
    const result=await db.query(`INSERT INTO gm_runtime_config AS c
      (config_key,config_value,value_type,category,mode,enabled,description,updated_at)
      VALUES ($1,($2::jsonb || jsonb_build_object('completed',$3::bigint,'savedByTarget',
        jsonb_build_object($4::text,$5::bigint,$6::text,$7::bigint,$8::text,$9::bigint)))::text,
        'JSON','TRANSLATION','FIXED',FALSE,'Product translation fill progress',clock_timestamp())
      ON CONFLICT(config_key) DO UPDATE SET config_value=(
        $2::jsonb || jsonb_build_object('completed',
          COALESCE((c.config_value::jsonb->>'completed')::bigint,0)+$3::bigint,
          'savedByTarget',COALESCE(c.config_value::jsonb->'savedByTarget','{}'::jsonb) ||
            jsonb_build_object(
              $4::text,COALESCE((c.config_value::jsonb->'savedByTarget'->>$4::text)::bigint,0)+$5::bigint,
              $6::text,COALESCE((c.config_value::jsonb->'savedByTarget'->>$6::text)::bigint,0)+$7::bigint,
              $8::text,COALESCE((c.config_value::jsonb->'savedByTarget'->>$8::text)::bigint,0)+$9::bigint))
      )::text, updated_at=clock_timestamp()
      RETURNING config_value::jsonb->>'completed' AS completed,updated_at`,
    [PROGRESS, JSON.stringify(activity), saved, productKey, byType.PRODUCT, optionKey, byType.OPTION,activity.lang+':DETAIL',byType.DETAIL||0]);
    return result.rows[0];
  } catch (error) {
    console.warn('[GM_PRODUCT_TRANSLATION_PROGRESS]', error.code || error.name);
  }
}

function normalizedName(source) {
  return `btrim(regexp_replace(${source.type==='OPTION'?optionTextSql('s'):'s.'+source.text}, '[[:space:]]+', ' ', 'g'))`;
}

const FILTERS=['missing','refresh','offline'];

const {classify}=missingScan;

async function scan(db,source,cursor,lang,filter){
  const product=source.type==='PRODUCT';
  const tie=product?'s.product_uid':'s.'+source.code;
  const where=product?`(s.${source.code},${tie}) > ($2,$3)`:`s.${source.code}>$2 AND $3::text=''`;
  const original=normalizedName(source);
  // Match the published count and exclude ambiguous or inactive source rows.
  const predicate=filter==='refresh'?'$4::text=ANY(i.refresh)':`
    NULLIF(btrim(t."${lang}"),'') IS NOT NULL AND NOT ($4::text=ANY(i.refresh))
    AND (upper(btrim(t.translation_source->>$4::text))='OFF' OR
      (coalesce(btrim(t.translation_source->>$4::text),'')='' AND t.translation_engines->>$4::text='A'))`;
  const {rows}=await db.query(`
    SELECT s.mall_code,s.${source.code} AS code,${tie} AS tie,p.original AS source_text
    FROM public.${source.table} s
    JOIN public.gm_scan_inventory i ON i.kind=$5 AND i.mall=s.mall_code
      AND i.source_id=${tie} AND i.key=${source.join}
    LEFT JOIN public.${source.translation} t
      ON t.mall_code=s.mall_code AND t.${source.key}=${source.join}
    CROSS JOIN LATERAL (SELECT ${original} AS original) p
    WHERE s.mall_code=$1 AND ${where} ${source.active} AND ${predicate}
      AND char_length(p.original) BETWEEN 1 AND 4000 AND i.origin<>$4::text
    ORDER BY s.${source.code}${product?', '+tie:''} LIMIT 100`,
  [cursor.mall,cursor.code,product?cursor.tie:'',lang,source.type]);
  return rows;
}

async function status(pool) {
  const result = await pool.query(
    'SELECT config_key,config_value,updated_at,enabled FROM gm_runtime_config WHERE config_key=ANY($1::text[])',
    [[PROGRESS]]
  );
  const rows = new Map(result.rows.map(row => [row.config_key, row]));
  const activity = rows.get(PROGRESS);
  const progress = activity ? JSON.parse(activity.config_value) : {};
  const scan=await missingScan.status(pool);
  // Product and option work stays available during a detail migration or outage.
  const blocks=detail.ready(pool)?await detail.status(pool).catch(e=>{
    console.warn('[DETAIL_COUNTS]',e.code||e.name);return {};
  }):{};
  scan.detail={total:blocks.total,ready:blocks.ready};
  const counts=(scan.counts||[]).map(r=>({
    lang:r.lang,translatedDetails:blocks[r.lang],details:blocks.total==null?null:blocks.total-blocks[r.lang],translatedProducts:r.product_translated,translatedOptions:r.option_translated,
    products:r.product_missing,options:r.option_missing,
    refreshProducts:r.product_refresh,refreshOptions:r.option_refresh
  }));
  delete scan.counts;
  return {mode:'PC',scan,progress,activityAt:activity?.updated_at||null,counts};
}

const jobs = ['CPKR','ALKR'].flatMap(mall => SOURCES.map(source => ({ source, mall })));

async function nextPc(pool, input, carry=null) {
  const priority = input?.priority ?? 1;
  const slot = input?.slot ?? 0;
  const code = input?.code ?? '';
  const tie = input?.tie ?? '';
  if (![1,2].includes(priority) || !Number.isInteger(slot) || slot < 0 || slot >= jobs.length ||
      typeof code !== 'string' || code.length > 255 || typeof tie !== 'string' || tie.length > 255) {
    return { invalid: true };
  }
  const targets = priority === 1 ? PRIMARY_TARGETS : SECONDARY_TARGETS;
  const lang = input?.lang;
  if (lang !== undefined && !targets.includes(lang)) return { invalid: true };
  const targetIndex=input?.targetIndex??0;
  if(!Number.isInteger(targetIndex)||targetIndex<0||targetIndex>=(lang?1:targets.length))return {invalid:true};
  const requested=input?.filters??['missing'];
  if(!Array.isArray(requested)||!requested.length||requested.some(f=>!FILTERS.includes(f)))return {invalid:true};
  const filters=FILTERS.filter(f=>requested.includes(f));
  const phase=input?.phase??0;
  if(!Number.isInteger(phase)||phase<0||phase>=filters.length)return {invalid:true};
  const target=lang||targets[targetIndex];
  const cursor={priority,lang,slot,code,tie,targetIndex,target,filters,phase};
  const position=input?.missingPosition;
  let cutoff=input?.missingCutoff;
  if(position!==undefined && (!Array.isArray(position)||position.length!==4||
    position.some(value=>typeof value!=='string'||value.length>255)||
    !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(position[0])))return {invalid:true};
  const {rows:[state]}=await pool.query('SELECT clock_timestamp()::timestamp::text AS cutoff,last_full FROM public.gm_scan_control');
  if(!state?.last_full)throw Error('FULL_SCAN_REQUIRED');
  const now=state.cutoff;
  if(cutoff!==undefined && (typeof cutoff!=='string'||cutoff>now||
    !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(cutoff)))return {invalid:true};
  cutoff??=now;
  cursor.missingCutoff=cutoff;
  const job=jobs[slot];
  const filter=filters[phase];
  if(filter==='missing'){
    // Alternate detail and catalog pages. Never mix sources into a packed continuation.
    const after=String(input?.detailAfter??'0');
    if(!/^\d{1,18}$/.test(after))return {invalid:true};
    cursor.detailAfter=after;
    cursor.detailDone=input?.detailDone===true;
    async function detailPage(){
      if(cursor.detailDone||carry?.length||!detail.ready(pool))return null;
      const list=await detail.page(pool,target,after).catch(e=>{
        console.warn('[DETAIL_PAGE]',e.code||e.name);return [];
      });
      cursor.detailDone=list.length<50;
      if(!list.length)return null;
      return {done:false,priority,filter,items:list.map(r=>({...r,missing:[target]})),languages:[target],
        firstProduct:list[0].source_text,found:list.length,cursor:{...cursor,missingPosition:position,
        missingSource:input?.missingSource,detailAfter:list.at(-1).pos,catalogTurn:true}};
    }
    if(!input?.catalogTurn){
      const batch=await detailPage();if(batch)return batch;
    }
    let source=input?.fillPhrases===true?(input.missingSource==='en'?'en':'ko'):null;
    let page=await missingScan.nextMissing(pool,target,position,cutoff,source,carry,input?.packChars===true&&!!carry,input?.gmTags===true&&!!carry);
    if(page.done&&source==='ko'&&target!=='en'){
      source='en';
      page=await missingScan.nextMissing(pool,target,null,cutoff,source,carry,input?.packChars===true&&!!carry,input?.gmTags===true&&!!carry);
    }
    const {rows,done}=page;
    if(!done){
      if(source)cursor.missingSource=source;
      const last=rows.at(-1);
      if(page.position)cursor.missingPosition=page.position;
      else if(last)cursor.missingPosition=[last.registered_at,last.type,last.mall_code,last.source_id];
      else if(position)cursor.missingPosition=position;
      return {done:false,priority,items:rows.map(row=>({...row,missing:[target]})),
        languages:[target],filter,found:rows.length,cursor,firstProduct:rows[0]?.source_text||null,
        scanning:!rows.length,batchReason:page.reason,phraseCount:page.phraseCount};
    }
    if(input?.catalogTurn){
      const batch=await detailPage();if(batch)return batch;
    }
    delete cursor.detailDone;delete cursor.detailAfter;
  }else{
    const rows=await scan(pool,job.source,{...cursor,mall:job.mall},target,filter);
    if(rows.length){
      const last=rows.at(-1);
      return {done:false,priority,items:rows.map(row=>({
        type:job.source.type,mall_code:row.mall_code,code:row.code,source_text:row.source_text,missing:[target]
      })),languages:[target],filter,found:rows.length,
      cursor:{...cursor,code:last.code,tie:last.tie},firstProduct:rows[0]?.source_text||null};
    }
    if(slot+1<jobs.length)return {done:false,items:[],cursor:{...cursor,slot:slot+1,code:'',tie:''}};
  }
  const restart={...cursor,slot:0,code:'',tie:''};
  if(phase+1<filters.length)return {done:false,items:[],cursor:{...restart,phase:phase+1}};
  if(!lang&&targetIndex+1<targets.length)return {done:false,items:[],
    cursor:{...restart,phase:0,targetIndex:targetIndex+1,target:targets[targetIndex+1]}};
  return {done:true,items:[],cursor:null};
}

async function savePc(pool, input) {
  const { lang, items, firstProduct, filter } = input || {};
  if(filter!==undefined&&!FILTERS.includes(filter))return {invalid:true};
  if (!LANGS.includes(lang) || lang === 'ko' || !Array.isArray(items) || !items.length || items.length > 100 ||
      items.some(item => !item || !['PRODUCT','OPTION','DETAIL'].includes(item.type) ||
        !['CPKR','ALKR'].includes(item.mall_code) || typeof item.code !== 'string' ||
        typeof item.source_text !== 'string' || item.source_text.length > (item.type==='DETAIL'?detail.maxSource:4000) ||
        typeof item.text !== 'string' || !norm(item.text) || item.text.length > (item.type==='DETAIL'?detail.maxTranslation:10000))) {
    return { invalid: true };
  }
  const byType = { PRODUCT: 0, OPTION: 0, DETAIL:0 };
  let saved = 0, skipped = 0, rejected = 0, progress;
  const rejectReasons = Object.create(null);
  // Use the same lock order across languages. Release the connection between
  // small transactions so customer reads and other languages can make progress.
  const key=item=>[item.type,item.mall_code,item.code].join(':');
  const ordered=[...items].sort((a,b)=>key(a)<key(b)?-1:key(a)>key(b)?1:0);
  try {
    for(let i=0;i<ordered.length;i+=10){
      const client=await pool.connect();
      const committed={PRODUCT:0,OPTION:0,DETAIL:0};
      let discard=false;
      try{
        await client.query('BEGIN');
        for(const item of ordered.slice(i,i+10)){
          try{
            const result=item.type==='DETAIL'?await detail.save(client,item,lang,item.text):await save(pool,{
              ...item,known_mask:0,translations:[{lang,text:item.text,source:'ON',engine:'G'}]
            },{
              client,onlyMissing:filter===undefined||filter==='missing',
              acceptExisting:filter===undefined?null:(row,original)=>classify(row,original,lang)===filter
            });
            committed[item.type]+=result.changed;
            if(!result.changed)skipped++;
          }catch(error){
            // Only source validation errors raised before a write are skippable.
            if(!skipCodes.has(error.code))throw error;
            skipped++;
            rejected++;
            rejectReasons[error.code]=(rejectReasons[error.code]||0)+1;
          }
        }
        await client.query('COMMIT');
        saved+=committed.PRODUCT+committed.OPTION+committed.DETAIL;
        byType.DETAIL+=committed.DETAIL;
        byType.PRODUCT+=committed.PRODUCT;
        byType.OPTION+=committed.OPTION;
      }catch(error){
        try{await client.query('ROLLBACK');}catch{discard=true;}
        throw error;
      }finally{client.release(discard);}
    }
  } finally {
    if (saved) missingScan.notify(pool);
    if (saved) progress=await recordProgress(pool, {
      lang, trigger: 'PC', state: 'WAITING', saved, firstProduct: norm(firstProduct).slice(0, 4000)
    }, saved, byType);
  }
  if (rejected || (saved === 0 && skipped)) {
    console.warn('[GM_PC_SAVE_REJECTIONS]', JSON.stringify({
      lang, filter: filter || 'missing', received: items.length,
      saved, skipped, rejected, rejectReasons
    }));
  }
  return { saved, skipped, rejected, rejectReasons, byType, completed:progress?.completed, activityAt:progress?.updated_at };
}

module.exports = {
  shopCursor:lang=>({priority:PRIMARY_TARGETS.includes(lang)?1:2,lang,filters:['missing']}),
  KEY, COOLDOWN, PROGRESS, MANUAL, status, nextPc, savePc,
  attachSearch: display.attach,
  scanJobs: jobs, scanLanguages: ESTIMATE_TARGETS, async requestScan(pool,settings){
    if(!settings&&detail.ready(pool))await pool.query("UPDATE gm_detail_block_scan SET last_pid='',done=false WHERE done")
      .catch(e=>console.warn('[DETAIL_RECOUNT]',e.code||e.name));
    return missingScan.request(pool,settings);
  },
  start() {}
};
