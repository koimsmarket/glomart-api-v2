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
 const {rows}=await db.query(`SELECT kind,target_id,priority
 FROM gm_shop_keyword_boost WHERE shop=$1 AND keyword=$2 AND enabled ORDER BY kind,priority NULLS LAST,created_at DESC,target_id
`,[shop,key]);
 return {items:rows.map(r=>({kind:r.kind,id:r.target_id,priority:r.priority,bonus:ranker.shopBonus()/(1+0.05*((r.priority||1)-1))}))};
}
const product=`SELECT product_uid uid,product_id id,product_name title,normal_price price
 FROM gm_product WHERE mall_code='CPKR' AND sale_status='active' AND soldout_yn='N'
 AND normal_price>0 AND last_seen_at IS NOT NULL AND thumb_origin_url LIKE 'https://%'
 AND product_id ~ '^[0-9]{5,20}$' AND item_id ~ '^[0-9]{5,20}$' AND vendor_item_id ~ '^[0-9]{5,20}$'`;
const fit=`SELECT template_id::text uid,template_id::text id,coalesce(nullif(template_title_source,''),template_title_ko) title
 FROM gm_smartfit_template WHERE visibility='public' AND is_active='T' AND coalesce(is_deleted,'F')<>'T' AND coalesce(search_visible,'T')='T'`;
