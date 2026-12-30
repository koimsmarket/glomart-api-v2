'use strict';
const optionTextSql=require('../../services/product/i18n_option_text');


/* GM_DETAIL_FAST_SERVER_V003_SPLIT
 * 2026-10-01
 * 목적:
 * - 기존 routes/product.js를 키우지 않고, 9/3 정상 동작했던 detail-fast를 독립 라우터로 복구한다.
 * - PID로 gm_product 대표 1행 + 같은 PID의 활성 gm_product_option 전체를 읽는다.
 * - 고객 노출 가격은 normal_price만 사용한다.
 * - CPKR은 PID로 대표+추가옵션을 조립하고 요청 VID 일치 시에만 selected=true로 표시한다.
 * - exact option이 없으면 임의 다른 옵션을 selected 처리하지 않는다.
 * 비담당:
 * - product UPSERT / queue / keyword / unit price 계산 / collector 수정 없음.
 */

const express = require('express');
const router = express.Router();
const VERSION = 'GM_DETAIL_FAST_SERVER_V008_PARALLEL_RANKER_V027';
const searchRanker=require('../../services/GM_SEARCH_RANKER');
function validSellingPrice(v){const n=Number(v);return Number.isFinite(n)&&n>0;}
const OPTION_LANGS=new Set(['en','zh','vi','ja','tw','th','uz','ne','km','id','tl','mn','my','kk','si','ru','bn','ur','lo','hi','tr','fa','es','fr']);

function db(req){ return req.app.locals.db || req.app.locals.pool; }
function C(v){ return String(v == null ? '' : v).replace(/[\u00A0\u200B-\u200D\uFEFF]/g,' ').replace(/\s+/g,' ').trim(); }
function U(v){
  let s=C(v);
  if(!s) return '';
  if(s.indexOf('//')===0) s='https:'+s;
  return s;
}
// Do not normalize a stored URL. Parse a copy only to verify its exact option identity.
function exactCoupangSourceUrl(value,pid,iid,vid){
  if(typeof value!=='string'||!value) return '';
  try{
    const u=new URL(value);
    const m=u.pathname.match(/^\/v[pm]\/products\/(\d{5,})\/?$/i);
    if(!m||!/^https?:$/.test(u.protocol)||!/(^|\.)coupang\.com$/i.test(u.hostname))return '';
    if(m[1]!==String(pid)||u.searchParams.get('itemId')!==String(iid)||u.searchParams.get('vendorItemId')!==String(vid))return '';
    return value;
  }catch(_e){return '';}
}
function thumbList(row){
  const out=[], seen=new Set();
  function push(v){
    if(v && typeof v==='object') v=v.url||v.src||v.image||v.imageUrl||'';
    v=U(v); if(!v||seen.has(v)) return;
    seen.add(v); out.push(v);
  }
  push(row&&row.thumb_origin_url);
  const raw=row&&row.thumb_json;
  if(Array.isArray(raw)) raw.forEach(push);
  else if(raw && typeof raw==='object') Object.values(raw).forEach(push);
  else if(C(raw)){
    let parsed=null;
    try{ parsed=JSON.parse(raw); }catch(_e){}
    if(Array.isArray(parsed)) parsed.forEach(push);
    else if(parsed && typeof parsed==='object') Object.values(parsed).forEach(push);
    else C(raw).split('|').forEach(push);
  }
  return out.slice(0,10);
}
function ok(res,payload){ return res.json(Object.assign({ok:true,version:VERSION},payload||{})); }
function fail(res,status,error,extra){ return res.status(status).json(Object.assign({ok:false,version:VERSION,error},extra||{})); }

