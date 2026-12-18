'use strict';
const optionTextSql=require('./i18n_option_text');

// GM_PRODUCT_SPLIT_V003_OPTION
const {cleanText,parseMoney,parseMaybeJsonAny,collectPayloadContainers,normalizeUrl,pickPrice,pickNormalPrice,pickDeliveryType,pickDeliveryFee,pickDeliveryText,pickBuyableQty,pickMinOrderQty,pickMaxOrderQty,compactError,toInt}=require('./shared');
const {recordCoupangIids}=require('./iid_history');
const {resetOptionName,withSourceTransaction,norm:sourceNorm}=require('./i18n_source_sync');

// The search-result href belongs to its exact PID+IID+VID option.
// Keep the original href bytes, including its actual search context.
function coupangHrefParts(raw){
  const value=cleanText(raw);
  try{
    const url=new URL(value);
    const m=url.pathname.match(/^\/v[pm]\/products\/(\d+)\/?$/i);
    if(url.protocol!=='https:' || !/^(?:www\.)?coupang\.com$/i.test(url.hostname) || !m) return null;
    return {value,pid:m[1],iid:url.searchParams.get('itemId')||url.searchParams.get('itemid')||'',vid:url.searchParams.get('vendorItemId')||url.searchParams.get('vendoritemid')||''};
  }catch(_e){return null;}
}
function verifiedSearchOptionHref(p,opt){
  if(cleanText(opt.mall_code).toUpperCase()!=='CPKR') return '';
  if(!/^(connector-tab|ldjson-search)$/i.test(cleanText(p && p.source))) return '';
  const found=coupangHrefParts(p.url || p.detailHref || p.product_url || p.productUrl || '');
  return found && found.pid===cleanText(opt.product_id) && found.vid===cleanText(opt.vendor_item_id) && found.iid===cleanText(opt.item_id) ? found.value : '';
}
// Never invent a Coupang URL by replacing an old observed itemId.
// A URL is usable only for the exact PID+IID+VID that was observed.
function validatedStoredHref(raw,pid,vid,iid){
  const found=coupangHrefParts(raw);
  return found && found.pid===cleanText(pid) && found.vid===cleanText(vid)
    && found.iid===cleanText(iid) ? found.value : '';
}

function pickOptPrice(row, names){
  row=row||{};
  for(const n of names){
    if(row[n] !== undefined && row[n] !== null && cleanText(row[n]) !== '') return parseMoney(row[n], 0);
  }
  return 0;
}

function nullableQty(v){
  if(v === undefined || v === null || cleanText(v) === '') return null;
  const n = toInt(v, -1);
  return n >= 0 ? n : null;
}
function optionBuyableQty(row){
  row=row||{};
  const direct = nullableQty(row.buyable_qty !== undefined ? row.buyable_qty : (row.buyableQty !== undefined ? row.buyableQty : (row.stock_qty !== undefined ? row.stock_qty : row.stockQty)));
  if(direct !== null) return direct;
  const text = cleanText(row.stockText || row.stock_text || row.soldoutText || row.statusText || row.rawText || '');
  let m = text.match(/(\d[\d,]*)\s*개\s*(?:남음|남았|재고)/);
  if(!m) m = text.match(/(?:재고|수량)\s*[:：]?\s*(\d[\d,]*)/);
  return m ? nullableQty(String(m[1]).replace(/,/g,'')) : null;
}
function isDetailOptionPayload(p,parent){
  const src = cleanText((p&& (p.source || p.collector_source || p.collectorSource || p.context || p.from || p.origin)) || (parent&& (parent.source || parent.context || parent.from)) || '').toLowerCase();
  if(src.indexOf('detail') >= 0 || src.indexOf('collector') >= 0) return true;
  return !!(p && (p.detail_json || p.detailJson || p.detailBlocks || p.detailImages || p.__gmStrictOptionSource));
}
function isCompleteCoupangDetail(p,parent,rows){
  if(cleanText(p && (p.mall_code || p.mallCode || (parent && parent.mall_code))).toUpperCase()==='ALKR') return false;
  if(!isDetailOptionPayload(p,parent)) return false;
  if(!(p && p.optionCollectionComplete === true && p.optionAuthoritative === true)) return false;
  if(Number(p.optionTotalCountVerified) !== rows.length) return false;
  if(!Array.isArray(rows) || !rows.length) return false;
  const seen=new Set(), seenVid=new Set();
  for(const row of rows){
    if(!row || !cleanText(row.product_id) || !cleanText(row.item_id) || !cleanText(row.vendor_item_id) || !cleanText(row.pi_ii_vi)) return false;
    if(seen.has(row.pi_ii_vi) || seenVid.has(row.product_id+"|"+row.vendor_item_id))return false;
    seen.add(row.pi_ii_vi);seenVid.add(row.product_id+"|"+row.vendor_item_id);
  }
  return true;
}
// Display-name extraction belongs to the server, not a PostgreSQL function.
// Never infer an option boundary from the currently known sibling options:
// additional variants may appear later and change their common prefix.
// Search-only display extraction: all known options for one PID must share
// exactly the same leading comma-separated segments after excluding 1..3 tail
// segments. If no common prefix is established, retain the complete raw title.
// One observed option cannot establish a common product prefix.
function inferCoupangSearchDisplay(rows){
  const entries=(Array.isArray(rows)?rows:[]).filter(r=>r && cleanText(r.option_name));
  const names=entries.map(r=>cleanText(r.option_name));
  if(names.length<2) return {dimension:0, productName:'', names:names.map(x=>x)};
  const chunks=names.map(n=>n.split(',').map(x=>x.trim()));
  for(let dimension=1;dimension<=3;dimension++){
    if(!chunks.every(a=>a.length>dimension)) continue;
    const prefixes=chunks.map(a=>a.slice(0,-dimension).join(','));
    if(!prefixes[0] || !prefixes.every(v=>v===prefixes[0])) continue;
    const suffixes=chunks.map(a=>a.slice(-dimension).join(', '));
    if(suffixes.some(v=>!v) || new Set(suffixes).size!==suffixes.length) continue;
    return {dimension,productName:chunks[0].slice(0,-dimension).join(', '),names:suffixes};
  }
  return {dimension:0,productName:'',names};
}