const active="enabled AND starts_at<=now() AND (ends_at IS NULL OR ends_at>now())";
async function manage(pool,{shop,kind,action,uid,keyword,term,position,moveOnly,auto}){
 const display=['recommended','new'].includes(kind),key=normalize(keyword);
 if(!validShop(shop)||(!display&&!['product','smartfit'].includes(kind)))return null;
 const source=kind==='smartfit'?fit:product;
 if(action==='search'){
  const q=normalize(term);
  if(!q)return null;
  return (await pool.query(`SELECT * FROM (${source}) s WHERE id=$1 OR uid=$1 OR strpos(lower(title),$1)>0 ORDER BY title,uid LIMIT 40`,[q])).rows;
 }
 if(action==='list'){
  if(display)return (await pool.query(`SELECT product_uid uid,product_name title,thumb_origin_url image,normal_price price,position FROM gm_main_display
   LEFT JOIN gm_product USING(product_uid) WHERE shop=$1 AND market='' AND section=$2 AND ${active} ORDER BY position`,[shop,kind])).rows;
  return (await pool.query(`SELECT b.target_id uid,b.keyword,
   (SELECT title FROM (${source}) s WHERE s.id=b.target_id ORDER BY uid LIMIT 1) title
   FROM gm_shop_keyword_boost b WHERE shop=$1 AND kind=$2 AND enabled AND ($3='' OR keyword=$3)
   ORDER BY keyword,priority NULLS LAST,created_at DESC,target_id`,[shop,kind,key])).rows;
 }
 if((display&&action==='move')||!['put','remove','move'].includes(action)||typeof uid!=='string'||!uid||uid.length>200||(!display&&!key))return null;
 const db=await pool.connect(); let done=false;
 try{
  await db.query('BEGIN');
  await db.query('SELECT pg_advisory_xact_lock(hashtext($1))',[shop]);
  if(action==='move'){
   const ids=(await db.query('SELECT target_id FROM gm_shop_keyword_boost WHERE shop=$1 AND kind=$2 AND keyword=$3 AND enabled ORDER BY priority NULLS LAST,created_at DESC,target_id FOR UPDATE',[shop,kind,key])).rows.map(r=>r.target_id);
   if(!Number.isInteger(position)||position<1||position>ids.length||!ids.includes(uid))return null;
   ids.splice(position-1,0,ids.splice(ids.indexOf(uid),1)[0]);
   await db.query('UPDATE gm_shop_keyword_boost SET priority=array_position($4::text[],target_id) WHERE shop=$1 AND kind=$2 AND keyword=$3 AND enabled',[shop,kind,key,ids]);
  }else if(action==='remove'){
   if(display)await db.query("DELETE FROM gm_main_display WHERE shop=$1 AND section=$2 AND market='' AND product_uid=$3 AND "+active,[shop,kind,uid]);
   else await db.query('UPDATE gm_shop_keyword_boost SET enabled=false WHERE shop=$1 AND kind=$2 AND target_id=$3 AND keyword=$4',[shop,kind,uid,key]);
  }else{
   const item=(await db.query(`SELECT id FROM (${source}) s WHERE uid=$1`,[uid])).rows[0];
   if(!item)return null;
   if(display){

    const slots=(await db.query(`SELECT section,position,product_uid,product_id FROM gm_main_display d LEFT JOIN gm_product USING(product_uid)
     WHERE shop=$1 AND market='' AND ${active} FOR UPDATE OF d`,[shop])).rows;
    const old=slots.find(x=>x.section===kind&&x.product_uid===uid);
    if(auto)position=old?.position||[1,2,3,4,5,6,7,8,9].find(n=>!slots.some(s=>s.section===kind&&s.position===n));
    if(!Number.isInteger(position)||position<1||position>9)return null;
    if(moveOnly&&!old)return null;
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
// Operator and shop are resolved by the authenticated server, never the form.
async function fromFit(pool,member,shop,b){
 const {kind,action,template_id,keyword,position}=b;
 if(!validShop(shop)||!member)return null;
 if(action==='representative'){
  if(!['recommended','new'].includes(kind)||typeof b.pi!=='string'||!/^\d{5,20}_\d{5,20}_\d{5,20}$/.test(b.pi)||typeof b.uid!=='string')return null;
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[shop]);
   const result=await client.query(`UPDATE gm_main_display d SET product_uid=p.product_uid
    FROM gm_product old,gm_product p WHERE d.shop=$1 AND d.market='' AND d.section=$2 AND d.product_uid=$3
    AND d.enabled AND d.starts_at<=now() AND (d.ends_at IS NULL OR d.ends_at>now())
    AND old.product_uid=d.product_uid AND old.mall_code='CPKR' AND old.product_id=$4
    AND p.product_id=old.product_id AND p.item_id=$5 AND p.vendor_item_id=$6
    AND p.product_uid IN (SELECT uid FROM (${product}) active_options)
    RETURNING d.product_uid`,[shop,kind,b.uid,...b.pi.split('_')]);
   await client.query('COMMIT');
   return result.rows.length===1?result.rows:null;
  }catch(e){await client.query('ROLLBACK');throw e}
  finally{client.release()}
 }
 if(action==='profile-read'||action==='profile-save'){
  const profiles=require('../routes/builder/shop_profile');
  if(action==='profile-read')return {profile:await profiles.get(pool,shop)};
  const profile=profiles.clean(b.profile);
  if(!profile||!await profiles.save(pool,shop,profile,b.revision))return null;
  return profile;
 }
 if(['detail-state','detail-put','detail-remove'].includes(action)){
  if(typeof b.pi!=='string'||!/^\d{5,20}_\d{5,20}_\d{5,20}$/.test(b.pi))return null;
  const ids=b.pi.split('_');
  const hit=await pool.query("SELECT product_uid FROM gm_product WHERE mall_code='CPKR' AND product_id=$1 AND item_id=$2 AND vendor_item_id=$3 LIMIT 2",ids);
  if(hit.rows.length!==1)return null;
  const uid=hit.rows[0].product_uid;
  if(action==='detail-state'){
   const slots=(await pool.query("SELECT section,position,product_uid FROM gm_main_display WHERE shop=$1 AND market='' AND "+active,[shop])).rows;
   const keywords=(await pool.query("SELECT keyword FROM gm_shop_keyword_boost WHERE shop=$1 AND kind='product' AND enabled AND target_id=$2 ORDER BY keyword",[shop,ids[0]])).rows;
   return {slots:slots.map(s=>({kind:s.section,position:s.position,mine:s.product_uid===uid})),keywords:keywords.map(k=>k.keyword)};
  }
  if(!['recommended','new','product'].includes(kind))return null;
  const remove=action==='detail-remove';
  return manage(pool,{shop,kind,keyword,action:remove?'remove':'put',uid:remove&&kind==='product'?ids[0]:uid,auto: true});
 }
 if(action==='move'&&['product','smartfit'].includes(kind))
  return manage(pool,{shop,kind,keyword,action:'move',uid:b.uid,position});
 if(action==='list'||action==='remove')return manage(pool,{...b,shop});
 if(action==='move'&&['recommended','new'].includes(kind))
  return manage(pool,{shop,kind,action:'put',uid:b.uid,position,moveOnly:true});
 if(action!=='fit'||!Number.isSafeInteger(template_id)||template_id<1)return null;
 const template=await pool.query(`SELECT 1 FROM gm_smartfit_template t WHERE t.template_id=$1
  AND t.is_active='T' AND coalesce(t.is_deleted,'F')<>'T'
  AND (t.creator_member_id=$2 OR EXISTS(SELECT 1 FROM gm_smartfit_collection c
   WHERE c.template_id=t.template_id AND c.member_id=$2 AND c.is_active='T' AND coalesce(c.is_deleted,'F')<>'T'))`,[template_id,member]);
 if(!template.rows.length)return null;
 let uid=String(template_id);
 if(kind!=='smartfit'){
  if(typeof b.pi!=='string'||!b.pi||b.pi.length>180)return null;
  const hit=await pool.query(`SELECT p.product_uid FROM gm_smartfit_item i JOIN gm_product p ON p.mall_code=i.mall_code
   AND p.product_id=split_part($2,'_',1)
   WHERE i.template_id=$1 AND i.mall_code='CPKR' AND i.pi_ii_vi IN ($2,'CPKR_'||$2)
   AND coalesce(to_jsonb(i)->>'is_active','T')='T' AND coalesce(to_jsonb(i)->>'is_deleted','F')<>'T'
   GROUP BY p.product_uid LIMIT 2`,[template_id,b.pi]);
  if(hit.rows.length!==1)return null;
  uid=hit.rows[0].product_uid;
 }
 return manage(pool,{shop,kind,action:'put',uid,keyword,position});
}
module.exports={manage,boosts,normalize,fromFit};
