'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {read,save}=require('../routes/builder/dispatch_modes');
test('builder-only shop mode changes are atomic and inherit correctly',async()=>{
 const db=new (require('@electric-sql/pglite').PGlite)();
 try{
 await db.exec(`CREATE TABLE gm_runtime_config(config_key text primary key,config_value text,value_type text,category text,mode text,enabled boolean,description text,updated_at timestamptz);
 CREATE TABLE gm_biz_shop(shop text,owner_id text);
 CREATE TABLE gm_dispatch_grant(shop text,member_id text,enabled boolean);
 CREATE TABLE gm_shop_seller_terms(shop text,seller_id text,effective_at timestamptz);
 INSERT INTO gm_dispatch_grant VALUES('AG000001','derzon',true);
 INSERT INTO gm_biz_shop VALUES('AG000001','derzon'),('AG000002','other');`);
 const ids=['AG000001','AG000002'];
 assert.equal((await read(db)).shops.length,2);
 assert.equal(await save(db,{ids,mode:'foreground',base:'background'}),true);
 assert.equal((await read(db)).base,'background');
 assert.deepEqual((await read(db)).shops.map(r=>r.mode),['foreground','foreground']);
 assert.equal(await save(db,{ids:[ids[0],'AG999999'],mode:'background',base:'foreground'}),false);
 assert.equal((await read(db)).base,'background');
 assert.equal(await save(db,{ids,mode:'invalid'}),false);
 assert.equal(await save(db,{ids:[ids[0]],mode:'inherit'}),true);
 assert.deepEqual((await read(db)).shops.map(r=>r.mode),['inherit','foreground']);
 assert.equal(await save(db,{base:'foreground'}),true);
 assert.equal((await read(db)).base,'foreground');
 }finally{await db.close()}
});
