'use strict';
const {dbFrom,ok,fail}=require('./core/common');
const path='/api/gm/builder/dispatch-modes';
const shops=`SELECT shop,string_agg(DISTINCT member, ', ' ORDER BY member) AS members FROM (
 SELECT shop,member_id AS member FROM gm_dispatch_grant WHERE enabled
 UNION SELECT shop,owner_id FROM gm_biz_shop
 UNION SELECT shop,seller_id FROM gm_shop_seller_terms WHERE effective_at<=now()
) src WHERE shop ~ '^AG[0-9]{6,16}$' GROUP BY shop`;
const valid=m=>m==='foreground'||m==='background';
async function read(db){
 const r=await db.query(`WITH shops AS (${shops})
 SELECT (SELECT config_value FROM gm_runtime_config WHERE enabled AND config_key='dispatch_night') AS night,d.config_value AS base,s.shop,s.members,c.config_value AS mode
 FROM (SELECT 1) x LEFT JOIN shops s ON TRUE
 LEFT JOIN gm_runtime_config d ON d.config_key='dispatch_execution_mode' AND d.enabled
 LEFT JOIN gm_runtime_config c ON c.config_key='dispatch_mode_'||lower(s.shop) AND c.enabled
 ORDER BY s.shop`);
 return {night:r.rows[0]?.night||'02:00-06:00',base:r.rows[0]?.base==='background'?'background':'foreground',
  shops:r.rows.filter(x=>x.shop).map(({shop,members,mode})=>({shop,members,mode:valid(mode)?mode:'inherit'}))};
}
async function save(db,{base,ids=[],mode,night}){
 if(night!==undefined&&(typeof night!=='string'||!/^(?:[01]\d|2[0-3]):[0-5]\d-(?:[01]\d|2[0-3]):[0-5]\d$/.test(night)||night.slice(0,5)===night.slice(6)))return false;
 if(!Array.isArray(ids)||ids.length>1000||new Set(ids).size!==ids.length||
    ids.some(x=>typeof x!=='string'||!/^AG[0-9]{6,16}$/.test(x))||
    (base!==undefined&&!valid(base))||(!ids.length&&base===undefined&&night===undefined)||
    (ids.length&&!valid(mode)&&mode!=='inherit'))return false;
 const r=await db.query(`WITH shops AS (${shops}), changes AS (
 SELECT 'dispatch_mode_'||lower(shop) AS k,$2::text AS v FROM shops WHERE shop=ANY($1::text[])
 UNION ALL SELECT 'dispatch_night',$5::text WHERE $5::text IS NOT NULL
 UNION ALL SELECT 'dispatch_execution_mode',$3::text WHERE $3::text IS NOT NULL
 )
 INSERT INTO gm_runtime_config(config_key,config_value,value_type,category,mode,enabled,description,updated_at)
 SELECT k,v,'STRING','SYSTEM','FIXED',v<>'inherit','사업자 앱 발주 방식',now() FROM changes
 WHERE (SELECT count(*) FROM changes)=$4 ORDER BY k
 ON CONFLICT(config_key) DO UPDATE SET config_value=EXCLUDED.config_value,enabled=EXCLUDED.enabled,updated_at=now() RETURNING config_key`,
 [ids,mode??null,base??null,ids.length+Number(base!==undefined)+Number(night!==undefined),night??null]);
 return r.rows.length>0;
}
module.exports=router=>{
 router.get(path,async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{ok(res,await read(dbFrom(req)));}catch{fail(res,503,'SHOP_LIST_UNAVAILABLE');}
 });
 router.post(path,async(req,res)=>{
  if(res.get('X-GM-Builder-Reauth')!=='verified')return fail(res,403,'BUILDER_REAUTH_REQUIRED');
  if(!req.is('application/json'))return fail(res,400,'JSON_REQUIRED');
  try{if(!await save(dbFrom(req),req.body||{}))return fail(res,400,'INVALID_SHOP_MODE');
   ok(res,{});}catch{fail(res,503,'SAVE_FAILED');}
 });
};
module.exports.read=read;module.exports.save=save;
