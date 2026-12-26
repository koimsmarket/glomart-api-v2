const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),express=require('express');
test('Cafe24 login repair is insert only and preserves original date',{skip:!process.env.SHOP_TEST_PGLITE},async t=>{
 const pg=new (require(process.env.SHOP_TEST_PGLITE).PGlite)();
 t.after(()=>pg.close());
 for(const file of ['07_gm_member_wallet','42_gm_member_relation_count']){
   const sql=fs.readFileSync('migrations/'+file+'.sql','utf8');
   await pg.exec(sql.slice(0,sql.indexOf(');')+2));
 }
 await pg.exec("ALTER TABLE gm_member ADD device_lang text NOT NULL DEFAULT ''");
 const app=express(),pool={connect:async()=>pool,release(){},query:(s,v)=>pg.query(s,v)};
 app.locals.pool=pool;app.use(express.json());app.use(require('../routes/member'));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const send=name=>fetch('http://127.0.0.1:'+server.address().port+'/api/gm/member/upsert',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({member_id:'sample',cafe24_member_id:'sample',member_name:name,sync_mode:'login_repair',cafe24_join_date:'2026-01-12',member_grade:'admin',deposit_balance:12345})});
 const res=await send('Shop');assert.equal(res.status,200);assert.equal((await res.json()).member.member_name,'Shop');
 assert.equal((await send('Changed')).status,409);
 const row=(await pg.query('SELECT * FROM gm_member')).rows[0];
 assert.equal(row.member_name,'Shop');assert.equal(row.cafe24_raw_json['회원 가입일'],'2026-01-12');
 assert.equal(Number(row.deposit_balance),0);assert.notEqual(row.member_grade,'admin');
});
