'use strict';
const {randomUUID}=require('node:crypto');
const kinds=['pc','mobile'], modes=['fill','dynamic'];
function allowed(input,choices){
 return Array.isArray(input)&&input.length<=choices.length&&new Set(input).size===input.length&&input.every(v=>choices.includes(v));
}
function validConfig({devices,roles}){
 return allowed(devices,kinds)&&allowed(roles,modes)&&Boolean(devices.length)===Boolean(roles.length);
}
function status(row,now=Date.now()){
 if(!row.worker)return '미연결';
 if(new Date(row.expires)<=now)return '인증 만료';
 if(row.state==='paused')return '일시정지';
 if(now-new Date(row.seen)>90000)return '연결 끊김';
 return ({ready:'연결됨',paused:'일시정지',idle:'작업 대기',fill:'누적 번역 중',dynamic:'Dynamic 번역 중',error:'오류'})[row.state]||'확인 필요';
}
// Current business owner only. Ambiguous ownership must never confer access.
const owners=`WITH ranked AS (SELECT shop,seller_id,seller_kind,dense_rank() over(partition by shop order by effective_at desc) AS pos
 FROM gm_shop_seller_terms WHERE effective_at<=now())
 SELECT shop,min(seller_id) AS member_id FROM ranked WHERE pos=1 GROUP BY shop
 HAVING count(*)=1 AND min(seller_kind)='business'`;
async function configure(pool,b){
 if(!validConfig(b))return false;
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const result=await db.query(`INSERT INTO gm_shop_translation(shop,member_id,devices,roles)
   SELECT shop,member_id,$3,$4 FROM (${owners}) o WHERE shop=$1 AND member_id=$2
   ON CONFLICT(shop) DO UPDATE SET member_id=excluded.member_id,devices=excluded.devices,roles=excluded.roles,changed_at=now()
   RETURNING shop`,[b.shop,b.member,b.devices,b.roles]);
  if(result.rowCount)await db.query('DELETE FROM gm_shop_translator WHERE shop=$1',[b.shop]);
  await db.query('COMMIT');
  return !!result.rowCount;
 }catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}
}
async function list(pool){
 const result=await pool.query(`SELECT o.*,g.roles,g.devices,w.device,w.worker,w.seen,w.expires,w.state,w.saved,w.last_save
 ,w.fill_saved,w.dynamic_saved,w.last_dynamic_poll,w.last_fill_poll
 FROM (${owners}) o LEFT JOIN gm_shop_translation g USING(shop,member_id)
 LEFT JOIN gm_shop_translator w ON w.shop=g.shop ORDER BY o.shop,w.device`);
 const shops=new Map();
 for(const r of result.rows){
  if(!shops.has(r.shop))shops.set(r.shop,{shop:r.shop,member:r.member_id,roles:r.roles||[],devices:r.devices||[],connections:[]});
  if(r.device)shops.get(r.shop).connections.push({device:r.device,status:status(r),seen:r.seen,saved:r.saved,last:r.last_save,
   fill:{checked:r.last_fill_poll,saved:r.fill_saved},dynamic:{checked:r.last_dynamic_poll,saved:r.dynamic_saved}});
 }
 return [...shops.values()];
}
// One language page at a time. Keep unprocessed items on the server across restarts.
async function reserve(pool,worker,fill){
 const ticket=randomUUID();
 const {rows:[row]}=await pool.query(`UPDATE gm_shop_translation_scan SET owner_id=$1,ticket=$2,due=now()+interval '45 seconds'
 WHERE lang=(SELECT lang FROM gm_shop_translation_scan WHERE due<=now() ORDER BY due,lang LIMIT 1 FOR UPDATE SKIP LOCKED)
 RETURNING *`,[worker,ticket]);
 if(!row)return null;
 let items=row.pending;
 if(!items.length){
  const page=await fill.nextPc(pool,row.cursor_data||fill.shopCursor(row.lang));
  if(page.invalid)throw Error('SCAN_CURSOR');
  items=page.items;
  const res=await pool.query(`UPDATE gm_shop_translation_scan SET cursor_data=$2,pending=$3,
   due=CASE WHEN $4 THEN now()+interval '10 minutes' WHEN $3::jsonb='[]'::jsonb THEN now() ELSE due END
   WHERE ticket=$1 AND due>now()`,[ticket,page.cursor,JSON.stringify(items),page.done]);
  if(!res.rowCount||!items.length)return null;
 }
 return {kind:'fill',ticket,lang:row.lang,text:items[0].source_text};
}
async function finish(pool,worker,b,fill){
 const {rows:[row]}=await pool.query(`UPDATE gm_shop_translation_scan SET ticket=NULL,due=now()+interval '45 seconds'
 WHERE owner_id=$1 AND ticket=$2 AND due>now() AND jsonb_array_length(pending)>0 RETURNING *`,[worker,b.ticket]);
 if(!row)return null;
 const item=row.pending[0];
 const result=b.text===item.source_text?{saved:0}:await fill.savePc(pool,{lang:row.lang,filter:'missing',items:[{...item,text:b.text}]});
 if(result.invalid)throw Error('INVALID_TRANSLATION');
 await pool.query(`UPDATE gm_shop_translation_scan SET pending=pending-0,due=now(),owner_id=NULL
 WHERE lang=$1 AND owner_id=$2 AND ticket IS NULL AND due>now()`,[row.lang,worker]);
 return result.saved;
}
module.exports={kinds,validConfig,status,owners,configure,list,reserve,finish};
