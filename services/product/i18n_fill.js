'use strict';

const { LANGS, norm, origin } = require('./i18n_source_sync');
const { save } = require('./i18n_upload');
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
const countCache = new WeakMap();
const optionRescans = new WeakMap(); // One option-only recount per server instance.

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
    await db.query(`INSERT INTO gm_runtime_config AS c
      (config_key,config_value,value_type,category,mode,enabled,description,updated_at)
      VALUES ($1,($2::jsonb || jsonb_build_object('completed',$3::bigint,'savedByTarget',
        jsonb_build_object($4::text,$5::bigint,$6::text,$7::bigint)))::text,
        'JSON','TRANSLATION','FIXED',FALSE,'Product translation fill progress',clock_timestamp())
      ON CONFLICT(config_key) DO UPDATE SET config_value=(
        $2::jsonb || jsonb_build_object('completed',
          COALESCE((c.config_value::jsonb->>'completed')::bigint,0)+$3::bigint,
          'savedByTarget',COALESCE(c.config_value::jsonb->'savedByTarget','{}'::jsonb) ||
            jsonb_build_object(
              $4::text,COALESCE((c.config_value::jsonb->'savedByTarget'->>$4::text)::bigint,0)+$5::bigint,
              $6::text,COALESCE((c.config_value::jsonb->'savedByTarget'->>$6::text)::bigint,0)+$7::bigint))
      )::text, updated_at=clock_timestamp()`,
    [PROGRESS, JSON.stringify(activity), saved, productKey, byType.PRODUCT, optionKey, byType.OPTION]);
  } catch (error) {
    console.warn('[GM_PRODUCT_TRANSLATION_PROGRESS]', error.code || error.name);
  }
}

function normalizedName(source) {
  return `btrim(regexp_replace(s.${source.text}, '[[:space:]]+', ' ', 'g'))`;
}

const FILTERS=['missing','refresh','offline'];

function eligible(source,original,lang){
  const sourceLang=origin(original);
  return original.length>0&&original.length<=4000&&sourceLang&&sourceLang!==lang&&
    (source.type!=='OPTION'||sourceLang==='ko');
}

function classify(row,original,lang){
  if(!norm(row?.[lang]))return 'missing';
  const sourceLang=origin(original);
  const meta=row.translation_source||{};
  const stamp=norm(meta['__original_'+lang]);
  if(norm(row[sourceLang])!==original||(row.source_lang&&row.source_lang!==sourceLang)||
      (stamp?stamp!==original:row.translation_status==='U'))return 'refresh';
  const provenance=norm(meta[lang]).toUpperCase();
  if(provenance==='OFF'||(!provenance&&row.translation_engines?.[lang]==='A'))return 'offline';
  return 'current';
}

async function scan(db,source,cursor,lang,filter){
  const product=source.type==='PRODUCT';
  const tie=product?'s.product_uid':'s.'+source.code;
  const where=product?`(s.${source.code},${tie}) > ($2,$3)`:`s.${source.code}>$2 AND $3::text=''`;
  const original=normalizedName(source);
  const translated=`NULLIF(btrim(t."${lang}"),'')`;
  const sourceLang=product
    ? "CASE WHEN p.original ~ '[가-힣ㄱ-ㅎㅏ-ㅣ]' THEN 'ko' WHEN p.original ~ '^[ -~]+$' THEN 'en' END"
    : "CASE WHEN p.original ~ '[가-힣ㄱ-ㅎㅏ-ㅣ]' THEN 'ko' END";
  let predicate=`${translated} IS NULL`;
  if(filter!=='missing'){
    const storedStamp=`NULLIF(btrim(t.translation_source->>('__original_'||$4::text)),'')`;
    const stale=`(COALESCE(btrim(CASE WHEN l.source_lang='ko' THEN t.ko ELSE t.en END),'')<>p.original
       OR (COALESCE(t.source_lang,'')<>'' AND t.source_lang<>l.source_lang)
       OR CASE WHEN ${storedStamp} IS NULL THEN COALESCE(t.translation_status='U',false)
         ELSE ${storedStamp}<>p.original END)`;
    const provenance=`COALESCE(upper(btrim(t.translation_source->>$4::text)),'')`;
    predicate=filter==='refresh'?`${translated} IS NOT NULL AND ${stale}`:
      `${translated} IS NOT NULL AND NOT ${stale}
        AND (${provenance}='OFF' OR (${provenance}='' AND t.translation_engines->>$4::text='A'))`;
  }
  const {rows}=await db.query(`
    SELECT s.mall_code,s.${source.code} AS code,${tie} AS tie,p.original AS source_text
    FROM public.${source.table} s
    LEFT JOIN public.${source.translation} t
      ON t.mall_code=s.mall_code AND t.${source.key}=${source.join}
    CROSS JOIN LATERAL (SELECT ${original} AS original) p
    CROSS JOIN LATERAL (SELECT ${sourceLang} AS source_lang) l
    WHERE s.mall_code=$1 AND ${where} ${source.active} AND ${predicate}
      AND char_length(p.original) BETWEEN 1 AND 4000 AND l.source_lang<>$4::text
    ORDER BY s.${source.code}${product?', '+tie:''} LIMIT 100`,
  [cursor.mall,cursor.code,product?cursor.tie:'',lang]);
  return rows;
}

