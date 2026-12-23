'use strict';
const ranker=require('./GM_SEARCH_RANKER');
const validShop=s=>typeof s==='string'&&/^AG\d{6,16}$/.test(s);
function normalize(s){
 if(typeof s!=='string')return '';
 const k=s.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
 return k.length<=80&&!/[\x00-\x1F]/.test(k)?k:'';
}
async function boosts(db,{shop,keyword}){
 const key=normalize(keyword);
 if(!validShop(shop)||!key)return null;
 const {rows}=await db.query(`SELECT kind,target_id
 FROM gm_shop_keyword_boost WHERE shop=$1 AND keyword=$2 AND enabled
`,[shop,key]);
 return {items:rows.map(r=>({kind:r.kind,id:r.target_id,bonus:ranker.shopBonus()}))};
}
const product=`SELECT product_uid uid,product_id id,product_name title,normal_price price
 FROM gm_product WHERE mall_code='CPKR' AND sale_status='active' AND soldout_yn='N'
 AND normal_price>0 AND last_seen_at IS NOT NULL AND thumb_origin_url LIKE 'https://%'
 AND product_id ~ '^[0-9]{5,20}$' AND item_id ~ '^[0-9]{5,20}$' AND vendor_item_id ~ '^[0-9]{5,20}$'`;
const fit=`SELECT template_id::text uid,template_id::text id,coalesce(nullif(template_title_source,''),template_title_ko) title
 FROM gm_smartfit_template WHERE visibility='public' AND is_active='T' AND coalesce(is_deleted,'F')<>'T' AND coalesce(search_visible,'T')='T'`;
const active="enabled AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now())";
async function manage(pool,{shop,kind,action,uid,keyword,term,position}){
 const display=['recommended','new'].includes(kind),key=normalize(keyword);
 if(!validShop(shop)||(!display&&!['product','smartfit'].includes(kind)))return null;
 const source=kind==='smartfit'?fit:product;
 if(action==='search'){
  const q=normalize(term);
  if(!q)return null;
  return (await pool.query(`SELECT * FROM (${source}) s WHERE id=$1 OR uid=$1 OR strpos(lower(title),$1)>0 ORDER BY title,uid LIMIT 40`,[q])).rows;
 }
 if(action==='list'){
  if(display)return (await pool.query(`SELECT product_uid uid,product_name title,position FROM gm_main_display
   LEFT JOIN gm_product USING(product_uid) WHERE shop=$1 AND market='' AND section=$2 AND ${active} ORDER BY position`,[shop,kind])).rows;
  return (await pool.query(`SELECT b.target_id uid,b.keyword,
   (SELECT title FROM (${source}) s WHERE s.id=b.target_id ORDER BY uid LIMIT 1) title
   FROM gm_shop_keyword_boost b WHERE shop=$1 AND kind=$2 AND enabled AND ($3='' OR keyword=$3)
   ORDER BY created_at DESC LIMIT 100`,[shop,kind,key])).rows;
 }
 if(!['put','remove'].includes(action)||typeof uid!=='string'||!uid||uid.length>200||(!display&&!key))return null;
 const db=await pool.connect(); let done=false;
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[shop]);
  if(action==='remove'){
   if(display)await db.query("DELETE FROM gm_main_display WHERE shop=$1 AND section=$2 AND market='' AND product_uid=$3 AND "+active,[shop,kind,uid]);
   else await db.query('UPDATE gm_shop_keyword_boost SET enabled=false WHERE shop=$1 AND kind=$2 AND target_id=$3 AND keyword=$4',[shop,kind,uid,key]);
  }else{
   const item=(await db.query(`SELECT id FROM (${source}) s WHERE uid=$1`,[uid])).rows[0];
   if(!item)return null;
   if(display){
    if(!Number.isInteger(position)||position<1||position>9)return null;
    const slots=(await db.query(`SELECT section,position,product_uid,product_id FROM gm_main_display d LEFT JOIN gm_product USING(product_uid)
     WHERE shop=$1 AND market='' AND ${active} FOR UPDATE OF d`,[shop])).rows;
    const old=slots.find(x=>x.section===kind&&x.product_uid===uid);
    const dest=slots.find(x=>x.section===kind&&x.position===position);
    if(slots.some(x=>x!==old&&x.product_id===item.id)||(!old&&dest))return null;
    if(dest&&dest!==old)await db.query("UPDATE gm_main_display SET position=$4 WHERE shop=$1 AND section=$2 AND market='' AND product_uid=$3",[shop,kind,dest.product_uid,old.position]);
    if(old)await db.query("UPDATE gm_main_display SET position=$4 WHERE shop=$1 AND section=$2 AND market='' AND product_uid=$3",[shop,kind,uid,position]);
    else if(!(await db.query("INSERT INTO gm_main_display(shop,section,product_uid,position) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING position",[shop,kind,uid,position])).rows.length)return null;
   }else{
    await db.query(`INSERT INTO gm_shop_keyword_boost(shop,kind,target_id,keyword) VALUES($1,$2,$3,$4)
     ON CONFLICT(shop,keyword,kind,target_id) DO UPDATE SET enabled=true`,[shop,kind,item.id,key]);
   }
  }
  await db.query('COMMIT'); done=true;
  return [];
 }finally{try{if(!done)await db.query('ROLLBACK');}finally{db.release();}}
}
module.exports={manage,boosts,normalize};
