'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const {inputs,check,handler}=require('../routes/signup_check');
const body={check:'both',id:'test88',email:'Test+1@Example.com'};
const fields=inputs(body);
const pool=(id,email)=>({query:async q=>{a.deepEqual(q.values,['test88','test+1@example.com']);return {rows:[{id,email}]}}});
test('id and email strict validation',()=>{
  a.equal(inputs({...body,id:'!'}),null);a.equal(inputs({...body,email:'a@b'}),null);
  a.deepEqual(inputs({...body,check:'id'}),{id:'test88'});
  a.deepEqual(inputs({...body,check:'email'}),{email:'test+1@example.com'});
});
for(let mask=0;mask<4;mask++)test('local duplicates '+mask,async()=>{
  a.deepEqual(await check(fields,pool(!!(mask&1),!!(mask&2))),{id:!(mask&1),email:!(mask&2)});
});
test('email only without remote call',async()=>{
  a.deepEqual(await check(inputs({...body,check:'email'}),{query:async q=>{
    a.deepEqual(q.values,[null,fields.email]);return {rows:[{email:false}]};
  }}),{email:true});
});
test('database failure stops submission',async()=>{
 const api=handler({query:async()=>{throw Error('db')}});
 const res={set(){},status(x){this.code=x;return this},json(x){this.out=x}};
 await api({get:()=> 'https://m.glomart.kr',is:()=>true,body},res);
 a.equal(res.code,503);a.deepEqual(res.out,{ok:false,error:'CHECK_UNAVAILABLE'});
});

for(const [name,local,remote,expected] of [
 ['available',false,{passed:true},true],['local duplicate',true,null,false],
 ['shop duplicate',false,{passed:false},false],['captcha',false,{captcha_required:true,passed:true},null],
 ['bad response',false,{},null],['timeout',false,null,null]
])test('Guppy ID '+name,async()=>{
 let calls=0;
 const api=handler(pool(local,false),async(url,opts)=>{
   calls++;
   a.equal(url,'https://m.glomart.kr/exec/front/Member/CheckId');
   a.deepEqual(Object.fromEntries(opts.body),{member_id:'test88',Country:'ko_KR'});
   if(!remote)throw Error('timeout');
   return {ok:true,json:async()=>remote};
 });
 const res={set(){},status(x){this.code=x;return this},json(x){this.out=x}};
 await api({get:()=> 'https://port-0-glomart-life-api-mss6kcqn688f1333.sel3.cloudtype.app',is:()=>true,body:{...body,scope:'guppy-glomart'}},res);
 a.equal(calls,local?0:1);
 if(expected===null){a.equal(res.code,503);a.equal(res.out.ok,false)}
 else a.deepEqual(res.out,{ok:true,scope:'guppy-glomart',available:{id:expected,email:true}});
});