async function countPage(pool, source, mall, size) {
  const db = await pool.connect();
  try {
    await db.query('BEGIN READ ONLY');
    await db.query("SET LOCAL statement_timeout = '2500ms'");
    const product = source.type === 'PRODUCT';
    const targetColumns=ESTIMATE_TARGETS.map(lang=>`"${lang}"`).join(',');
    const {rows}=await db.query(`WITH page AS MATERIALIZED (
      SELECT s.mall_code,s.${source.text} AS original,${source.join} AS translation_code
      FROM public.${source.table} s WHERE s.mall_code=$1 ${source.active}
      ORDER BY s.${source.code}${product?',s.product_uid':''} LIMIT $2
    )
    SELECT p.original,t.*
    FROM page p LEFT JOIN LATERAL (
      SELECT ko,${targetColumns},source_lang,translation_status,translation_source,translation_engines
      FROM public.${source.translation} t WHERE t.mall_code=p.mall_code AND t.${source.key}=p.translation_code LIMIT 1
    ) t ON true`,[mall,size]);
    let scale=1;
    if(rows.length===size){
      const plan=await db.query(`EXPLAIN (FORMAT JSON) SELECT 1 FROM public.${source.table} s
        WHERE s.mall_code=$1 ${source.active}`,[mall]);
      const total=Number(plan.rows[0]?.['QUERY PLAN']?.[0]?.Plan?.['Plan Rows']);
      if(!Number.isFinite(total))throw Error('PRODUCT_ESTIMATE_PLAN_UNAVAILABLE');
      scale=Math.max(1,total/size);
    }
    await db.query('COMMIT');
    return {rows,scale};
  }catch(error){
    try{await db.query('ROLLBACK');}catch(_){}
    throw error;
  }finally{db.release();}
}