async function refreshCoupangSearchDisplays(pool,productId,previous){
  const qr=await pool.query(`SELECT pi_ii_vi,option_name,option_display_name
    FROM gm_product_option WHERE mall_code='CPKR' AND product_id=$1
    ORDER BY pi_ii_vi`,[productId]);
  const rows=qr.rows||[];
  if(!rows.length) return {updated:0,dimension:0};
  const inferred=inferCoupangSearchDisplay(rows);
  const priorRows=Array.isArray(previous)?previous:[];
  const prior=inferCoupangSearchDisplay(priorRows);
  const priorByPi=new Map(priorRows.map((r,i)=>[cleanText(r.pi_ii_vi),{
    display:r.option_display_name, expected:prior.names[i]
  }]));
  let updated=0;
  for(let i=0;i<rows.length;i++){
    const row=rows[i], proposed=inferred.names[i];
    const old=priorByPi.get(cleanText(row.pi_ii_vi));
    const existing=cleanText(row.option_display_name);
    if(!proposed || existing===proposed) continue;
    // No provenance column exists. Never overwrite nonempty values unless they
    // match our previous deterministic SEARCH extraction or the original title
    // (fallback for an as-yet-unclassified single variant).
    const editable=!existing || (old && (
      existing===cleanText(old.expected) || existing===cleanText(row.option_name)
    ));
    if(!editable) continue;
    const result=await pool.query(`UPDATE gm_product_option
      SET option_display_name=$3,updated_at=now()
      WHERE mall_code='CPKR' AND product_id=$1 AND pi_ii_vi=$2
        AND option_display_name IS NOT DISTINCT FROM $4
      RETURNING mall_code,pi_ii_vi,option_display_name`,
      [productId,row.pi_ii_vi,proposed,row.option_display_name]);
    // CPKR search-label refresh is already inside the option transaction.
    if(result.rows[0])await resetOptionName(pool,result.rows[0],row);
    updated+=result.rowCount||0;
  }
  return {updated,dimension:inferred.dimension,productName:inferred.productName};
}

function optionPi(o){return [cleanText(o&&o.product_id),cleanText(o&&o.item_id),cleanText(o&&o.vendor_item_id)].filter(Boolean).join('_');}
function optionIsRepresentativeCandidate(o){
  if(!o) return false;
  if(cleanText(o.active_yn).toUpperCase()==='N') return false;
  if(cleanText(o.soldout_yn).toUpperCase()==='Y') return false;
  const sale=cleanText(o.sale_status).toLowerCase();
  if(sale==='inactive'||sale==='soldout') return false;
  if(o.buyable_qty !== null && o.buyable_qty !== undefined && Number(o.buyable_qty) <= 0) return false;
  return true;
}

