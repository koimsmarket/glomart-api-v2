'use strict';
const vault=require('../auto-order/services/account_service');
function normalize(v){
 if(v?.mode==='open'&&!v.code)return {mode:'open'};
 if(v?.mode==='code'&&typeof v.code==='string'&&/^[^\x00-\x1f\x7f]{1,32}$/u.test(v.code)&&v.code.trim())
  return {mode:'code',code:v.code.trim()};
 throw Error('INVALID_ENTRY_CHOICE');
}
const address=d=>[d.receiver_zipcode,d.receiver_address1,d.receiver_address2].map(x=>String(x||'').trim());
async function save(db,no,d,v){
 if(v==null)return;
 const entry=normalize(v);
 const ciphertext=vault.encryptPassword(JSON.stringify({no,address:address(d),entry}));
 await db.query('CREATE TABLE IF NOT EXISTS public.gm_delivery_entry(order_no text PRIMARY KEY, sealed text NOT NULL, created_at timestamptz NOT NULL DEFAULT now())');
 await db.query("DELETE FROM public.gm_delivery_entry WHERE created_at < now()-interval '7 days'");
 await db.query('INSERT INTO public.gm_delivery_entry(order_no,sealed) VALUES($1,$2) ON CONFLICT(order_no) DO UPDATE SET sealed=excluded.sealed',[no,ciphertext]);
}
async function read(db,no,d){
 if(!(await db.query("SELECT to_regclass('public.gm_delivery_entry') AS present")).rows[0]?.present)return;
 const record=(await db.query("SELECT sealed FROM public.gm_delivery_entry WHERE order_no=$1 AND created_at >= now()-interval '7 days'",[no])).rows[0];
 if(!record)return;
 const value=JSON.parse(vault.decryptPassword(record.sealed));
 if(value.no!==no||JSON.stringify(value.address)!==JSON.stringify(address(d)))return;
 d.entry=normalize(value.entry);
}
module.exports={save,read,normalize};