// Exact persisted translation coverage, not sample-based extrapolation.
// Four bounded source partitions; status requests never wait for the aggregation.
// Exact coverage using bounded keyset pages, preserving the original all-record scope.
// V020: option-only exact recount uses two indexed queries per 256 items.
// No page alias is referenced across JOIN scopes. PRODUCT path stays unchanged.
async function countOptionPartition(pool,mall,onProgress){
  const counts=Object.fromEntries(ESTIMATE_TARGETS.map(lang=>[lang,0]));
  let total=0,after='';
  const fields=['pi_vi','ko','translation_status','translation_source',...ESTIMATE_TARGETS]
    .map(name=>'"'+name+'"').join(',');
  for(;;){
    const client=await pool.connect();
    let sources,translations;
    try{
      await client.query('BEGIN READ ONLY');
      await client.query("SET LOCAL statement_timeout = '30000ms'");
      // Indexed keyset over current OPTION source. No historic scan cursor is used.
      ({rows:sources}=await client.query(`
        SELECT s.pi_ii_vi::text AS tie,
               s.option_display_name::text AS original,
               (s.product_id || '_' || s.vendor_item_id)::text AS translation_code
        FROM public.gm_product_option s
        WHERE s.mall_code=$1 AND s.pi_ii_vi>$2::text
          AND COALESCE(s.active_yn,'Y')='Y' AND s.vendor_item_id<>''
        ORDER BY s.pi_ii_vi LIMIT 256`,[mall,after]));
      const keys=[...new Set(sources.map(row=>row.translation_code))];
      translations=keys.length ? (await client.query(`
        SELECT ${fields} FROM public.gm_option_translation
        WHERE mall_code=$1 AND pi_vi=ANY($2::text[])`,[mall,keys])).rows : [];
      await client.query('COMMIT');
    }catch(error){
      try{await client.query('ROLLBACK');}catch(_){}
      throw error;
    }finally{client.release();}
    const byKey=new Map(translations.map(row=>[row.pi_vi,row]));
    for(const sourceRow of sources){
      total++;
      const translated=byKey.get(sourceRow.translation_code);
      const oldOriginal=norm(translated?.ko);
      const original=norm(sourceRow.original);
      const stale=oldOriginal!==original||translated?.translation_status==='U';
      for(const lang of ESTIMATE_TARGETS){
        const stamp=norm(translated?.translation_source?.['__original_'+lang]);
        if(!stale && (!stamp||stamp===original) && norm(translated?.[lang]))counts[lang]++;
      }
    }
    if(onProgress)onProgress({mall,scanned:total,lastKey:sources.at(-1)?.tie||after});
    if(sources.length<256)break;
    const next=sources.at(-1).tie;
    if(next<=after)throw Error('OPTION_CURSOR_STALLED:'+mall);
    after=next;
    await new Promise(resolve=>setImmediate(resolve));
  }
  return {total,counts};
}

