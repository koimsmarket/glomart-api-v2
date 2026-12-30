'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const create=require('../services/main_display_cache');
const {context}=require('../services/main_display');
test('coalesces concurrent shop lookups and isolates market, language, shop, limit and DB',async()=>{
 let n=0,now=0;
 const list=create({context,listing:async()=>({new:[++n]})},()=>now);
 const db={},q={shop:'AG000001',lang:'ko',limit:36};
 await Promise.all([list(db,q),list(db,q)]);
 for(const change of [{lang:'kr'},{shop:''},{lang:'en'},{market:'US'},{limit:9}])await list(db,{...q,...change});
 await list({},q);
 assert.equal(n,6);
 now=61000;
 assert.deepEqual(await list(db,q),{new:[1]});
 await new Promise(r=>setImmediate(r));
 assert.deepEqual(await list(db,q),{new:[7]});
});
test('rejects invalid scope, retries failures and empty responses',async()=>{
 let n=0;const list=create({context,listing:async()=>{if(++n===1)throw Error('down');return {new:[]}}});
 const db={},q={lang:'ko'};
 assert.equal(await list(db,{lang:'!'}),null);
 await assert.rejects(list(db,q));
 await list(db,q);await list(db,q);assert.equal(n,3);
});
