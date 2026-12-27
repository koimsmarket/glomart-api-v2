const test=require('node:test'),assert=require('node:assert/strict');
process.env.GM_AUTO_ORDER_CREDENTIAL_KEY=require('node:crypto').randomBytes(32).toString('hex');
const entry=require('../services/order_entry');
test('reject missing or inconsistent entry code',()=>{
 for(const v of [{mode:'code',code:''},{mode:'open',code:'x'},{mode:'code',code:'x'.repeat(33)},{}])assert.throws(()=>entry.normalize(v));
});
for(const v of [{mode:'open'},{mode:'code',code:'TEST-ONLY#0123'}])test('scoped entry '+v.mode,async()=>{
 const records=new Map();
 const db={async query(q,p){
 if(q.startsWith('INSERT'))records.set(p[0],{sealed:p[1]});
 return {rows:q.includes('to_regclass')?[{present:true}]:q.startsWith('SELECT')?[records.get(p[0])]:[]};
 }};
 const addr={receiver_address1:'fixture',receiver_address2:'test'};
 await entry.save(db,'a',addr,v);
 assert(!records.get('a').sealed.includes('TEST-ONLY'));
 for(const [no,unit,expected] of [['a','test',v],['b','test',undefined],['a','other',undefined]]){
 const d={...addr,receiver_address2:unit};await entry.read(db,no,d);assert.deepEqual(d.entry,expected);
 }
});
