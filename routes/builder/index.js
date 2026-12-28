'use strict';
// GM_BUILDER_ROUTE_INDEX_V002_DOMAIN_SPLIT
//
// Builder routing rule:
//   1) Generic Builder functions stay at routes/builder/*.js
//   2) Domain-specific functions are mounted through one domain index only.
//   3) Do NOT mount an image-vector leaf route directly from this file.
//      Image-vector ownership starts at ./image_vector/index.js.
//
// This makes the request path traceable:
//   /api/gm/builder/image-vector/* -> image_vector/index.js -> one leaf module.

const express = require('express');
const router = express.Router();
// Human-initiated table changes/exports are protected before any leaf router.
router.use(require('./admin_reauth').requireBuilderReauth);
router.use(require('./guppy_translation'));
router.use(require('./external_evidence'));
const runs=require('./runs');
router.post('/api/gm/builder/runs/start',runs.start);
// Separate capability endpoint. Does not inherit or renew an administrator session.
router.post('/api/gm/work-run/:action',runs.step);
// GM_BUILDER_VECTOR_ROUTE_CONNECT_V001: reuse existing background module, no new worker algorithm.
// Activation is scoped to a deliberate Builder vector API request, never ordinary Builder page loading.
const gmVectorBackground = require('../../background/image-vector');
router.use((req,res,next)=>{
  if (!req.path.startsWith('/api/gm/background/image-vector/')) return next();
  const db=req.app&&req.app.locals&&req.app.locals.pool;
  if (!db) return res.status(503).json({ok:false,error:'BACKGROUND_DB_NOT_READY'});
  gmVectorBackground.init(db);
  return gmVectorBackground.router(req,res,next);
});


// ---- Generic Builder modules -------------------------------------------------
router.use(require('./meta'));
router.use(require('./stats_snapshot')); // snapshot-only central statistics read          // metadata / status lists
router.use(require('./download'));      // backup / download
router.use(require('./safe_update'));   // generic CSV safe update only
router.use(require('./members'));       // Cafe24 member import/export
router.use(require('./record_editor')); // direct record maintenance
router.use(require('./runtime_config'));// central runtime configuration
router.use(require('./app_update_policy')); // GM_PLAY_UPDATE_V005: public read + authorized admin write
router.use(require('./device_lang'));   // language-pack administration
router.use(require('./asset_pack'));    // category/UI static asset pack administration
router.use(require('./ui_dictionary_auto')); // UI dictionary STATIC + RUNTIME discovery
router.use(require('./multilingual')); // V002 admin-only dictionary completion
router.use(require('./translation_backfill')); // manual 25-language missing-cell backfill
router.use(require('./translation_qa')); // manual product/option translation data QA
router.use(require('./product_queue')); // product queue adaptive-concurrency monitor only
router.use(require('./detail_content')); // selected-category detail content collection
router.use(require('./product_gm_code')); // gm_category.gm_code -> gm_product.glomart_code reconciliation
router.use(require('./category_unit'));
router.use(require('./price_audit')); // GM_COLLECTOR_PRICE_V004 // category unit rule + product/option recalculation
router.use(require('./ai_usage'));      // monthly AI/API token + cost monitor (read-only)
router.use(require('./purchase_confirm')); // purchase confirm -> point grant + G-PAY agent incentive

// ---- Domain Builder modules --------------------------------------------------
router.use(require('./image_vector'));  // vector production / sync only
router.use(require('./image_hnsw'));    // HNSW / representative Builder only

module.exports = router;
