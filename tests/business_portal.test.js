const test=require('node:test'),assert=require('node:assert/strict'),express=require('express'),http=require('node:http');
test('business host isolation, application compatibility and operator resources',async t=>{
 const app=express();
 app.use(require('../routes/business_portal'));
 app.use((req,res)=>res.status(202).send('legacy'));
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>server.close());
 const host='biz.glomart.kr';
 const query=(path,method='GET',domain=host,origin='https://'+host)=>new Promise((resolve,reject)=>{
  http.request({host:'127.0.0.1',port:server.address().port,method,path,headers:{host:domain,origin}},r=>{
   let text='';r.setEncoding('utf8').on('data',x=>text+=x).on('end',()=>resolve({code:r.statusCode,text,headers:r.headers}));
  }).on('error',reject).end();
 });
 for(const path of ['/','/dispatch/','/dispatch/manual.js','/dispatch/board.js','/shop-translation/','/shop-translation/run.js','/shop-translation/style.css']){
  const r=await query(path);assert.equal(r.code,200);assert.doesNotMatch(r.text,/cloudtype\.app/i);
  assert.equal(r.headers['referrer-policy'],'no-referrer');
 }
 for(const action of ['board','shopCertificate','certificateStatus','expenseNumber','shopPayment','prepareNext','cardJobs','cardTax','shipmentNext','runnerShipment','receipt','bindCheckout','paymentPrompt','receiptBinding'])assert.equal((await query('/api/dispatch/'+action,'POST')).code,202);
 assert.equal((await query('/api/dispatch/hqBoard','POST')).code,404);
 assert.equal((await query('/dispatch?profile=7')).headers.location,'/dispatch/?profile=7');
 for(const path of ['/builder/','/auto-order/','/gm-admin-auth/login','/api/gm/orders','/public/dispatch/','/dispatch/../server.js']){
  assert.equal((await query(path)).code,404);
  assert.equal((await query(path,'GET','app.example')).code,202);
 }
 for(const path of ['/api/dispatch/hqShipment','/api/dispatch/admin','/api/dispatch/grant','/api/shop-translation/configure','/api/shop-translation/list'])assert.equal((await query(path,'POST')).code,404);
 for(const path of ['/api/dispatch/identity','/api/dispatch/profileReconnect','/api/shop-translation/next']){
  assert.equal((await query(path,'POST')).code,202);
  assert.equal((await query(path,'POST',host,'https://another.example')).code,403);
 }
 const m='mng.glomart.kr';
 assert.equal((await query('/','GET',m)).headers.location,'/gm_data_builder.html');
 assert.equal((await query('/gm_data_builder.html','GET',m)).headers.location,'/gm-admin-auth/login');
 assert.equal((await query('/gm-admin-auth/login','GET',m)).code,202);
 assert.equal((await query('/api/shop-translation/list','POST',m)).code,401);
 assert.equal((await query('/api/dispatch/identity','POST',m)).code,401);
 assert.equal((await query('/public/gm_data_builder.html','GET',m)).code,302);
});
