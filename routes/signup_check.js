'use strict';
// Registration only. Never trust an "exclude myself" ID supplied by the browser.
const sources=new Set(['https://m.glomart.kr','https://glomart.kr','https://www.glomart.kr',
  'https://port-0-glomart-life-api-mss6kcqn688f1333.sel3.cloudtype.app']);
function inputs(body){
  if(!body || !['id','email','both'].includes(body.check))return null;
  const values={};
  if(body.check!=='email'){
    if(typeof body.id!=='string'|| !/^[a-z][a-z0-9]{3,9}$/.test(body.id))return null;
    values.id=body.id;
  }
  if(body.check!=='id'){
    if(typeof body.email!=='string'||body.email.length>180|| !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(body.email))return null;
    values.email=body.email.toLowerCase();
  }
  return values;
}
// Local directory only. Cafe24 validates its own form.
async function check(values,pool){
  const local=await pool.query({text:`SELECT
      EXISTS(SELECT 1 FROM gm_member WHERE lower(trim(member_id))=$1 OR lower(trim(cafe24_member_id))=$1) AS id,
      EXISTS(SELECT 1 FROM gm_member WHERE lower(trim(email))=$2) AS email`,
      values:[values.id||null,values.email||null],query_timeout:3500});
  const available={};
  for(const k of Object.keys(values)){
    if(typeof local.rows[0][k]!=="boolean")throw Error("INCOMPLETE");
    available[k]=!local.rows[0][k];
  }
  return available;
}
async function glomartId(id,request){
  const response=await request('https://m.glomart.kr/exec/front/Member/CheckId',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(4000),
    body:new URLSearchParams({member_id:id,Country:'ko_KR'})
  });
  if(!response.ok)throw Error('CHECK_UNAVAILABLE');
  const data=await response.json();
  if(!data||data.captcha_required||typeof data.passed!=='boolean')throw Error('CHECK_UNAVAILABLE');
  return data.passed;
}
function handler(pool,request=globalThis.fetch){
  const quota=new Map();
  let minute=0,total=0;
  return async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    if(!sources.has(req.get('origin'))||!req.is('application/json'))return res.status(403).json({ok:false});
    const values=inputs(req.body);
    if(!values)return res.status(400).json({ok:false});
    const now=Math.floor(Date.now()/60000);
    if(now!==minute){minute=now;quota.clear();total=0}
    const used=quota.get(req.ip)||0;
    if(used>=30||total>=240)return res.status(429).json({ok:false});
    quota.set(req.ip,used+1);total++;
    try{
      const available=await check(values,pool);
      const cross=values.id && req.body.scope==='guppy-glomart';
      if(cross && available.id)available.id=await glomartId(values.id,request);
      return res.json({ok:true,scope:cross?'guppy-glomart':'local',available});
    }
    catch{return res.status(503).json({ok:false,error:'CHECK_UNAVAILABLE'})}
  };
}
module.exports={inputs,check,handler};