function parseMaybeJsonObject(v){
  if(!v) return null;
  if(typeof v === 'object') return v;
  if(typeof v === 'string'){
    try{
      const o = JSON.parse(v);
      return o && typeof o === 'object' ? o : null;
    }catch(_e){ return null; }
  }
  return null;
}
function normalizeOptionJson(p, id){
  p=p||{}; id=id||{};
  const arrays=[];
  const optionKeys = ['optionCombos','aliOptionCombos','flatOptionRows','optionRows','option_rows','detailOptionRows','optionsRows','visibleOptions','options','vendorItemOptions','itemOptions','selectedOptions','optionList','skuOptions','skuList','variants'];
  const addArray = (a)=>{
    if(typeof a === 'string'){
      const parsed = parseMaybeJsonAny(a);
      if(Array.isArray(parsed)) a = parsed;
      else if(parsed && typeof parsed === 'object'){
        optionKeys.forEach(k=>{ if(Array.isArray(parsed[k]) && parsed[k].length) arrays.push(parsed[k]); });
        if(Array.isArray(parsed.rows) && parsed.rows.length) arrays.push(parsed.rows);
        return;
      }
    }
    if(Array.isArray(a) && a.length) arrays.push(a);
  };
  const addJsonRows = (v)=>{
    const o = parseMaybeJsonAny(v);
    if(!o) return;
    if(Array.isArray(o)) addArray(o);
    if(o && Array.isArray(o.rows)) addArray(o.rows);
    optionKeys.forEach(k=>{ if(o && Array.isArray(o[k])) addArray(o[k]); });
  };
  addJsonRows(p.option_json);
  addJsonRows(p.optionJson);
  addJsonRows(p.detail_json);
  addJsonRows(p.detailJson);
  optionKeys.forEach(k=>addArray(p[k]));
  collectPayloadContainers(p, 4).forEach(o=>{
    optionKeys.forEach(k=>addArray(o[k]));
    addJsonRows(o.option_json); addJsonRows(o.optionJson); addJsonRows(o.detail_json); addJsonRows(o.detailJson);
  });

  const headers=['uid','product_id','item_id','vendor_item_id','option_name','mall_price','normal_price','delivery_badge','delivery_fee','delivery_eta_text','option_image_url','soldout_yn','source','buyable_qty'];
  const rows=[]; const seen=new Set();
  const pushRow = (row)=>{
    const sig = cleanText(row[0]) || (cleanText(row[4]) + '|' + cleanText(row[3]) + '|' + cleanText(row[2]));
    if(!sig || seen.has(sig)) return;
    seen.add(sig); rows.push(row);
  };
  arrays.forEach(arr=>arr.forEach((r)=>{
    if(Array.isArray(r)){
      const uid0=cleanText(r[0] || '');
      const productId0=cleanText(r[1] || id.productId || p.productId || p.product_id || '');
      const itemId0=cleanText(r[2] || id.itemId || p.itemId || p.item_id || '');
      const vendorItemId0=cleanText(r[3] || id.vendorItemId || p.vendorItemId || p.vendor_item_id || itemId0 || productId0 || '');
      const pi0=[productId0,itemId0,vendorItemId0].filter(Boolean).join('_') || cleanText(uid0.replace(/^\w+_/,''));
      const uid=uid0 || (id.mallCode && pi0 ? id.mallCode + '_' + pi0 : pi0);
      const name0=cleanText(r[4] || r[5] || p.optionName || p.product_name || p.productName || '기본옵션');
      if(!uid && !name0) return;
      pushRow([uid,productId0,itemId0,vendorItemId0,name0,parseMoney(r[5],0),parseMoney(r[6],0),cleanText(r[7]||''),parseMoney(r[8],0),pickDeliveryText({delivery_eta_text:r[9],deliveryType:r[7]},p),normalizeUrl(r[10]||''),!!r[11],cleanText(r[12]||''),nullableQty(r[13])]);
      return;
    }
    if(!r || typeof r !== 'object') return;
    const productId = cleanText(r.productId || r.product_id || r.pid || id.productId || p.productId || p.product_id || '');
    const itemId = cleanText(r.itemId || r.item_id || r.itemID || r.skuIdStr || r.sku_id_str || r.skuId || r.sku_id || r.aliSkuId || r.ali_sku_id || r.optionId || r.option_id || (id.mallCode==='ALKR' ? (r.aliSkuId || r.optionId || '') : '') || id.itemId || '');
    const vendorItemId = cleanText(r.vendorItemId || r.venderItemId || r.vendor_item_id || r.vendorItemID || r.vid || r.skuId || r.sku_id || r.aliSkuId || r.ali_sku_id || r.optionId || r.option_id || itemId || id.vendorItemId || productId || '');
    const pi = [productId, itemId, vendorItemId].filter(Boolean).join('_') || cleanText(r.key || r.uid || r.option_uid || r.pi_ii_vi || r.piIiVi || '');
    const uid = cleanText(r.uid || r.option_uid || (id.mallCode && pi ? id.mallCode + '_' + pi : pi));
    const name = cleanText(r.fullOptionName || r.displayOptionName || r.selectedOptionText || r.optionText || r.optionName || r.option_name || r.name || r.value || r.title || r.label || '');
    if(!uid && !name) return;
    const mallPrice = pickOptPrice(r, ['mall_sale_price','mallSalePrice','mall_price','mallPrice','raw_price','rawPrice','rawCoupangOptionPrice','rawOptionPrice','rawOptionPriceText','coupangPrice','aliRawPrice','aliRawPriceText','basePrice','basePriceText','salePrice','sale_price']);
    const normalPrice = pickOptPrice(r, ['normal_price','normalPrice','final_supply_price','finalSupplyPrice','sell_price','sellPrice','calculatedPrice','gm_price','gmPrice','optionPrice','optionPriceText','price','priceText','finalPriceText']);
    const feeText = cleanText(r.delivery_fee_text || r.deliveryFeeText || r.optionShippingFeeText || r.shippingFeeText || r.baseShippingFeeText || r.deliveryFee || p.deliveryFeeText || p.shippingFeeText || '');
    const fee = r.delivery_fee !== undefined ? parseMoney(r.delivery_fee, 0) : parseMoney(feeText, 0);
    const badgeText = cleanText(r.delivery_badge_text || r.deliveryBadgeText || r.optionShippingBadge || r.shippingBadge || r.deliveryBadge || r.deliveryType || r.delivery_type || r.shipType || p.shippingLabel || p.deliveryType || p.delivery_type || '');
    const img = normalizeUrl(r.option_image_url || r.optionImageUrl || r.optionImage || r.colorImage || r.image || r.thumbnail || r.thumb || '');
    const sold = !!(r.soldout_yn === true || r.soldoutYn === true || r.soldout === true || /품절|sold\s*out/i.test(cleanText(r.soldout_yn || r.soldoutYn || r.status || r.sale_status || '')));
    pushRow([uid,productId,itemId,vendorItemId,name,mallPrice,normalPrice,badgeText,fee,pickDeliveryText(r,p) || (id.mallCode==='ALKR' || vendorItemId===cleanText(id.vendorItemId) ? pickDeliveryText(p) : ''),img,sold,cleanText(r.source || ''),optionBuyableQty(r)]);
  }));

  // 검색결과 payload에는 옵션배열이 없지만 현재 리스트 행 자체가 대표 판매옵션이다.
  // 따라서 검색 upsert에서도 gm_product_option 기본 1행을 만든다.
  if(!rows.length && id.productId && id.pi){
    const name = cleanText(p.optionName || p.option_name || p.selectedOptionName || p.selected_option_name || p.product_name || p.productName || p.title || '기본옵션');
    const uid = cleanText(id.mallCode && id.pi ? id.mallCode + '_' + id.pi : id.pi);
    rows.push([
      uid, id.productId, id.itemId || '', id.vendorItemId || id.productId, name,
      pickPrice(p), pickNormalPrice(p) || 0, pickDeliveryType(p), pickDeliveryFee(p), pickDeliveryText(p),
      normalizeUrl(p.option_image_url || p.optionImageUrl || p.thumb_origin_url || p.thumbOriginUrl || p.thumbnail || p.image || ''),
      /품절|sold\s*out/i.test(cleanText(p.soldout_yn || p.soldoutYn || p.soldout || p.sale_status || '')),
      'search-row', pickBuyableQty(p)
    ]);
  }

  const selectedUid = cleanText(p.default_uid || p.defaultUid || p.selectedOptionUid || p.selected_option_uid || id.uid || '');
  const defaultUid = rows.some(r=>r[0]===selectedUid) ? selectedUid : (rows[0] && rows[0][0] || selectedUid);
  return { headers, rows, default_uid:defaultUid, option_count:rows.length, updated_at:new Date().toISOString() };
}

