'use strict';
const landing=require('./landing');
const {isGeneratedSearch}=require('../GM_SEARCH_RANKER');
// GM_PRODUCT_SPLIT_V003_UPSERT
const {classifyProduct}=require('../glomart_code');
const {recalcProductUnitByUid}=require('../unit_price');
const {pickCpSelectedCode,pickCpFixCode,parseCategoryTreeFromPayload,findCpSelectedCodeForKeyword,findCpSelectedCodeForKeywordAndTree,ensureDynamicCategoriesFromDetail,decideCpMatch,applyCpFixLearning}=require('../category');
const shared=require('./shared');
const keyword=require('./keyword');
const {normalizeMallCategoryJson,pickMallCategoryLeaf}=require('./search_category');
const {normalizeOptionJson,makeProductOptionLinkJson,upsertProductOptions,reconcileCoupangProductUrl}=require('./option');
const {recordCoupangIids}=require('./iid_history');
const {resetProductName,withSourceTransaction,norm:sourceNorm}=require('./i18n_source_sync');
const {normalizeThumbJson,normalizeDetailJson,detailSignalStats,applyDetailPatch}=require('./detail');
const {cleanText,toInt,resolveUnitPriceSource,normalizeProductPayload,pickPrice,pickNormalPrice,pickFinalSupplyPrice,pickDiscountPrice,pickDeliveryFee,pickDeliveryText,pickDeliveryType,pickReviewCount,pickMallSalesCount,pickRatingScore,cleanDupMallProductName,pickProductUrl,buildProductUrlFromId,pickThumbUrl,pickSupplierName,pickSupplierId,isStandardCoupangSupplier,pickAny,sourceMallFrom,sourceUidFrom,safeJsonString,compactError,pickTaxType,pickBuyableQty,pickMinOrderQty,pickMaxOrderQty,pickReturnShippingFee,normalizeUrl}=shared;

