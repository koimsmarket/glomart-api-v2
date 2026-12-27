'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const read=f=>fs.readFileSync(require.resolve('../public/builder/'+f),'utf8');
const runtime=read('GM_BUILDER_RUNTIME_CONFIG.js');
function setup(errorAt){
 const requests=[];
 const ctx={AbortSignal,setTimeout,clearTimeout,pcGoogleTranslationHalted:false,productFillLangNames:{},
  fetch:async url=>{
   const q=new URL(url).searchParams.get('q');
   requests.push(q);
   assert.ok(url.length<=12000&&q.length<=4000);
   return {ok:true,json:async()=>[[[errorAt===requests.length?'':q.replaceAll('가','X')]]]};
  }};
 const worker=vm.runInNewContext(read('translation_parts.js')+'\n'+runtime.split('const productPcTranslation=')[1].split('})();')[0]+'})();',ctx);
 return {worker,requests};
}
for(const source of [undefined,'ko'])test('merge 2174 chars and preserve item identity '+(source||'fill'),async()=>{
 const text='가가가가, '.repeat(362)+'가가';
 const {worker,requests}=setup();
 const items=[1,2].map(code=>({code,source_text:text,type:source?'PRODUCT':'DETAIL'}));
 const [batch]=worker.batches(items,'en',source);
 assert.equal(batch[0].items.length,2);
 assert.equal((await worker.translate(batch,'en',source))[0],text.replaceAll('가','X'));
 assert.equal(requests.length,2);
});
test('4000 fitting chars use one plain request, longer blocks split safely',async()=>{
 for(const text of ['a'.repeat(4000),'가'.repeat(1320)+'🍏가'.repeat(2000)]){
  const {worker,requests}=setup();
  const [batch]=worker.batches([{source_text:text,type:'DETAIL'}],'fr');
  assert.equal((await worker.translate(batch,'fr'))[0],text.replaceAll('가','X'));
  assert.equal(requests.length===1,text.length===4000);
 }
});
test('no partial translation on empty response or stopped worker',async()=>{
 const {worker}=setup(2);
 const [batch]=worker.batches([{source_text:'가'.repeat(2174),type:'DETAIL'}],'en');
 await assert.rejects(worker.translate(batch,'en'),/INCOMPLETE_TRANSLATION/);
 assert.equal(await worker.translate(batch,'en',undefined,{run:{stopping:true}}),null);
});
