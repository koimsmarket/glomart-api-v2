'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const download=require('../routes/model_download');
function get(pair,file){
 const res={set(){return this},sendStatus(status){return {status}},redirect(status,url){return {status,url}}};
 return download({params:{pair,file}},res);
}
test('fixed HPLT assets only, no proxy or user-controlled URL',()=>{
 const previous=process.env.GM_MODEL_PUBLIC_BASE_URL;
 try {
  process.env.GM_MODEL_PUBLIC_BASE_URL='https://example.org/store/';
  for(const pair of ['en-uz','uz-en']){
   for(const file of ['config.json','model.bin','shared_vocabulary.json','model.'+pair+'.spm']){
    assert.deepEqual(get(pair,file),{status:302,url:'https://example.org/store/language-models/hplt-v004/'+pair+'/'+file});
   }
  }
  for(const file of ['model.uz-en.spm','..','/foo','model.bin?url=evil','x.apk'])assert.equal(get('en-uz',file).status,404);
  assert.equal(get('ko-en','model.bin').status,404);
  for(const base of ['http://example.org','https://u:p@example.org','invalid']){
   process.env.GM_MODEL_PUBLIC_BASE_URL=base;
   assert.equal(get('en-uz','model.bin').status,503);
  }
 }finally{if(previous===undefined)delete process.env.GM_MODEL_PUBLIC_BASE_URL;else process.env.GM_MODEL_PUBLIC_BASE_URL=previous;}
});

