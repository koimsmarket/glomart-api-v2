'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const profile=require('../routes/builder/shop_profile');
const draft=()=>({shop:'AG000001',source:'vi',rows:Object.fromEntries(profile.langs.map(lang=>[lang,{name:'Derzon '+lang,brief:'Brief '+lang,detail:'Line 1\nLine 2',manual:lang==='en'}]))});
test('25 complete rows including source, preserve manually edited English',()=>{
 const v=profile.clean(draft());assert.equal(Object.keys(v.rows).length,25);assert.equal(v.rows.en.manual,true);
 for(const f of ['name','brief','detail']){const d=draft();d.rows.en[f]='';assert.equal(profile.clean(d),null)}
});
test('builder authentication, write, read and localized public projection',async()=>{
 const handlers={},router={post:(p,h)=>handlers.post=h,get:(p,h)=>handlers[p]=h};profile(router);
 let value;const db={query:async(sql,args)=>{if(sql.includes('WITH shops'))return {rows:[{shop:'AG000001'}]};
 if(sql.startsWith('INSERT')){if(value)return {rows:[]};value=args[1];return {rows:[{}]}}
 return {rows:value?[{config_value:value}]:[]}}};
 const req={app:{locals:{db}},is:()=>true,body:draft(),query:{shop:'AG000001'}};
 let result,verified=false;
 const res={set(){},get:()=>verified?'verified':'',status(s){result=s;return this},json(v){if(v.ok!==false)result=v},sendStatus(s){result=s}};
 await handlers.post(req,res);assert.equal(result,403);verified=true;await handlers.post(req,res);assert.ok(result.ok);
 await handlers['/api/gm/builder/shop-profile'](req,res);assert.deepEqual(result.profile.rows,draft().rows);
 await handlers.post(req,res);assert.equal(result,409);
 for(const lang of profile.langs){req.query.lang=lang;await handlers['/api/gm/main/shop-profile'](req,res);assert.equal(result.profile.name,'Derzon '+lang);assert.equal(result.profile.rows,undefined)}
});
