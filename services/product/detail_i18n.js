'use strict';
const {LANGS,norm,origin}=require('./i18n_source_sync');
const maxSource=16000,maxTranslation=64000;
const targets=LANGS.filter(x=>x!=='ko');
const tables={CPKR:'gm_cpkr_detail_content',ALKR:'gm_alkr_detail_content'};
function sources(body){
 return [...new Set((Array.isArray(body?.blocks)?body.blocks:[]).map(b=>
  norm(typeof b==='string'?b:b&&b.type!=='image'?(b.text||b.content||b.htmlText):''))
  .filter(t=>t.length<=maxSource&&origin(t)==='ko'))];
}
async function indexRows(db,mall,rows){
 const data=rows.map(r=>({pid:r.product_id,texts:sources(r.content_json)}));
 await db.query(`WITH items AS (
 SELECT pid,texts FROM jsonb_to_recordset($2::jsonb) AS x(pid text,texts text[])
 ), obsolete AS (
 DELETE FROM gm_detail_block_translation t USING items i WHERE t.mall_code=$1 AND t.product_id=i.pid
 AND NOT(t.source_text=ANY(i.texts))
 )
 INSERT INTO gm_detail_block_translation(mall_code,product_id,code,source_text)
 SELECT $1,pid,pid||':'||md5(src),src FROM items CROSS JOIN LATERAL unnest(texts) src
 ON CONFLICT DO NOTHING`,[mall,JSON.stringify(data)]);
}
async function sync(pool,mall,pid){
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const {rows}=await client.query(`SELECT product_id,content_json FROM ${tables[mall]} WHERE product_id=$1 FOR SHARE`,[pid]);
  if(rows.length)await indexRows(client,mall,rows);
  await client.query('COMMIT');
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}
async function scan(pool){
 const c=await pool.connect();
 try{
  await c.query('BEGIN');
  const {rows:[r]}=await c.query('SELECT * FROM gm_detail_block_scan WHERE NOT done ORDER BY mall_code LIMIT 1 FOR UPDATE SKIP LOCKED');
  if(r){
   const {rows}=await c.query(`SELECT product_id,content_json FROM ${tables[r.mall_code]} WHERE product_id>$1 ORDER BY product_id LIMIT 20 FOR SHARE`,[r.last_pid]);
   if(rows.length)await indexRows(c,r.mall_code,rows);
   await c.query('UPDATE gm_detail_block_scan SET last_pid=$2,done=$3 WHERE mall_code=$1',[r.mall_code,rows.at(-1)?.product_id||r.last_pid,rows.length<20]);
  }
  await c.query('COMMIT');return !!r;
 }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
}
const initializing=new WeakSet();
function ready(pool){return !initializing.has(pool);}
function start(pool){
 initializing.add(pool);
 const schema=require('fs').readFileSync(require('path').join(__dirname,'../../migrations/175_detail_i18n.sql'),'utf8');
 async function run(){
  let delay=1000;
  try{
   if(!ready(pool)){
    await pool.query(schema);
    initializing.delete(pool);
   }
   if(!pool.waitingCount&&!pool.__gmSearchPriorityActive&&!await scan(pool))delay=15000;
  }catch(e){
   console.warn(ready(pool)?'[DETAIL_SCAN]':'[DETAIL_I18N_INIT]',e.code||e.name);
   if(e.code==='42P01')initializing.add(pool);
   delay=30000;
  }
  setTimeout(run,delay).unref();
 }
 run();
}
async function save(db,item,lang,text){
 text=norm(text);
 if(!targets.includes(lang)||!text||text===item.source_text||text.length>maxTranslation)return {changed:0};
 const r=await db.query(`UPDATE gm_detail_block_translation SET translations=translations||jsonb_build_object($4::text,$5::text)
 WHERE mall_code=$1 AND code=$2 AND source_text=$3 AND NOT (translations ? $4::text)`,
 [item.mall_code,item.code,item.source_text,lang,text]);
 return {changed:r.rowCount};
}
async function stored(db,job){
 const {rows:[r]}=await db.query('SELECT translations->>$4::text AS text FROM gm_detail_block_translation WHERE mall_code=$1 AND code=$2 AND source_text=$3',
 [job.mall_code,job.code,job.source_text,job.lang]);
 return {obsolete:!r,source:'ko',text:r?.text};
}
async function page(db,lang,after){
 if(!/^\d{1,18}$/.test(String(after)))return [];
 const {rows}=await db.query(`SELECT id::text AS pos,'DETAIL' AS type,mall_code,code,source_text
 FROM gm_detail_block_translation WHERE id>$1 AND NOT(translations ? $2::text) ORDER BY gm_detail_block_translation.id LIMIT 50`,[after,lang]);
 return rows;
}
let cache,expires=0;
async function status(pool){
 if(Date.now()<expires)return cache;
 expires=Date.now()+15000;
 cache=pool.query(`SELECT count(*)::int AS total, (SELECT bool_and(done) FROM gm_detail_block_scan) AS ready,
 ${targets.map(l=>"count(*) FILTER (WHERE translations ? '"+l+"')::int AS \""+l+"\"").join(',')}
 FROM gm_detail_block_translation`).then(r=>r.rows[0]).catch(e=>{expires=0;throw e;});
 return cache;
}
async function read(pool,mall,pid,lang,reason){
 const {rows}=await pool.query(`SELECT code,source_text,translations->>$3::text AS text FROM gm_detail_block_translation
 WHERE mall_code=$1 AND product_id=$2 ORDER BY id`,[mall,pid,lang]);
 const missing=rows.filter(r=>!r.text);
 if(reason&&missing.length)await require('./dynamic_translation').enqueueDetail(pool,mall,pid,lang,reason);
 return rows.filter(r=>r.text).map(r=>({source:r.source_text,text:r.text,lang,engine:'G'}));
}
module.exports={maxSource,maxTranslation,ready,sources,sync,scan,start,save,stored,page,status,read,targets};
