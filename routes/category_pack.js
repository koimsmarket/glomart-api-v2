'use strict';
// GM_CATEGORY_PACK_USER_V004_TEMP_HNSW_ROUTE
const express=require('express');
const fs=require('fs');
const path=require('path');
const router=express.Router();
const mgr=require('../services/asset_pack_manager');
function normLang(v){let s=String(v||'').trim().toLowerCase().replace('_','-');if(s==='ko')s='kr';if(s==='jp')s='ja';if(s==='cn')s='zh';if(s==='vn')s='vi';if(s==='zh-tw')s='tw';if(s.includes('-')){const b=s.split('-')[0];if(mgr.LANGS.includes(b))s=b;}return mgr.LANGS.includes(s)?s:'kr';}
function safeToken(v){v=String(v||'').trim();return /^\d{8}_\d{4}$/.test(v)?v:'';}
const storage=require('../services/pack_storage');
const root=mgr.paths.CATEGORY_ROOT;
function sendJsonFile(res,file){
  if(!fs.existsSync(file))return res.status(404).json({ok:false,error:'PACK_NOT_READY'});
  res.type('application/json').sendFile(file);
}
router.get('/api/gm/category-pack/meta',async(req,res)=>{
  try{
    if(!fs.existsSync(path.join(root,'meta.json')))await mgr.ensureStarted(req.app.locals.pool);
    const m=mgr.categoryMeta();
    if(!m.base_started_at)throw Error('PACK_NOT_READY');
    // The first archived full snapshot includes the old all-upsert delta.
    // Keep the administrator's release keys, but advertise a single complete base.
    const {download_base,delta_count,sourceHash,archived,...out}=m;
    if(download_base)out.base_started_at=download_base;
    if(out.base_started_at===out.last_updated_at){out.delta_versions=[];out.delta_files=0;}
    else out.delta_versions=out.delta_versions.slice(-1);
    res.set('Cache-Control','no-store').json({...out,archive:mgr.status().rehydrate_result?.source||'BOOTSTRAP'});
  }catch(e){res.status(503).json({ok:false,error:'PACK_NOT_READY'});}
});
function serve(kind){
  return async(req,res)=>{
    try{
      if(!fs.existsSync(path.join(root,'meta.json')))await mgr.ensureStarted(req.app.locals.pool);
      const m=mgr.categoryMeta();
      const raw=req.params.version;
      let token=safeToken(raw);
      if(!token&&/^v?[0-9]+$/.test(raw)){
        const legacy=kind==='base'?m.base_version:(m.delta_versions.at(-1)||(kind==='hnsw'?m.base_version:0));
        if(legacy&&Number(raw.replace(/^v/,''))===legacy)token=kind==='base'?m.base_started_at:m.last_updated_at;
      }
      if(!token)return res.status(404).json({ok:false,error:'INVALID_VERSION'});
      if(kind==='base'&&token===m.download_base)token=m.base_started_at;
      const file=path.join(root,kind,token,kind==='hnsw'?'index.json':normLang(req.params.lang)+'.json');
      // Only devices still holding pre-migration metadata request this URL.
      if(kind==='delta'&&token===m.download_base&&token!==m.base_started_at&&!fs.existsSync(file+'.gz')){
        const lang=normLang(req.params.lang);
        const base=storage.read(path.join(root,'base',m.base_started_at,lang+'.json'));
        const snap=storage.read(path.join(root,'_state','category_base_snapshot.json'));
        const items=base.items.map(item=>({op:'upsert',item})).concat((snap.legacy_deleted||[]).map(gm_code=>({op:'delete',gm_code})));
        storage.write(file,{type:'delta',base_started_at:m.base_started_at,last_updated_at:token,lang,count:items.length,items});
      }
      if(!fs.existsSync(file+'.gz'))return res.status(404).json({ok:false,error:'PACK_NOT_READY'});
      res.set('Cache-Control','public, max-age=60, must-revalidate');
      storage.send(res,file);
    }catch(e){if(!res.headersSent)res.status(503).json({ok:false,error:'PACK_NOT_READY'});}
  };
}
router.get('/api/gm/category-pack/base/:version/:lang',serve('base'));
router.get('/api/gm/category-pack/delta/:version/:lang',serve('delta'));
router.get('/api/gm/category-pack/hnsw/:version',serve('hnsw'));
router.get('/api/gm/ui-dictionary/meta',(req,res)=>sendJsonFile(res,path.join(mgr.paths.UI_ROOT,'meta.json')));
router.get('/api/gm/ui-dictionary/ko/:version',(req,res)=>{const v=safeLegacy(req.params.version);sendJsonFile(res,path.join(mgr.paths.UI_ROOT,'ko','v'+v+'.json'));});
module.exports=router;
