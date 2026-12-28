'use strict';
// Pure Popbill argument builder. No SDK or outbound calls in the server process.
const {normalize}=require('./external_evidence');
function check(ok){if(!ok)throw Error('EVIDENCE_RECONCILIATION_REQUIRED');}
function amounts(total,supply,tax){
  check([total,supply,tax].every(Number.isSafeInteger)&&total===supply+tax&&supply>0&&tax>=0&&total<=999999999);
  return {totalAmount:String(total),supplyCost:String(supply),tax:String(tax),serviceFee:'0'};
}
function issue(key,corp,request,split){
  const r=normalize(request);
  check(['income','expense'].includes(r.kind)&&/^[0-9]{10}$/.test(corp)&&/^[a-zA-Z0-9_-]{1,24}$/.test(key));
  check(['TAXABLE','EXEMPT'].includes(split.type)&&(split.type!=='EXEMPT'||split.tax===0));
  return {mgtKey:key,tradeType:'승인거래',tradeUsage:r.kind==='income'?'소득공제용':'지출증빙용',
    taxationType:split.type==='TAXABLE'?'과세':'비과세',franchiseCorpNum:corp,
    identityNum:r.number,smssendYN:false,...amounts(split.total,split.supply,split.tax)};
}
function revoke(key,original,adjustment,split){
  check(/^[a-zA-Z0-9_-]{1,24}$/.test(key)&&original.confirmNum&&/^\d{8}$/.test(original.tradeDate));
  check(['PARTIAL','FULL'].includes(adjustment.action));
  const n=Number(adjustment.amount);
  check(n>0&&n<=original.remaining&&original.remaining<=original.total);
  check((adjustment.action==='FULL')===(n===original.remaining));
  const partial=n<original.total;
  const a=amounts(n,split.supply,split.tax);
  return [key,original.confirmNum,original.tradeDate,false,'','',partial,1,
    a.supplyCost,a.tax,a.serviceFee,a.totalAmount,'',''];
}
module.exports={issue,revoke};
