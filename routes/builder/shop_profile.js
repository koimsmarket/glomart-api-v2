'use strict';
const {dbFrom,ok,fail}=require('./core/common');
const modes=require('./dispatch_modes');
const {randomUUID}=require('node:crypto');
const path='/api/gm/builder/shop-profile';
const langs='ko en zh vi ja tw th uz ne km id tl mn my kk si ru bn ur lo hi tr fa es fr'.split(' ');
const valid=shop=>typeof shop==='string'&&/^AG\d{6,16}$/.test(shop);
const key=shop=>'shop_profile_'+shop.toLowerCase();
function clean(raw){
 if(!raw||!langs.includes(raw.source))return null;
 const rows={};
 for(const lang of langs){
  const row=raw.rows?.[lang];
  if(!row||typeof row.manual!=='boolean')return null;
  const out={manual:lang!==raw.source&&row.manual};
  for(const [field,max] of Object.entries(lang===raw.source?{name:80,brief:80,detail:1000}:{name:200,brief:300,detail:4000})){
   const value=row[field];
   if(typeof value!=='string'||!value.trim()||value.length>max||/[\x00-\x08\x0b\x0c\x0e-\x1f<>\u202a-\u202e\u2066-\u2069]/u.test(value)||field!=='detail'&&/[\r\n]/.test(value))return null;
   out[field]=value.trim();
  }
  rows[lang]=out;
 }
 return {source:raw.source,rows,revision:randomUUID()};
}
async function get(db,shop){
 const r=await db.query('SELECT config_value FROM gm_runtime_config WHERE config_key=$1 AND enabled',[key(shop)]);
 return r.rows.length?JSON.parse(r.rows[0].config_value):null;
}
async function save(db,shop,profile,revision){
 const args=[key(shop),JSON.stringify(profile)];
 const sql=revision?
 "UPDATE gm_runtime_config SET config_value=$2,updated_at=now() WHERE config_key=$1 AND config_value::jsonb->>'revision'=$3 RETURNING config_key":
 "INSERT INTO gm_runtime_config(config_key,config_value,value_type,category,mode,enabled,description,updated_at) VALUES($1,$2,'JSON','SYSTEM','FIXED',true,'샵 다국어 소개',now()) ON CONFLICT DO NOTHING RETURNING config_key";
 if(revision)args.push(revision);
 return (await db.query(sql,args)).rows.length===1;
}
module.exports=router=>{
 router.get('/api/gm/main/shop-profile',async(req,res)=>{
  const {shop,lang}=req.query;
  if(!valid(shop)||!langs.includes(lang))return res.sendStatus(400);
  res.set('Cache-Control','no-store');
  try{
   const p=await get(dbFrom(req),shop);
   if(!p)return res.json({profile:null});
   const {name,brief,detail}=p.rows[lang]||p.rows.en||p.rows.ko;
   res.json({profile:{shop,lang,name,brief,detail,revision:p.revision}});
  }catch{res.sendStatus(503)}
 });
 router.get(path,async(req,res)=>{
  res.set('Cache-Control','no-store');
  try{
   const db=dbFrom(req),{shops}=await modes.read(db);
   if(!req.query.shop)return ok(res,{shops:shops.map(({shop,members})=>({shop,members}))});
   if(!shops.some(s=>s.shop===req.query.shop))return res.sendStatus(404);
   ok(res,{profile:await get(db,req.query.shop)});
  }catch{fail(res,503,'SHOP_READ_FAILED')}
 });
 router.post(path,async(req,res)=>{
  if(res.get('X-GM-Builder-Reauth')!=='verified')return res.sendStatus(403);
  const {shop,revision}=req.body||{},profile=clean(req.body);
  if(!req.is('application/json')||!valid(shop)||!profile)return fail(res,400,'INVALID_PROFILE');
  try{
   const db=dbFrom(req);
   if(!(await modes.read(db)).shops.some(r=>r.shop===shop))return res.sendStatus(404);
   if(!await save(db,shop,profile,revision))return fail(res,409,'STALE_PROFILE');
   ok(res,{profile});
  }catch{fail(res,503,'SHOP_SAVE_FAILED')}
 });
};
module.exports.clean=clean;module.exports.langs=langs;module.exports.get=get;module.exports.save=save;
