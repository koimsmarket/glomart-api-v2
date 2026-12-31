'use strict';
// GM_BUILDER_ADMIN_REAUTH_V001: server-side password hash verification for
// explicitly selected administrative table operations only.
// The password is never cached and is verified for each individual request.
const { gmVerifyHash } = require('../GM_MEMBER_PASSWORD');
const attempts = new Map();
const ADMIN_ID = 'derzon';
function protectedOperation(req) {
  const method = req.method.toUpperCase();
  const path = req.path;
  if (method === 'GET') return (
    path === '/api/gm/builder/ui-dictionary-auto/pending-clean/export' ||
    path === '/api/gm/builder/export' ||
    path === '/api/gm/builder/export-all' ||
    path === '/api/gm/builder/cafe24-member-export'
  );
  if (method !== 'POST') return false;
  if (/^\/api\/gm\/builder\/purchase-confirm\/(confirm|review)\/?$/i.test(path))return true;
  if (/^\/api\/gm\/builder\/(?:dispatch-modes|guppy-translation|shop-profile)\/?$/i.test(path)) return true;
  if (/^\/api\/gm\/builder\/main-display\/?$/i.test(path)) return true;
  if (/^\/api\/gm\/builder\/runs\/start\/?$/i.test(path)) return !['dynamic','dictionary','category','continuous'].includes(req.body?.type);
  if (/^\/api\/gm\/builder\/config\/smartfit-translation\/pc-(next|save)$/.test(path)) return true;
  if (['/api/gm/builder/config/product-translation-fill/start','/api/gm/builder/config/product-translation-fill/stop','/api/gm/builder/config/product-translation-fill/pc-next','/api/gm/builder/config/product-translation-fill/pc-save'].includes(path)) return true;
  // Match Express case and trailing slash handling for protected settings.
  if (/^\/api\/gm\/builder\/config\/?$/i.test(path) && ['purchase_schedule','gplayer_features','dispatch_execution_mode','dispatch_return_seconds','web_android_download','storefront_timers','translation_badge_show','translation_engine_policy','product_translation_fill'].includes(String(req.body&&req.body.config_key||'').trim())) return true;
  if (path === '/api/gm/background/image-vector/mode' || path === '/api/gm/background/image-vector/pending/import') return true;
  if (path === '/api/gm/builder/safe-update' || path === '/api/gm/builder/price-audit/repair' || path === '/api/gm/builder/price-audit/job/start' || path === '/api/gm/builder/price-audit/job/stop') return true;
  if (path === '/api/gm/builder/detail-content/start' || path === '/api/gm/builder/detail-content/stop') return true;
  if (path === '/api/gm/builder/translation-qa/scan' || path === '/api/gm/builder/translation-qa/clear-selected') return true;
  if (path === '/api/gm/builder/app-update/policy') return true;
  if (path === '/api/gm/builder/config/special-category-leaves') return true;
  if (path === '/api/gm/builder/stats/refresh') return true;
  if (path === '/api/gm/builder/ui-dictionary-auto/approve') return true;
  if (path === '/api/gm/builder/ui-dictionary-auto/pending-csv/upload') return true;
  if (path === '/api/gm/builder/ui-dictionary-auto/pending-clean/replace') return true;
  if (path === '/api/gm/builder/ui-dictionary-auto/pending-clean/delete-selected' || path === '/api/gm/builder/ui-dictionary-auto/pending-clean/delete-all') return true;
  if (/^\/api\/gm\/builder\/config\/version-control\/(?:gm_v[123]|ui_dictionary|category_base|category_delta)$/.test(path)) return true;
  // V038 UI-translation ONLY: verified by the same server-side derzon admin session
  // gate on this exact route. No password prompt per 10 translated cells.
  // The gate enforces HttpOnly session cookie, expiry and same-origin POST.
  if (path === '/api/gm/builder/ui-dictionary-auto/v2/client-upload') return false;
  if (path === '/api/gm/builder/translation-qa/clear-all') return true;
  if (path === '/api/gm/builder/translation-qa/scan' || path === '/api/gm/builder/translation-qa/clear-selected') return true;
  if (path === '/api/gm/builder/multilingual/finalize') return true; // DRY_RUN also uploads data; authenticate all uploads
  return (
    path === '/api/gm/builder/cafe24-member-import' ||
    path === '/api/gm/builder/record/update' ||
    path === '/api/gm/builder/record/delete-selected'
  );
}
async function requireBuilderReauth(req,res,next) {
  if (!protectedOperation(req)) return next();
  res.set('Cache-Control','no-store');
  const key = String(req.ip||'unknown');
  const now = Date.now();
  let attempt = attempts.get(key);
  if (!attempt || now-attempt.start > 15*60*1000) attempt={start:now,count:0};
  if (attempt.count>=5) return res.status(429).json({ok:false,error:'BUILDER_AUTH_RATE_LIMIT'});
  const password = req.get('x-gm-builder-admin-password') || '';
  if (!password || password.length>256) return res.status(401).json({ok:false,error:'BUILDER_REAUTH_REQUIRED'});
  const pool = req.app && req.app.locals && req.app.locals.pool;
  if (!pool) return res.status(503).json({ok:false,error:'BUILDER_AUTH_DB_UNAVAILABLE'});
  try {
    const result = await pool.query('SELECT password_hash FROM gm_member WHERE member_id=$1 LIMIT 1',[ADMIN_ID]);
    const hash = result.rows[0] && result.rows[0].password_hash;
    if (!hash || !(await gmVerifyHash(password,String(hash)))) {
      attempt.count++; attempts.set(key,attempt);
      return res.status(401).json({ok:false,error:'BUILDER_AUTH_INVALID'});
    }
    attempts.delete(key);
    res.set('X-GM-Builder-Reauth','verified');
    return next();
  } catch (e) {
    console.error('[GM_BUILDER_ADMIN_REAUTH_V001] verify failed:',e && e.code || 'UNKNOWN');
    return res.status(503).json({ok:false,error:'BUILDER_AUTH_UNAVAILABLE'});
  }
}
module.exports={requireBuilderReauth,protectedOperation};