// GM_PRODUCT_OPTION_TABLE_V001
// 옵션은 상품 JSON에 중복 저장하지 않고 gm_product_option에만 운영 컬럼으로 저장한다.
function makeEmptyOptionJson(){
  return { iid_vid:'' };
}
function makeProductOptionLinkJson(optionJson, id){
  optionJson = optionJson || {}; id = id || {};
  const vals = [];
  const seen = new Set();
  function add(iid, vid){
    iid = cleanText(iid); vid = cleanText(vid);
    if(!iid || !vid) return;
    const v = iid + '_' + vid;
    if(seen.has(v)) return;
    seen.add(v); vals.push(v);
  }
  if(Array.isArray(optionJson.rows)){
    optionJson.rows.forEach(r=>{
      if(Array.isArray(r)) add(r[2], r[3]);
      else if(r && typeof r === 'object') add(r.item_id || r.itemId, r.vendor_item_id || r.vendorItemId);
    });
  }
  // 상품 대표 IID/VID는 gm_product 자체 컬럼에 있으므로 option_json에 중복 저장하지 않는다.
  if(!vals.length) return null;
  return { iid_vid: vals.join('|') };

}
function normalizeSoldoutYn(v){
  const s = cleanText(v);
  if(v === true) return 'Y';
  if(/^(y|yes|true|1|soldout|sold_out)$/i.test(s) || /품절|일시품절|sold\s*out/i.test(s)) return 'Y';
  return 'N';
}
function optionRowsFromOptionJson(optionJson, id, p){
  optionJson = optionJson || {}; id = id || {}; p = p || {};
  const rows = Array.isArray(optionJson.rows) ? optionJson.rows : [];
  const out = [];
  rows.forEach((r, idx)=>{
    if(!Array.isArray(r)) return;
    const productId = cleanText(r[1] || id.productId || p.productId || p.product_id || '');
    const itemId = cleanText(r[2] || id.itemId || p.itemId || p.item_id || '');
    const vendorItemId = cleanText(r[3] || id.vendorItemId || p.vendorItemId || p.vendor_item_id || productId || '');
    const pi = [productId, itemId, vendorItemId].filter(Boolean).join('_') || cleanText(r[0] || id.pi || '');
    if(!productId || !pi) return;
    const name = cleanText(r[4] || p.option_name || p.optionName || p.product_name || p.productName || '기본옵션');
    const soldoutYn = normalizeSoldoutYn(r[11]);
    out.push({
      mall_code: cleanText(id.mallCode || p.mall_code || p.mallCode || '').toUpperCase(),
      product_id: productId,
      item_id: itemId,
      vendor_item_id: vendorItemId,
      pi_ii_vi: pi,
      option_name: name,
      option_image_url: normalizeUrl(r[10] || ''),
      option_sort_no: idx + 1,
      mall_sale_price: parseMoney(r[5], 0),
      final_supply_price: null,
      normal_price: parseMoney(r[6], 0),
      discount_price: 0,
      delivery_fee: parseMoney(r[8], 0),
      delivery_eta_text: pickDeliveryText({delivery_eta_text:r[9],deliveryType:r[7]},p),
      delivery_type: cleanText(r[7] || ''),
      soldout_yn: soldoutYn,
      sale_status: soldoutYn === 'Y' ? 'soldout' : 'active',
      active_yn: 'Y',
      buyable_qty: nullableQty(r[13]) !== null ? nullableQty(r[13]) : pickBuyableQty(p),
      min_order_qty: pickMinOrderQty(p),
      max_order_qty: pickMaxOrderQty(p)
    });
  });
  return out;
}

