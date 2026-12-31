const express = require('express');
const router = express.Router();
const {basketEntry}=require('../services/product/landing');
// GM_BASKET_I18N_V001: reuse the verified search translation lookup for current GM_LANG.
const basketI18n = require('../services/product/i18n_search_display');

function db(req){ return req.app.locals.db || req.app.locals.pool; }

function enqueueAfterResponse(req, label, task){
  const run=()=>{
    Promise.resolve().then(task).catch((eventErr)=>{
      console.error(label, String(eventErr&&eventErr.message||eventErr));
    });
  };
  if(typeof setImmediate==='function') setImmediate(run);
  else setTimeout(run,0);
}

async function applyBasketCountDirect(req,client,row){
  const service=req.app.locals.eventService;
  if(!service || typeof service.applyBasketAdd!=='function') throw new Error('event_service_applyBasketAdd_missing');
  return service.applyBasketAdd(client,row);
}

/*
 * GM_BASKET_COUNTER_BATCH_V036
 *
 * 장바구니 카운터는 사용자 응답이 끝난 뒤 실행하되, 한 요청당 비동기 작업을 1개만 만든다.
 * SmartFit bulk-upsert에서 신규 상품이 여러 개 생겨도 상품 수만큼 setImmediate/DB 연결을 만들지 않는다.
 *
 * 처리 원칙
 * - 신규 INSERT 행만 대상이다.
 * - DB 연결 1개 + 트랜잭션 1개에서 순차 처리한다.
 * - product_not_found 등 준비되지 않은 행만 기존 이벤트 큐로 순차 전달한다.
 * - SQL 오류가 발생하면 카운터 트랜잭션 전체를 롤백하고 대상 전체를 큐로 전달한다.
 * - Map/Set/TTL 캐시 등 장기 메모리 저장은 사용하지 않는다.
 */
function basketCountsAfterResponse(req,rows){
  const targets=(Array.isArray(rows)?rows:[rows]).filter(Boolean);
  if(!targets.length) return;
  enqueueAfterResponse(req,'[SHOP_CART_CAPTURE]',()=>require('../services/shop_cart_activity').capture(db(req),targets));
  enqueueAfterResponse(req,'[EVENT_BASKET_BATCH_FAIL]',async()=>{
    const pool=db(req);
    const retry=[];
    let client=null;
    try{
      if(!pool || typeof pool.connect!=='function') throw new Error('basket_counter_db_pool_missing');
      client=await pool.connect();
      await client.query('BEGIN');
      for(const row of targets){
        const result=await applyBasketCountDirect(req,client,row);
        if(result && result.updated){
          console.log('[EVENT_BASKET_DIRECT_OK]',JSON.stringify({product_uid:row&&row.product_uid,updated:result.updated,cart_count:result.cart_count}));
        }else{
          retry.push(row);
          console.warn('[EVENT_BASKET_DIRECT_DEFER]',JSON.stringify({product_uid:row&&row.product_uid,reason:result&&result.reason||'unknown'}));
        }
      }
      await client.query('COMMIT');
    }catch(directErr){
      if(client){ try{ await client.query('ROLLBACK'); }catch(_e){} }
      retry.length=0;
      retry.push(...targets);
      console.error('[EVENT_BASKET_BATCH_FAIL]',String(directErr&&directErr.message||directErr));
    }finally{
      if(client) client.release();
    }

    if(!retry.length) return;
    const q=req.app.locals.eventQueue;
    if(!q || typeof q.enqueueBasketAdd!=='function'){
      console.error('[EVENT_BASKET_QUEUE_FALLBACK_SKIP]','event_queue_unavailable');
      return;
    }
    for(const row of retry){
      try{
        await q.enqueueBasketAdd(row);
        console.log('[EVENT_BASKET_QUEUE_FALLBACK_OK]',JSON.stringify({product_uid:row&&row.product_uid}));
      }catch(queueErr){
        console.error('[EVENT_BASKET_QUEUE_FALLBACK_FAIL]',JSON.stringify({product_uid:row&&row.product_uid,error:String(queueErr&&queueErr.message||queueErr)}));
      }
    }
  });
}

