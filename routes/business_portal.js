'use strict';
const path = require('node:path');
const files = new Map([
  ['/devices/', 'business/devices.html'],['/devices/devices.js','business/devices.js'],
  ['/', 'business/index.html'],
  ['/dispatch/', 'public/dispatch/index.html'],
  ['/dispatch/payments.js', 'public/dispatch/payments.js'],
  ['/dispatch/live.js', 'public/dispatch/live.js'],
  ['/dispatch/board.js','public/dispatch/board.js'],
  ['/dispatch/manual.js', 'public/dispatch/manual.js'],
  ['/shop-translation/', 'public/shop-translation/index.html'],
  ['/shop-translation/parts.js', 'public/builder/translation_parts.js'],
  ['/shop-translation/run.js', 'public/shop-translation/run.js'],
  ['/shop-translation/style.css', 'public/shop-translation/style.css']
]);
const aliases = new Map([['/dispatch','/dispatch/'],['/translation','/shop-translation/'],
  ['/translation/','/shop-translation/'],['/shop-translation','/shop-translation/']]);
const actions = new Set([
  '/api/business-devices',
  ...'catalog login logout identity returnPolicy board mobilePreview mobilePending mobileReceipt nightShipments ledger ledgerSync pushProbe live liveAttention profiles view orders bind profileEdit profileReconnect profileDelete poll preflight verify claim report done bindCheckout paymentPrompt receiptBinding receipt prepareNext cardJobs cardTax shipmentNext runnerShipment shopPayment shopCertificate certificateStatus expenseNumber'.split(' ').map(a=>'/api/dispatch/'+a),
  ...'login logout info paused error next save'.split(' ').map(a=>'/api/shop-translation/'+a)
]);
module.exports = function businessPortal(req,res,next){
  const hostname = String(req.get('host')||'').toLowerCase().replace(/:\d+$/,'').replace(/\.$/,'');
  if(hostname==='mng.glomart.kr'){
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
      'X-Frame-Options':'SAMEORIGIN','Content-Security-Policy':"frame-ancestors 'self'; base-uri 'self'"});
    if(req.path==='/' && ['GET','HEAD'].includes(req.method))return res.redirect('/gm_data_builder.html');
    if(req.path==='/gm-admin-auth/login' && ['GET','POST'].includes(req.method))return next();
    const gate=require('./admin_session_gate');
    // Continuations use only the scoped ticket validated by runs.step.
    // Starting a job and every management operation still require the admin cookie.
    if(req.method==='POST'&&/^\/api\/gm\/work-run\/(claim|heartbeat|settle|release|finish|next|save|status)$/.test(req.path)
       &&gate.sameOrigin(req)&&req.is('application/json')&&/^[a-f0-9]{64}$/.test(req.get('x-gm-run')||''))return next();
    if(!gate.valid(req)){
      if(req.method==='GET' && !req.path.startsWith('/api/') && req.accepts('html'))return res.redirect('/gm-admin-auth/login');
      return res.status(401).json({error:'ADMIN_LOGIN_REQUIRED'});
    }
    if(!['GET','HEAD'].includes(req.method) && !gate.sameOrigin(req))return res.sendStatus(403);
    return next();
  }
  if(hostname!=='biz.glomart.kr')return next();
  res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
    'X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' https://translate.googleapis.com; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'"});
  if(req.method==='POST' && actions.has(req.path)){
    if(req.get('origin')!=='https://biz.glomart.kr')return res.sendStatus(403);
    return next();
  }
  if(req.method==='GET'||req.method==='HEAD'){
    if(aliases.has(req.path))return res.redirect(aliases.get(req.path)+req.url.slice(req.path.length));
    const file=files.get(req.path);
    if(file)return res.sendFile(path.resolve(__dirname,'..',file));
  }
  return res.sendStatus(404);
};