async function syncCoupangRepresentative(pool,id,optionRows,p,parent){
  const result={applied:false,changed:false,representative_pi:'',removed_duplicate:0,reason:''};
  if(cleanText(id&&id.mallCode).toUpperCase()!=='CPKR')return {...result,reason:'not_coupang'};
  if(!isDetailOptionPayload(p,parent) || p.optionCollectionComplete!==true ||
     p.optionAuthoritative!==true || Number(p.optionTotalCountVerified)!==optionRows.length)
    return {...result,reason:'unverified_detail'};
  const rows=optionRows.filter(o=>cleanText(o.product_id)===cleanText(id.productId));
  if(rows.length!==optionRows.length || !rows.length)return {...result,reason:'incomplete_options'};
  const qr=await pool.query(`SELECT product_uid,product_id,item_id,vendor_item_id,product_url
    FROM gm_product WHERE product_uid=$1 AND mall_code='CPKR' FOR UPDATE`,[cleanText(id.uid)]);
  const current=qr.rows[0];
  if(!current)return {...result,reason:'product_row_missing'};
  // A changed IID does not remove an option: the PID+VID still exists.
  let representative=rows.find(o=>cleanText(o.vendor_item_id)===cleanText(current.vendor_item_id));
  if(!representative){
    const candidates=rows.filter(optionIsRepresentativeCandidate);
    representative=candidates.find(o=>cleanText(o.vendor_item_id)===cleanText(id.vendorItemId)) ||
      candidates.slice().sort((a,b)=>Number(a.option_sort_no||0)-Number(b.option_sort_no||0))[0];
  }
  if(!representative)return {...result,reason:'no_buyable_candidate'};
  const changed=cleanText(current.vendor_item_id)!==cleanText(representative.vendor_item_id);
  let url=validatedStoredHref(current.product_url,representative.product_id,representative.vendor_item_id,representative.item_id);
  if(!url){
    const q=await pool.query(`SELECT product_url FROM gm_product_option
      WHERE mall_code='CPKR' AND product_id=$1 AND vendor_item_id=$2
      ORDER BY updated_at DESC NULLS LAST LIMIT 1`,[representative.product_id,representative.vendor_item_id]);
    url=validatedStoredHref(q.rows[0]&&q.rows[0].product_url,
      representative.product_id,representative.vendor_item_id,representative.item_id);
  }
  const repPi=optionPi(representative);
  const updated=await pool.query(`UPDATE gm_product SET
    item_id=$3,vendor_item_id=$4,pi_ii_vi=$5,
    mall_sale_price=$6,final_supply_price=COALESCE($7,final_supply_price),
    normal_price=COALESCE($8,normal_price),discount_price=$9,
    delivery_fee=$10,delivery_eta_text=CASE WHEN $11::text='' AND vendor_item_id=$4 AND delivery_eta_text ~ '^[0-9]{1,3}[|][0-9]{1,3}$' THEN delivery_eta_text ELSE $11 END,delivery_type=$12,
    soldout_yn=$13,sale_status=$14,buyable_qty=COALESCE($15,buyable_qty),
    thumb_origin_url=COALESCE(NULLIF($16,''),thumb_origin_url),
    product_url=$17,updated_at=now()
    WHERE product_uid=$1 AND mall_code='CPKR' AND product_id=$2`,[
      cleanText(id.uid),cleanText(representative.product_id),cleanText(representative.item_id),
      cleanText(representative.vendor_item_id),repPi,representative.mall_sale_price,
      representative.final_supply_price,representative.normal_price,representative.discount_price,
      representative.delivery_fee,cleanText(representative.delivery_eta_text),
      cleanText(representative.delivery_type),representative.soldout_yn,
      representative.sale_status,representative.buyable_qty,
      cleanText(representative.option_image_url),url]);
  if(updated.rowCount!==1)throw new Error('CPKR_REPRESENTATIVE_UPDATE_FAILED');
  // One representative option lives in gm_product, never as a second option row.
  const removed=await pool.query(`DELETE FROM gm_product_option
    WHERE mall_code='CPKR' AND product_id=$1 AND vendor_item_id=$2`,
    [cleanText(representative.product_id),cleanText(representative.vendor_item_id)]);
  return {applied:true,changed,representative_pi:repPi,removed_duplicate:removed.rowCount||0,
    reason:changed?'representative_replaced':'representative_kept'};
}

