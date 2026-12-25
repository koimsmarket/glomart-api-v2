'use strict';
const {valid,sameOrigin}=require('../../routes/admin_session_gate');
module.exports=function(req,res,next){
 const page=req.baseUrl.toLowerCase()==='/auto-order';
 res.set('Cache-Control','no-store');
 if(page && !/^\/(?:(?:account|auto|claim|cs|delivery|order)\/)?(?:[\w-]+\.(?:html|css|js|svg|webmanifest))?$/i.test(req.path))return res.sendStatus(404);
 if(!valid(req))return page ? res.redirect('/gm-admin-auth/login') : res.sendStatus(401);
 if(!['GET','HEAD'].includes(req.method)){
  if(!sameOrigin(req))return res.sendStatus(403);
  if(req.method!=='POST'||!/^\/control-tower\/(?:sync|unpaid-approval|order\/[^/]+\/payment-confirm)\/?$/i.test(req.path))
   return res.status(409).json({error:'기존 실행기 배정과 재실행은 중지됐습니다. 샵 수동 발주를 이용하세요.'});
 }
 return next();
};
