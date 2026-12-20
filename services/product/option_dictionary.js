'use strict';
const {LANGS,norm}=require('./i18n_source_sync');
const {evaluate,classify}=require('./i18n_missing_scan');
const optionTextSql=require('./i18n_option_text');
const korean=/[가-힣ㄱ-ㅎㅏ-ㅣ]/;
// Preserve grouped digits (1,000개); don't use a thousands separator to align votes.
const split=s=>norm(s).normalize('NFC').split(/，|(?<!\d),|,(?!\d{3}(?!\d))/u).map(norm);
const numbers=s=>JSON.stringify(s.match(/[0-9]+(?:\.[0-9]+)?/g)||[]);

// Keep mixed labels intact. Only standalone counts become templates, never model IDs.
function extract(row){
  if(evaluate('OPTION',row,[]).origin!=='ko')return [];
  const original=norm(row.original), parts=split(original), t=row.translation;
  // Ambiguous punctuation still allows collecting the source, but not translation votes.
  const pairs=[];
  if(t && !/["“”]/.test(original)){
    for(const lang of LANGS){
      if(lang==='ko'||classify(t,original,lang)!=='current'||t.translation_review_status?.[lang]==='RETRY')continue;
      if(/["“”]/.test(t[lang]))continue;
      const values=split(t[lang]);
      if(values.length!==parts.length||values.some((v,i)=>!v||numbers(v)!==numbers(parts[i])))continue;
      pairs.push([lang,values]);
    }
  }
  const found=new Map();
  parts.forEach((part,i)=>{
    if(!korean.test(part))return;
    const count=/^(\d{1,3}(?:,\d{3})+|\d+)\s*(개|봉|팩|세트|박스|매|병|통|장|포|켤레|입)$/.exec(part);
    const phrase=count?'%d'+count[2]:part;
    const translations={};
    for(const [lang,values] of pairs){
      const v=values[i];
      if(korean.test(v)||v.includes('%d')||!/[\p{L}]/u.test(v))continue;
      translations[lang]=count?v.replace(count[1],'%d'):v;
    }
    // One vote per option, omit ambiguous repeated fragments.
    const prev=found.get(phrase);
    if(prev){
      for(const l of Object.keys(prev))if(prev[l]!==translations[l])delete prev[l];
    }else found.set(phrase,translations);
  });
  return [...found].map(([phrase,translations])=>({mall:row.mall,option_key:row.key,phrase,translations}));
}

async function collect(db,limit=250){
  await db.query('BEGIN');
  try{
    await db.query("SET LOCAL statement_timeout='5s'");
    await db.query("SET LOCAL lock_timeout='500ms'");
    const {rows:[lock]}=await db.query('SELECT pg_try_advisory_xact_lock(157, 98132) AS ok');
    if(!lock.ok){await db.query('ROLLBACK');return {processed:0,added:0};}
    const state=await db.query('SELECT enabled FROM public.gm_option_phrase_control WHERE singleton');
    if(!state.rows[0]?.enabled){await db.query('COMMIT');return {processed:0,added:0,paused:true};}
    const {rows:keys}=await db.query(`DELETE FROM public.gm_option_phrase_queue
      WHERE id = ANY(ARRAY(SELECT id FROM public.gm_option_phrase_queue ORDER BY id LIMIT $1))
      RETURNING mall,option_key`,[limit]);
    if(!keys.length){await db.query('COMMIT');return {processed:0,added:0};}
    const batch=JSON.stringify(keys);
    // Keep the lookup parameterized even when the planner overestimates
    // the number of rows per expression key. Two matches already mean ambiguity.
    const {rows}=await db.query(`WITH work AS (
      SELECT DISTINCT mall,option_key FROM jsonb_to_recordset($1::jsonb) AS q(mall text,option_key text)
    )
    SELECT w.mall,w.option_key AS key,o.pi_ii_vi AS code,o.product_id AS pid,o.vendor_item_id AS vid,
      coalesce(o.active_yn,'Y')='Y' AS active,${optionTextSql('o')} AS original,
      count(*) OVER(PARTITION BY w.mall,w.option_key) AS copies,to_jsonb(t) AS translation
    FROM work w JOIN LATERAL (
      SELECT pi_ii_vi,product_id,vendor_item_id,active_yn,mall_code,option_display_name,option_name
      FROM public.gm_product_option s WHERE s.mall_code=w.mall
        AND (s.product_id||'_'||coalesce(s.vendor_item_id,''))=w.option_key LIMIT 2
    ) o ON true
    LEFT JOIN LATERAL (
      SELECT * FROM public.gm_option_translation t WHERE t.mall_code=w.mall AND t.pi_vi=w.option_key LIMIT 1
    ) t ON true`,[batch]);
    const entries=rows.flatMap(extract);
    const phrases=[...new Set(entries.map(e=>e.phrase))];
    const added=await db.query(`INSERT INTO public.gm_option_dictionary(phrase,phrase_key)
      SELECT p,sha256(convert_to(p,'UTF8')) FROM unnest($1::text[]) p
      ON CONFLICT(phrase_key) DO NOTHING RETURNING id`,[phrases]);
    const result=await db.query(`WITH items AS MATERIALIZED (
      SELECT r.mall,r.option_key,d.id AS phrase_id,r.translations
      FROM jsonb_to_recordset($2::jsonb) AS r(mall text,option_key text,phrase text,translations jsonb)
      JOIN public.gm_option_dictionary d ON d.phrase_key=sha256(convert_to(r.phrase,'UTF8')) AND d.phrase=r.phrase
    ), obsolete AS MATERIALIZED (
      SELECT u.mall,u.option_key,u.phrase_id FROM jsonb_to_recordset($1::jsonb) AS q(mall text,option_key text)
      JOIN LATERAL (SELECT mall,option_key,phrase_id FROM public.gm_option_phrase_use u
        WHERE u.mall=q.mall AND u.option_key=q.option_key OFFSET 0) u ON true
      EXCEPT SELECT mall,option_key,phrase_id FROM items
    ), removed AS (
      DELETE FROM public.gm_option_phrase_use u USING obsolete o
      WHERE (u.mall,u.option_key,u.phrase_id)=(o.mall,o.option_key,o.phrase_id)
    ), written AS (
      INSERT INTO public.gm_option_phrase_use AS u SELECT * FROM items
      ON CONFLICT(mall,option_key,phrase_id) DO UPDATE SET translations=excluded.translations
      WHERE u.translations IS DISTINCT FROM excluded.translations
    ) SELECT count(*) AS n FROM items`,[batch,JSON.stringify(entries)]);
    if(Number(result.rows[0].n)!==entries.length)throw Error('OPTION_PHRASE_KEY_MISMATCH');
    await db.query(`UPDATE public.gm_option_phrase_control SET processed=processed+$1,
      added=added+$2,last_batch=clock_timestamp(),last_error=NULL WHERE singleton`,[keys.length,added.rows.length]);
    await db.query('COMMIT');
    return {processed:keys.length,added:added.rows.length};
  }catch(err){await db.query('ROLLBACK');throw err;}
}
async function control(pool,action){
  if(!['start','stop','status'].includes(action))throw Error('INVALID_ACTION');
  const result=action==='status'
    ? await pool.query(`SELECT c.*,EXISTS(SELECT 1 FROM public.gm_option_phrase_queue) AS pending
        FROM public.gm_option_phrase_control c WHERE singleton`)
    : await pool.query(`UPDATE public.gm_option_phrase_control SET enabled=$1,last_error=NULL
        WHERE singleton RETURNING *`,[action==='start']);
  if(!result.rows.length)throw Error('CONTROL_MISSING');
  return result.rows[0];
}
function busy(pool){
  return !!pool.__gmSearchPriorityActive || pool.__gmSearchPriorityQuietUntil>Date.now() || pool.waitingCount>0 ||
    pool.totalCount-pool.idleCount>=Math.max(1,pool.options?.max-2);
}
function start(pool){
  let limit=250;
  async function tick(){
    let db,delay=5000;
    try{
      if(busy(pool))return;
      db=await pool.connect();
      if((await db.query("SELECT to_regclass('public.gm_option_phrase_control') AS installed")).rows[0].installed){
        const r=await collect(db,limit);
        delay=r.processed===limit?500:5000;
        if(r.processed===limit)limit=Math.min(250,limit+10);
      }else delay=60000;
    }catch(e){
      delay=30000;
      if(e.code==='57014'&&limit>25){limit=Math.max(25,Math.floor(limit/2));delay=5000;}
      console.error('[option dictionary]',e.code||e.name);
      if(db)await db.query('UPDATE public.gm_option_phrase_control SET last_error=$1 WHERE singleton AND enabled',[e.code||'COLLECT_FAILED']).catch(()=>{});
    }
    finally{db?.release();setTimeout(tick,delay).unref();}
  }
  setTimeout(tick,5000).unref();
}
module.exports={extract,collect,start,control,busy};
