'use strict';
// Admin starts a fixed job. The tab can only continue that job; never dispatch an arbitrary URL.
const {randomBytes,createHash}=require('node:crypto');
const hash=value=>createHash('sha256').update(value).digest('hex');
const denied=()=>{throw Object.assign(new Error('RUN_SCOPE_DENIED'),{runDenied:true})};
const table='public.builder_run_tickets';
const fill=()=>require('../../services/product/i18n_fill');
function scope(input,languages) {
  const {type,kind,lang,priority,filters,workerId,count}=input||{};
  if(type==='dictionary'||type==='category')return {type};
  if(type==='export'){
    const tables=input.tables;
    if(!Array.isArray(tables)||!tables.length||tables.length>500||!tables.every(t=>
        typeof t==='string'&&t.length<=100&&/^(readonly:)?[a-zA-Z0-9_]+$/.test(t)&&
        !['readonly:gm_builder_runs','__proto__','constructor','prototype'].includes(t)&&
        require('./download').exportTableSpec(t)?.table))denied();
    return {type,tables:[...new Set(tables)]};
  }
  if(type==='smartfit' && ['space','template'].includes(kind))return {type,kind};
  if(type==='dynamic' && typeof workerId==='string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(workerId)
      && Number.isInteger(count)&&count>=1&&count<=30)return {type,workerId,count};
  if(type==='continuous')return {type,filters:['missing'],languages};
  if(type==='product'&&[1,2].includes(priority)&&Array.isArray(filters)&&filters.length&&filters.length<=3&&
     filters.every(f=>['missing','refresh','offline'].includes(f))){
    const group=priority===1?languages.slice(0,9):languages.slice(9);
    if(lang!=null&&!group.includes(lang))denied();
    return {type,priority,filters,languages:lang?[lang]:group,lang:lang??null};
  }
  denied();
}
function productKey(item,lang,filter){
  return hash(JSON.stringify([lang,filter,item.type,item.mall_code,item.code,item.source_text]));
}
function smartKey(item,field,lang,source){
  return hash(JSON.stringify([item.id,item.sourceLang,field,lang,source]));
}
function allowedBatch(job,page){
  if(job.type==='smartfit')return page.items.flatMap(i=>Object.entries(i.fields).flatMap(
    ([key,f])=>f.missing.map(lang=>smartKey(i,key,lang,f.text))));
  return page.items.flatMap(i=>i.missing.map(lang=>productKey(i,lang,page.filter)));
}
function validate(job,step,b,batch){
  if(['category','dictionary'].includes(job.type)){
    if(!['next','save'].includes(step))denied();
    return;
  }
  if(job.type==='export'){
    if(step!=='csv'||!job.tables.includes(b.table))denied();
    return;
  }
  if(job.type==='dynamic'){
    if(!['claim','settle','heartbeat','release'].includes(step)||b.workerId!==job.workerId||
       (step==='claim'&&b.count!==job.count))denied();
    return;
  }
  if(job.type==='smartfit'){
    if(b.kind!==job.kind)denied();
    if(step==='next')return;
    if(step!=='save'||!b.fields||!Object.entries(b.fields).every(([k,v])=>
      batch.includes(smartKey(b,k,b.lang,v?.source))))denied();
    return;
  }
  if(!['product','continuous'].includes(job.type))denied();
  if(step==='status')return;
  if(step==='next'){
    const c=b.cursor;
    if(!c||!Array.isArray(c.filters)||!c.filters.length||!c.filters.every(f=>job.filters.includes(f)))denied();
    if(job.type==='continuous'?(!job.languages.includes(c.lang)||c.priority!==(job.languages.indexOf(c.lang)<9?1:2)):
       (c.priority!==job.priority||(c.lang??null)!==job.lang))denied();
    return;
  }
  // A single lookahead may overlap saves. Both lists come exclusively
  // from server lookups. A save must fit entirely within one page.
  if(step==='save'&&batch?.prior&&Array.isArray(b.items)){
    const keys=b.items.map(i=>i&&productKey(i,b.lang,b.filter));
    batch=[batch.current,batch.prior].find(set=>Array.isArray(set)&&keys.every(k=>set.includes(k)));
  }
  if(step!=='save'||!Array.isArray(batch)||!job.languages.includes(b.lang)||!job.filters.includes(b.filter)||
     !Array.isArray(b.items)||!b.items.length||b.items.length>100||
     !b.items.every(i=>i&&batch.includes(productKey(i,b.lang,b.filter))))denied();
}
function failure(res,e){
  if(e.runDenied)return res.status(403).json({ok:false,error:'RUN_SCOPE_DENIED'});
  if(e.message==='FULL_SCAN_REQUIRED')return res.status(409).json({ok:false,error:'FULL_SCAN_REQUIRED'});
  console.warn('[GM_BUILDER_RUN]',e.code||e.name);
  // A missing relation requires operator intervention. Retrying a 503 cannot fix it.
  if(e.code==='42P01')return res.status(409).json({ok:false,error:'RUN_MIGRATION_REQUIRED'});
  return res.status(503).json({ok:false,error:'RUN_UNAVAILABLE'});
}
async function start(req,res){
  res.set('Cache-Control','no-store');
  try{
    const languages=fill().scanLanguages;
    if(req.body?.type==='product-group'){
      const {langs,filters}=req.body;
      if(!Array.isArray(langs)||!langs.length||langs.length>languages.length||
         new Set(langs).size!==langs.length||!langs.every(l=>languages.includes(l)))denied();
      const tickets={},params=[];
      const values=langs.map((lang,i)=>{
        const priority=languages.indexOf(lang)<9?1:2;
        const job=scope({type:'product',priority,lang,filters},languages);
        const token=randomBytes(32).toString('hex');
        tickets[lang]=token;
        params.push(hash(token),JSON.stringify(job));
        return '($'+(2*i+1)+',$'+(2*i+2)+')';
      });
      const pool=req.app.locals.pool;
      await pool.query("DELETE FROM "+table+" WHERE last_used <= now()-interval '24 hours'");
      await pool.query('INSERT INTO '+table+' (token_hash,scope) VALUES '+values.join(','),params);
      return res.json({ok:true,tickets});
    }
    const job=scope(req.body,languages);
    const token=randomBytes(32).toString('hex'),db=req.app.locals.pool;
    await db.query("DELETE FROM "+table+" WHERE last_used <= now()-interval '24 hours'");
    await db.query('INSERT INTO '+table+' (token_hash,scope) VALUES ($1,$2)',[hash(token),JSON.stringify(job)]);
    res.json({ok:true,token});
  }catch(e){failure(res,e)}
}
// A partial page stays on the authorized ticket. Only the opaque continuation
// travels to the browser. Never accept candidate rows supplied by the client.
async function productPage(service,db,job,b,previous){
  const pack=b.pack100===true&&b.cursor.fillPhrases===true;
  let cursor={...b.cursor,packChars:pack&&b.packChars===true,gmTags:pack&&b.packChars===true&&b.gmTags===true},carry=pack?[]:null;
  // Never retain an older lookahead recursively, even on sparse scans.
  const prior=b.continuation?previous?.prior:b.prefetch===true&&pack?
    (Array.isArray(previous)?previous:previous?.current):null;
  if(b.continuation){
    if(!pack||!previous?.continuation||previous.continuation!==b.continuation)denied();
    cursor=previous.cursor;
    validate(job,'next',{cursor},[]);
    carry=previous.items;
  }
  const result=await service.nextPc(db,cursor,carry);
  if(result.invalid)return {result};
  if(pack&&result.batchReason==='window'&&result.items.length){
    const continuation=randomBytes(16).toString('hex');
    const batch={continuation,items:result.items,cursor:{...result.cursor,fillPhrases:true,packChars:cursor.packChars,gmTags:cursor.gmTags}};
    if(prior)batch.prior=prior;
    return {batch,result:{continuation,phraseCount:result.phraseCount}};
  }
  const current=allowedBatch(job,result);
  if(cursor.packChars)result.packChars=true;
  return {result,batch:prior?{current,prior}:current};
}
async function step(req,res){
  res.set('Cache-Control','no-store');
  const token=req.get('x-gm-run')||'';
  if(!req.get('host')||!req.is('application/json')||req.get('origin')!=='https://'+req.get('host')||!/^[a-f0-9]{64}$/.test(token))
    return res.status(403).json({ok:false,error:'RUN_DENIED'});
  const db=req.app.locals.pool,key=hash(token),action=req.params.action,b=req.body||{};
  try{
    if(action==='finish'){
      await db.query('DELETE FROM '+table+' WHERE token_hash=$1',[key]);
      return res.json({ok:true});
    }
    const {rows:[row]}=await db.query("SELECT scope,batch,last_used < now()-interval '5 minutes' AS touch FROM "+table+" WHERE token_hash=$1 AND last_used>now()-interval '24 hours'",[key]);
    if(!row)return res.status(403).json({ok:false,error:'RUN_ENDED'});
    const job=row.scope;
    validate(job,action,b,row.batch);
    if(row.touch)await db.query('UPDATE '+table+' SET last_used=now() WHERE token_hash=$1',[key]);
    let result;
    if(['category','dictionary'].includes(job.type)){
      const service=job.type==='category'?require('./asset_pack'):require('./ui_dictionary_auto');
      if(action==='next')return await service.runMissing(req,res);
      if(Buffer.byteLength(JSON.stringify(b))>131072)denied();
      return await service.runUpload(req,res);
    }
    if(job.type==='export'){
      // Consume each approved file atomically. Only failed streams can be retried.
      const used=await db.query("UPDATE "+table+" SET batch=batch || jsonb_build_array($2::text) WHERE token_hash=$1 AND NOT (batch ? $2::text)",[key,b.table]);
      if(!used.rowCount)denied();
      res.once('close',()=>{
        if(!res.writableFinished||res.statusCode>=500)
          void db.query("UPDATE "+table+" SET batch=batch - $2::text WHERE token_hash=$1",[key,b.table]).catch(()=>{});
      });
      return await require('./download').exportFile(req,res,{table:b.table,format:'csv'});
    }
    if(job.type==='dynamic'){
      const controller=new AbortController();
      if(action==='claim')res.once('close',()=>controller.abort());
      result=await require('../../services/product/dynamic_translation')[action](db,{...b,internal:false},controller.signal);
      if(controller.signal.aborted)return;
    }else if(action==='status'){
      result=await fill().status(db);
    }else{
      const smart=job.type==='smartfit',service=smart?require('../../services/smartfit/pc_translation'):fill();
      if(action==='next'){
        let keys;
        if(smart){
          result=await service.nextPc(db,b);
          if(!result.invalid)keys=allowedBatch(job,result);
        }else ({result,batch:keys}=await productPage(service,db,job,b,row.batch));
        if(!result.invalid){
          // A delayed lookup must not overwrite a newer page after a timeout.
          const guard=!smart&&b.packChars===true;
          const args=[key,JSON.stringify(keys)];
          if(guard)args.push(row.batch==null?null:JSON.stringify(row.batch));
          const updated=await db.query('UPDATE '+table+' SET batch=$2,last_used=now() WHERE token_hash=$1'+
            (guard?' AND batch IS NOT DISTINCT FROM $3::jsonb':''),args);
          if(!updated.rowCount&&guard)return res.status(503).json({ok:false,error:'LOOKUP_CHANGED'});
          if(!updated.rowCount)return res.status(403).json({ok:false,error:'RUN_ENDED'});
        }
      }else result=await service.savePc(db,b);
    }
    if(result.invalid)return res.status(400).json({ok:false,error:'INVALID_RUN_INPUT'});
    return res.json({ok:true,...result});
  }catch(e){failure(res,e)}
}
module.exports={start,step,scope,validate,allowedBatch,productPage};
