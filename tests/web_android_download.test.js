'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function routes(){
 const handlers={},router={get:(path,fn)=>handlers['GET '+path]=fn,post:(path,fn)=>handlers['POST '+path]=fn};
 const core={dbFrom:req=>req.db,ok:(res,data)=>res.json(data),fail:(res,code)=>res.status(code)};
 const load=id=>id==='express'?{Router:()=>router}:id==='./core'?core:{};
 for(const name of ['runtime_config','admin_reauth']){
   const mod={};
   vm.runInNewContext(fs.readFileSync('routes/builder/'+name+'.js','utf8'),{module:mod,require:load,console,process:{env:{}}});
   if(name==='admin_reauth')handlers.auth=mod.exports.protectedOperation;
 }
 return handlers;
}
test('web download selection requires reauthentication, preserves promo and rejects arbitrary destinations',async()=>{
 const h=routes(),path='/api/gm/builder/config';
 let rows=[],result,code;
 const res={set(){},status(c){code=c;return this},json(j){result=j}};
 const db={query:async(sql,args)=>{
   if(args)rows=[{enabled:true,config_value:args[1]}];
   return {rows};
 }};
 const read=()=>h['GET /api/gm/web-android-download']({db},res);
 await read();assert.equal(result.mode,'apk');
 for(const value of ['off','play','play_quiet','apk','apk_quiet','https://example.org']){
   const req={db,method:'POST',path,body:{config_key:'web_android_download',config_value:value,value_type:'STRING',mode:'FIXED'}};
   assert.equal(h.auth(req),true);
   code=200;await h['POST '+path](req,res);
   if(value.startsWith('https')){assert.equal(code,400);continue;}
   assert.equal(code,200);await read();
   assert.equal(result.mode,value.split('_')[0]);
   assert.equal(result.promo,['play','apk'].includes(value));
 }
 rows=[{enabled:true,config_value:'invalid'}];await read();assert.equal(result.mode,'off');
});
