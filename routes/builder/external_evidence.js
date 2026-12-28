'use strict';
const router=require('express').Router();
const admin=require('../admin_session_gate');
async function list(db,query){
  const order=String(query.order||'').trim(),shop=String(query.shop||'').trim().toUpperCase();
  const page=Number(query.page||1);
  if(!Number.isSafeInteger(page)||page<1||page>1000000||order.length>64||shop.length>30)throw Error('BAD_FILTER');
  // Attribution is informational. Late assignment never changes the issuer or creates another receipt.
  const result=await db.query(`
    WITH filtered AS (
      SELECT q.order_no,q.kind,q.issuer,q.stage,q.payment_method,q.remaining,q.reversed,
        q.supply_amount,q.vat_amount,q.created_at,a.shop,a.state
      FROM public.gm_external_evidence_queue q
      LEFT JOIN public.gm_order_shop_attribution a USING(order_no)
      WHERE q.issuer='GLOMART' AND ($1='' OR q.order_no=$1) AND ($2='' OR a.shop=$2)
    ), batch AS (
      SELECT * FROM filtered ORDER BY created_at DESC,order_no DESC LIMIT 100 OFFSET $3
    )
    SELECT count(*)::int AS total,
      count(*) FILTER(WHERE stage='CASH_REQUEST')::int AS cash,
      count(*) FILTER(WHERE stage='INVOICE_BATCH')::int AS invoices,
      count(*) FILTER(WHERE stage='CANCELLED')::int AS cancelled,
      coalesce((SELECT json_agg(batch ORDER BY created_at DESC,order_no DESC) FROM batch),'[]'::json) AS items
    FROM filtered`,[order,shop,(page-1)*100]);
  return {...result.rows[0],page};
}
router.get('/api/gm/builder/external-evidence',async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!admin.valid(req))return res.sendStatus(401);
  try{
    const result=await list(req.app.locals.pool||req.app.locals.db,req.query);
    res.json(result);
  }catch(e){
    res.sendStatus(e.message==='BAD_FILTER'?400:503);
  }
});
module.exports=router;
module.exports.list=list;