async function countPartition(pool,source,mall,onProgress){
  if(source.type==='OPTION')return countOptionPartition(pool,mall,onProgress);
  if(source.type==='OPTION'){
    const chk=await pool.query(`SELECT
      to_regclass('public.gm_product_option')::text AS source_table,
      to_regclass('public.gm_option_translation')::text AS translation_table`);
    const absent=Object.entries(chk.rows[0]).filter(([,v])=>!v).map(([k])=>k);
    if(absent.length)throw Object.assign(Error('OPTION_SCHEMA_MISSING:'+absent.join(',')),{code:'42P01'});
  }
  const product=source.type==='PRODUCT';
  // Preserve the indexed source option key without a cast; use its native ordering.
  const identity=product?'s.product_uid::text':'s.pi_ii_vi';
  const columns=ESTIMATE_TARGETS.map(lang=>`t."${lang}"`).join(',');
  const counts=Object.fromEntries(ESTIMATE_TARGETS.map(lang=>[lang,0]));
  let total=0,afterCode='',afterTie='';
  for(;;){
    const db=await pool.connect();
    let rows;
    try{
      await db.query('BEGIN READ ONLY');
      await db.query(product ? "SET LOCAL statement_timeout = '12000ms'" : "SET LOCAL statement_timeout = '30000ms'");
      const predicate=product
        ? `(s.product_id,${identity}) > ($2::text,$3::text)`
        : `${identity} > $2::text`;
      const order=product?`s.product_id,${identity}`:identity;
      const params=product?[mall,afterCode,afterTie]:[mall,afterCode];
      ({rows}=await db.query(`WITH page AS MATERIALIZED (
        SELECT s.mall_code,${source.join} AS translation_code,
          ${product?'s.product_id::text AS code,':''} ${identity} AS tie,
          ${product?'NULL::text':'s.option_display_name::text'} AS source_original
        FROM public.${source.table} s
        WHERE s.mall_code=$1 ${source.active} AND ${predicate}
        ORDER BY ${order} LIMIT 256
      )
      SELECT p.${product?'code,':''}p.tie,p.source_original,${columns},
        ${product?'NULL::text':'t.ko'} AS stored_ko,
        ${product?'NULL::text':'t.translation_status'} AS stored_status
      FROM page p
      LEFT JOIN public.${source.translation} t
        ON t.mall_code=p.mall_code AND t.${source.key}=p.translation_code
      ORDER BY ${product?'p.code,':''}p.tie`,params));
      await db.query('COMMIT');
    }catch(error){
      try{await db.query('ROLLBACK');}catch(_){}
      throw error;
    }finally{db.release();}
    for(const row of rows){
      total++;
      const stale=!product && (norm(row.stored_ko)!==norm(row.source_original)||row.stored_status==='U');
      for(const lang of ESTIMATE_TARGETS)if(!stale&&norm(row[lang]))counts[lang]++;
    }
    if(rows.length<256)break;
    const last=rows[rows.length-1];
    afterCode=product?last.code:last.tie;
    afterTie=last.tie;
    await new Promise(resolve=>setImmediate(resolve));
  }
  return {total,counts};
}
async function estimateMissing(pool,cache,needed){
  const counts=new Map(ESTIMATE_TARGETS.map(lang=>[lang,{
    lang,priority:PRIMARY_TARGETS.includes(lang)?1:2,
    translatedProducts:0,translatedOptions:0,products:0,options:0
  }]));
  const coverage={products:0,options:0};
  const previous=new Map((cache.rows||[]).map(row=>[row.lang,row]));
  for(const source of SOURCES){
    const product=source.type==='PRODUCT';
    const suffix=product?'Products':'Options';
    const missing=product?'products':'options';
    // Do not rescan a source type whose counters are already persisted.
    if (!needed[missing]) continue;
    for(const mall of ['CPKR','ALKR']){
      try{
        const result=await countPartition(pool,source,mall, (detail)=>{
          if(cache.optionJobProgress && source.type==='OPTION'){
            cache.optionJobProgress({phase:'counts',mall:detail.mall,
              examined:detail.scanned,lastKey:detail.lastKey});
          }
        });
        for(const lang of ESTIMATE_TARGETS){
          const item=counts.get(lang);
          item['translated'+suffix]+=result.counts[lang];
          item[missing]+=result.total-result.counts[lang];
        }
        coverage[missing]++;
      }catch(error){
        const detail=[source.type,mall,error.code||error.name||'UNKNOWN',
          String(error.message||'').slice(0,180)].join(':');
        cache.countErrors=[...(cache.countErrors||[]),detail];
        cache.countError=cache.countErrors.join(' | ');
        console.warn('[GM_PRODUCT_TRANSLATION_EXACT_PAGE]', {mall, type:source.type, sourceTable:source.table, translationTable:source.translation, sourceKey:source.code, translationKey:source.key, code:error.code||error.name, message:error.message, detail:error.detail||null, hint:error.hint||null, position:error.position||null, where:error.where||null, table:error.table||null, schema:error.schema||null});
      }
    }
    // Make a fully completed source type visible without waiting for the other type.
    if(coverage[missing]===2){
      const updated=Array.from(counts.values()).map(row=>{
        const old=previous.get(row.lang);
        const other=product?'options':'products';
        const otherSuffix=product?'Options':'Products';
        row[other]=old?.[other]??null;
        row['translated'+otherSuffix]=old?.['translated'+otherSuffix]??null;
        return row;
      });
      cache.rows=updated;
      cache.countedAtByType={...cache.countedAtByType,[missing]:new Date().toISOString()};
    }
  }
  cache.failed=(needed.products&&coverage.products<2)||(needed.options&&coverage.options<2);
  if(!cache.failed)cache.countError=null;
  cache.rows=Array.from(counts.values()).map(row=>{
    const old=previous.get(row.lang);
    for(const [field,suffix] of [['products','Products'],['options','Options']]){
      if(coverage[field]!==2){
        row[field]=old?.[field]??null;
        row['translated'+suffix]=old?.['translated'+suffix]??null;
      }
    }
    return row;
  });
  const at=new Date().toISOString();
  cache.countedAtByType={
    products:coverage.products===2?at:cache.countedAtByType?.products??null,
    options:coverage.options===2?at:cache.countedAtByType?.options??null
  };
  cache.coverage={products:needed.products?coverage.products:2,options:needed.options?coverage.options:2};
  // Save a completed type only. A partial mall scan must never be published as zero.
  for (const [type,totalField,translatedField,dbTranslated,dbMissing] of [
    ['products','products','translatedProducts','product_translated','product_missing'],
    ['options','options','translatedOptions','option_translated','option_missing']
  ]) {
    if (coverage[type]!==2) continue;
    const db=await pool.connect();
    try {
      await db.query('BEGIN');
      for (const row of cache.rows) {
        // UPSERT: an absent language row must not silently discard its coverage.
        await db.query(`INSERT INTO public.gm_builder_missing_counts
          (lang,${dbTranslated},${dbMissing}) VALUES ($1,$2,$3)
          ON CONFLICT(lang) DO UPDATE SET ${dbTranslated}=EXCLUDED.${dbTranslated},
            ${dbMissing}=EXCLUDED.${dbMissing}`,
          [row.lang,row[translatedField],row[totalField]]);
      }
      await db.query('COMMIT');
    } catch(error) { await db.query('ROLLBACK'); throw error; }
    finally { db.release(); }
  }
}