function s(v,d=null){ return v===undefined||v===null||v==='' ? d : String(v).trim(); }
function n(v,d=0){ if(v===undefined||v===null||v==='') return d; const x=Number(String(v).replace(/[^0-9.-]/g,'')); return Number.isFinite(x)?x:d; }
function splitProductUid(uid){
  const v=s(uid,'') || '';
  const p=v.split('_');
  if(p.length < 4) return { mall_code:null, pi_ii_vi:null };
  return { mall_code:p[0], pi_ii_vi:p.slice(1).join('_') };
}
function itemKey(b){
  const fromUid=splitProductUid(b.product_uid||b.productUid);
  const mall=s(b.mall_code||b.mallCode||fromUid.mall_code,'CPKR');
  const pi=s(b.pi_ii_vi||b.piIiVi||fromUid.pi_ii_vi);
  return { mall_code:mall, pi_ii_vi:pi, cart_item_key:s(b.cart_item_key||b.cartItemKey||b.basket_item_key||b.basketItemKey) };
}
function ownerWhere(b){
  const member=s(b.member_id);
  if(member) return { col:'member_id', val:member };
  return null;
}
function gmBasketCpkrHref(raw,pi,depth){
  if(!raw || (depth||0)>3)return '';
  var ids=String(pi||'').replace(/^CPKR_/i,'').split('_');
  if(ids.length!==3 || !ids.every(function(x){return /^\d{5,}$/.test(x);}))return '';
  try{
    var u=new URL(String(raw)),m=u.pathname.match(/^\/v[pm]\/products\/(\d+)\/?$/i);
    if(u.protocol==='https:'&&/(^|\.)coupang\.com$/i.test(u.hostname)&&m&&m[1]===ids[0]&&u.searchParams.get('itemId')===ids[1]&&u.searchParams.get('vendorItemId')===ids[2])return require('../services/product/stored_search_url').normalize(String(raw));
    if(u.protocol==='https:'&&/(^|\.)glomart\.kr$/i.test(u.hostname)&&/\/product\/gm_detail\.html$/i.test(u.pathname)){
      for(var k of ['product_url','productUrl','pageUrl']){var v=gmBasketCpkrHref(u.searchParams.get(k),pi,(depth||0)+1);if(v)return v;}
    }
  }catch(e){}return '';
}

const deliveryTerm=require('../services/product/delivery_term');
function rowPayload(b){
  const key=itemKey(b);
  const external=/^(CPKR|ALKR)$/.test(key.mall_code);
  const eta=external ? deliveryTerm.term(b) : s(b.delivery_eta_text||b.deliveryEtaText||b.deliveryDateText||b.deliveryRangeText);
  const bounds=external && eta ? eta.split('|').map(Number) : null;
  return {
    mall_code:key.mall_code,
    source_mall:s(b.source_mall||b.sourceMall),
    source_uid:null,
    internal_product_code:s(b.internal_product_code||b.internalProductCode),
    cafe24_product_no:s(b.cafe24_product_no||b.cafe24ProductNo),
    gm_internal_link:n(b.gm_internal_link||b.gmInternalLink,0)===1?1:0,
    member_id:s(b.member_id),
    guest_key:s(b.guest_key),
    pi_ii_vi:key.pi_ii_vi,
    cart_item_key:key.cart_item_key || ((key.mall_code||'CPKR')+'_'+key.pi_ii_vi+'::DEFAULT'),
    product_name:s(b.product_name||b.productName||b.title||b.name,''),
    option_name:s(b.option_name||b.optionName),
    option_value:s(b.option_value||b.optionValue),
    quantity:Math.max(1,n(b.quantity,1)),
    amount:n(b.amount??b.price,0),
    amount_type:s(b.amount_type||b.amountType,'unit'),
    delivery_type:s(b.delivery_type||b.deliveryType),
    delivery_fee:n(b.delivery_fee??b.deliveryFee,0),
    // ETA snapshot only; never treat it as a guaranteed delivery date.
    delivery_eta_text:eta||null,
    delivery_day_min:bounds?bounds[0]:external?null:(b.delivery_day_min!=null||b.deliveryDayMin!=null)?n(b.delivery_day_min??b.deliveryDayMin,0):null,
    delivery_day_max:bounds?bounds[1]:external?null:(b.delivery_day_max!=null||b.deliveryDayMax!=null)?n(b.delivery_day_max??b.deliveryDayMax,0):null,
    free_delivery_threshold:(b.free_delivery_threshold!=null||b.freeDeliveryThreshold!=null)?n(b.free_delivery_threshold??b.freeDeliveryThreshold,0):null,
    eta_source_updated_at:(()=>{const v=s(b.eta_source_updated_at||b.etaSourceUpdatedAt||b.delivery_eta_updated_at||b.deliveryEtaUpdatedAt);return v && /^\d{4}-\d{2}-\d{2}T/.test(v) && Number.isFinite(Date.parse(v)) ? new Date(v).toISOString() : null;})(),
    jeju_delivery_yn:s(b.jeju_delivery_yn||b.jejuDeliveryYn),
    jeju_extra_delivery_fee:(b.jeju_extra_delivery_fee!=null||b.jejuExtraDeliveryFee!=null)?n(b.jeju_extra_delivery_fee!=null?b.jeju_extra_delivery_fee:b.jejuExtraDeliveryFee,0):null,
    island_delivery_yn:s(b.island_delivery_yn||b.islandDeliveryYn),
    island_extra_delivery_fee:(b.island_extra_delivery_fee!=null||b.islandExtraDeliveryFee!=null)?n(b.island_extra_delivery_fee!=null?b.island_extra_delivery_fee:b.islandExtraDeliveryFee,0):null,
    product_url:require('../services/product/stored_search_url').normalize(s(b.product_url||b.productUrl||b.url)),
    thumb_url:s(b.thumb_url||b.thumbUrl||b.thumb_origin_url||b.thumbOriginUrl||b.thumb_file_name||b.thumbFileName),
    thumb_file_name:s(b.thumb_file_name||b.thumbFileName||b.thumb_url||b.thumbUrl||b.thumb_origin_url||b.thumbOriginUrl)
  };
}
const catalog=require('../services/basket_catalog');
function selectSql(where){
  return `SELECT *, (mall_code || '_' || pi_ii_vi) AS product_uid FROM gm_basket ${where||''}`;
}


