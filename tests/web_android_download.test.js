'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
test('builder saves and restores both install modes and the promo preference',async()=>{
 const src=fs.readFileSync('public/builder/GM_BUILDER_RUNTIME_CONFIG.js','utf8');
 new vm.Script(src);
 const controls={},window={GMBuilderAskAdminPassword:async()=>'test'};
 const document={getElementById:id=>controls[id]??={focus(){}}};
 let value='apk';
 const fetch=async(_,p)=>{
   if(p.body)value=JSON.parse(p.body).config_value;
   return {ok:true,json:async()=>({ok:true,items:[{config_key:'web_android_download',config_value:value,enabled:true}]})};
 };
 const ctx={window,document,fetch,API:'',paintRuntimeSummary(){},paintGplayerFeatures(){},paintTranslationEnginePolicy(){}};
 vm.runInNewContext(src.slice(src.indexOf('function webControls()'),src.indexOf('const timerRow=items.find',src.indexOf('function webControls()')))+'}catch(e){throw e}}',ctx);
 await ctx.loadRuntimeConfig();
 const {gmWebMode:mode,gmWebPromo:promo,gmWebTestUrl:field,gmWebTestBox:box}=controls;
 assert.equal(mode.value,'apk');assert.ok(box.hidden);
 assert.equal(field.value,'https://play.google.com/apps/internaltest/4700159731795749553');
 mode.value='both';mode.onchange();await window.saveWebAndroid();
 assert.equal(value,'apk|https://play.google.com/apps/internaltest/4700159731795749553');
 await ctx.loadRuntimeConfig();assert.equal(mode.value,'both');assert.equal(promo.checked,true);
 const url='https://play.google.com/apps/testing/com.glomart.app';
 for(const selected of ['both','internal']){
   mode.value=selected;mode.onchange();assert.equal(box.hidden,false);
   field.value=url;promo.checked=false;await window.saveWebAndroid();
   assert.equal(value,(selected==='both'?'apk':'internal')+'_quiet|'+url);
   mode.value='off';field.value='';await ctx.loadRuntimeConfig();
   assert.equal(mode.value,selected);assert.equal(field.value,url);assert.equal(promo.checked,false);
 }
});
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
 const url='https://play.google.com/apps/testing/com.glomart.app';
 const invite='https://play.google.com/apps/internaltest/123456789';
 for(const value of ['internal|'+url,'apk_quiet|'+invite,'internal_quiet|'+invite,'apk|'+url,
   'internal','play|'+url,'apk|https://example.org','internal|'+url+'.other','apk|'+url+'|x','internal|'+invite+'?redirect=bad']){
   const req={db,method:'POST',path,body:{config_key:'web_android_download',config_value:value,value_type:'STRING',mode:'FIXED'}};
   assert.equal(h.auth(req),true);
   code=200;await h['POST '+path](req,res);
   const [mode,link]=value.split('|');
   if(!['apk','internal','apk_quiet','internal_quiet'].includes(mode)||![url,invite].includes(link)||value.split('|').length!==2){
     assert.equal(code,400,value);continue;
   }
   assert.equal(code,200);await read();
   assert.equal(result.mode,mode.split('_')[0]);assert.equal(result.internalUrl,link);
   assert.equal(result.promo,!mode.endsWith('_quiet'));
 }
});