async function upsertProductOptionsImpl(pool, id, optionJson, p, parent){
  const result = { received:0, inserted:0, updated:0, skipped:0, nonactive:0, balance_ok:true, samples:[], errors:[], representative:null };
  const detailPayload=isDetailOptionPayload(p,parent);
  const optionRows = optionRowsFromOptionJson(optionJson, id, p);
  const mall=cleanText(id.mallCode).toUpperCase();
  const expected=p && p.optionTotalCountVerified;
  const hasVerifiedTotal=expected !== undefined && expected !== null && expected !== ''
    && Number.isInteger(Number(expected)) && Number(expected)>=0;
  // No selectable options: normalizeOptionJson still inserts a synthetic
  // sale-row with source='search-row'. It is NOT a selectable option.
  const syntheticOnly=Array.isArray(optionJson && optionJson.rows)
    && optionJson.rows.length===1
    && Array.isArray(optionJson.rows[0])
    && cleanText(optionJson.rows[0][12])==='search-row';
  // The actual search-result href identifies the option shown on the card.
  // It can differ from gm_product's existing representative option.
  // Correct ONLY a synthetic search-row identity; never rewrite a verified
  // detail option or change the product's representative because of the href.
  const searchHref=mall==='CPKR' && !detailPayload &&
    /^(connector-tab|ldjson-search)$/i.test(cleanText(p&&p.source))
    ? coupangHrefParts(p.url || p.detailHref || p.product_url || p.productUrl || '') : null;
  if(searchHref && searchHref.pid===cleanText(id.productId) && searchHref.iid && searchHref.vid &&
     !optionRows.some(o=>cleanText(o.product_id)===searchHref.pid &&
       cleanText(o.item_id)===searchHref.iid && cleanText(o.vendor_item_id)===searchHref.vid) &&
     syntheticOnly && optionRows.length===1){
    const row=optionRows[0];
    row.product_id=searchHref.pid;
    row.item_id=searchHref.iid;
    row.vendor_item_id=searchHref.vid;
    row.pi_ii_vi=[searchHref.pid,searchHref.iid,searchHref.vid].join('_');
  }
  const complete=detailPayload && p.optionCollectionComplete===true
    && p.optionAuthoritative===true && hasVerifiedTotal;
  const verifiedZero=complete && Number(expected)===0 && syntheticOnly;
  const verifiedPositive=complete && Number(expected)>0
    && Number(expected)===optionRows.length
    && (mall==='CPKR' ? isCompleteCoupangDetail(p,parent,optionRows)
      : optionRows.every(o=>cleanText(o.product_id)&&cleanText(o.pi_ii_vi)))
    && new Set(optionRows.map(o=>o.pi_ii_vi)).size===optionRows.length;
  const authoritative=verifiedZero || verifiedPositive;
  result.authoritative=authoritative;
  result.verified_count=authoritative ? Number(expected) : null;
  result.received = optionRows.length;
  // A search hit cannot revive a product/option already confirmed stopped.
  if(mall==='CPKR' && !detailPayload){
    const state=await pool.query(`SELECT sale_status FROM gm_product WHERE mall_code='CPKR' AND product_id=$1 LIMIT 1`,[cleanText(id.productId)]);
    if(cleanText(state.rows[0] && state.rows[0].sale_status).toLowerCase()==='inactive'){
      result.skipped=optionRows.length;
      result.reason='stopped_product_search_ignored';
      return result;
    }
  }
  if(!optionRows.length) return result;
  // Snapshot the search-derived names before adding newly discovered variants.
  // They are needed to avoid overwriting independently captured detail labels.
  let priorSearchOptions=[];
  if(mall==='CPKR' && !detailPayload){
    const before=await pool.query(`SELECT pi_ii_vi,option_name,option_display_name
      FROM gm_product_option WHERE mall_code='CPKR' AND product_id=$1
      ORDER BY pi_ii_vi`,[cleanText(id.productId)]);
    priorSearchOptions=before.rows||[];
  }
  const seen = new Set();
  for(const opt of optionRows){
    try{
      if(!opt.mall_code || !opt.product_id || !opt.pi_ii_vi){
        result.skipped += 1;
        if(result.samples.length < 5) result.samples.push({ action:'skip', reason:'required option field missing', opt });
        continue;
      }
      const incomingOptionUrl=verifiedSearchOptionHref(p,opt);
      if(mall==='CPKR'){
        const rep=await pool.query(`SELECT item_id,vendor_item_id FROM gm_product
          WHERE mall_code='CPKR' AND product_id=$1 LIMIT 1`,[opt.product_id]);
        if(rep.rows[0] && cleanText(rep.rows[0].vendor_item_id)===cleanText(opt.vendor_item_id)){
          // The representative is exclusively owned by gm_product.
          // Its IID was refreshed by base UPSERT for the same PID+VID;
          // complete detail sync will refresh its option attributes.
          await recordCoupangIids(pool,[
            {product_id:opt.product_id,vendor_item_id:opt.vendor_item_id,item_id:opt.item_id}
          ],detailPayload?'detail_representative':'search_representative');
          // Remove legacy duplicate representative entries; its historic IIDs
          // remain in gm_coupang_iid_history.
          await pool.query(`DELETE FROM gm_product_option
            WHERE mall_code='CPKR' AND product_id=$1 AND vendor_item_id=$2`,
            [opt.product_id,opt.vendor_item_id]);
          seen.add(opt.mall_code+'|'+opt.pi_ii_vi);
          result.updated+=1;
          continue;
        }
      }
      // Same PID+VID is the SAME option. IID is mutable, not a new option.
      if(mall==='CPKR' && opt.product_id && opt.vendor_item_id && opt.item_id){
        const old=await pool.query(`SELECT item_id,pi_ii_vi,product_url
          FROM gm_product_option WHERE mall_code='CPKR' AND product_id=$1
            AND vendor_item_id=$2 ORDER BY updated_at DESC NULLS LAST FOR UPDATE`,
          [opt.product_id,opt.vendor_item_id]);
        await recordCoupangIids(pool,[...old.rows.map(r=>({product_id:opt.product_id,
          vendor_item_id:opt.vendor_item_id,item_id:r.item_id})),
          {product_id:opt.product_id,vendor_item_id:opt.vendor_item_id,item_id:opt.item_id}],
          detailPayload?'detail_option':'search_option');
        if(old.rows.length && !old.rows.some(r=>cleanText(r.pi_ii_vi)===opt.pi_ii_vi)){
          const previous=old.rows[0];
          // Never clobber an already-existing target key; coalesce under it.
          const collision=await pool.query(`SELECT 1 FROM gm_product_option
            WHERE mall_code='CPKR' AND pi_ii_vi=$1`,[opt.pi_ii_vi]);
          if(collision.rows.length){
            await pool.query(`DELETE FROM gm_product_option
              WHERE mall_code='CPKR' AND product_id=$1 AND vendor_item_id=$2
                AND pi_ii_vi<>$3`,[opt.product_id,opt.vendor_item_id,opt.pi_ii_vi]);
          }else{
            await pool.query(`UPDATE gm_product_option
              SET item_id=$4,pi_ii_vi=$5,
                product_url=$6,updated_at=now()
              WHERE mall_code='CPKR' AND product_id=$1 AND vendor_item_id=$2
                AND pi_ii_vi=$3`,[opt.product_id,opt.vendor_item_id,previous.pi_ii_vi,
                opt.item_id,opt.pi_ii_vi,incomingOptionUrl ||
                validatedStoredHref(previous.product_url,opt.product_id,opt.vendor_item_id,opt.item_id)]);
          }
        }
        // Legacy duplicate IID rows are not independent options.
        await pool.query(`DELETE FROM gm_product_option
          WHERE mall_code='CPKR' AND product_id=$1 AND vendor_item_id=$2
            AND pi_ii_vi<>$3`,[opt.product_id,opt.vendor_item_id,opt.pi_ii_vi]);
      }
      const sig = opt.mall_code + '|' + opt.pi_ii_vi;
      if(seen.has(sig)){
        result.skipped += 1;
        if(result.samples.length < 5) result.samples.push({ action:'skip', reason:'duplicate option in payload', pi_ii_vi:opt.pi_ii_vi });
        continue;
      }
      seen.add(sig);
      // V027: invalidate only the effective display label, not a full search
      // title that did not change the actual translation source. ALKR keeps its
      // previous per-option commit semantics; CPKR already has a transaction.
      const writeOption=async db=>{
        const before=['CPKR','ALKR'].includes(mall)?await db.query(`SELECT ${optionTextSql('o')} AS option_display_name FROM public.gm_product_option o WHERE mall_code=$1 AND pi_ii_vi=$2 FOR UPDATE`,[opt.mall_code,opt.pi_ii_vi]):{rows:[]};
        const r=await db.query(`
        INSERT INTO gm_product_option (
          mall_code, product_id, item_id, vendor_item_id, pi_ii_vi,
          option_name, option_display_name, option_image_url, product_url, option_sort_no,
          mall_sale_price, final_supply_price, normal_price, discount_price,
          delivery_fee, delivery_eta_text, delivery_type,
          soldout_yn, sale_status, active_yn,
          buyable_qty, min_order_qty, max_order_qty,
          sales_qty, last_seen_at, created_at, updated_at
        ) VALUES (
          $1,$2,$3,$4,$5,$6,
          $23,
          $7,$25,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,0,now(),now(),now()
        )
        ON CONFLICT (mall_code, pi_ii_vi) DO UPDATE SET
          product_id=EXCLUDED.product_id,
          item_id=EXCLUDED.item_id,
          vendor_item_id=EXCLUDED.vendor_item_id,
          -- Detail labels are short option texts; do not overwrite the full search title.
          -- Detail provides a display label, not a replacement for the original search title.
          option_name=CASE WHEN $22::boolean
            THEN COALESCE(NULLIF(gm_product_option.option_name,''),EXCLUDED.option_name)
            ELSE EXCLUDED.option_name END,
          option_display_name=CASE
            -- Only a nonempty detail label may replace an existing display label.
            WHEN $22::boolean AND NULLIF(BTRIM(EXCLUDED.option_display_name),'') IS NOT NULL
              THEN EXCLUDED.option_display_name
            -- Ali search must never populate the display column.
            WHEN $24::boolean THEN gm_product_option.option_display_name
            -- Coupang search initializes only an empty display column.
            WHEN NULLIF(BTRIM(gm_product_option.option_display_name),'') IS NULL
              THEN EXCLUDED.option_display_name
            ELSE gm_product_option.option_display_name END,
          option_image_url=COALESCE(NULLIF(EXCLUDED.option_image_url,''), gm_product_option.option_image_url),
          product_url=COALESCE(NULLIF(EXCLUDED.product_url,''), gm_product_option.product_url),
          option_sort_no=EXCLUDED.option_sort_no,
          mall_sale_price=EXCLUDED.mall_sale_price,
          final_supply_price=COALESCE(EXCLUDED.final_supply_price, gm_product_option.final_supply_price),
          normal_price=COALESCE(EXCLUDED.normal_price, gm_product_option.normal_price),
          discount_price=EXCLUDED.discount_price,
          delivery_fee=EXCLUDED.delivery_fee,
          delivery_eta_text=COALESCE(NULLIF(EXCLUDED.delivery_eta_text,''),CASE WHEN gm_product_option.delivery_eta_text ~ '^[0-9]{1,3}[|][0-9]{1,3}$' THEN gm_product_option.delivery_eta_text ELSE '' END),
          delivery_type=EXCLUDED.delivery_type,
          soldout_yn=EXCLUDED.soldout_yn,
          sale_status=EXCLUDED.sale_status,
          active_yn='Y',
          buyable_qty=COALESCE(EXCLUDED.buyable_qty, gm_product_option.buyable_qty),
          min_order_qty=COALESCE(EXCLUDED.min_order_qty, gm_product_option.min_order_qty),
          max_order_qty=COALESCE(EXCLUDED.max_order_qty, gm_product_option.max_order_qty),
          last_seen_at=now(),
          updated_at=now()
        RETURNING (xmax = 0) AS inserted,mall_code,pi_ii_vi,${optionTextSql('gm_product_option')} AS option_display_name
      `, [
        opt.mall_code, opt.product_id, opt.item_id, opt.vendor_item_id, opt.pi_ii_vi,
        opt.option_name, opt.option_image_url, opt.option_sort_no,
        opt.mall_sale_price, opt.final_supply_price, opt.normal_price, opt.discount_price,
        opt.delivery_fee, opt.delivery_eta_text, opt.delivery_type,
        opt.soldout_yn, opt.sale_status, opt.active_yn,
        opt.buyable_qty, opt.min_order_qty, opt.max_order_qty,
        detailPayload,
        detailPayload && !verifiedZero ? cleanText(opt.option_name) : null,
        verifiedZero || (mall==='ALKR' && !detailPayload),
        incomingOptionUrl
      ]);
        await resetOptionName(db,r.rows[0],before.rows[0]);
        const saved=r.rows[0];
        if(parent.recordDynamicSource&&saved?.inserted&&saved.option_display_name){
          await parent.recordDynamicSource(db,{type:'OPTION',code:saved.pi_ii_vi,
            parent_code:String(opt.product_id),source_text:sourceNorm(saved.option_display_name)});
        }
        return r;
      };
      const r=mall==='ALKR'?await withSourceTransaction(pool,writeOption):await writeOption(pool);
      if(r.rows[0] && r.rows[0].inserted)result.inserted += 1;
      else result.updated += 1;
      if(result.samples.length < 5) result.samples.push({ action:(r.rows[0] && r.rows[0].inserted) ? 'inserted' : 'updated', pi_ii_vi:opt.pi_ii_vi, name:opt.option_name });
    }catch(e){
      if(e.code==='GM_DYNAMIC_SOURCE_WRITE')throw e;
      result.skipped += 1;
      result.errors.push(compactError(e));
      if(result.samples.length < 5) result.samples.push({ action:'error', pi_ii_vi:opt.pi_ii_vi, error:String(e && e.message || e) });
      if(e && e.code === '42P01') break;
    }
  }
  // The linked option might already exist in DB even if the search payload
  // carries only a different option list. Attach the original href to that
  // exact row without changing any option ID or creating an invented option.
  if(searchHref && searchHref.pid===cleanText(id.productId) && searchHref.iid && searchHref.vid &&
     !optionRows.some(o=>cleanText(o.product_id)===searchHref.pid &&
       cleanText(o.item_id)===searchHref.iid && cleanText(o.vendor_item_id)===searchHref.vid)){
    try{
      const attached=await pool.query(`UPDATE gm_product_option
        SET product_url=$4,updated_at=now()
        WHERE mall_code='CPKR' AND product_id=$1 AND item_id=$2 AND vendor_item_id=$3`,
        [searchHref.pid,searchHref.iid,searchHref.vid,searchHref.value]);
      if(!attached.rowCount)console.warn('[GM_CPKR_SEARCH_HREF_OPTION_MISSING]',{pid:searchHref.pid,iid:searchHref.iid,vid:searchHref.vid});
    }catch(e){result.errors.push(compactError(e));}
  }
  if(mall==='CPKR' && !detailPayload && result.errors.length===0 && result.skipped===0){
    try{
      result.search_display=await refreshCoupangSearchDisplays(pool,cleanText(id.productId),priorSearchOptions);
    }catch(e){result.errors.push(compactError(e));}
  }
  // Only a complete, authoritative detail option snapshot can remove options.
  // Promotion comes first; obsolete VID rows are removed only afterwards.
  if(mall==='CPKR' && verifiedPositive && result.errors.length===0 && result.skipped===0){
    try{
      result.representative=await syncCoupangRepresentative(pool,id,optionRows,p,parent);
      if(!result.representative.applied)throw new Error('CPKR_REPRESENTATIVE_NOT_VERIFIED');
      const liveVids=[...new Set(optionRows.map(o=>cleanText(o.vendor_item_id)))];
      const nr=await pool.query(`DELETE FROM gm_product_option
        WHERE mall_code='CPKR' AND product_id=$1
          AND NOT (vendor_item_id = ANY($2::text[]))`,[cleanText(id.productId),liveVids]);
      result.nonactive=nr.rowCount||0;
    }catch(e){result.errors.push(compactError(e));}
  }else if(mall!=='CPKR' && verifiedPositive && result.errors.length===0 && result.skipped===0){
    try{
      const livePi=Array.from(seen).map(x=>x.split('|').slice(1).join('|'));
      const nr=await pool.query(`UPDATE gm_product_option SET active_yn='N',sale_status='inactive',updated_at=now()
        WHERE mall_code=$1 AND product_id=$2 AND NOT (pi_ii_vi=ANY($3::text[])) AND active_yn<>'N'`,
        [cleanText(id.mallCode).toUpperCase(),cleanText(id.productId),livePi]);
      result.nonactive=nr.rowCount||0;
    }catch(e){result.errors.push(compactError(e));}
  }
  result.balance_ok = result.received === (result.inserted + result.updated + result.skipped) && result.errors.length===0;
  result.complete_for_count = authoritative && result.balance_ok && result.skipped===0;
  return result;
}

