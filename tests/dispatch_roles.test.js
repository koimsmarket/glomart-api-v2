const test=require('node:test'),assert=require('node:assert/strict'),express=require('express');
test('HQ session permits management but cannot replace operator session even for derzon',async t=>{
 const gate=require('../routes/admin_session_gate');
 const valid=gate.valid;
 gate.valid=()=>true;
 const router=require('../auto-order/routes/manual_dispatch');
 gate.valid=valid;
 const app=express();
 app.use(express.json());
 app.use('/api/dispatch',router);
 app.locals.pool={connect:async()=>({query:async()=>({rows:[]}),release(){}})};
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));t.after(()=>server.close());
 const host='127.0.0.1:'+server.address().port;
 const post=action=>fetch('http://'+host+'/api/dispatch/'+action,{method:'POST',headers:{origin:'https://'+host,'Content-Type':'application/json'},body:'{}'});
 assert.equal((await post('admin')).status,200);
 for(const key of ['identity','orders','view','claim','delegateStatus','delegateCancel','delegateRevoke','poll','report','bind','verify','done'])assert.equal((await post(key)).status,401);
});
