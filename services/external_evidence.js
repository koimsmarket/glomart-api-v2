'use strict';
const vault = require('../auto-order/services/account_service');
function invalid(){throw Error('INVALID_EXTERNAL_EVIDENCE');}
function field(v,max) {
  if(typeof v!=='string'||!v.trim()||v.length>max||/[\x00-\x1f]/.test(v)) invalid();
  return v.trim();
}
function normalize(value) {
  const kind=value?.kind;
  if(kind==='none')return {kind};
  if(!['income','expense','invoice'].includes(kind))invalid();
  const number=field(value.number,20).replace(/[- ]/g,'');
  if(kind==='income'){
    if(!/^01[016789]\d{7,8}$/.test(number)||number==='0100001234')invalid();
    return {kind,number};
  }
  if(!/^\d{10}$/.test(number)||/^(\d)\1+$/.test(number))invalid();
  if(kind==='expense')return {kind,number};
  const email=field(value.email,150);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))invalid();
  return {kind,number,email,company:field(value.company,100),ceo:field(value.ceo,50)};
}
// Called inside the order transaction. G-PAY prepares before debit, then finalizes on recovery too.
async function save(db,no,mode,value,finalized){
  if(value===undefined)return;
  if(!['external_only','external'].includes(mode))invalid();
  const request=normalize(value);
  const sealed=request.kind==='none'?null:vault.encryptPassword(JSON.stringify({no,request}));
  const result=await db.query(
    'INSERT INTO public.gm_external_evidence(order_no,kind,sealed,finalized) VALUES($1,$2,$3,$4) '+
    'ON CONFLICT(order_no) DO UPDATE SET kind=excluded.kind,sealed=excluded.sealed '+
    'WHERE NOT gm_external_evidence.finalized AND NOT excluded.finalized',
    [no,request.kind,sealed,finalized]);
  if(!result.rowCount)throw Error('EVIDENCE_ALREADY_FINALIZED');
}
async function finalize(db,no){
  if((await db.query("SELECT to_regclass('public.gm_external_evidence') AS present")).rows[0]?.present)
    await db.query('UPDATE public.gm_external_evidence SET finalized=true WHERE order_no=$1 AND NOT finalized',[no]);
}
// Internal only. Never attach buyer identifiers to order history, logs or the work list.
async function readRequest(db,no){
  const row=(await db.query('SELECT kind,sealed FROM public.gm_external_evidence WHERE order_no=$1 AND finalized',[no])).rows[0];
  if(!row||row.kind==='none')return null;
  const value=JSON.parse(vault.decryptPassword(row.sealed));
  if(value.no!==no||row.kind!==value.request?.kind)invalid();
  return normalize(value.request);
}
module.exports={normalize,save,finalize,readRequest};
