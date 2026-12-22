'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'gm-archive-test-'));
process.env.GM_CATEGORY_PACK_ROOT=root;
const mgr=require('../services/asset_pack_manager'),storage=require('../services/pack_storage');
const base='20261015_1809',latest='20261207_0049';
const cfg={category_pack_base_started_at:base,category_pack_last_updated_at:latest,category_pack_base_published:6,category_pack_delta_published:459};
const archive=new Map();
const original=[{gm_code:'A',name_ko:'A',name_en:'One'},{gm_code:'B',name_ko:'B'},{gm_code:'D',name_ko:'D'}];
let rows=original;
const db={
  async connect(){return db;}, release(){},
  async query(sql,args=[]){
    if(sql.startsWith('SELECT config_key'))return {rows:Object.entries(cfg).map(([config_key,config_value])=>({config_key,config_value}))};
    if(sql.includes('FROM gm_category WHERE')){assert(rows,'restore queried source');return {rows};}
    if(sql.startsWith('UPDATE gm_runtime_config'))cfg[args[0]]=args[1];
    if(sql.startsWith('INSERT INTO gm_category_pack_archive'))archive.set(args[0]+args[1],{digest:args[2],payload:args[3]});
    if(sql.startsWith('SELECT digest'))return {rows:[archive.get(args[0]+args[1])]};
    return {rows:[]};
  }
};
test('bootstrap, cold restore, cumulative edits, reverts and tombstones',async t=>{
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  assert.equal((await mgr.rehydratePublishedPack(db)).source,'ARCHIVE_SAVED');
  assert.equal(archive.size,28);
  assert.equal(mgr.categoryMeta().download_base,latest);
  assert(!fs.existsSync(path.join(root,'base','v6')));
  assert(!fs.existsSync(path.join(root,'delta')));
  const read=(kind,v)=>storage.read(path.join(root,kind,v,'en.json'));
  assert.equal(read('base',base).items[0].name,'One');
  rows=null;
  fs.unlinkSync(path.join(root,'base',base,'en.json.gz'));
  assert.equal((await mgr.rehydratePublishedPack(db)).source,'ARCHIVE');
  assert.equal(read('base',base).items[0].name,'One');
  rows=[{...original[0],name_en:'Two'},original[2],{gm_code:'C',name_ko:'C'}];
  let now=Date.UTC(2027,1,1);
  t.mock.method(Date,'now',()=>now);
  await mgr.categoryDraft(db,'delta');
  await mgr.assertCategoryDraft(db,'delta');
  const d=await mgr.publishDelta(db,460);
  assert.equal(d.count,3);
  assert.equal(read('delta',d.last_updated_at).base_started_at,latest);
  assert(await mgr.publishedCategoryMatches(db));
  now+=60000;
  rows=original;
  const d2=await mgr.publishDelta(db,461);
  const changes=read('delta',d2.last_updated_at).items;
  assert.deepEqual(changes.map(x=>x.item?.name||x.gm_code).sort(),['B','C','One']);
  assert(changes.some(x=>x.op==='delete'&&x.gm_code==='C'));
  rows=null;
  assert.equal((await mgr.rehydratePublishedPack(db)).source,'ARCHIVE');
  rows=original;
  assert(await mgr.publishedCategoryMatches(db));
  now+=60000;
  assert.equal((await mgr.publishDelta(db,462)).state,'NO_CHANGES');
  await mgr.publishBase(db,7);
  rows=null;
  assert.equal((await mgr.rehydratePublishedPack(db)).source,'ARCHIVE');
});
test('published UI snapshot restores all languages and serves gzip and identity',async t=>{
  const uiRoot=fs.mkdtempSync(path.join(os.tmpdir(),'gm-ui-test-'));
  process.env.GM_UI_AUTO_PACK_ROOT=uiRoot;
  t.after(()=>fs.rmSync(uiRoot,{recursive:true,force:true}));
  const ui=require('../services/multilingual/ui/ui_dictionary_auto_publish');
  const z=require('node:zlib'),http=require('node:http');
  const version='gm_v2_261222_0916';
  const rows=[{gm_code:'ok',...Object.fromEntries(ui.LANGS.map(l=>[l,l+' ok']))}];
  const hash=require('node:crypto').createHash('sha256').update('aligned_kr_fallback_v1|').update(JSON.stringify(rows.map(x=>ui.LANGS.map(l=>l==='kr'?[x.gm_code,x.kr]:x[l])))).digest('hex');
  const data={gm_ui_dictionary_auto_hash:hash,gm_ui_dictionary_auto_version:version,
    gm_ui_dictionary_auto_published_snapshot_v1:z.gzipSync(JSON.stringify({version,hash,rows})).toString('base64')};
  const mock={query:async(sql,[key])=>({rows:[{config_value:data[key]}]})};
  await ui.rehydrate(mock);
  assert.equal(ui.LANGS.length,25);
  for(const lang of ui.LANGS)assert.equal(storage.read(path.join(uiRoot,version,lang+'.json')).items[0].value,lang+' ok');
  const pack=await ui.getPack(mock,'en',version);
  const server=http.createServer((req,res)=>{
    res.vary=()=>{};res.set=res.setHeader;res.type=()=>{};
    req.acceptsEncodings=()=>req.headers['accept-encoding'];
    storage.send(res,path.join(uiRoot,version,'en.json'));
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close());
  for(const enc of ['gzip','identity']){
    const resp=await fetch('http://127.0.0.1:'+server.address().port,{headers:{'Accept-Encoding':enc}});
    assert.equal(resp.headers.get('content-encoding'),enc==='gzip'?'gzip':null);
    assert.deepEqual(await resp.json(),pack);
  }
});