function normalizeProductSaleState(p){
  p=p||{};
  const raw=cleanText(p.sale_status || p.saleStatus || p.status || p.product_status || p.productStatus || '').toLowerCase();
  const text=cleanText([
    p.sale_status,p.saleStatus,p.status,p.product_status,p.productStatus,
    p.status_text,p.statusText,p.sale_status_text,p.saleStatusText,
    p.soldout_text,p.soldoutText,p.availability_text,p.availabilityText
  ].filter(Boolean).join(' '));

  // 쿠팡 상세의 "현재 판매 중인 상품이 아닙니다" 계열은 임시 3일 제외가 아니라 inactive로 고정한다.
  if(/현재\s*판매\s*중인\s*상품이\s*아닙니다|판매\s*중지|판매\s*종료|판매\s*불가|판매하지\s*않|not\s*(?:currently\s*)?(?:for\s*)?sale|unavailable/i.test(text)
     || /^(inactive|unavailable|stopped|stop|deleted|not_for_sale|not-for-sale)$/.test(raw)){
    return {sale_status:'inactive', soldout_yn:'N'};
  }
  const soldoutRaw=cleanText(p.soldout_yn || p.soldoutYn || p.soldout || 'N');
  const soldout=/^(y|yes|true|1|soldout|sold_out)$/i.test(soldoutRaw) || /품절|일시품절|sold\s*out/i.test(text);
  if(soldout || raw==='soldout') return {sale_status:'soldout', soldout_yn:'Y'};
  // 정상 외부 수집이 다시 들어오면 기존 inactive 상품도 자동으로 active 복구된다.
  return {sale_status:'active', soldout_yn:'N'};
}
const {pickSearchKeyword,pickCategoryKeyword,pickRelatedKeywords,pickKeywordMeta,uniqClean,saveKeywordTranslatePayload,saveProductKeywordMeta,updateSearchLogCategoryByKeyword}=keyword;
async function upsertProduct(pool, raw, parent={}){
  // GM_CPKR_IDENTITY_V001: HTTP 403 and transport errors are NEVER sale stops.
  const rawState=raw||{};
  const errorText=cleanText([rawState.status,rawState.detailStatus,rawState.reason,rawState.stopReason,rawState.statusText].filter(Boolean).join(' '));
  if(/\b403\b|ACCESS_DENIED|CODE_ERROR|FORBIDDEN|BLOCKED|NETWORK_ERROR|TIMEOUT/i.test(errorText)){
    return {ok:false,skipped:true,reason:'access_error_not_sale_stop'};
  }
  // The collector's explicit terminal finding is independent of thumbnails/name.
  // Mark the PID's existing product and ALL options inactive without inventing
  // empty detail metadata or inserting a synthetic option.
  if(cleanText(rawState.source)==='connector-detail-coupang-unavailable' &&
     cleanText(rawState.status).toUpperCase()==='STOPPED' &&
     cleanText(rawState.sale_status||rawState.saleStatus).toLowerCase()==='inactive'){
    const pid=cleanText(rawState.productId||rawState.product_id||'') || cleanText(rawState.key).split('_')[0];
    if(!/^\d{5,}$/.test(pid))return {ok:false,skipped:true,reason:'invalid_stopped_pid'};
    const updated=await pool.query(`UPDATE gm_product SET sale_status='inactive',soldout_yn='N',updated_at=now()
       WHERE mall_code='CPKR' AND product_id=$1 RETURNING product_uid`,[pid]);
    const opts=await pool.query(`UPDATE gm_product_option SET active_yn='N',sale_status='inactive',updated_at=now()
       WHERE mall_code='CPKR' AND product_id=$1`,[pid]);
    try{console.log('[GM_CPKR_STOPPED_DEACTIVATED]',{product_id:pid,products:updated.rowCount,options:opts.rowCount});}catch(_e){}
    return {ok:true,action:'stopped_deactivated',item:{product_uid:updated.rows[0]&&updated.rows[0].product_uid,product_id:pid,products_inactive:updated.rowCount,options_inactive:opts.rowCount}};
  }
  const sourceUnitPrice = resolveUnitPriceSource(raw,parent);
  const n = normalizeProductPayload(raw, parent);
  const p = n.p, id = n.id, productName = n.productName;
  const sourceUnitPriceText = sourceUnitPrice.text;
  const sourceUnitPriceSeen = sourceUnitPrice.seen;
  const missing = [];
  if(!id.uid) missing.push('product_uid');
  if(!id.pi) missing.push('pi_ii_vi');
  if(!id.mallCode) missing.push('mall_code');
  if(!productName) missing.push('product_name');
  if(missing.length){
    return { ok:false, skipped:true, reason:'required field missing: ' + missing.join(','), missing, uid:id.uid||'', pi_ii_vi:id.pi||'', mall_code:id.mallCode||'', product_id:id.productId||'', source_url:pickProductUrl(p), title_sample:cleanText(p.title||p.name||p.productName||p.product_name).slice(0,120) };
  }

  const observedUrl = id.mallCode==='CPKR' ? landing.observed(p,id) : '';
  const productUrl = observedUrl && !isGeneratedSearch(new URL(observedUrl)) ? observedUrl : '';
  const thumbUrl = pickThumbUrl(p);
  const sourceMall = sourceMallFrom(p, p.source_uid || p.sourceUid, productUrl, id.mallCode);
  const sourceMallStored = cleanText(sourceMall).toUpperCase() === cleanText(id.mallCode).toUpperCase() ? '' : sourceMall;
  const sourceUid = sourceUidFrom(p, sourceMall);
  const searchKeyword = pickSearchKeyword(p, parent);
  const categoryKeyword = pickCategoryKeyword(p, parent, searchKeyword);
  const relatedKeywords = pickRelatedKeywords(p, parent);
  const mallSalePrice = pickPrice(p);
  const normalPrice = pickNormalPrice(p);
  const finalSupplyPrice = pickFinalSupplyPrice(p, mallSalePrice);
  const mallCategoryJson = normalizeMallCategoryJson(p);
  const mallCategoryLeaf = pickMallCategoryLeaf(p, mallCategoryJson);
  const categoryTreeForMatch = parseCategoryTreeFromPayload(p);
  const categoryTreeForSave = (Array.isArray(categoryTreeForMatch) && categoryTreeForMatch.length) ? categoryTreeForMatch : mallCategoryJson;
  let cpSelectedCode = pickCpSelectedCode(p);
  const cpFixCode = pickCpFixCode(p);

  // CATEGORY_TREE 기반 신규 카테고리는 selected 매칭보다 먼저 처리한다.
  // 그래야 path에 새로 들어온 cp_code도 즉시 gm_category 후보가 되어 selected/fix 비교가 가능하다.
  let category_dynamic = null;
  try{
    if(cpFixCode || (Array.isArray(categoryTreeForSave) && categoryTreeForSave.length)){
      category_dynamic = await ensureDynamicCategoriesFromDetail(pool, Object.assign({}, p, { mall_category_json: categoryTreeForSave, mall_category: mallCategoryLeaf, cp_fix_code: cpFixCode }), { mall_code:id.mallCode, keyword:searchKeyword, product_id:id.productId, item_id:id.itemId, vendor_item_id:id.vendorItemId });
    }
  }catch(e){ category_dynamic={ applied:false, error:compactError(e) }; }
  if(!cpSelectedCode){
    if((cpFixCode || (Array.isArray(categoryTreeForMatch) && categoryTreeForMatch.length)) && searchKeyword){
      cpSelectedCode = await findCpSelectedCodeForKeywordAndTree(pool, searchKeyword, categoryTreeForMatch);
    }
    if(!cpSelectedCode){
      const cache=parent.webCategoryCache;
      if(cache instanceof Map&&!cpFixCode&&!categoryTreeForMatch?.length){
        if(!cache.has(searchKeyword))cache.set(searchKeyword,findCpSelectedCodeForKeyword(pool,searchKeyword));
        try{cpSelectedCode=await cache.get(searchKeyword);}catch(e){cache.delete(searchKeyword);throw e;}
      }else cpSelectedCode=await findCpSelectedCodeForKeyword(pool,searchKeyword);
    }
    // 검색어로 카테고리 후보가 잡히지 않으면 상품이 미아가 되지 않도록 검색어를 임시 selected로 보관한다.
    if(!cpSelectedCode && searchKeyword) cpSelectedCode = searchKeyword;
  }
  const cpMatch = decideCpMatch(p, id.mallCode, cpFixCode, cpSelectedCode);
  // cp_selected_code는 검색어 기준 후보 코드다. 상세 leaf(cp_fix_code)가 확인되어도 selected를 leaf로 덮어쓰지 않는다.
  // 예: 푸룬 검색은 selected=432516(건자두/푸룬), fix=445867(셀러가 올린 실제 leaf)로 함께 보관한다.
  p.deliveryCollectedAt=p.deliveryCollectedAt||p.collectedAt||p.collected_at||parent.deliveryCollectedAt||parent.collectedAt||parent.collected_at||Date.now();
  const optionJson = normalizeOptionJson(p, id);
  const thumbJson = normalizeThumbJson(p);
  const detailJsonRaw = normalizeDetailJson(p);
  const detailJsonHasData = !!(detailJsonRaw && ((detailJsonRaw.image_count||0) + (detailJsonRaw.block_count||0) + (detailJsonRaw.text_count||0) > 0));
  const detailJson = detailJsonHasData ? detailJsonRaw : null;
  // Search rows are partial for both malls. A verified detail snapshot is the only
  // authority for the option total, including the explicit zero-option case.
  const optionCount = 0;
  const taxType = pickTaxType(p) || cleanText(p.tax_type || p.taxType || '');
  const returnFee = pickReturnShippingFee(p, mallSalePrice);

  const mallCategoryStored = /^\d+$/.test(cleanText(cpSelectedCode)) ? cleanText(cpSelectedCode) : '';

  let serverGlomartMatch={gm_code:'',match_by:'NO_MATCH'};
  try{
    serverGlomartMatch=await classifyProduct(pool,{
      mall_category:mallCategoryStored,
      cp_fix_code:cpFixCode,
      cp_selected_code:cpSelectedCode,
      category_code:cleanText(p.category_code || p.categoryCode || ''),
      category_keyword:categoryKeyword,
      keyword:searchKeyword
    });
  }catch(e){
    console.warn('[GM_GLOMART_CODE_MATCH_WARN]', {uid:id.uid, error:String(e&&e.message||e)});
  }
  // glomart_code is decided on the server. Client-provided glomart_code is not used as a classification source.
  const resolvedGlomartCode=cleanText(serverGlomartMatch.gm_code);

  const productColumns = [
    'product_uid','glomart_code','gm_category','category_keyword','keyword','mall_code','source_mall','source_uid',
    'mall_category','mall_category_json','cp_selected_code','cp_fix_code','cp_match','product_id','item_id','vendor_item_id','pi_ii_vi','internal_product_code',
    'product_name','mall_product_name','option_count','option_json','thumb_json','detail_json','seasonal_text',
    'mall_sale_price','final_supply_price','normal_price','discount_price','delivery_fee','delivery_eta_text','delivery_type','tax_type','overseas_direct_yn',
    'review_count','mall_sales_count','certification_no_1','certification_no_2',
    'supplier_id','supplier_name','business_number','online_sales_number','ceo_name','supplier_mobile','supplier_phone','supplier_email','supplier_address',
    'product_url','thumb_origin_url','soldout_yn','hit_count','sale_status','product_grade',
    'buyable_qty','min_order_qty','max_order_qty',
    'return_available_yn','exchange_available_yn','return_policy_text','exchange_policy_text','return_shipping_fee','exchange_shipping_fee','return_period_days','exchange_period_days',
    'last_seen_at','created_at','updated_at'
  ];
  // V021: productColumns와 placeholder 순서를 1:1로 고정한다.
  // V020 오류: soldout_yn 자리에 literal 1이 들어가고, soldout 값이 hit_count에 들어가 insert가 전부 실패했다.
  const valuesSql = [
    '$1','$2','$3','$4','$5','$6','$7','$8',
    '$9','$10::jsonb','$11','$12','$13','$14','$15','$16',
    '$17','$18','$19','$20','$21','$22::jsonb','$23::jsonb','$24::jsonb',
    '$25','$26','$27','$28','$29','$30','$31','$32',
    '$33','$34','$35','$36','$37','$38','$39','$40',
    '$41','$42','$43','$44','$45','$46','$47','$48',
    '$49','$50','1','$51','$52','$53','$54','$55',
    '$56','$57','$58','$59','$60','$61','$62','$63',
    'now()','now()','now()'
  ];
  const identitySource=cleanText(p.source||p.collector_source||p.collectorSource||'');
  const detailIdentityTrusted=id.mallCode==='CPKR' && /detail|collector/i.test(identitySource) &&
    !/search|connector-tab|ldjson/i.test(identitySource) &&
    !!(id.productId&&id.itemId&&id.vendorItemId);
  // A PID+VID is one sale option. Only its changing IID may refresh here.
  // A different VID NEVER changes the stored representative in base UPSERT.
  // Replacement belongs exclusively to verified-complete detail synchronization.
  const saleState = normalizeProductSaleState(p);
  // GM_SEARCH_REACTIVATE_V001: a newly collected, sellable search listing for
  // the SAME representative PID+VID is positive availability evidence.
  // Never revive from stale DB search, transport failures, or a different VID.
  const freshSearchSaleEvidence = id.mallCode==='CPKR' &&
    /^(connector-tab|ldjson-search)$/i.test(identitySource) &&
    saleState.sale_status==='active' &&
    !!(id.productId&&id.vendorItemId) &&
    !!(cleanText(p.product_name||p.productName||p.name||productName)) &&
    !/403|ACCESS_DENIED|FORBIDDEN|BLOCKED|COLLECT_FAIL|ERROR/i.test(errorText);
  const sameRepresentativeOption=id.mallCode==='CPKR' ?
    'gm_product.product_id=EXCLUDED.product_id AND gm_product.vendor_item_id=EXCLUDED.vendor_item_id' :
    'FALSE';
  const ownsPresentation=id.mallCode==='CPKR' ? sameRepresentativeOption : 'TRUE';
  const sql = `
    INSERT INTO gm_product (${productColumns.join(', ')}) VALUES (${valuesSql.join(', ')})
    ON CONFLICT (product_uid) DO UPDATE SET
      source_mall=COALESCE(NULLIF(EXCLUDED.source_mall,''), gm_product.source_mall),
      source_uid=EXCLUDED.source_uid,
      -- The representative VID is immutable in base UPSERT.
      product_id=gm_product.product_id,
      item_id=CASE WHEN ${sameRepresentativeOption} THEN EXCLUDED.item_id ELSE gm_product.item_id END,
      vendor_item_id=gm_product.vendor_item_id,
      pi_ii_vi=CASE WHEN ${sameRepresentativeOption} THEN EXCLUDED.pi_ii_vi ELSE gm_product.pi_ii_vi END,
      glomart_code=CASE
        WHEN NULLIF(EXCLUDED.glomart_code,'') IS NULL THEN gm_product.glomart_code
        WHEN NULLIF(gm_product.glomart_code,'') IS NULL THEN EXCLUDED.glomart_code
        ELSE (
          SELECT string_agg(code,'|' ORDER BY first_ord)
            FROM (
              SELECT code, MIN(ord) AS first_ord
                FROM (
                  SELECT btrim(x) AS code, ord::bigint AS ord
                    FROM unnest(string_to_array(gm_product.glomart_code,'|')) WITH ORDINALITY AS t(x,ord)
                   WHERE btrim(x)<>''
                  UNION ALL
                  SELECT btrim(x) AS code, (1000000 + ord)::bigint AS ord
                    FROM unnest(string_to_array(EXCLUDED.glomart_code,'|')) WITH ORDINALITY AS t(x,ord)
                   WHERE btrim(x)<>''
                ) merged
               GROUP BY code
            ) q
        )
      END,
      keyword=gm_product_keyword_merge(gm_product.keyword, EXCLUDED.keyword),
      mall_category=COALESCE(NULLIF(EXCLUDED.mall_category,''), gm_product.mall_category),
      mall_category_json=CASE WHEN EXCLUDED.mall_category_json <> '[]'::jsonb THEN EXCLUDED.mall_category_json ELSE gm_product.mall_category_json END,
      cp_selected_code=CASE
        WHEN NULLIF(EXCLUDED.cp_selected_code,'') IS NOT NULL THEN EXCLUDED.cp_selected_code
        ELSE gm_product.cp_selected_code END,
      cp_fix_code=CASE
        WHEN NULLIF(EXCLUDED.cp_fix_code,'') IS NULL THEN gm_product.cp_fix_code
        WHEN COALESCE(gm_product.cp_match,'')='T' AND COALESCE(gm_product.cp_fix_code,'')<>'' AND COALESCE(gm_product.cp_fix_code,'')<>EXCLUDED.cp_fix_code THEN gm_product.cp_fix_code
        ELSE EXCLUDED.cp_fix_code END,
      cp_match=CASE
        WHEN COALESCE(EXCLUDED.cp_match,'')='T' THEN 'T'
        WHEN COALESCE(gm_product.cp_match,'')='T' THEN 'T'
        WHEN NULLIF(EXCLUDED.cp_fix_code,'') IS NOT NULL THEN COALESCE(NULLIF(EXCLUDED.cp_match,''),'F')
        ELSE COALESCE(gm_product.cp_match,'F') END,
      -- Search can return multiple pack sizes for a single product_uid.
      product_name=CASE WHEN ${ownsPresentation} THEN EXCLUDED.product_name ELSE gm_product.product_name END,
      mall_product_name=CASE WHEN ${ownsPresentation} THEN EXCLUDED.mall_product_name ELSE gm_product.mall_product_name END,
      -- Base UPSERT (including search results) never changes a verified total.
      option_count=gm_product.option_count,
      option_json=gm_product.option_json,
      thumb_json=CASE
        WHEN ${ownsPresentation} AND jsonb_typeof(EXCLUDED.thumb_json)='array'
         AND jsonb_array_length(EXCLUDED.thumb_json) > COALESCE(CASE WHEN jsonb_typeof(gm_product.thumb_json)='array' THEN jsonb_array_length(gm_product.thumb_json) ELSE 0 END,0)
        THEN EXCLUDED.thumb_json ELSE gm_product.thumb_json END,
      detail_json=gm_product.detail_json,
      seasonal_text=COALESCE(NULLIF(EXCLUDED.seasonal_text,''), gm_product.seasonal_text),
      mall_sale_price=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN EXCLUDED.mall_sale_price ELSE gm_product.mall_sale_price END,
      final_supply_price=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN COALESCE(EXCLUDED.final_supply_price,gm_product.final_supply_price) ELSE gm_product.final_supply_price END,
      normal_price=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN COALESCE(EXCLUDED.normal_price,gm_product.normal_price) ELSE gm_product.normal_price END,
      discount_price=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN EXCLUDED.discount_price ELSE gm_product.discount_price END,
      delivery_fee=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN EXCLUDED.delivery_fee ELSE gm_product.delivery_fee END,
      delivery_eta_text=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN
        COALESCE(NULLIF(EXCLUDED.delivery_eta_text,''),CASE WHEN gm_product.delivery_eta_text ~ '^[0-9]{1,3}[|][0-9]{1,3}$' THEN gm_product.delivery_eta_text ELSE '' END)
        ELSE gm_product.delivery_eta_text END,
      delivery_type=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN EXCLUDED.delivery_type ELSE gm_product.delivery_type END,
      tax_type=COALESCE(NULLIF(EXCLUDED.tax_type,''), gm_product.tax_type),
      review_count=EXCLUDED.review_count,
      mall_sales_count=EXCLUDED.mall_sales_count,
      certification_no_1=COALESCE(NULLIF(EXCLUDED.certification_no_1,''), gm_product.certification_no_1),
      certification_no_2=COALESCE(NULLIF(EXCLUDED.certification_no_2,''), gm_product.certification_no_2),
      supplier_id=COALESCE(NULLIF(EXCLUDED.supplier_id,''), gm_product.supplier_id),
      supplier_name=COALESCE(NULLIF(EXCLUDED.supplier_name,''), gm_product.supplier_name),
      business_number=COALESCE(NULLIF(EXCLUDED.business_number,''), gm_product.business_number),
      online_sales_number=COALESCE(NULLIF(EXCLUDED.online_sales_number,''), gm_product.online_sales_number),
      ceo_name=COALESCE(NULLIF(EXCLUDED.ceo_name,''), gm_product.ceo_name),
      supplier_mobile=COALESCE(NULLIF(EXCLUDED.supplier_mobile,''), gm_product.supplier_mobile),
      supplier_phone=COALESCE(NULLIF(EXCLUDED.supplier_phone,''), gm_product.supplier_phone),
      supplier_email=COALESCE(NULLIF(EXCLUDED.supplier_email,''), gm_product.supplier_email),
      supplier_address=COALESCE(NULLIF(EXCLUDED.supplier_address,''), gm_product.supplier_address),
      -- Only the representative's own observed href can be stored here.
      -- On same-VID IID change, clear its now-invalid old IID URL if no new
      -- exact href was captured. Never assign another VID's URL.
      product_url=CASE
        WHEN ${sameRepresentativeOption} AND gm_product.item_id IS DISTINCT FROM EXCLUDED.item_id
          THEN COALESCE(NULLIF(EXCLUDED.product_url,''),'')
        WHEN ${sameRepresentativeOption} AND NULLIF(EXCLUDED.product_url,'') IS NOT NULL
          THEN CASE WHEN ${landing.preferStored("gm_product")} THEN gm_product.product_url ELSE EXCLUDED.product_url END
        ELSE gm_product.product_url END,
      thumb_origin_url=CASE WHEN ${ownsPresentation} THEN COALESCE(NULLIF(EXCLUDED.thumb_origin_url,''), gm_product.thumb_origin_url) ELSE gm_product.thumb_origin_url END,
      soldout_yn=CASE WHEN (${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'}) AND NOT (gm_product.sale_status='inactive' AND NOT (${detailIdentityTrusted} OR ${freshSearchSaleEvidence})) THEN EXCLUDED.soldout_yn ELSE gm_product.soldout_yn END,
      sale_status=CASE WHEN (${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'}) AND NOT (gm_product.sale_status='inactive' AND NOT (${detailIdentityTrusted} OR ${freshSearchSaleEvidence})) THEN EXCLUDED.sale_status ELSE gm_product.sale_status END,
      product_grade=EXCLUDED.product_grade,
      buyable_qty=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN COALESCE(EXCLUDED.buyable_qty,gm_product.buyable_qty) ELSE gm_product.buyable_qty END,
      min_order_qty=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN COALESCE(EXCLUDED.min_order_qty,gm_product.min_order_qty) ELSE gm_product.min_order_qty END,
      max_order_qty=CASE WHEN ${sameRepresentativeOption} OR ${id.mallCode!=='CPKR'} THEN COALESCE(EXCLUDED.max_order_qty,gm_product.max_order_qty) ELSE gm_product.max_order_qty END,
      return_available_yn=EXCLUDED.return_available_yn,
      exchange_available_yn=EXCLUDED.exchange_available_yn,
      return_policy_text=EXCLUDED.return_policy_text,
      exchange_policy_text=EXCLUDED.exchange_policy_text,
      return_shipping_fee=EXCLUDED.return_shipping_fee,
      exchange_shipping_fee=EXCLUDED.exchange_shipping_fee,
      return_period_days=EXCLUDED.return_period_days,
      exchange_period_days=EXCLUDED.exchange_period_days,
      hit_count=COALESCE(gm_product.hit_count,0)+1,
      last_seen_at=now(),
      updated_at=now()
    RETURNING product_uid, pi_ii_vi, mall_code, cp_selected_code, cp_fix_code, cp_match, hit_count, option_count, (xmax = 0) AS inserted, product_id, product_name
  `;

  // Keep the existing JSONB NOT NULL schema and its empty link marker.
  const productOptionLinkJson = null;
  const standardCoupangSupplier = isStandardCoupangSupplier(p, id);


  const vals = [
    id.uid, resolvedGlomartCode, cleanText(p.gm_category || p.gmCategory),
    categoryKeyword, searchKeyword,
    id.mallCode, sourceMallStored, sourceUid, mallCategoryStored, safeJsonString(mallCategoryJson), cpSelectedCode, cpFixCode, cpMatch,
    id.productId, id.itemId, id.vendorItemId, id.mallCode==='CPKR'?id.pi:'', cleanText(p.internal_product_code || p.internalProductCode),
    productName, cleanDupMallProductName(productName, p.mall_product_name || p.mallProductName || ''), optionCount,
    productOptionLinkJson ? safeJsonString(productOptionLinkJson) : '{"iid_vid":""}', safeJsonString(thumbJson), '{}', cleanText(p.seasonal_text || p.seasonalText || p.seasonal || ''),
    mallSalePrice, finalSupplyPrice, normalPrice, pickDiscountPrice(p),
    pickDeliveryFee(p), pickDeliveryText(p), pickDeliveryType(p), taxType,
    cleanText(p.overseas_direct_yn || p.overseasDirectYn || 'N'), pickReviewCount(p), pickMallSalesCount(p),
    cleanText(p.certification_no_1 || p.certificationNo1 || ''), cleanText(p.certification_no_2 || p.certificationNo2 || ''),
    standardCoupangSupplier ? '' : pickSupplierId(p), standardCoupangSupplier ? '' : pickSupplierName(p),
    standardCoupangSupplier ? '' : pickAny(p,['business_number','businessNumber','seller_business_number','sellerBusinessNumber','supplierBizNo']),
    standardCoupangSupplier ? '' : pickAny(p,['online_sales_number','onlineSalesNumber','mail_order_number','mailOrderNumber','supplierMailOrderNo']),
    standardCoupangSupplier ? '' : pickAny(p,['ceo_name','ceoName','representative_name','representativeName','supplierRepresentative']),
    standardCoupangSupplier ? '' : pickAny(p,['supplier_mobile','supplierMobile','seller_mobile','sellerMobile','phone','sellerPhone','supplierPhone']),
    standardCoupangSupplier ? '' : pickAny(p,['supplier_phone','supplierPhone','seller_phone','sellerPhone','tel','telephone','landline','sellerTel','supplierTel']),
    standardCoupangSupplier ? '' : pickAny(p,['supplier_email','supplierEmail','seller_email','sellerEmail']),
    standardCoupangSupplier ? '' : pickAny(p,['supplier_address','supplierAddress','seller_address','sellerAddress']),
    productUrl, thumbUrl,
    saleState.soldout_yn, saleState.sale_status, pickRatingScore(p),
    pickBuyableQty(p), pickMinOrderQty(p), pickMaxOrderQty(p),
    cleanText(p.return_available_yn || p.returnAvailableYn || 'Y'), cleanText(p.exchange_available_yn || p.exchangeAvailableYn || 'Y'),
    cleanText(p.return_policy_text || p.returnPolicyText || p.return_policy || p.returnPolicy || ''),
    cleanText(p.exchange_policy_text || p.exchangePolicyText || p.exchange_policy || p.exchangePolicy || ''),
    returnFee, toInt(p.exchange_shipping_fee || p.exchangeShippingFee, 0),
    p.return_period_days == null && p.returnPeriodDays == null ? null : toInt(p.return_period_days || p.returnPeriodDays, 0),
    p.exchange_period_days == null && p.exchangePeriodDays == null ? null : toInt(p.exchange_period_days || p.exchangePeriodDays, 0)
  ];
  // Preserve the previous representative IID before an eligible UPSERT replaces it.
  // All observed search/detail IID values are retained independently of the current representative.
  if(id.mallCode==='CPKR' && id.productId && id.vendorItemId && id.itemId){
    const former=await pool.query(`SELECT product_id,item_id,vendor_item_id FROM gm_product
      WHERE product_uid=$1 AND mall_code='CPKR' AND product_id=$2
        AND vendor_item_id=$3 AND item_id IS DISTINCT FROM $4 LIMIT 1`,
      [id.uid,id.productId,id.vendorItemId,id.itemId]);
    await recordCoupangIids(pool,[
      former.rows[0],
      {product_id:id.productId,vendor_item_id:id.vendorItemId,item_id:id.itemId}
    ],detailIdentityTrusted?'detail_product':'search_product');
  }
  // Move an older misassigned href BEFORE a valid representative search URL
  // can replace it. Only the exact existing option may receive that href.
  if(id.mallCode==='CPKR' && productUrl){
    try{await reconcileCoupangProductUrl(pool,id.uid);}
    catch(e){console.warn('[GM_CPKR_PRODUCT_URL_OWNER_WARN]',{product_uid:id.uid,stage:'before_upsert',error:compactError(e)});}
  }
  let r;
  try{
    // V027: a supplier source change and translation reset commit together.
    // Unrelated suppliers retain the existing UPSERT path.
    if(['CPKR','ALKR'].includes(id.mallCode)){
      r=await withSourceTransaction(pool,async db=>{
        const before=await db.query('SELECT product_name FROM public.gm_product WHERE product_uid=$1 FOR UPDATE',[id.uid]);
        const result=await db.query(sql,vals);
        await resetProductName(db,result.rows[0],before.rows[0]);
        const saved=result.rows[0];
        if(parent.recordDynamicSource&&saved?.inserted&&saved.product_id&&saved.product_name){
          await parent.recordDynamicSource(db,{type:'PRODUCT',code:saved.product_id,
            source_text:sourceNorm(saved.product_name)});
        }
        return result;
      });
    }else r=await pool.query(sql, vals);
  }catch(e){
    console.error('[GM_PRODUCT_UPSERT_SQL_ERROR]', Object.assign({ uid:id.uid, mall_code:id.mallCode, pi:id.pi, product_name:productName, vals_len:vals.length, columns:productColumns.length }, compactError(e)));
    throw e;
  }
  // The name and source reset have committed. Start translation alongside option processing.
  if(typeof parent.onCatalogTitle==='function')parent.onCatalogTitle(r.rows[0]);
  // Only the web search scheduler may defer the remaining work. No connection
  // or transaction is held here, and the scheduler drains all jobs before ACK.
  if(parent.deferSearchTail===true && typeof parent.onCatalogTitle==='function' && p.source==='connector-tab' && !detailIdentityTrusted)
    return {finishSearch:finishSearch};
  return finishSearch();
  async function finishSearch(){
  if(sourceUnitPriceSeen){
    try{
      // A source field was actually present in this response. Non-empty refreshes it; explicit blank clears stale source text.
      const cp=id.mallCode==='CPKR';
      const args=[id.uid,sourceUnitPriceText||null];
      if(cp)args.push(id.productId,id.vendorItemId);
      await pool.query(`UPDATE gm_product SET unit_price_text=$2, updated_at=NOW() WHERE product_uid=$1
        ${cp?'AND product_id=$3 AND vendor_item_id=$4':''}`,args);
    }catch(e){
      try{ console.warn('[GM_PRODUCT_UNIT_SOURCE_TEXT_WARN]', Object.assign({uid:id.uid, action:sourceUnitPriceText?'refresh':'clear', unit_price_text:sourceUnitPriceText||''}, compactError(e))); }catch(_log){}
    }
  }
  let cp_learning = null;
  try{
    cp_learning = await applyCpFixLearning(pool, { mall_code:id.mallCode, keyword:searchKeyword, cp_selected_code:cpSelectedCode, cp_fix_code:cpFixCode, cp_match:cpMatch, product_uid:id.uid });
    if(cpFixCode && searchKeyword){
      try{ await updateSearchLogCategoryByKeyword(pool, { keyword:searchKeyword, cp_selected_code:cpSelectedCode, cp_fix_code:cpFixCode }); }
      catch(_sl){ try{ console.warn('[GM_SEARCH_LOG_CATEGORY_UPDATE_FAIL]', Object.assign({ keyword:searchKeyword, cp_fix_code:cpFixCode }, compactError(_sl))); }catch(_l){} }
    }
  }catch(e){ cp_learning={ applied:false, error:compactError(e) }; }
  let option_result = { received:0, inserted:0, updated:0, skipped:0, nonactive:0, balance_ok:true, samples:[], errors:[] };
  try{
    option_result = await upsertProductOptions(pool, id, optionJson, p, parent);
  }catch(e){
    if(e.code==='GM_DYNAMIC_SOURCE_WRITE')throw e;
    option_result = { received:optionCount, inserted:0, updated:0, skipped:optionCount, nonactive:0, balance_ok:false, errors:[compactError(e)], error:compactError(e) };
    console.error('[GM_PRODUCT_OPTION_UPSERT_ERROR]', Object.assign({ uid:id.uid, mall_code:id.mallCode, product_id:id.productId, option_count:optionCount }, compactError(e)));
  }
  // Keep gm_product.product_url tied to the representative option. If an
  // older search stored another option's href here, move it to its exact
  // PID+IID+VID option when that row exists; never rewrite any href bytes.
  if(id.mallCode==='CPKR' && productUrl && option_result.errors.length===0){
    try{await reconcileCoupangProductUrl(pool,id.uid);}
    catch(e){console.warn('[GM_CPKR_PRODUCT_URL_OWNER_WARN]',{product_uid:id.uid,error:compactError(e)});}
  }

  // Commit the LAST successfully completed detail collection, including 0.
  // Incomplete detail/search visits must not change the verified option total.
  if(option_result.complete_for_count){
    try{
      const fullCount=option_result.verified_count;
      const linkJson=fullCount>=2 ? makeProductOptionLinkJson(optionJson,id) : null;
      if(fullCount>=2 && !linkJson) throw new Error('DETAIL_OPTION_LINKS_INCOMPLETE');
      const updated=await pool.query(`UPDATE gm_product
        SET option_count=$3,
            option_json=$4::jsonb,
            updated_at=NOW()
        WHERE mall_code=$1 AND product_id=$2
        RETURNING option_count, updated_at`,
        [id.mallCode,id.productId,fullCount,linkJson ? safeJsonString(linkJson) : '{"iid_vid":""}']);
      if(updated.rowCount>0) option_result.confirmed_count=fullCount;
    }catch(e){
      option_result.count_update_error=compactError(e);
      console.error('[GM_OPTION_COUNT_CONFIRMED_ERROR]',Object.assign({product_id:id.productId},compactError(e)));
    }
  }
  // GM_DETAIL_CONTENT_V002: the EXISTING product/upsert request already carries
  // the complete detail JSON. No second upload from the mobile runtime.
  // Do not overwrite a successful snapshot with search, blocked or empty data.
  if(detailJsonHasData && detailJson && (id.mallCode==='CPKR'||id.mallCode==='ALKR') && id.productId
     && !p.partial && !p.__gmPartial && !p.__gmAliDetailDeferred
     && !/403|ACCESS_DENIED|FORBIDDEN|REQUEST_BLOCKED|COLLECT_FAIL|ERROR/i.test(cleanText([p.status,p.reason,p.stopReason,p.error].join(' ')))){
    try{
      const tbl=id.mallCode==='CPKR'?'gm_cpkr_detail_content':'gm_alkr_detail_content';
      const spacing=require('./stored_search_url');
      const contentText=safeJsonString(id.mallCode==='CPKR'?spacing.snapshot(detailJson):detailJson);
      // Only a successfully opened Coupang detail page is authoritative for page_url.
      // Preserve the exact observed location.href; URL() is used for validation only.
      let observedDetailUrl = '';
      if(id.mallCode==='CPKR' && /detail/i.test(String(p.source||''))){
        const rawHref = typeof p.pageUrl==='string' ? p.pageUrl : '';
        try{
          const parsed = new URL(rawHref);
          const found = parsed.pathname.match(/^\/v[pm]\/products\/(\d+)\/?$/i);
          // V013: the same PID alone is insufficient; require the actually collected option.
          if(!isGeneratedSearch(parsed) && parsed.protocol==='https:' && /^(?:www\.)?coupang\.com$/i.test(parsed.hostname)
             && found && found[1]===id.productId
             && parsed.searchParams.get('itemId')===id.itemId
             && parsed.searchParams.get('vendorItemId')===id.vendorItemId) observedDetailUrl=spacing.normalize(rawHref);
        }catch(_invalidDetailUrl){}
      }
      if(Buffer.byteLength(contentText,'utf8')<=1024*1024){
        if(id.mallCode==='CPKR'){
          await pool.query(`INSERT INTO ${tbl}(product_id,content_json,page_url,updated_at) VALUES($1,$2::jsonb,$3,NOW())
            ON CONFLICT(product_id) DO UPDATE SET content_json=EXCLUDED.content_json,
              page_url=COALESCE(NULLIF(EXCLUDED.page_url,''),${tbl}.page_url),updated_at=NOW()`,
            [id.productId,contentText,observedDetailUrl||null]);
        }else{
          await pool.query(`INSERT INTO ${tbl}(product_id,content_json,updated_at) VALUES($1,$2::jsonb,NOW())
            ON CONFLICT(product_id) DO UPDATE SET content_json=EXCLUDED.content_json,updated_at=NOW()`,
            [id.productId,contentText]);
        }
        await require('./detail_i18n').sync(pool,id.mallCode,id.productId);
      }
    }catch(e){
      // Content backup errors may never interrupt product, option or detail handling.
      console.warn('[GM_DETAIL_CONTENT_SAVE_WARN]',Object.assign({mall_code:id.mallCode,product_id:id.productId},compactError(e)));
    }
  }
  let detail_patch = null;
  try{
    detail_patch = await applyDetailPatch(pool, id, p, optionJson, thumbJson, detailJson || {}, returnFee);
  }catch(e){
    detail_patch = { applied:false, error:compactError(e) };
    console.error('[GM_PRODUCT_DETAIL_PATCH_ERROR]', Object.assign({ uid:id.uid, mall_code:id.mallCode }, compactError(e)));
  }
  await saveProductKeywordMeta(pool, id.uid, id.mallCode, searchKeyword, relatedKeywords, Object.assign({}, parent || {}, p || {}));
  let unit_result = null;
  try{
    // V036: product + all options share the category comparison-unit rule.
    // Unit calculation is post-upsert only; it must never block the existing product/option save flow.
    unit_result = await recalcProductUnitByUid(pool, id.uid);
  }catch(e){
    unit_result = { ok:false, error:compactError(e) };
    try{ console.warn('[GM_PRODUCT_UNIT_V036_WARN]', Object.assign({ uid:id.uid, category_keyword:categoryKeyword }, compactError(e))); }catch(_log){}
  }
  const detail_stats = detailSignalStats(optionJson, thumbJson, detailJson || {}, p);
  return {
    ok:true,
    action:(r.rows[0] && r.rows[0].inserted) ? 'inserted' : 'updated',
    item:Object.assign({}, r.rows[0] || {}, { cp_match:cpMatch, category_dynamic, cp_learning, option_count:option_result.confirmed_count ?? (r.rows[0] && r.rows[0].option_count) ?? 0, option_result, detail_patch, detail_stats, unit_result })
  };
  }
}






module.exports={upsertProduct};
