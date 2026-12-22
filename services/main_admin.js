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
 if(action==='search')return search(db,params,lang,b);
 if(action!=='list'){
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
 const result=await db.query(`WITH candidates AS (
  SELECT product_uid,sum(recent_count) AS recent,sum(detail_count) AS total
  FROM gm_main_candidates WHERE ($1='' OR market=$1) AND ($2='' OR shop=$2)
  GROUP BY product_uid
 ), exposures AS (
  SELECT product_uid,sum(exposure_count) AS exposures FROM gm_product_view_yearly
  WHERE ($1='' OR market=$1) AND ($2='' OR shop=$2) GROUP BY product_uid
 ), assigned AS (
  SELECT * FROM gm_main_display WHERE market=$1 AND shop=$2 AND section=$3
 ), found AS (SELECT product_uid,NULL::text AS localized FROM candidates FULL JOIN exposures USING(product_uid) FULL JOIN assigned USING(product_uid))
 SELECT product_uid,found.localized,p.product_name,p.normal_price,p.last_seen_at,p.sale_status,p.soldout_yn,
 a.position,a.enabled,c.recent,c.total,e.exposures FROM found LEFT JOIN candidates c USING(product_uid) LEFT JOIN exposures e USING(product_uid) LEFT JOIN assigned a USING(product_uid)
 JOIN gm_product p USING(product_uid)
 ORDER BY a.position NULLS LAST,c.recent DESC NULLS LAST,c.total DESC NULLS LAST,product_uid LIMIT 300`,params);
 return result.rows;
}
async function search(db,params,lang,b){
 const term=typeof b.term==='string'?b.term.trim():'';
 const category=b.category??'';
 const offset=b.offset??0;
 if(typeof category!=='string'||(!term&&!category)||term.length>80||
    !Number.isSafeInteger(offset)||offset<0||offset>10000000)return null;
 const filters=["p.mall_code='CPKR'"];
 const bind=value=>{params.push(value);return '$'+params.length;};
 if(category){
  if(!/^[A-Z0-9]{2}-\d{2}-\d{3}-\d{4}-\d{4}(?:-\d{4})?$/.test(category))return null;
  // Same segment boundaries as the hamburger menu. A product can have several codes.
  const stem=category.replace(/(?:-0+)+$/,'');
  filters.push("strpos('|'||p.glomart_code||'|',"+bind('|'+stem+(stem===category?'|':'-'))+")>0");
 }
 const key=bind(term);
 const col=lang||'ko';
 const translated=term&&(b.mode==='translated'||b.mode==null);
 if(term){
  const tests=['p.product_id='+key,'p.product_uid='+key,
   "strpos(lower(replace(p.product_name,' ','')),lower(replace("+key+",' ','')))>0"];
  if(b.mode==='keyword')tests.push("strpos(lower(replace(p.keyword,' ','')),lower(replace("+key+",' ','')))>0");
  if(translated)tests.push("strpos(lower(replace(tr."+col+",' ','')),lower(replace("+key+",' ','')))>0");
  filters.push('('+tests.join(' OR ')+')');
 }
 const skip=bind(offset);
 const limit=b.paged===true?51:300;
 // Limit before joining translated labels and counting visits. The fast path
 // does not read the translation table for every product.
 const sql=`WITH page AS MATERIALIZED (
   SELECT p.product_uid,p.product_id,p.product_name,p.normal_price,p.last_seen_at,p.sale_status,p.soldout_yn,
    (p.product_id=${key} OR p.product_uid=${key}) AS exact_match,
    (p.sale_status='active' AND p.soldout_yn='N') AS available
   FROM gm_product p
   ${translated?"LEFT JOIN gm_product_translation tr ON tr.mall_code=p.mall_code AND tr.product_id=p.product_id":""}
   WHERE ${filters.join(' AND ')}
   ORDER BY exact_match DESC NULLS LAST,available DESC NULLS LAST,p.last_seen_at DESC NULLS LAST,p.product_uid
   LIMIT ${limit} OFFSET ${skip}
 ), visits AS (
   SELECT product_uid,sum(recent_count) AS recent,sum(detail_count) AS total
   FROM gm_main_candidates JOIN page USING(product_uid)
   WHERE ($1='' OR market=$1) AND ($2='' OR shop=$2) GROUP BY product_uid
 ), views AS (
   SELECT product_uid,sum(exposure_count) AS exposures
   FROM gm_product_view_yearly JOIN page USING(product_uid)
   WHERE ($1='' OR market=$1) AND ($2='' OR shop=$2) GROUP BY product_uid
 )
 SELECT p.product_uid,p.product_name,p.normal_price,p.last_seen_at,p.sale_status,p.soldout_yn,
 t.${col} AS localized,a.position,a.enabled,c.recent,c.total,e.exposures
 FROM page p LEFT JOIN visits c USING(product_uid) LEFT JOIN views e USING(product_uid)
 LEFT JOIN gm_main_display a ON a.product_uid=p.product_uid AND a.market=$1 AND a.shop=$2 AND a.section=$3
 LEFT JOIN gm_product_translation t ON t.mall_code='CPKR' AND t.product_id=p.product_id
 ORDER BY p.exact_match DESC NULLS LAST,p.available DESC NULLS LAST,p.last_seen_at DESC NULLS LAST,p.product_uid`;
 return (await db.query(sql,params)).rows;
}
module.exports=manage;