// Atomic option synchronization: never commit a replacement representative
// if deletion/promotion fails. Only CPKR uses this new transaction boundary.
async function upsertProductOptions(pool,id,optionJson,p,parent){
  if(cleanText(id&&id.mallCode).toUpperCase()!=='CPKR')
    return upsertProductOptionsImpl(pool,id,optionJson,p,parent);
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const result=await upsertProductOptionsImpl(client,id,optionJson,p,parent);
    if(result.errors.length || !result.balance_ok)throw new Error('CPKR_OPTION_SYNC_FAILED: '+JSON.stringify(result.errors));
    await client.query('COMMIT');
    return result;
  }catch(e){try{await client.query('ROLLBACK');}catch(_){}throw e;}
  finally{client.release();}
}


// Repair a previously misassigned representative URL, but only when the
// referenced option row already exists. An unrecognized href is preserved
// until its actual option is collected; never fabricate an option to fit it.
async function reconcileCoupangProductUrl(pool,productUid){
  const q=await pool.query(`SELECT product_uid,product_id,item_id,vendor_item_id,product_url
    FROM gm_product WHERE product_uid=$1 AND mall_code='CPKR' LIMIT 1`,[cleanText(productUid)]);
  const rep=q.rows&&q.rows[0];
  if(!rep)return {ok:true,action:'missing_product'};
  const stored=coupangHrefParts(rep.product_url);
  if(!stored || (stored.pid===cleanText(rep.product_id) &&
    stored.iid===cleanText(rep.item_id) && stored.vid===cleanText(rep.vendor_item_id)))
    return {ok:true,action:'already_aligned'};
  if(stored.pid!==cleanText(rep.product_id))return {ok:false,action:'different_pid_preserved'};
  // Transfer the misassigned href only to the matching observed option. Do
  // not overwrite another separately collected URL for that option.
  const moved=await pool.query(`UPDATE gm_product_option
    SET product_url=CASE WHEN COALESCE(product_url,'')='' THEN $4 ELSE product_url END,
        updated_at=now()
    WHERE mall_code='CPKR' AND product_id=$1 AND item_id=$2 AND vendor_item_id=$3
      AND (COALESCE(product_url,'')='' OR product_url=$4)`,
    [stored.pid,stored.iid,stored.vid,stored.value]);
  if(!moved.rowCount)return {ok:false,action:'option_not_found_or_conflict_preserved'};
  const target=await pool.query(`SELECT product_url FROM gm_product_option
    WHERE mall_code='CPKR' AND product_id=$1 AND item_id=$2 AND vendor_item_id=$3 LIMIT 1`,
    [cleanText(rep.product_id),cleanText(rep.item_id),cleanText(rep.vendor_item_id)]);
  const correct=validatedStoredHref(target.rows[0]&&target.rows[0].product_url,
    rep.product_id,rep.vendor_item_id,rep.item_id);
  await pool.query(`UPDATE gm_product SET product_url=$2,updated_at=now()
    WHERE product_uid=$1 AND mall_code='CPKR' AND product_url=$3`,
    [cleanText(productUid),correct,stored.value]);
  return {ok:true,action:'moved_to_option',representative_url_restored:!!correct};
}
module.exports={parseMaybeJsonObject,normalizeOptionJson,makeEmptyOptionJson,makeProductOptionLinkJson,normalizeSoldoutYn,optionRowsFromOptionJson,syncCoupangRepresentative,upsertProductOptions,reconcileCoupangProductUrl};
