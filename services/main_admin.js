'use strict';
async function manage(db,b){
 const {market,shop,section,action,uid,position}=b;
 if(typeof market!=='string'||!/^([A-Z]{2})?$/.test(market)||typeof shop!=='string'||!/^[A-Za-z0-9_-]{0,64}$/.test(shop))return null;
 if(!['recommended','new'].includes(section)||!['list','show','hide','reset'].includes(action))return null;
 const params=[market,shop,section];
 if(action!=='list'){
  if(typeof uid!=='string'||!uid||uid.length>200||!Number.isInteger(position)||position<0||position>99999)return null;
  if(action==='reset'){
   await db.query('DELETE FROM gm_main_display WHERE market=$1 AND shop=$2 AND section=$3 AND product_uid=$4',[...params,uid]);
  }else{
   const result=await db.query(`
    INSERT INTO gm_main_display(market,shop,section,product_uid,position,enabled)
    SELECT $1,$2,$3,product_uid,$5,$6 FROM gm_product WHERE product_uid=$4 AND mall_code='CPKR'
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
 )
 SELECT product_uid,p.product_name,p.normal_price,p.last_seen_at,p.sale_status,p.soldout_yn,
 a.position,a.enabled,c.recent,c.total,e.exposures FROM candidates c FULL JOIN exposures e USING(product_uid) FULL JOIN assigned a USING(product_uid)
 JOIN gm_product p USING(product_uid)
 ORDER BY a.position NULLS LAST,c.recent DESC NULLS LAST,c.total DESC NULLS LAST,product_uid LIMIT 300`,params);
 return result.rows;
}
module.exports=manage;