function optionRescanStatus(pool){
  const j=optionRescans.get(pool);
  return j ? {...j} : {state:'idle',startedAt:null,completedAt:null,error:null};
}
function rescanOptions(pool){
  const running=optionRescans.get(pool);
  if (running?.state==='running') return {accepted:false,job:{...running}};
  const job={state:'running',startedAt:new Date().toISOString(),completedAt:null,error:null,phase:'counts',examined:0,queued:0,removed:0,pruned:0,mall:null};
  optionRescans.set(pool,job);
  const cache=countCache.get(pool)||{attempted:0,pending:false,failed:false,rows:null};
  countCache.set(pool,cache);
  // Never run two entire exact-count jobs simultaneously for the same DB pool.
  if(cache.pending){job.state='blocked';job.error='COUNT_ALREADY_RUNNING';return {accepted:false,job:{...job}};}
  cache.pending=true;cache.attempted=Date.now();cache.failed=false;cache.countError=null;cache.countErrors=[];
  cache.optionJobProgress=(v)=>{job.phase=v.phase;job.mall=v.mall;job.examined=v.examined;job.lastKey=v.lastKey;};
  void estimateMissing(pool,cache,{products:false,options:true})
    .then(async()=>{
      if(cache.failed)throw Error(cache.countError||'OPTION_PARTITION_INCOMPLETE');
      job.phase='missing-queue';
      await missingScan.reconcileOptions(pool,ESTIMATE_TARGETS,v=>{
        Object.assign(job,{phase:v.phase,examined:v.examined,queued:v.queued,
          removed:v.removed,pruned:v.pruned,mall:v.mall});
      });
      job.state='done';job.completedAt=new Date().toISOString();
    })
    .catch(e=>{job.state='failed';job.error=String(e.code||e.message||e);job.completedAt=new Date().toISOString();
      console.warn('[GM_OPTION_RESCAN_FAILED]',job.error);
    })
    .finally(()=>{cache.pending=false;cache.optionJobProgress=null;});
  return {accepted:true,job:{...job}};
}

async function status(pool) {
  const result = await pool.query(
    'SELECT config_key,config_value,updated_at,enabled FROM gm_runtime_config WHERE config_key=ANY($1::text[])',
    [[PROGRESS]]
  );
  const rows = new Map(result.rows.map(row => [row.config_key, row]));
  const activity = rows.get(PROGRESS);
  const progress = activity ? JSON.parse(activity.config_value) : {};
  const persisted = await pool.query(`SELECT lang,product_translated,product_missing,
    option_translated,option_missing FROM public.gm_builder_missing_counts`);
  const byLang = new Map(persisted.rows.map(r=>[r.lang,r]));
  const readyProducts = ESTIMATE_TARGETS.every(l=>byLang.get(l)?.product_translated!=null && byLang.get(l)?.product_missing!=null);
  const readyOptions = ESTIMATE_TARGETS.every(l=>byLang.get(l)?.option_translated!=null && byLang.get(l)?.option_missing!=null);
  let cache = countCache.get(pool);
  if (!cache) { cache = { attempted:0,pending:false,failed:false,rows:null }; countCache.set(pool,cache); }
  // Initial bootstrap only; once persisted, never scan all products/options on status.
  if ((!readyProducts || !readyOptions) && !cache.pending && Date.now()-cache.attempted>=600000) {
    cache.attempted=Date.now();cache.pending=true;
    void estimateMissing(pool,cache,{products:!readyProducts,options:!readyOptions}).catch(error=>{
      cache.failed=true;cache.countError='BOOTSTRAP:'+(error.code||error.name);console.warn('[GM_PRODUCT_TRANSLATION_BOOTSTRAP]',error.code||error.name);
    }).finally(()=>{cache.pending=false;});
  }
  const counts=ESTIMATE_TARGETS.map(lang=>{
    const r=byLang.get(lang)||{};
    return {lang,priority:PRIMARY_TARGETS.includes(lang)?1:2,
      translatedProducts:r.product_translated==null?null:Number(r.product_translated),
      products:r.product_missing==null?null:Number(r.product_missing),
      translatedOptions:r.option_translated==null?null:Number(r.option_translated),
      options:r.option_missing==null?null:Number(r.option_missing)};
  });
  return {
    mode:'PC',scan:await missingScan.status(pool,jobs),optionRescan:optionRescanStatus(pool),progress,activityAt:activity?.updated_at||null,
    counts,countedAtByType:{products:readyProducts?'PERSISTED':null,options:readyOptions?'PERSISTED':null},
    counting:cache.pending,countFailed:cache.failed,countError:cache.countError||null,
    countCoverage:{products:readyProducts?2:0,options:readyOptions?2:0}
  };
}