router.get('/api/gm/product/detail-fast', async (req,res)=>{
  const pool=db(req);
  if(!pool) return fail(res,500,'DB pool is not attached');

  try{
    let mall=C(req.query.mall_code||req.query.mallCode||'').toUpperCase();
    const raw=C(req.query.pi_ii_vi||req.query.piIiVi||req.query.gm_key||req.query.key||req.query.product_uid||req.query.productUid||'');
    if(/^(ALI|ALIEXPRESS)$/.test(mall)) mall='ALKR';
    if(!mall) mall=/^ALKR_/i.test(raw)?'ALKR':'CPKR';

    const key=raw.replace(/^(CPKR|ALKR)_/i,'');
    const parts=key.split('_').filter(Boolean);
    const pid=C(req.query.product_id||req.query.productId||parts[0]||'');
    const iid=C(parts[1]||'');
    const vid=C(parts[2]||'');

    if(!pid){
      console.log('[GM_PRODUCT_DETAIL_FAST_MISS]',{version:VERSION,reason:'PID_EMPTY',mall_code:mall,key:raw});
      return ok(res,{found:false,item:null,reason:'PID_EMPTY'});
    }

    // V027: Independent DB lookups start together. URL ranking is applied only
    // after their results arrive; a missing optional detail table is non-fatal.
    const targetLang=C(req.query.gm_lang||'').toLowerCase().replace(/_/g,'-').split('-')[0];
    const t0=Date.now();
    const productQuery=pool.query(`
      SELECT product_uid,mall_code,product_id,item_id,vendor_item_id,pi_ii_vi,
             product_name,mall_product_name,product_url,category_keyword,normal_price,discount_price,
             delivery_fee,delivery_eta_text,delivery_type,
             jeju_delivery_yn,jeju_extra_delivery_fee,island_delivery_yn,island_extra_delivery_fee,
             thumb_origin_url,thumb_json,soldout_yn,sale_status,
             buyable_qty,min_order_qty,max_order_qty,updated_at
        FROM gm_product
       WHERE mall_code=$1 AND product_id=$2
       ORDER BY updated_at DESC NULLS LAST
       LIMIT 1`,[mall,pid]);
    const optionQuery=pool.query(`
      SELECT product_id,item_id,vendor_item_id,pi_ii_vi,product_url,updated_at,option_name,${optionTextSql('gm_product_option')} AS option_display_name,option_image_url,
             normal_price,discount_price,delivery_fee,delivery_eta_text,delivery_type,
             soldout_yn,sale_status,buyable_qty,min_order_qty,max_order_qty
        FROM gm_product_option
       WHERE mall_code=$1
         AND product_id=$2
         AND COALESCE(active_yn,'Y')='Y'
       ORDER BY updated_at DESC NULLS LAST,option_sort_no ASC,pi_ii_vi ASC`,[mall,pid]);
    // Detail-content stores body JSON, not a guaranteed URL. Read only likely
    // top-level URL fields, without fetching the entire content blob.
    const detailQuery=mall==='CPKR'?pool.query(`SELECT
      COALESCE(content_json->>'page_url',content_json->>'pageUrl',
               content_json->>'product_url',content_json->>'productUrl',
               content_json->>'detailUrl',content_json->>'url','') AS source_url
      FROM gm_cpkr_detail_content WHERE product_id=$1`,[pid]):Promise.resolve({rows:[]});
    const translationQuery=OPTION_LANGS.has(targetLang)?pool.query(`SELECT o.pi_ii_vi,${optionTextSql('o')} AS option_display_name,t.ko,t."${targetLang}" AS translated,
        t.translation_source,t.translation_status
        FROM gm_product_option o LEFT JOIN gm_option_translation t
        ON t.mall_code=o.mall_code AND t.pi_vi=o.product_id||'_'||o.vendor_item_id
        WHERE o.mall_code=$1 AND o.product_id=$2 AND COALESCE(o.active_yn,'Y')='Y'`,[mall,pid]):Promise.resolve({rows:[]});
    const settled=await Promise.allSettled([productQuery,optionQuery,detailQuery,translationQuery]);
    const [productResult,optionResult,detailResult,translationResult]=settled;
    if(productResult.status!=='fulfilled')throw productResult.reason;
    if(optionResult.status!=='fulfilled')throw optionResult.reason;
    const pr=productResult.value,or=optionResult.value;
    if(detailResult.status!=='fulfilled')console.warn('[GM_DETAIL_FAST_OPTIONAL_DETAIL_ERROR]',String(detailResult.reason&&detailResult.reason.message||detailResult.reason));
    if(translationResult.status!=='fulfilled')console.warn('[GM_DETAIL_FAST_OPTIONAL_I18N_ERROR]',String(translationResult.reason&&translationResult.reason.message||translationResult.reason));
    console.log('[GM_DETAIL_FAST_PARALLEL_V027]',{mall_code:mall,product_id:pid,elapsed_ms:Date.now()-t0,
      detail_ok:detailResult.status==='fulfilled',i18n_ok:translationResult.status==='fulfilled'});
    if(!pr.rows.length){
      console.log('[GM_PRODUCT_DETAIL_FAST_MISS]',{version:VERSION,reason:'PID_NOT_FOUND',mall_code:mall,product_id:pid});
      return ok(res,{found:false,item:null,reason:'PID_NOT_FOUND'});
    }
    const p=pr.rows[0];
    /* 상품 상태는 시간 경과로 자동 복구하지 않는다.
       외부 수집에서 정상 판매 상태가 다시 들어올 때만 upsert가 active로 복구한다. */
    const storedSoldout=String(p.soldout_yn||'N').toUpperCase()==='Y';
    const storedSaleStatus=C(p.sale_status).toLowerCase()||'active';
    // Existing option translation semantics, based on the independent parallel result.
    let optionTranslations=new Map();
    for(const row of (translationResult.status==='fulfilled'?translationResult.value.rows:[])){
      const source=C(row.option_display_name),meta=row.translation_source||{};
      if(!/[가-힣ㄱ-ㅎㅏ-ㅣ]/.test(source)||C(row.ko)!==source)continue;
      if(C(row.translation_status)==='U'&&C(meta['__original_'+targetLang])!==source)continue;
      if(C(row.translated))optionTranslations.set(C(row.pi_ii_vi),C(row.translated));
    }
    // Select the latest server IID for the same PID + vendor-item ID.
    const requireExact=(mall==='CPKR' && !!vid);
    const seenVendorIds=new Set();
    const currentOptionRows=(or.rows||[]).filter(o=>{
      if(mall!=='CPKR')return true;
      const vidKey=C(o.vendor_item_id);
      if(!vidKey||seenVendorIds.has(vidKey))return false;
      seenVendorIds.add(vidKey);
      return true;
    });
    const options=currentOptionRows.map(o=>{
      const exact=(!requireExact) ? false : (String(o.vendor_item_id||'')===vid);
      const sold=String(o.soldout_yn||'N').toUpperCase()==='Y';
      const saleStatus=C(o.sale_status).toLowerCase();
      return {
        name:o.option_display_name||o.option_name||'기본상품',
        optionName:o.option_display_name||o.option_name||'기본상품',
        option_display_name:o.option_display_name||'',
        gm_option_translation:optionTranslations.get(C(o.pi_ii_vi))||'',
        productId:o.product_id, itemId:o.item_id, vendorItemId:o.vendor_item_id,
        product_url:exactCoupangSourceUrl(o.product_url,o.product_id,o.item_id,o.vendor_item_id),
        key:o.pi_ii_vi, pi_ii_vi:o.pi_ii_vi,
        selected:exact&&validSellingPrice(o.normal_price)&&!sold&&saleStatus==='active',
        price:o.normal_price||0, priceText:o.normal_price||0,
        normal_price:o.normal_price||0, discount_price:o.discount_price||0,
        optionImage:o.option_image_url||'', option_image_url:o.option_image_url||'',
        shippingBadge:o.delivery_type||'', deliveryType:o.delivery_type||'', delivery_type:o.delivery_type||'',
        shippingFeeText:o.delivery_fee||0, deliveryFee:o.delivery_fee||0, delivery_fee:o.delivery_fee||0,
        delivery_eta_text:o.delivery_eta_text||'',
        soldout:sold, disabled:sold||saleStatus!=='active'||!validSellingPrice(o.normal_price),
        buyable_qty:o.buyable_qty, min_order_qty:o.min_order_qty, max_order_qty:o.max_order_qty
      };
    });

    // CPKR option assembly is PID-based: include the gm_product representative
    // regardless of which VID (if any) the caller supplied.
    const representativeMatch=mall==='CPKR' && !!C(p.vendor_item_id);
    const representative=representativeMatch?{
      productId:p.product_id,itemId:p.item_id,vendorItemId:p.vendor_item_id,pi_ii_vi:p.pi_ii_vi,
      product_url:exactCoupangSourceUrl(p.product_url,p.product_id,p.item_id,p.vendor_item_id),
      price:p.normal_price||0,priceText:p.normal_price||0,
      normal_price:p.normal_price,discount_price:p.discount_price,delivery_fee:p.delivery_fee,
      delivery_type:p.delivery_type,delivery_eta_text:p.delivery_eta_text,buyable_qty:p.buyable_qty,
      min_order_qty:p.min_order_qty,max_order_qty:p.max_order_qty
    }:null;
    // V039: one option contract for all consumers; no duplicate representative VID.
    if(representative){
      Object.assign(representative,{selected:!!vid&&C(p.vendor_item_id)===vid&&validSellingPrice(p.normal_price)&&!storedSoldout&&storedSaleStatus==='active',
        key:p.pi_ii_vi,name:p.product_name,optionName:p.product_name,
        optionImage:p.thumb_origin_url||'',option_image_url:p.thumb_origin_url||'',
        shippingBadge:p.delivery_type||'',deliveryType:p.delivery_type||'',
        shippingFeeText:p.delivery_fee||0,deliveryFee:p.delivery_fee||0,
        soldout:storedSoldout,disabled:storedSoldout||storedSaleStatus!=='active'||!validSellingPrice(p.normal_price)});
      // Remove every legacy duplicate of the representative VID, not just one.
      for(let i=options.length-1;i>=0;i--){
        if(C(options[i].vendorItemId)===C(p.vendor_item_id))options.splice(i,1);
      }
      options.unshift(representative);
    }
    // Requested VID selects an option only after PID-based assembly.
    // No requested VID / unknown VID: do not silently select another option.
    const sel=options.find(o=>o.selected&&!o.disabled&&validSellingPrice(o.normal_price))||null;
    // Only GM_SEARCH_RANKER decides URL rank. Route supplies independent sources.
    const detailRaw=detailResult.status==='fulfilled'&&detailResult.value.rows.length
      ? detailResult.value.rows[0].source_url : '';
    const validatedDetailUrl=sel?exactCoupangSourceUrl(detailRaw,pid,sel.itemId,sel.vendorItemId):'';
    // CPKR URL policy belongs exclusively to Ranker. ALKR retains its original behavior.
    const rankedUrl=mall==='CPKR'?searchRanker.rankDetailUrl({mall,pid,selectedOption:sel,
      detailUrl:detailRaw,productUrl:p.product_url,optionUrl:sel&&sel.product_url}):
      {url:sel?(sel.product_url||exactCoupangSourceUrl(p.product_url,p.product_id,sel.itemId,sel.vendorItemId)):'',rank:'LEGACY_ALKR',policy:'UNCHANGED'};
    // A synthesized URL is the final fallback in the existing Runtime; do not
    // preempt a valid incoming source URL when no stored URL exists.
    if(mall==='CPKR' && rankedUrl.url){
      rankedUrl.url=await require('../../services/product/coupang_keyword').detailLink(pool,rankedUrl.url);
      if(!rankedUrl.url)rankedUrl.rank='NONE';
    }
    const needsSearchUrl=mall==='CPKR' && sel && storedSaleStatus==='active' &&
      !storedSoldout && !/[?&]rank=\d+(?:&|$)/.test(rankedUrl.url);
    const koreanTerm=needsSearchUrl&&/[가-힣]/.test(p.category_keyword||'')?C(p.category_keyword):'';
    const fallbackUrl=needsSearchUrl?searchRanker.fallbackSearchUrl(pid,sel,koreanTerm||p.product_name||p.mall_product_name):'';
    const selectedUrl=rankedUrl.rank==='CANONICAL'?'':rankedUrl.url;
    // All Runtime entry fields reflect the Ranker decision, not competing policies.
    // The originally collected detail URL is exposed separately for diagnostics.
    if(sel&&selectedUrl)sel.product_url=selectedUrl;
    const images=thumbList(p);
    const requestKey=[pid,iid,vid].filter(Boolean).join('_')||pid;
    // GM_CPKR_IID_SYNC_V001: never return the caller's stale IID in an accepted FAST key.
    const resolvedKey=(mall==='CPKR' && sel)
      ? [pid,C(sel.itemId),C(sel.vendorItemId)].join('_') : requestKey;

    // Selected by VID for CPKR; price and delivery belong to that exact vendor item.
    // exact miss에서는 대표행 가격으로 임의 옵션을 선택한 것처럼 만들지 않는다.
    const requestedOption=!!vid&&options.some(o=>C(o.vendorItemId)===vid);
    const sale=sel ? Number(sel.normal_price||0) : (requestedOption?0:(validSellingPrice(p.normal_price)?Number(p.normal_price):0));
    const fee=sel ? Number(sel.delivery_fee||0) : Number(p.delivery_fee||0);
    const dtype=sel ? C(sel.delivery_type) : C(p.delivery_type);
    const eta=sel ? C(sel.delivery_eta_text) : C(p.delivery_eta_text);

    const item={
      __gmPayloadSource:'SERVER_FAST', __gmServerFast:true, __gmPartial:true, partial:true, phase:'SERVER_FAST',
      gm_key:resolvedKey, key:resolvedKey,
      product_uid:p.product_uid, mall_code:p.mall_code, mallCode:p.mall_code,
      productId:p.product_id, product_id:p.product_id,
      // 요청 identity는 유지하고 PID 조립 목록에서 요청 VID가 일치할 때만 selected 처리한다.
      itemId:sel?sel.itemId:(p.item_id||iid||''), item_id:sel?sel.itemId:(p.item_id||iid||''),
      vendorItemId:sel?sel.vendorItemId:(vid||p.vendor_item_id||''), vendor_item_id:sel?sel.vendorItemId:(vid||p.vendor_item_id||''),
      pi_ii_vi:sel?sel.pi_ii_vi:(p.pi_ii_vi||requestKey),
      product_url:selectedUrl, productUrl:selectedUrl,
      detail_page_url:selectedUrl, detailPageUrl:selectedUrl,
      source_detail_page_url:validatedDetailUrl, search_fallback_url:fallbackUrl,
      url_rank:rankedUrl.rank==='CANONICAL'?'NONE':rankedUrl.rank, url_rank_policy:rankedUrl.policy,
      title:p.product_name||p.mall_product_name||'', productName:p.product_name||p.mall_product_name||'', mallProductName:p.mall_product_name||'',
      price:sale, priceText:sale, normal_price:sale,
      discount_price:sel?sel.discount_price:(p.discount_price||0),
      delivery_fee:fee, deliveryFee:fee, delivery_eta_text:eta, deliveryType:dtype, delivery_type:dtype,
      jeju_delivery_yn:p.jeju_delivery_yn, jeju_extra_delivery_fee:p.jeju_extra_delivery_fee||0,
      island_delivery_yn:p.island_delivery_yn, island_extra_delivery_fee:p.island_extra_delivery_fee||0,
      soldout_yn:storedSoldout?'Y':'N', sale_status:storedSaleStatus, temporarySoldout:false,
      buyable_qty:sel?sel.buyable_qty:p.buyable_qty,
      min_order_qty:sel?sel.min_order_qty:p.min_order_qty,
      max_order_qty:sel?sel.max_order_qty:p.max_order_qty,
      mainImage:images[0]||'', image:images[0]||'', thumbnail:images[0]||'', thumb_url:images[0]||'',
      images, thumbnailImages:images,
      flatOptionRows:options, optionRows:options, options,
      selected_found:!!sel,
      price_valid:validSellingPrice(sale), price_missing:!validSellingPrice(sale),
      selected_item_id:sel?sel.itemId:'', selected_vendor_item_id:sel?sel.vendorItemId:'',
      requested_item_id:iid, requested_vendor_item_id:vid,
      iid_source:(mall==='CPKR'?(sel?'MATCHED_SERVER_OPTION':'UNVERIFIED'):'SERVER_PRODUCT'),
      server_updated_at:p.updated_at||null
    };

    console.log('[GM_PRODUCT_DETAIL_FAST_OK]',{
      version:VERSION, mall_code:p.mall_code, product_id:p.product_id,
      requested_iid:iid||'', requested_vid:vid||'', selected_found:!!sel,
      images:images.length, options:options.length, url_rank:rankedUrl.rank
    });
    return ok(res,{found:true,item});
  }catch(e){
    console.error('[GM_PRODUCT_DETAIL_FAST_ERROR]',{version:VERSION,error:String(e&&e.stack||e)});
    return fail(res,500,'detail fast lookup failed',{detail:String(e&&e.message||e)});
  }
});

module.exports=router;