/**
 * GM_HEADER_BASKET_COUNT_SERVER
 *
 * gm_basket은 외부 실상품 전용 테이블이다. Cafe24 주문 활성화용 더미상품은 이 테이블에 넣지 않는다.
 * 카운터는 행 개수가 아니라 현재 소유자(member_id 또는 guest_key)의 quantity 합계를 반환한다.
 * 이벤트별 +1/-1 추정값은 사용하지 않는다.
 */
async function ownerExternalCount(pool, owner){
  if(!owner || !owner.col || !s(owner.val)) return 0;
  const r=await pool.query(
    `SELECT COALESCE(SUM(GREATEST(COALESCE(quantity,1),0)),0)::bigint AS external_count
       FROM gm_basket
      WHERE ${owner.col}=$1`,
    [owner.val]
  );
  return Math.max(0,Number(r.rows[0]&&r.rows[0].external_count)||0);
}
function rowOwner(row){
  const member=s(row&&row.member_id), guest=s(row&&row.guest_key);
  if(member) return {col:'member_id',val:member};
  if(guest) return {col:'guest_key',val:guest};
  return null;
}

let __basketSchemaReady=false;
async function ensureBasketSchema(pool){
  if(__basketSchemaReady) return;
  await pool.query('ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS detail_verified_at TIMESTAMPTZ');
  // 개발 중 기존 gm_basket 테이블이 오래된 구조로 만들어진 경우를 원파일에서 직접 보강한다.
  // thumb_file_name은 파일명이 아니라 thumb_url과 같은 URL 저장 슬롯이다.
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS mall_code TEXT NOT NULL DEFAULT 'CPKR'`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS product_url TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS thumb_url TEXT NOT NULL DEFAULT ''`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS thumb_file_name TEXT`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS source_mall TEXT`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS source_uid TEXT`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS internal_product_code TEXT`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS cafe24_product_no TEXT`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS gm_internal_link INTEGER NOT NULL DEFAULT 0`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS jeju_delivery_yn TEXT`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS jeju_extra_delivery_fee INTEGER`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS island_delivery_yn TEXT`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS island_extra_delivery_fee INTEGER`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS delivery_eta_text TEXT`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS delivery_day_min INTEGER`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS delivery_day_max INTEGER`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS free_delivery_threshold INTEGER`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS eta_source_updated_at TIMESTAMPTZ`);
  await pool.query(`ALTER TABLE gm_basket ADD COLUMN IF NOT EXISTS eta_snapshot_saved_at TIMESTAMPTZ`);
  /* 기존 장바구니 식별 기준을 유지한다.
   * UNIQUE: mall_code + pi_ii_vi + owner(member_id/guest_key)
   * cart_item_key 전용 UNIQUE/index는 생성하거나 기존 제약을 삭제하지 않는다. */
  __basketSchemaReady=true;
}

async function upsertOne(pool,b,liveStart=null){
  await ensureBasketSchema(pool);
  const p=rowPayload(b);
  if(!p.mall_code) throw new Error('mall_code is required');
  if(!p.pi_ii_vi) throw new Error('pi_ii_vi is required');
  if(!p.member_id) throw new Error('member_id is required');
  p.guest_key = null;
  if(!p.product_name) throw new Error('product_name is required');
  if(!p.product_url) throw new Error('product_url is required');
  if(!p.thumb_url) throw new Error('thumb_url is required');
  if(!p.amount || p.amount <= 0) throw new Error('amount is required');
  const sql=`INSERT INTO gm_basket (
      mall_code,source_mall,source_uid,internal_product_code,cafe24_product_no,gm_internal_link,member_id,guest_key,pi_ii_vi,cart_item_key,product_name,option_name,option_value,quantity,amount,amount_type,delivery_type,delivery_fee,jeju_delivery_yn,jeju_extra_delivery_fee,island_delivery_yn,island_extra_delivery_fee,product_url,thumb_url,thumb_file_name,delivery_eta_text,delivery_day_min,delivery_day_max,free_delivery_threshold,eta_source_updated_at,eta_snapshot_saved_at,added_at,updated_at
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30::timestamptz,CASE WHEN $26::text IS NOT NULL THEN NOW() ELSE NULL END,NOW(),NOW())
    ON CONFLICT (mall_code, pi_ii_vi, (COALESCE(member_id, '')), (COALESCE(guest_key, ''))) DO UPDATE SET
      quantity=gm_basket.quantity + EXCLUDED.quantity,
      -- Only on a duplicate detail add. No extra HTTP request or basket-list lookup.
      detail_verified_at=CASE WHEN $31::timestamptz IS NOT NULL AND EXISTS (
        SELECT 1 FROM (
          SELECT normal_price,updated_at, soldout_yn, sale_status, true AS enabled
          FROM gm_product WHERE mall_code=$1 AND product_id=split_part($9,'_',1)
            AND (pi_ii_vi=$9 OR ($1='ALKR' AND product_id=$9))
          UNION ALL
          SELECT normal_price,updated_at,soldout_yn,sale_status,COALESCE(active_yn,'Y')='Y'
          FROM gm_product_option WHERE mall_code=$1 AND product_id=split_part($9,'_',1) AND pi_ii_vi=$9
          ORDER BY updated_at DESC NULLS LAST LIMIT 1
        ) latest WHERE latest.updated_at >= $31::timestamptz AND latest.enabled
          AND latest.normal_price=$15 AND COALESCE(latest.soldout_yn,'N')='N' AND lower(latest.sale_status)='active'
      ) THEN NOW() ELSE gm_basket.detail_verified_at END,
      source_mall=COALESCE(NULLIF(EXCLUDED.source_mall,''),gm_basket.source_mall),
      source_uid=COALESCE(NULLIF(EXCLUDED.source_uid,''),gm_basket.source_uid),
      internal_product_code=COALESCE(NULLIF(EXCLUDED.internal_product_code,''),gm_basket.internal_product_code),
      cafe24_product_no=COALESCE(NULLIF(EXCLUDED.cafe24_product_no,''),gm_basket.cafe24_product_no),
      gm_internal_link=GREATEST(gm_basket.gm_internal_link,EXCLUDED.gm_internal_link),
      product_name=EXCLUDED.product_name,
      option_name=EXCLUDED.option_name,
      option_value=EXCLUDED.option_value,
      amount=EXCLUDED.amount,
      amount_type=EXCLUDED.amount_type,
      delivery_type=EXCLUDED.delivery_type,
      delivery_fee=EXCLUDED.delivery_fee,
      jeju_delivery_yn=COALESCE(NULLIF(EXCLUDED.jeju_delivery_yn,''),gm_basket.jeju_delivery_yn),
      jeju_extra_delivery_fee=COALESCE(EXCLUDED.jeju_extra_delivery_fee,gm_basket.jeju_extra_delivery_fee),
      island_delivery_yn=COALESCE(NULLIF(EXCLUDED.island_delivery_yn,''),gm_basket.island_delivery_yn),
      island_extra_delivery_fee=COALESCE(EXCLUDED.island_extra_delivery_fee,gm_basket.island_extra_delivery_fee),
      delivery_eta_text=COALESCE(EXCLUDED.delivery_eta_text,gm_basket.delivery_eta_text),
      delivery_day_min=COALESCE(EXCLUDED.delivery_day_min,gm_basket.delivery_day_min),
      delivery_day_max=COALESCE(EXCLUDED.delivery_day_max,gm_basket.delivery_day_max),
      free_delivery_threshold=COALESCE(EXCLUDED.free_delivery_threshold,gm_basket.free_delivery_threshold),
      eta_source_updated_at=COALESCE(EXCLUDED.eta_source_updated_at,gm_basket.eta_source_updated_at),
      eta_snapshot_saved_at=CASE WHEN EXCLUDED.delivery_eta_text IS NOT NULL THEN NOW() ELSE gm_basket.eta_snapshot_saved_at END,
      product_url=EXCLUDED.product_url,
      thumb_url=EXCLUDED.thumb_url,
      thumb_file_name=EXCLUDED.thumb_file_name,
      updated_at=NOW()
    RETURNING *, (mall_code || '_' || pi_ii_vi) AS product_uid, (xmax = 0) AS __gm_inserted`;
  const params=[p.mall_code,p.source_mall,p.source_uid,p.internal_product_code,p.cafe24_product_no,p.gm_internal_link,p.member_id,p.guest_key,p.pi_ii_vi,p.cart_item_key,p.product_name,p.option_name,p.option_value,p.quantity,p.amount,p.amount_type,p.delivery_type,p.delivery_fee,p.jeju_delivery_yn,p.jeju_extra_delivery_fee,p.island_delivery_yn,p.island_extra_delivery_fee,p.product_url,p.thumb_url,p.thumb_file_name,p.delivery_eta_text,p.delivery_day_min,p.delivery_day_max,p.free_delivery_threshold,p.eta_source_updated_at,liveStart];
  const r=await pool.query(sql,params);
  const row=r.rows[0];
  const inserted=!!row.__gm_inserted;
  try{Object.defineProperty(row,'__gm_inserted',{value:inserted,enumerable:false,writable:false});}catch(_e){row.__gm_inserted=inserted;}
  return row;
}

router.post(['/api/basket/add','/api/gm/basket/add'], async (req,res)=>{
  const pool=db(req); if(!pool) return res.status(500).json({ok:false,error:'DB pool is not attached'});
  try{
    const body=req.body||{};
    const row=await upsertOne(pool,body,catalog.liveStart(body));
    catalog.stamp([row]);
    const external_count=await ownerExternalCount(pool,rowOwner(row));
    res.json({ok:true,item:row,external_count});
    if(row.__gm_inserted && !(req.body&&req.body.skip_cart_count)) basketCountsAfterResponse(req,[row]);
  }
  catch(e){
    try{ console.error('[GM_BASKET_ROUTE_ADD_ERROR]', e && e.message, req.body || {}); }catch(_e){}
    res.status(500).json({ok:false,error:e.message});
  }
});

router.post(['/api/basket/bulk-upsert','/api/gm/basket/bulk-upsert'], async (req,res)=>{
  const pool=db(req), b=req.body||{}, items=Array.isArray(b.items)?b.items:[];
  if(!pool) return res.status(500).json({ok:false,error:'DB pool is not attached'});
  const saved=[];
  try{
    const failed=[];
    for(const raw of items){
      try{
        const row=await upsertOne(pool,Object.assign({},raw,{member_id:b.member_id||raw.member_id,guest_key:''}));
        saved.push(row);
      }catch(itemErr){
        failed.push({ product_uid: raw && (raw.product_uid || raw.productUid || ''), error: itemErr.message });
      }
    }
    const external_count=await ownerExternalCount(pool,{col:'member_id',val:s(b.member_id)});
    res.json({ok:failed.length===0,items:saved,failed,external_count});
    if(!b.skip_cart_count){
      const insertedRows=saved.filter(row=>row.__gm_inserted);
      if(insertedRows.length) basketCountsAfterResponse(req,insertedRows);
    }
  }catch(e){ res.status(500).json({ok:false,error:e.message}); }
});

/* GM_BASKET_C24_SYNC_V011: count ONLY; no product rows returned. */
router.get('/api/gm/basket/count', async (req,res)=>{
  const pool=db(req),owner=ownerWhere(req.query||{});
  if(!pool)return res.status(500).json({ok:false,error:'DB pool is not attached'});
  if(!owner)return res.status(400).json({ok:false,error:'member_id is required'});
  try{const external_count=await ownerExternalCount(pool,owner);
    res.json({ok:true,external_count});
  }catch(e){res.status(500).json({ok:false,error:e.message});}
});

router.get(['/api/basket','/api/gm/basket/list'], async (req,res)=>{
  const pool=db(req), owner=ownerWhere(req.query||{});
  if(!pool) return res.status(500).json({ok:false,error:'DB pool is not attached'});
  if(!owner) return res.status(400).json({ok:false,error:'member_id is required'});
  // GM_CART_SERVER_V001: list query diagnostics only. SQL and JSON contract unchanged.
  const startedAt=process.hrtime.bigint();
  let dbMs=null, rowCount=null, responseMs=null;
  res.once('finish',()=>{
    const totalMs=Number(process.hrtime.bigint()-startedAt)/1e6;
    console.log('[GM_BASKET_LIST_PERF_V001]',JSON.stringify({
      status:res.statusCode, db_ms:dbMs===null?null:Number(dbMs.toFixed(1)),
      rows:rowCount, json_ms:responseMs===null?null:Number(responseMs.toFixed(1)),
      total_ms:Number(totalMs.toFixed(1))
    }));
  });
  try{
    const queryStarted=process.hrtime.bigint();
    const r=await pool.query(selectSql(`WHERE ${owner.col}=$1 ORDER BY added_at DESC`),[owner.val]);
    dbMs=Number(process.hrtime.bigint()-queryStarted)/1e6;
    rowCount=r.rows.length;
    const external_count=r.rows.reduce((sum,row)=>sum+Math.max(0,n(row.quantity,1)),0);
    // The existing basket response also carries validated current-language translations.
    // No Google call, no translation source write and no extra client API round trip.
    const basketLang=basketI18n.langOf(req.query&&req.query.gm_lang);
    const basketItems=r.rows.map(row=>Object.assign({},row));
    if(req.query.catalog==='1')catalog.stamp(basketItems);
    if(basketLang && basketItems.length){
      const references=basketItems.map(row=>{
        const mall=s(row.mall_code,'').toUpperCase();
        const pi=s(row.pi_ii_vi,'');
        // CPKR product identity is PID; OPTION identity is full PID_IID_VID.
        // Do not manufacture identifiers for other/unknown malls.
        const pid=mall==='CPKR'&&/^\d+_\d+_\d+$/.test(pi)?pi.split('_')[0]:
          (mall==='ALKR'&&/^\d+$/.test(pi)?pi:'');
        return {mall_code:mall,product_id:pid,product_name:s(row.product_name,'')};
      });
      const active=references.map((ref,i)=>ref.product_id?i:-1).filter(i=>i>=0);
      if(active.length){
        const source=active.map(i=>references[i]);
        const enriched=active.map(i=>Object.assign({},basketItems[i]));
        try{
          await basketI18n.attach(pool,source,enriched,basketLang);
          active.forEach((index,j)=>{
            const t=enriched[j],orig=basketItems[index],options=Array.isArray(t.options)?t.options:[];
            const chosen=options.find(o=>String(o.pi_ii_vi||'')===String(orig.pi_ii_vi||''));
            orig.product_id=source[j].product_id;
            orig.i18n_lang=basketLang;
            orig.original_product_name=source[j].product_name;
            orig.translated_name=t.translated_name||null;
            orig.translation_engine=t.translation_engine||null;
            orig.translate_required=t.translate_required||'N';
            if(chosen){
              orig.original_option_name=chosen.original_option_name||'';
              orig.translated_option_name=chosen.translated_option_name||null;
              orig.option_translation_engine=chosen.translation_engine||null;
              orig.option_translate_required=chosen.translate_required||'N';
            }
          });
        }catch(e){console.warn('[GM_BASKET_I18N_LOOKUP_FAIL]',String(e&&e.message||e));}
      }
    }

    const jsonStarted=process.hrtime.bigint();
    if(req.query.catalog==='1')res.set('Cache-Control','private, no-store');
    res.json({ok:true,items:basketItems,external_count});
    responseMs=Number(process.hrtime.bigint()-jsonStarted)/1e6;
  }
  catch(e){ res.status(500).json({ok:false,error:e.message}); }
});

/*
 * 외부상품 주문서 미완료 표시.
 * - 평상시 외부 장바구니: source_uid = NULL
 * - 주문서 진입 외부상품: source_uid = pi_ii_vi
 * 회원당 진행 중 외부 주문은 한 묶음만 유지한다.
 */
router.post('/api/gm/basket/order-pending', async (req,res)=>{
  const pool=db(req), b=req.body||{}, owner=ownerWhere(b);
  if(!pool) return res.status(500).json({ok:false,error:'DB pool is not attached'});
  if(!owner) return res.status(400).json({ok:false,error:'member_id is required'});
  const action=s(b.action,'mark');
  const keys=Array.isArray(b.cart_item_keys)?b.cart_item_keys.map(x=>s(x)).filter(Boolean):[];
  const client=await pool.connect();
  try{
    await ensureBasketSchema(client);
    await client.query('BEGIN');
    const cleared=await client.query(
      `UPDATE gm_basket
          SET source_uid=NULL, updated_at=NOW()
        WHERE ${owner.col}=$1
          AND COALESCE(source_uid,'')<>''
          AND COALESCE(internal_product_code,'')=''
          AND COALESCE(cafe24_product_no,'')=''
        RETURNING cart_item_key`,
      [owner.val]
    );
    let marked={rows:[]};
    if(action==='mark'){
      if(!keys.length) throw new Error('cart_item_keys are required');
      marked=await client.query(
        `UPDATE gm_basket
            SET source_uid=pi_ii_vi, updated_at=NOW()
          WHERE ${owner.col}=$1
            AND cart_item_key = ANY($2::text[])
            AND COALESCE(internal_product_code,'')=''
            AND COALESCE(cafe24_product_no,'')=''
          RETURNING *, (mall_code || '_' || pi_ii_vi) AS product_uid`,
        [owner.val,keys]
      );
      if(marked.rows.length!==keys.length){
        throw new Error(`pending_mark_mismatch:${marked.rows.length}/${keys.length}`);
      }
      if(b.catalog===1){
        catalog.stamp(marked.rows);
        if(!catalog.matches(marked.rows,b.expected)){
          await client.query('ROLLBACK');
          return res.status(409).json({ok:false,error:'BASKET_CATALOG_CHANGED'});
        }
      }
    }else if(action!=='clear'){
      throw new Error('unsupported action');
    }
    await client.query('COMMIT');
    res.json({ok:true,action,cleared:cleared.rows.length,updated:marked.rows.length,items:marked.rows});
  }catch(e){
    try{await client.query('ROLLBACK');}catch(_e){}
    res.status(500).json({ok:false,error:e.message});
  }finally{client.release();}
});

// V038: update only an existing member basket row. No INSERT or counter event.
router.post('/api/gm/basket/detail-refresh',async(req,res)=>{
  const b=req.body||{},owner=ownerWhere(b),old=s(b.old_pi,''),observed=s(b.observed_pi,''),start=Date.parse(b.started_at);
  let price=Number(b.observed_price);
  const fromVariant=b.variant_lookup===true&&b.mall_code==='CPKR'&&old===observed&&String(b.landing_pid)===old.split('_')[0];
  const a=old.split('_'),v=observed.split('_');
  if(b.mall_code==='ALKR'&&owner&&/^\d+$/.test(old)&&old===observed&&Number.isFinite(start)&&start<=Date.now()&&Date.now()-start<=3600000&&Number.isFinite(price)&&price>0){
    try{
    const pool=db(req);
    await ensureBasketSchema(pool);
    const r=await pool.query(`UPDATE gm_basket b SET detail_verified_at=NOW(),updated_at=NOW(),amount=$3
      WHERE b.member_id=$1 AND b.mall_code='ALKR' AND b.pi_ii_vi=$2 AND EXISTS (
        SELECT 1 FROM gm_product p WHERE p.mall_code='ALKR' AND p.product_id=$2 AND p.updated_at >= $4::timestamptz
        AND p.normal_price=$3 AND COALESCE(p.soldout_yn,'N')='N' AND lower(p.sale_status)='active')
      RETURNING b.*,('ALKR_'||b.pi_ii_vi) AS product_uid`,[owner.val,old,price,new Date(start)]);
    return res.json(r.rows.length?{ok:true,item:r.rows[0]}:{ok:false,pending:true});
    }catch(_){return res.status(500).json({ok:false,error:'DETAIL_REFRESH_FAILED'});}
  }
  if(!owner||!/^\d{5,}_\d{5,}_\d{5,}$/.test(old)||!/^\d{5,}_\d{5,}_\d{5,}$/.test(observed)||a[0]!==v[0]||a[2]!==v[2]||!Number.isFinite(start)||start>Date.now()||Date.now()-start>3600000||(!fromVariant&&(!Number.isFinite(price)||price<=0)))return res.status(400).json({ok:false,error:'INVALID_REFRESH'});
  let c;
  try{
    await ensureBasketSchema(db(req));
    c=await db(req).connect();await c.query('BEGIN');
    const oldRows=await c.query(`SELECT * FROM gm_basket WHERE member_id=$1 AND mall_code='CPKR' AND pi_ii_vi=$2 FOR UPDATE`,[owner.val,old]);
    const existing=oldRows.rows[0];
    if(!existing){await c.query('ROLLBACK');return res.json({ok:false,error:'BASKET_ROW_NOT_FOUND'});}
    // Representative and options have identical identity semantics. Price uses the
    // same mall_sale_price field as the existing basket add bridge.
    const p=await c.query(`SELECT product_id,item_id,vendor_item_id,pi_ii_vi,product_url,mall_sale_price,normal_price,soldout_yn,sale_status,delivery_fee,delivery_type,delivery_eta_text,updated_at FROM gm_product WHERE mall_code='CPKR' AND product_id=$1 AND vendor_item_id=$2
      UNION ALL SELECT product_id,item_id,vendor_item_id,pi_ii_vi,product_url,mall_sale_price,normal_price,soldout_yn,sale_status,delivery_fee,delivery_type,delivery_eta_text,updated_at FROM gm_product_option WHERE mall_code='CPKR' AND product_id=$1 AND vendor_item_id=$2 AND COALESCE(active_yn,'Y')='Y' ORDER BY updated_at DESC NULLS LAST LIMIT 1`,[a[0],a[2]]);
    const x=p.rows[0];
    // A search URL may land on another colour. Only the requested, freshly
    // collected variant may supply the price, never the landing variant.
    if(fromVariant&&x)price=Number(x.normal_price);
    // A final collector event precedes upload ACK. Require a fresh committed
    // exact identity and matching observed price, never copy stale FAST data.
    if(!x||!Number.isSafeInteger(price)||price<=0||String(x.pi_ii_vi)!==observed||new Date(x.updated_at).getTime()<start||!Number.isFinite(new Date(x.updated_at).getTime())||String(x.soldout_yn).toUpperCase()==='Y'||String(x.sale_status).toLowerCase()!=='active'||Number(x.normal_price)!==price){await c.query('ROLLBACK');return res.json({ok:false,pending:true});}
    // A price refresh must not replace the original search with another customer's link.
    const url=basketEntry(existing.product_url,observed) ||
      gmBasketCpkrHref(x.product_url,observed,0)||gmBasketCpkrHref(existing.product_url,observed,0);
    if(!url){await c.query('ROLLBACK');return res.json({ok:false,error:'NO_VALID_STORED_URL'});}
    if(old!==observed){
      const collision=await c.query(`SELECT 1 FROM gm_basket WHERE member_id=$1 AND mall_code='CPKR' AND pi_ii_vi=$2 FOR UPDATE`,[owner.val,observed]);
      if(collision.rows.length){await c.query('ROLLBACK');return res.json({ok:false,error:'IID_COLLISION_NO_OVERWRITE'});}
    }
    const r=await c.query(`UPDATE gm_basket SET detail_verified_at=NOW(),pi_ii_vi=$3,amount=$4,product_url=$5,delivery_fee=COALESCE($6,delivery_fee),delivery_type=COALESCE(NULLIF($7,''),delivery_type),delivery_day_max=CASE WHEN $8::text<>'' THEN split_part($8,'|',2)::int WHEN pi_ii_vi=$3 THEN delivery_day_max END,delivery_day_min=CASE WHEN $8::text<>'' THEN split_part($8,'|',1)::int WHEN pi_ii_vi=$3 THEN delivery_day_min END,delivery_eta_text=CASE WHEN $8::text<>'' THEN $8 WHEN pi_ii_vi=$3 AND delivery_eta_text ~ '^[0-9]{1,3}[|][0-9]{1,3}$' THEN delivery_eta_text ELSE '' END,updated_at=NOW() WHERE member_id=$1 AND mall_code='CPKR' AND pi_ii_vi=$2 RETURNING *, (mall_code||'_'||pi_ii_vi) AS product_uid`,[owner.val,old,observed,price,url,x.delivery_fee,x.delivery_type,deliveryTerm.stored(x.delivery_eta_text)]);
    await c.query('COMMIT');return res.json({ok:true,item:r.rows[0]});
  }catch(e){if(c)try{await c.query('ROLLBACK');}catch(_){}console.error('[GM_BASKET_DETAIL_REFRESH_V038]',String(e&&e.message||e));return res.status(500).json({ok:false,error:'DETAIL_REFRESH_FAILED'});}
  finally{if(c)c.release();}
});

router.post(['/api/basket/quantity','/api/gm/basket/update'], async (req,res)=>{
  const pool=db(req), b=req.body||{}, owner=ownerWhere(b), key=itemKey(b), qty=Math.max(1,n(b.quantity,1));
  if(!pool) return res.status(500).json({ok:false,error:'DB pool is not attached'});
  if(!owner || (!key.cart_item_key && (!key.mall_code || !key.pi_ii_vi))) return res.status(400).json({ok:false,error:'cart_item_key or mall_code/pi_ii_vi and member_id are required'});
  try{ const r=key.cart_item_key
    ? await pool.query(`UPDATE gm_basket SET quantity=$1, updated_at=NOW() WHERE cart_item_key=$2 AND ${owner.col}=$3 RETURNING *, (mall_code || '_' || pi_ii_vi) AS product_uid`,[qty,key.cart_item_key,owner.val])
    : await pool.query(`UPDATE gm_basket SET quantity=$1, updated_at=NOW() WHERE mall_code=$2 AND pi_ii_vi=$3 AND ${owner.col}=$4 RETURNING *, (mall_code || '_' || pi_ii_vi) AS product_uid`,[qty,key.mall_code,key.pi_ii_vi,owner.val]); const external_count=await ownerExternalCount(pool,owner); res.json({ok:true,item:r.rows[0]||null,external_count}); }
  catch(e){ res.status(500).json({ok:false,error:e.message}); }
});

router.delete(['/api/basket/delete','/api/gm/basket/item'], async (req,res)=>{
  const pool=db(req), b=req.body||{}, owner=ownerWhere(b);
  const productUids=Array.isArray(b.product_uids)?b.product_uids.map(x=>s(x)).filter(Boolean):[];
  const cartItemKeys=Array.isArray(b.cart_item_keys)?b.cart_item_keys.map(x=>s(x)).filter(Boolean):[];
  const keys=Array.isArray(b.items)?b.items.map(itemKey).filter(k=>k.mall_code&&k.pi_ii_vi):[];
  const single=itemKey(b);
  if(single.mall_code && single.pi_ii_vi) keys.push(single);
  if(!pool) return res.status(500).json({ok:false,error:'DB pool is not attached'});
  if(!owner || (!productUids.length && !cartItemKeys.length && !keys.length)) return res.status(400).json({ok:false,error:'basket item key and member_id/guest_key are required'});
  try{
    let deleted=[];
    if(cartItemKeys.length){
      const r=await pool.query(`DELETE FROM gm_basket WHERE ${owner.col}=$1 AND cart_item_key = ANY($2::text[]) RETURNING cart_item_key`,[owner.val,cartItemKeys]);
      deleted=deleted.concat(r.rows.map(x=>x.cart_item_key));
    }
    if(productUids.length){
      const r=await pool.query(`DELETE FROM gm_basket WHERE ${owner.col}=$1 AND (mall_code || '_' || pi_ii_vi) = ANY($2::text[]) RETURNING (mall_code || '_' || pi_ii_vi) AS product_uid`,[owner.val,productUids]);
      deleted=deleted.concat(r.rows.map(x=>x.product_uid));
    }
    for(const k of keys){
      const r=k.cart_item_key
        ? await pool.query(`DELETE FROM gm_basket WHERE ${owner.col}=$1 AND cart_item_key=$2 RETURNING cart_item_key`,[owner.val,k.cart_item_key])
        : await pool.query(`DELETE FROM gm_basket WHERE ${owner.col}=$1 AND mall_code=$2 AND pi_ii_vi=$3 RETURNING (mall_code || '_' || pi_ii_vi) AS product_uid`,[owner.val,k.mall_code,k.pi_ii_vi]);
      deleted=deleted.concat(r.rows.map(x=>x.cart_item_key||x.product_uid).filter(Boolean));
    }
    const external_count=await ownerExternalCount(pool,owner);
    res.json({ok:true,deleted:Array.from(new Set(deleted)),external_count});
  }catch(e){ res.status(500).json({ok:false,error:e.message}); }
});

module.exports=router;
