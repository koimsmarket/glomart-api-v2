'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const guard=require('../routes/gm_member_access_guard');
const route=require('../routes/message').stack.find(r=>r.route?.path==='/api/gm/message/order/read-all').route.stack[0].handle;
test('read all respects owner, page boundary, retries and later messages',async t=>{
  process.env.GM_MEMBER_ACCESS_TOKEN_SECRET=require('crypto').randomBytes(32).toString('hex');
  const pg=new PGlite();
  t.after(()=>pg.close());
  await pg.exec(`CREATE TABLE gm_order(order_no text,member_id text);
    CREATE TABLE gm_order_message(order_no text,received_yn text,opened_at timestamp);
    INSERT INTO gm_order VALUES ('a','x'),('b','y');
    INSERT INTO gm_order_message SELECT 'a','N',null FROM generate_series(1,105);
    INSERT INTO gm_order_message VALUES ('b','N',null),('a','Y','2020-01-01')`);
  const pool={query:async(...args)=>{const r=await pg.query(...args);return {...r,rowCount:r.affectedRows}}};
  async function mark(token){
    let data;
    await route({app:{locals:{pool}},body:{member_id:'x'},get:()=> 'Bearer '+token},
      {set(){},status(){return this},json(j){data=j}});
    return data;
  }
  assert.equal((await mark('')).ok,false);
  assert.equal((await mark(guard.issue('y'))).ok,false);
  assert.equal((await mark(guard.issue('x'))).marked,105);
  assert.equal((await mark(guard.issue('x'))).marked,0);
  await pg.exec("INSERT INTO gm_order_message VALUES ('a','N',null)");
  assert.equal((await pg.query("SELECT * FROM gm_order_message WHERE opened_at IS NULL")).rows.length,2);
  assert.equal((await pg.query("SELECT * FROM gm_order_message WHERE opened_at='2020-01-01'")).rows.length,1);
});
