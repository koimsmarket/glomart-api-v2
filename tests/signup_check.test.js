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
