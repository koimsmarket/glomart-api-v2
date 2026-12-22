'use strict';
const {context}=require('./main_display');
async function manage(db,b){
 const {market,shop,section,action,uid,position}=b;
 if(typeof market!=='string'||!/^([A-Z]{2})?$/.test(market)||typeof shop!=='string'||!/^[A-Za-z0-9_-]{0,64}$/.test(shop))return null;
 if(!['recommended','new'].includes(section)||!['list','search','show','hide','reset'].includes(action))return null;
 const params=[market,shop,section];
 const lang=b.lang||'';
 // Only canonical language codes from the storefront map are SQL identifiers.
 const scope=context({lang});
 if(lang&&(typeof lang!=='string'||scope?.lang!==lang||scope.market!==market))return null;
 if(action==='search'){
  const term=typeof b.term==='string'?b.term.trim():'';
  if(!term||term.length>80)return null;
  params.push(term);
 }
 if(action!=='list'&&action!=='search'){
  if(typeof uid!=='string'||!uid||uid.length>200||!Number.isInteger(position)||position<0||position>99999)return null;
  if(action==='show'&&b.lang!==undefined&&(position<1||position>9))return null;
  if(action==='show'&&b.lang!==undefined){
   const conflict=await db.query(`
    SELECT 1 FROM gm_main_display WHERE market=$1 AND shop=$2 AND section=$3
    AND product_uid<>$4 AND position=$5 AND enabled AND starts_at<=now()
    AND (ends_at IS NULL OR ends_at>now()) LIMIT 1`,[...params,uid,position]);
   if(conflict.rows.length)throw Object.assign(new Error('Position occupied'),{code:'GM_POSITION_TAKEN'});
  }
  if(action==='reset'){
   await db.query('DELETE FROM gm_main_display WHERE market=$1 AND shop=$2 AND section=$3 AND product_uid=$4',[...params,uid]);
  }else{
   const result=await db.query(`
    INSERT INTO gm_main_display(market,shop,section,product_uid,position,enabled)
    SELECT $1,$2,$3,product_uid,$5,$6 FROM gm_product WHERE product_uid=$4 AND mall_code='CPKR'
    AND ($6=false OR (sale_status='active' AND soldout_yn='N' AND normal_price>0
      AND last_seen_at IS NOT NULL AND thumb_origin_url LIKE 'https://%'
      AND product_id ~ '^[0-9]{5,20}$' AND item_id ~ '^[0-9]{5,20}$' AND vendor_item_id ~ '^[0-9]{5,20}$'))
    ON CONFLICT (shop,market,section,product_uid) DO UPDATE SET position=excluded.position,
    enabled=excluded.enabled,starts_at=now(),ends_at=null RETURNING product_uid`,[...params,uid,position,action==='show']);
   if(!result.rows.length)return null;
  }
 }
 const searching=action==='search';
 const products=searching?`SELECT p.product_uid, t.${lang||'ko'} AS localized
  FROM gm_product p LEFT JOIN gm_product_translation t
    ON t.mall_code=p.mall_code AND t.product_id=p.product_id
  WHERE p.mall_code='CPKR' AND (p.product_id=$4 OR p.product_uid=$4
    OR strpos(lower(replace(p.product_name,' ','')),lower(replace($4,' ','')))>0
    OR strpos(lower(t.${lang||'ko'}),lower($4))>0)
  ORDER BY (p.product_id=$4 OR p.product_uid=$4) DESC,
    (p.sale_status='active' AND p.soldout_yn='N') DESC NULLS LAST,p.last_seen_at DESC NULLS LAST,p.product_uid LIMIT 300`
  :`SELECT product_uid,NULL::text AS localized FROM candidates FULL JOIN exposures USING(product_uid) FULL JOIN assigned USING(product_uid)`;
 const result=await db.query(`WITH candidates AS (
  SELECT product_uid,sum(recent_count) AS recent,sum(detail_count) AS total
  FROM gm_main_candidates WHERE ($1='' OR market=$1) AND ($2='' OR shop=$2)
  GROUP BY product_uid
 ), exposures AS (
  SELECT product_uid,sum(exposure_count) AS exposures FROM gm_product_view_yearly
  WHERE ($1='' OR market=$1) AND ($2='' OR shop=$2) GROUP BY product_uid
 ), assigned AS (
  SELECT * FROM gm_main_display WHERE market=$1 AND shop=$2 AND section=$3
 ), found AS (${products})
 SELECT product_uid,found.localized,p.product_name,p.normal_price,p.last_seen_at,p.sale_status,p.soldout_yn,
 a.position,a.enabled,c.recent,c.total,e.exposures FROM found LEFT JOIN candidates c USING(product_uid) LEFT JOIN exposures e USING(product_uid) LEFT JOIN assigned a USING(product_uid)
 JOIN gm_product p USING(product_uid)
 ORDER BY ${searching?"(p.product_id=$4 OR p.product_uid=$4) DESC, (p.sale_status='active' AND p.soldout_yn='N') DESC NULLS LAST, p.last_seen_at DESC NULLS LAST,":''} a.position NULLS LAST,c.recent DESC NULLS LAST,c.total DESC NULLS LAST,product_uid LIMIT 300`,params);
 return result.rows;
}
module.exports=manage;