const jobs = ['CPKR','ALKR'].flatMap(mall => SOURCES.map(source => ({ source, mall })));

async function nextPc(pool, input) {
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
  const now=(await pool.query("SELECT clock_timestamp()::timestamp::text AS cutoff")).rows[0].cutoff;
  if(cutoff!==undefined && (typeof cutoff!=='string'||cutoff>now||
    !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,6})?$/.test(cutoff)))return {invalid:true};
  cutoff??=now;
  cursor.missingCutoff=cutoff;
  const job=jobs[slot];
  const filter=filters[phase];
  if(filter==='missing'){
    const {rows,done}=await missingScan.nextMissing(pool,jobs,ESTIMATE_TARGETS,target,position,cutoff);
    if(!done){
      const last=rows.at(-1);
      if(last)cursor.missingPosition=[last.registered_at,last.type,last.mall_code,last.source_id];
      else if(position)cursor.missingPosition=position;
      return {done:false,priority,items:rows.map(row=>({...row,missing:[target]})),
        languages:[target],filter,found:rows.length,cursor,firstProduct:rows[0]?.source_text||null,
        scanning:!rows.length};
    }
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
      items.some(item => !item || !['PRODUCT','OPTION'].includes(item.type) ||
        !['CPKR','ALKR'].includes(item.mall_code) || typeof item.code !== 'string' ||
        typeof item.source_text !== 'string' || item.source_text.length > 4000 ||
        typeof item.text !== 'string' || !norm(item.text) || item.text.length > 10000)) {
    return { invalid: true };
  }
  const byType = { PRODUCT: 0, OPTION: 0 };
  let saved = 0, skipped = 0, rejected = 0;
  const rejectReasons = Object.create(null);
  try {
    for (const item of items) {
      try {
        const result = await save(pool, {
          ...item, known_mask: 0, translations: [{ lang, text: item.text, source: 'ON', engine: 'G' }]
        }, filter===undefined?{onlyMissing:true}:{
          onlyMissing:filter==='missing',
          acceptExisting:(row,original)=>classify(row,original,lang)===filter
        });
        saved += result.changed;
        byType[item.type] += result.changed;
        if (!result.changed) skipped++;
      } catch (error) {
        if (!skipCodes.has(error.code)) throw error;
        skipped++;
        rejected++;
        rejectReasons[error.code] = (rejectReasons[error.code] || 0) + 1;
      }
    }
  } finally {
    if (saved) await recordProgress(pool, {
      lang, trigger: 'PC', state: 'WAITING', saved, firstProduct: norm(firstProduct).slice(0, 4000)
    }, saved, byType);
  }
  if (rejected || (saved === 0 && skipped)) {
    console.warn('[GM_PC_SAVE_REJECTIONS]', JSON.stringify({
      lang, filter: filter || 'missing', received: items.length,
      saved, skipped, rejected, rejectReasons
    }));
  }
  return { saved, skipped, rejected, rejectReasons };
}

module.exports = {
  KEY, COOLDOWN, PROGRESS, MANUAL, status, nextPc, savePc,
  attachSearch: display.attach,
  scanJobs: jobs, scanLanguages: ESTIMATE_TARGETS, rescanOptions, optionRescanStatus,
  start() {}
};
