// GM_ADMIN_SECURITY_V006: member-only access token, independent of admin/Guppy sessions.
'use strict';
const crypto=require('crypto');
const SECRET=()=>String(process.env.GM_MEMBER_ACCESS_TOKEN_SECRET||'');
const enabled=()=>Buffer.byteLength(SECRET(),'utf8')>=32;
const ENFORCE=()=>String(process.env.GM_MEMBER_PROFILE_AUTH_ENFORCE||'0')==='1';
const TTL=15*60;
const b64=s=>Buffer.from(s,'utf8').toString('base64url');
const profile='gm-member-profile',read='gm-shop-read',pay='gm-withdrawal';
const single='gm-single-cancel';
function lifetime(aud){return aud===read?86400:aud===pay||aud===single?60:TTL;}
function binding(x){return JSON.stringify([x.method,x.amount,x.request_id]);}
function issue(memberId,aud=profile,request){
  if(!enabled())return null;
  const now=Math.floor(Date.now()/1000);
  const p=b64(JSON.stringify({v:1,sub:String(memberId),aud,bind:aud===pay||aud===single?binding(request):undefined,iat:now,exp:now+lifetime(aud),jti:crypto.randomBytes(12).toString('hex')}));
  const sig=crypto.createHmac('sha256',SECRET()).update(p).digest('base64url');
  return p+'.'+sig;
}
function validate(req,{aud=profile,request}={}){
  if(!enabled())return null;
  const a=String(req.get('authorization')||'');
  const m=/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(a);
  if(!m)return null;
  const [p,sig]=m[1].split('.');
  const expected=crypto.createHmac('sha256',SECRET()).update(p).digest('base64url');
  const x=Buffer.from(sig),y=Buffer.from(expected);
  if(x.length!==y.length||!crypto.timingSafeEqual(x,y))return null;
  try{
    const d=JSON.parse(Buffer.from(p,'base64url').toString('utf8'));
    const now=Math.floor(Date.now()/1000);
    if(d.v!==1||d.aud!==aud||((aud===pay||aud===single)&&d.bind!==binding(request))||!Number.isInteger(d.iat)||!Number.isInteger(d.exp)||d.iat>now+30||d.exp<=now||d.exp>d.iat+lifetime(aud)||typeof d.sub!=='string'||!d.sub||d.sub.length>128)return null;
    return d.sub;
  }catch(_){return null}
}
// V007: protect every known member-owned profile/address route when enforcement is enabled.
// The early server.js middleware in V006 runs BEFORE routes/member.js and direct server.js routes.
const protectedPaths=new Set([
  '/api/gm/member/me','/api/member/me','/api/gm/member/list','/api/gm/member/profile',
  '/api/gm/member/upsert','/api/member/upsert',
  '/api/gm/member/address/upsert','/api/member/address/upsert',
  '/api/gm/member/address/select','/api/member/address/select',
  '/api/gm/member/address/sync','/api/member/address/sync',
  '/api/gm/member/address/list','/api/member/address/list',
  '/api/gm/member/address/default','/api/member/address/default'
]);
function middleware(req,res,next){
  const path=String(req.path||'').toLowerCase().replace(/\/$/,'');
  if(!protectedPaths.has(path))return next();
  if(!ENFORCE())return next(); // Do not enable before clients send member tokens.
  res.set('Cache-Control','no-store');
  if(!enabled())return res.status(503).json({ok:false,error:'MEMBER_AUTH_NOT_CONFIGURED'});
  const verified=validate(req);
  if(!verified)return res.status(401).json({ok:false,error:'MEMBER_LOGIN_REQUIRED'});
  const source=['GET','HEAD'].includes(req.method)?(req.query||{}):(req.body||{});
  // Never fall back to an unrelated id (such as address_id); only member identity.
  const requested=String(source.member_id||source.memberId||(['GET','HEAD'].includes(req.method)?source.id:'')||'').trim();
  if(!requested||verified!==requested)return res.status(403).json({ok:false,error:'MEMBER_ACCESS_DENIED'});
  return next();
}
module.exports={
 issueSingleCancel:(id,no)=>issue(id,single,{method:'cancel',request_id:no}),
 validateCancel:(req,no)=>(no&&validate(req,{aud:single,request:{method:'cancel',request_id:no}}))||null,
 issueShopRead:id=>issue(id,read),
 issueWithdrawal:(id,request)=>issue(id,pay,request),
 validateWithdrawal:(req,request)=>validate(req,{aud:pay,request}),
 validateShopRead:req=>validate(req,{aud:read})||validate(req),
 issue:id=>issue(id),validate:req=>validate(req),middleware,enabled,ENFORCE};
