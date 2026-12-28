const gmGpayTransactionV072=require('../services/bank/gpay_transaction');
const gmGpayPointV072=require('../services/member_point_service');
/* routes/order.js
 * server.js에서 분리한 주문 저장 라우터.
 * server.js 하단의 app.use(require('./routes/order')) 방식으로 로드된다.
 * - POST /api/gm/order/allocate-no : Cafe24 주문결과 기준 서버 주문번호 발급 + gm_order 즉시 예약 (기존 gm_order만 사용)
 * - POST /api/gm/order/create : gm_order 1건 + gm_order_item N건 저장
 * - GET  /api/gm/order/get    : order_no 기준 조회
 * - POST /api/gm/order/link   : Cafe24 주문번호 연결
 */
'use strict';

const express = require('express');
const router = express.Router();
const paymentConfirm=require('../auto-order/services/payment_confirm_service');

function enqueueAfterResponse(label, task){
  const run=()=>{
    Promise.resolve().then(task).catch((eventErr)=>{
      console.error(label, String(eventErr&&eventErr.message||eventErr));
    });
  };
  if(typeof setImmediate==='function') setImmediate(run);
  else setTimeout(run,0);
}
const VERSION = 'GM_ORDER_ROUTE_V045_SERVER_ORDER_NO_ALLOCATE';
console.log('[GM_ORDER_ROUTE_V045] routes/order.js loaded');

async function applyOrderCompletedDirect(req,orderNo,meta){
  const pool=db(req);
  const service=req.app.locals.eventService;
  if(!pool) throw new Error('DB pool is not attached');
  if(!service || typeof service.applyOrderCreate!=='function') throw new Error('event_service_applyOrderCreate_missing');
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    const order=(await client.query('SELECT * FROM gm_order WHERE order_no=$1 LIMIT 1',[orderNo])).rows[0];
    if(!order) throw new Error(`order_not_found:${orderNo}`);
    const items=(await client.query('SELECT * FROM gm_order_item WHERE order_no=$1 ORDER BY created_at ASC,pi_ii_vi ASC',[orderNo])).rows;
    const result=await service.applyOrderCreate(client,order,items);
    await client.query('COMMIT');
    console.log('[EVENT_ORDER_COMPLETED_DIRECT_OK]',JSON.stringify({order_no:orderNo,source:meta&&meta.source,accepted_items:result&&result.accepted_items,sales_qty:result&&result.sales_qty,sales_amount:result&&result.sales_amount}));
    return result;
  }catch(error){
    try{await client.query('ROLLBACK');}catch(_e){}
    throw error;
  }finally{client.release();}
}
function orderCompletedAfterResponse(req,orderNo,meta){
  enqueueAfterResponse('[EVENT_ORDER_COMPLETED_DIRECT_FAIL]',async()=>{
    try{
      await applyOrderCompletedDirect(req,orderNo,meta);
    }catch(directErr){
      console.error('[EVENT_ORDER_COMPLETED_DIRECT_FAIL]',String(directErr&&directErr.message||directErr));
      const q=req.app.locals.eventQueue;
      if(q&&typeof q.enqueueOrderCompleted==='function'){
        await q.enqueueOrderCompleted(orderNo,meta||{});
        console.log('[EVENT_ORDER_COMPLETED_QUEUE_FALLBACK_OK]',JSON.stringify({order_no:orderNo,source:meta&&meta.source}));
        return;
      }
      console.error('[EVENT_ORDER_COMPLETED_QUEUE_FALLBACK_SKIP]',JSON.stringify({order_no:orderNo,reason:'event_queue_unavailable'}));
    }
  });
}


function db(req){ return req.app.locals.db || req.app.locals.pool; }
function gpayIntentForError(raw){return String(raw&&raw.payment_method||'').toUpperCase()==='GPAY'||!!String(raw&&raw.gpay_payment_key||'').trim();}

async function gmOrderDiagnostic(pool){
  async function tableInfo(table){
    const t = await pool.query(`
      SELECT EXISTS(
        SELECT 1 FROM information_schema.tables
        WHERE table_schema='public' AND table_name=$1
      ) AS exists
    `,[table]);
    const exists = !!(t.rows[0] && t.rows[0].exists);
    if(!exists) return { exists:false, count:null, columns:[] };

    const c = await pool.query(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema='public' AND table_name=$1
      ORDER BY ordinal_position
    `,[table]);

    const n = await pool.query(`SELECT COUNT(*)::int AS n FROM "${table}"`);
    return {
      exists:true,
      count:Number(n.rows[0] && n.rows[0].n || 0),
      columns:c.rows.map(x=>x.column_name)
    };
  }

  function first(cols,names){
    for(const n of names) if(cols.includes(n)) return n;
    return '';
  }

  function selectExpr(cols,nameList,alias){
    const c=first(cols,nameList);
    return c ? `"${c}" AS "${alias}"` : `NULL AS "${alias}"`;
  }

  function orderExpr(cols){
    const c=first(cols,['updated_at','created_at','ordered_at','order_date','reg_date','id']);
    return c ? `"${c}" DESC NULLS LAST` : '1';
  }

  const out = {
    version: VERSION,
    checked_at: new Date().toISOString(),
    counts: {},
    recent_basket: [],
    recent_orders: [],
    recent_order_items: []
  };

  out.counts.gm_basket = await tableInfo('gm_basket');
  out.counts.gm_order = await tableInfo('gm_order');
  out.counts.gm_order_item = await tableInfo('gm_order_item');

  if(out.counts.gm_basket.exists){
    const c=out.counts.gm_basket.columns;
    out.recent_basket = (await pool.query(`
      SELECT
        ${selectExpr(c,['member_id'],'member_id')},
        ${selectExpr(c,['guest_key'],'guest_key')},
        ${selectExpr(c,['mall_code','source_mall'],'mall_code')},
        ${selectExpr(c,['pi_ii_vi'],'pi_ii_vi')},
        ${selectExpr(c,['product_name','name'],'product_name')},
        ${selectExpr(c,['source_mall','mall_code'],'source_mall')},
        ${selectExpr(c,['source_uid'],'source_uid')},
        ${selectExpr(c,['created_at','reg_date'],'created_at')},
        ${selectExpr(c,['updated_at','modified_at'],'updated_at')}
      FROM gm_basket
      ORDER BY ${orderExpr(c)}
      LIMIT 20
    `)).rows;
  }

  if(out.counts.gm_order.exists){
    const c=out.counts.gm_order.columns;
    out.recent_orders = (await pool.query(`
      SELECT
        ${selectExpr(c,['order_no','order_id'],'order_no')},
        ${selectExpr(c,['member_id'],'member_id')},
        ${selectExpr(c,['guest_key'],'guest_key')},
        ${selectExpr(c,['order_status','status'],'order_status')},
        ${selectExpr(c,['payment_status'],'payment_status')},
        ${selectExpr(c,['total_payment_price','actual_payment_amount','total_amount'],'total_payment_price')},
        ${selectExpr(c,['ordered_at','order_date'],'ordered_at')},
        ${selectExpr(c,['created_at','reg_date'],'created_at')},
        ${selectExpr(c,['updated_at','modified_at'],'updated_at')}
      FROM gm_order
      ORDER BY ${orderExpr(c)}
      LIMIT 20
    `)).rows;
  }

  if(out.counts.gm_order_item.exists){
    const c=out.counts.gm_order_item.columns;
    out.recent_order_items = (await pool.query(`
      SELECT
        ${selectExpr(c,['order_no','order_id'],'order_no')},
        ${selectExpr(c,['pi_ii_vi'],'pi_ii_vi')},
        ${selectExpr(c,['mall_code','source_mall'],'mall_code')},
        ${selectExpr(c,['source_mall','mall_code'],'source_mall')},
        ${selectExpr(c,['source_uid'],'source_uid')},
        ${selectExpr(c,['product_name','name'],'product_name')},
        ${selectExpr(c,['item_order_status','order_status','status'],'item_order_status')},
        ${selectExpr(c,['created_at','reg_date'],'created_at')},
        ${selectExpr(c,['updated_at','modified_at'],'updated_at')}
      FROM gm_order_item
      ORDER BY ${orderExpr(c)}
      LIMIT 20
    `)).rows;
  }

  return out;
}
function clean(v){
  return String(v == null ? '' : v)
    .replace(/[\u00A0\u200B-\u200D\uFEFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function money(v, def){
  if(def == null) def = 0;
  if(v === undefined || v === null || v === '') return def;

  if(typeof v === 'number'){
    return Number.isFinite(v) ? Math.round(v) : def;
  }

  const text = String(v).trim();
  const match = text.match(/-?\d[\d,]*(?:\.\d+)?/);
  if(!match) return def;

  const n = Number(match[0].replace(/,/g, ''));
  return Number.isFinite(n) ? Math.round(n) : def;
}
function pick(obj, keys, def){
  if(def === undefined) def = '';
  for(const k of keys){
    if(obj && obj[k] !== undefined && obj[k] !== null && clean(obj[k]) !== '') return obj[k];
  }
  return def;
}
function decodeUrlMaybe(v){
  let s = clean(v);
  if(!s) return '';
  for(let i=0;i<3;i++){
    try{
      const d = decodeURIComponent(s);
      if(d === s) break;
      s = d;
    }catch(_e){ break; }
  }
  return s;
}
function normalizeUrl(v){
  const s = clean(v);
  if(!s) return '';
  if(/^https?:\/\//i.test(s)) return s;
  if(/^\/\//.test(s)) return 'https:' + s;
  return s;
}
const {orderLanding,landing}=require('../services/product/landing');
function externalProductUrl(v){
  const original=landing(v);if(original)return original.value;
  // Do not decode already absolute search URLs. Decoding %26 can change query boundaries.
  if(/^https:\/\/(?:www|m)\.coupang\.com\/v[pm]\/products\/\d+(?:[/?#]|$)/i.test(clean(v)))return clean(v);
  let s = decodeUrlMaybe(v);
  if(!s) return '';
  try{
    const u = new URL(s);
    if(/koims1287\.cafe24\.com/i.test(u.hostname) && /gm_detail\.html/i.test(u.pathname)){
      const keys = ['product_url','productUrl','pageUrl','sourceUrl','url'];
      for(const k of keys){
        const inner = decodeUrlMaybe(u.searchParams.get(k) || '');
        if(/^https?:\/\//i.test(inner) && !/koims1287\.cafe24\.com/i.test(inner)) return inner;
      }
    }
    if(/^https?:\/\//i.test(s)) return s;
  }catch(_e){}
  const m = s.match(/(?:product_url|productUrl|pageUrl|sourceUrl|url)=([^&]+)/i);
  if(m){
    const inner = decodeUrlMaybe(m[1]);
    if(/^https?:\/\//i.test(inner)) return inner;
  }
  return normalizeUrl(s);
}

function priceFromUrl(rawUrl, keys){
  let s = decodeUrlMaybe(rawUrl);
  keys = keys || [];
  if(!s) return 0;
  function rxEscape(x){ return String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  for(const k of keys){
    const m = s.match(new RegExp('(?:^|[&?])' + rxEscape(k) + '=([^&]+)', 'i'));
    if(m){
      const n = money(decodeUrlMaybe(m[1]), 0);
      if(n > 0) return n;
    }
  }
  try{
    const u = new URL(s, 'https://koims1287.cafe24.com');
    for(const k of keys){
      const n = money(decodeUrlMaybe(u.searchParams.get(k) || ''), 0);
      if(n > 0) return n;
    }
  }catch(_e){}
  return 0;
}
function nowKst(){
  const d = new Date(Date.now() + 9*60*60*1000);
  const pad = n => String(n).padStart(2,'0');
  return d.getUTCFullYear()+'-'+pad(d.getUTCMonth()+1)+'-'+pad(d.getUTCDate())+' '+pad(d.getUTCHours())+':'+pad(d.getUTCMinutes())+':'+pad(d.getUTCSeconds());
}
function ok(res, data){ res.json(Object.assign({ ok:true, version:VERSION }, data || {})); }
function fail(res, status, message, extra){ res.status(status).json(Object.assign({ ok:false, version:VERSION, error:message }, extra || {})); }
function pad(n, len){ return String(n).padStart(len, '0'); }
function cafe24OrderNo(raw){
  return clean(pick(raw || {}, ['cafe24_order_no','cafe24OrderNo','cafe24_order_id','cafe24OrderId','order_id','orderId','mall_order_no','mallOrderNo','internal_order_no','internalOrderNo'], '')) || null;
}
function sourceMallFrom(v, uid, url, mallCode){
  const direct = clean(v).toUpperCase();
  if(direct) return direct;
  const u = clean(uid).toUpperCase();
  if(u.indexOf('_') > 0) return u.split('_')[0];
  const x = String(url || '').toLowerCase();
  if(x.includes('coupang.com') || x.includes('link.coupang.com')) return 'CPKR';
  if(x.includes('aliexpress.com')) return 'ALKR';
  if(x.includes('temu.com')) return 'TEMU';
  if(x.includes('shopping.naver.com') || x.includes('smartstore.naver.com')) return 'NPKR';
  const m = clean(mallCode).toUpperCase();
  return (m === 'CAFE24' || m === 'INTERNAL') ? '' : m;
}
function sourceUidFrom(v, mall, key){
  const direct = clean(v);
  if(direct) return direct;
  const k = clean(key);
  if(!k) return '';
  const m = clean(mall).toUpperCase();
  return m && k.indexOf(m + '_') !== 0 ? m + '_' + k : k;
}

/*
 * 외부상품 원가는 주문서/장바구니 payload에서 받지 않는다.
 * 상세 수집 시 gm_product_option에 저장된 공급처 실제가격(mall_sale_price)을
 * 주문 생성 시 서버에서 정확한 옵션 UID(pi_ii_vi)로만 조회해 스냅샷으로 저장한다.
 * 정확한 옵션행이 없거나 가격이 없으면 추정/fallback 없이 NULL로 둔다.
 */
function sourcePiKey(v, mall){
  let key = clean(v);
  const m = clean(mall).toUpperCase();
  if(m && key.toUpperCase().indexOf(m + '_') === 0) key = key.slice(m.length + 1);
  return key;
}

function normalizeTaxType(v){
  const s = clean(v).toUpperCase();
  if(!s) return '';
  if(s === 'TAXABLE' || s === 'TAX' || s === '과세' || /부가세\s*포함|VAT\s*INCLUDED/i.test(s)) return 'TAXABLE';
  if(s === 'EXEMPT' || s === '면세' || /면세/.test(s)) return 'EXEMPT';
  if(s === 'ZERO' || s === 'ZERO_RATED' || s === '영세' || /영세/.test(s)) return 'ZERO';
  return '';
}
function splitTaxIncludedAmount(total, taxType){
  const gross = Math.max(0, money(total, 0));
  const type = normalizeTaxType(taxType);
  if(!type) return { supply_amount:null, vat_amount:null };
  if(type === 'EXEMPT' || type === 'ZERO') return { supply_amount:gross, vat_amount:0 };
  // VAT 포함 총액. 원 단위에서 VAT가 공급가액의 10%를 넘지 않도록 공급가액을 올림한다.
  // 예: 10,000원 -> 공급가 9,091 / VAT 909. 합계는 항상 gross와 일치한다.
  const supply = Math.ceil((gross * 10) / 11);
  return { supply_amount:supply, vat_amount:gross - supply };
}
async function resolveOrderTaxType(client, src, mallCode, sourceMall, sourceUid, pi){
  const explicit = normalizeTaxType(itemVal(src, ['tax_type','taxType','vat_type','vatType','tax_text','taxText','vat_text','vatText'], ''));
  if(explicit) return { tax_type:explicit, source:'ORDER_PAYLOAD' };

  const mall = clean(sourceMall || mallCode).toUpperCase();
  const full=[]; const stripped=[];
  function add(v){
    const x=clean(v); if(!x) return;
    if(!full.includes(x)) full.push(x);
    const y=sourcePiKey(x,mall); if(y && !stripped.includes(y)) stripped.push(y);
  }
  add(sourceUid);
  add(itemVal(src,['source_uid','sourceUid','product_uid','productUid','uid'],''));
  add(itemVal(src,['pi_ii_vi','piIiVi'],''));
  add(pi);
  if(!full.length && !stripped.length) return { tax_type:'', source:'NO_IDENTITY' };

  const r = await client.query(`
    SELECT tax_type, product_uid, source_uid, pi_ii_vi
      FROM gm_product
     WHERE NULLIF(BTRIM(COALESCE(tax_type,'')),'') IS NOT NULL
       AND (
         product_uid = ANY($1::text[])
         OR source_uid = ANY($1::text[])
         OR pi_ii_vi = ANY($2::text[])
       )
       AND ($3='' OR UPPER(COALESCE(mall_code,''))=$3 OR UPPER(COALESCE(source_mall,''))=$3)
     ORDER BY updated_at DESC NULLS LAST, created_at DESC NULLS LAST
     LIMIT 1
  `,[full,stripped,mall]);
  const row=r.rows[0];
  const type=normalizeTaxType(row && row.tax_type);
  return { tax_type:type, source:type?'GM_PRODUCT':'PRODUCT_TAX_EMPTY' };
}
async function updateOrderTaxTotals(client, orderNo){
  const r=await client.query(`
    SELECT COUNT(*)::int AS total_count,
           COUNT(*) FILTER (WHERE tax_type IN ('TAXABLE','EXEMPT','ZERO') AND supply_amount IS NOT NULL AND vat_amount IS NOT NULL)::int AS known_count,
           COALESCE(SUM(supply_amount),0)::bigint AS supply_sum,
           COALESCE(SUM(vat_amount),0)::bigint AS vat_sum
      FROM gm_order_item
     WHERE order_no=$1
  `,[orderNo]);
  const x=r.rows[0]||{};
  const complete=Number(x.total_count)>0 && Number(x.total_count)===Number(x.known_count);
  await client.query(`UPDATE gm_order SET supply_amount=$2, vat_amount=$3, updated_at=$4 WHERE order_no=$1`,[
    orderNo, complete?Number(x.supply_sum):null, complete?Number(x.vat_sum):null, nowKst()
  ]);
  return { complete, supply_amount:complete?Number(x.supply_sum):null, vat_amount:complete?Number(x.vat_sum):null, total_count:Number(x.total_count)||0, known_count:Number(x.known_count)||0 };
}

async function resolveSupplyPriceFromExactOption(client, src, mallCode, sourceMall, sourceUid, pi){
  const mall = clean(sourceMall || mallCode).toUpperCase();
  if(!mall || mall === 'GMKR' || mall === 'CAFE24' || mall === 'INTERNAL'){
    return { price:null, source:'INTERNAL', key:'' };
  }

  const candidates = [];
  function add(v){
    const key = sourcePiKey(v, mall);
    if(key && candidates.indexOf(key) < 0) candidates.push(key);
  }
  add(itemVal(src, ['pi_ii_vi','piIiVi'], ''));
  add(sourceUid);
  add(itemVal(src, ['source_uid','sourceUid','product_uid','productUid','uid'], ''));
  add(pi);

  for(const key of candidates){
    const r = await client.query(`
      SELECT pi_ii_vi, mall_sale_price
        FROM gm_product_option
       WHERE mall_code=$1 AND pi_ii_vi=$2
       LIMIT 1
    `, [mall, key]);
    if(!r.rows[0]) continue;
    const price = money(r.rows[0].mall_sale_price, 0);
    if(price > 0) return { price, source:'gm_product_option.mall_sale_price', key };
    return { price:null, source:'OPTION_PRICE_EMPTY', key };
  }

  return { price:null, source:'OPTION_NOT_FOUND', key:candidates[0] || '' };
}
function publicOrderItems(rows){
  return (rows || []).map(row => {
    const out = Object.assign({}, row);
    delete out.final_supply_price;
    return out;
  });
}
function addrVal(raw, keys){ return clean(pick(raw, keys, pick(raw.address || {}, keys, ''))); }
function totalVal(raw, keys, def){ return money(pick(raw, keys, pick(raw.totals || {}, keys, def)), def); }
function itemVal(it, keys, def){ return pick(it || {}, keys, def); }
function normalizeItems(raw){
  if(Array.isArray(raw.items)) return raw.items;
  if(Array.isArray(raw.orderItems)) return raw.orderItems;
  if(Array.isArray(raw.products)) return raw.products;
  if(raw.item && typeof raw.item === 'object') return [raw.item];
  return [];
}
function buildOrderRow(raw, inputItems){
  const orderNo = clean(raw.gm_order_no || raw.order_no);
  if(!orderNo) throw new Error('order_no_required');
  const cafeNo = cafe24OrderNo(raw);
  const orderRow = {
    order_no: orderNo,
    member_id: clean(raw.member_id) || null,
    guest_key: clean(raw.guest_key) || null,
    orderer_name: clean(raw.orderer_name || raw.buyer_name || raw.name),
    orderer_phone: clean(raw.orderer_phone || raw.buyer_phone),
    orderer_mobile: clean(raw.orderer_mobile || raw.buyer_mobile || raw.mobile),
    orderer_email: clean(raw.orderer_email || raw.email),
    receiver_name: addrVal(raw, ['receiver_name','rname','name']),
    receiver_phone: addrVal(raw, ['receiver_phone','rphone1','phone']),
    receiver_mobile: addrVal(raw, ['receiver_mobile','rphone2','mobile']),
    receiver_safe_phone: addrVal(raw, ['receiver_safe_phone','safe_phone']),
    receiver_zipcode: addrVal(raw, ['receiver_zipcode','zipcode','zip','rzipcode']),
    receiver_address1: addrVal(raw, ['receiver_address1','address1','addr1','raddr1']),
    receiver_address2: addrVal(raw, ['receiver_address2','address2','addr2','raddr2']),
    delivery_memo: addrVal(raw, ['delivery_memo','memo','message','omessage']),
    customs_required_yn: clean(raw.customs_required_yn || 'N'),
    customs_clearance_code: clean(raw.customs_clearance_code),
    customs_name: clean(raw.customs_name),
    customs_mobile: clean(raw.customs_mobile),
    payment_method: clean(raw.payment_method || 'pending'),
    payment_method_display: clean(raw.payment_method_display || '미정'),
    payment_bank_name: clean(raw.payment_bank_name),
    payment_account_number: clean(raw.payment_account_number),
    depositor_name: clean(raw.depositor_name),
    depositor_phone: clean(raw.depositor_phone),
    expected_payment_amount: totalVal(raw, ['expected_payment_amount','payment','total_payment_price'], 0),
    actual_payment_amount: totalVal(raw, ['actual_payment_amount'], 0),
    payment_difference_amount: totalVal(raw, ['payment_difference_amount'], 0),
    total_product_price: totalVal(raw, ['total_product_price','product','product_total'], 0),
    total_delivery_fee: totalVal(raw, ['total_delivery_fee','delivery','delivery_fee'], 0),
    extra_area_delivery_fee: totalVal(raw, ['extra_area_delivery_fee','extra','extra_fee'], 0),
    estimated_customs_fee: totalVal(raw, ['estimated_customs_fee','customs_fee'], 0),
    estimated_import_vat: totalVal(raw, ['estimated_import_vat','import_vat'], 0),
    total_payment_price: totalVal(raw, ['total_payment_price','payment','total'], 0),
    order_status: clean(raw.order_status || 'ordered'),
    payment_status: clean(raw.payment_status || 'pending'),
    shipping_status: clean(raw.shipping_status || 'pending'),
    cs_status: clean(raw.cs_status || 'none'),
    cancel_status: clean(raw.cancel_status || 'none'),
    purchase_confirmed_yn: clean(raw.purchase_confirmed_yn || 'N'),
    receiver_address_old: clean(raw.receiver_address_old || raw.address_old || raw.jibun_address),
    receiver_address_full: clean(raw.receiver_address_full || raw.address_full),
    receiver_sido: clean(raw.receiver_sido || raw.sido),
    receiver_sigungu: clean(raw.receiver_sigungu || raw.sigungu),
    receiver_eup_myeon_dong: clean(raw.receiver_eup_myeon_dong || raw.eup_myeon_dong || raw.dong),
    cafe24_order_no: cafeNo,
    address_id: clean(raw.address_id || raw.addressId || (raw.address && (raw.address.address_id || raw.address.addressId)) || '') || null
  };
  if(!orderRow.total_product_price || !orderRow.total_payment_price){
    let product = 0, delivery = 0, extra = 0;
    for(const it of inputItems){
      const qty = Math.max(1, money(itemVal(it, ['quantity','qty'], 1), 1));
      const line = money(itemVal(it, ['product_amount','amount','line_amount'], 0), 0);
      const unit = money(itemVal(it, ['customer_order_price','mall_sale_price','price','sale_price','normal_price'], 0), 0);
      product += line || (unit * qty);
      delivery += money(itemVal(it, ['delivery_fee','shipping_fee'], 0), 0);
      extra += money(itemVal(it, ['extra_area_delivery_fee','extra_fee'], 0), 0);
    }
    if(!orderRow.total_product_price) orderRow.total_product_price = product;
    if(!orderRow.total_delivery_fee) orderRow.total_delivery_fee = delivery;
    if(!orderRow.extra_area_delivery_fee) orderRow.extra_area_delivery_fee = extra;
    if(!orderRow.total_payment_price) orderRow.total_payment_price = product + delivery + extra;
    if(!orderRow.expected_payment_amount) orderRow.expected_payment_amount = orderRow.total_payment_price;
  }
  return orderRow;
}

const columnCache = new Map();
async function tableColumns(client, table){
  if(columnCache.has(table)) return columnCache.get(table);
  const r = await client.query(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = $1
  `, [table]);
  const set = new Set((r.rows || []).map(row => String(row.column_name || '').toLowerCase()));
  columnCache.set(table, set);
  return set;
}
async function hasColumn(client, table, column){
  const set = await tableColumns(client, table);
  return set.has(String(column || '').toLowerCase());
}
async function upsertOrder(client, o){
  const hasAddressId = await hasColumn(client, 'gm_order', 'address_id');
  const params = [
    o.order_no, o.member_id, o.guest_key, o.orderer_name, o.orderer_phone, o.orderer_mobile, o.orderer_email,
    o.receiver_name, o.receiver_phone, o.receiver_mobile, o.receiver_safe_phone,
    o.receiver_zipcode, o.receiver_address1, o.receiver_address2, o.delivery_memo,
    o.customs_required_yn, o.customs_clearance_code, o.customs_name, o.customs_mobile,
    o.payment_method, o.payment_method_display, o.payment_bank_name, o.payment_account_number,
    o.depositor_name, o.depositor_phone, o.expected_payment_amount, o.actual_payment_amount, o.payment_difference_amount,
    o.total_product_price, o.total_delivery_fee, o.extra_area_delivery_fee,
    o.estimated_customs_fee, o.estimated_import_vat, o.total_payment_price,
    o.order_status, o.payment_status, o.shipping_status, o.cs_status,
    o.cancel_status, o.purchase_confirmed_yn,
    o.receiver_address_old, o.receiver_address_full, o.receiver_sido, o.receiver_sigungu, o.receiver_eup_myeon_dong,
    o.cafe24_order_no, nowKst()
  ];
  let extraUpdate = '', extraInsertCols = '', extraInsertVals = '';
  if(hasAddressId){
    params.push(o.address_id || null);
    extraUpdate = ', address_id=$48';
    extraInsertCols = ', address_id';
    extraInsertVals = ', $48';
  }
  const timeIdx = 47;
  const upd = await client.query(`
    UPDATE gm_order SET
      member_id=$2, guest_key=$3, orderer_name=$4, orderer_phone=$5, orderer_mobile=$6, orderer_email=$7,
      receiver_name=$8, receiver_phone=$9, receiver_mobile=$10, receiver_safe_phone=$11,
      receiver_zipcode=$12, receiver_address1=$13, receiver_address2=$14, delivery_memo=$15,
      customs_required_yn=$16, customs_clearance_code=$17, customs_name=$18, customs_mobile=$19,
      payment_method=$20, payment_method_display=$21, payment_bank_name=$22, payment_account_number=$23,
      depositor_name=$24, depositor_phone=$25, expected_payment_amount=$26, actual_payment_amount=$27, payment_difference_amount=$28,
      total_product_price=$29, total_delivery_fee=$30, extra_area_delivery_fee=$31,
      estimated_customs_fee=$32, estimated_import_vat=$33, total_payment_price=$34,
      order_status=$35, payment_status=$36, shipping_status=$37, cs_status=$38,
      cancel_status=$39, purchase_confirmed_yn=$40,
      receiver_address_old=$41, receiver_address_full=$42, receiver_sido=$43, receiver_sigungu=$44, receiver_eup_myeon_dong=$45,
      cafe24_order_no=$46, updated_at=$${timeIdx}${extraUpdate}
    WHERE order_no=$1
  `, params);
  if(upd.rowCount) return 'updated';
  await client.query(`
    INSERT INTO gm_order (
      order_no, member_id, guest_key, orderer_name, orderer_phone, orderer_mobile, orderer_email,
      receiver_name, receiver_phone, receiver_mobile, receiver_safe_phone,
      receiver_zipcode, receiver_address1, receiver_address2, delivery_memo,
      customs_required_yn, customs_clearance_code, customs_name, customs_mobile,
      payment_method, payment_method_display, payment_bank_name, payment_account_number,
      depositor_name, depositor_phone, expected_payment_amount, actual_payment_amount, payment_difference_amount,
      total_product_price, total_delivery_fee, extra_area_delivery_fee,
      estimated_customs_fee, estimated_import_vat, total_payment_price,
      order_status, payment_status, shipping_status, cs_status,
      ordered_at, created_at, updated_at, cancel_status, purchase_confirmed_yn,
      receiver_address_old, receiver_address_full, receiver_sido, receiver_sigungu, receiver_eup_myeon_dong, cafe24_order_no${extraInsertCols}
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$47,$47,$47,$39,$40,$41,$42,$43,$44,$45,$46${extraInsertVals}
    )
  `, params);
  return 'inserted';
}
function mergeDuplicateItems(inputItems){
  const map = new Map();
  for(const it of inputItems || []){
    const mallCode = clean(itemVal(it, ['mall_code','mallCode','source_mall','sourceMall'], '')).toUpperCase();
    const sourceMall = sourceMallFrom(itemVal(it, ['source_mall','sourceMall','source_code','sourceCode'], ''), itemVal(it, ['source_uid','sourceUid'], ''), itemVal(it, ['product_url','source_url','url'], ''), mallCode);
    const k = sourceUidFrom(itemVal(it, ['source_uid','sourceUid','product_uid','uid'], ''), sourceMall, itemVal(it, ['source_key','sourceKey','key'], '')) || clean(itemVal(it, ['pi_ii_vi','piIiVi'], ''));
    const key = clean(sourceMall + '|' + k + '|' + itemVal(it, ['option_name','optionName','option_value','optionValue'], ''));
    if(!key){ continue; }
    if(!map.has(key)){ map.set(key, Object.assign({}, it)); continue; }
    const prev = map.get(key);
    const q1 = Math.max(1, money(itemVal(prev, ['quantity','qty'], 1), 1));
    const q2 = Math.max(1, money(itemVal(it, ['quantity','qty'], 1), 1));
    prev.quantity = q1 + q2;
    prev.qty = prev.quantity;
    const a1 = money(itemVal(prev, ['product_amount','amount','line_amount'], 0), 0);
    const a2 = money(itemVal(it, ['product_amount','amount','line_amount'], 0), 0);
    if(a1 || a2) prev.product_amount = a1 + a2;
  }
  return Array.from(map.values());
}
async function replaceOrderItems(client, orderRow, inputItems){
  const previous=await client.query('DELETE FROM gm_order_item WHERE order_no=$1 RETURNING pi_ii_vi,source_uid,product_url', [orderRow.order_no]);
  const previousLinks=new Map(previous.rows.map(row=>[row.source_uid||row.pi_ii_vi,row.product_url]));
  inputItems = mergeDuplicateItems(inputItems);
  let itemCount = 0;
  const savedItems = [];
  for(const src of inputItems){
    const qty = Math.max(1, money(itemVal(src, ['quantity','qty'], 1), 1));
    const mallCode = clean(itemVal(src, ['mall_code','mallCode','source_mall','sourceMall'], '')).toUpperCase();
    const pi = clean(itemVal(src, ['pi_ii_vi','piIiVi','source_key','sourceKey','key','product_uid','uid'], '')) || (mallCode ? mallCode + '_' + itemCount : 'ITEM_' + itemCount);
    const rawUrlForPrice = itemVal(src, ['product_url','source_url','sourceUrl','url','productUrl','pageUrl','detailHref'], '');
    const mallUnit = money(itemVal(src, ['mall_sale_price','mall_unit_price','source_sale_price','external_sale_price','coupang_sale_price','ali_sale_price','gm_coupang_price','gm_ali_price','raw_price','rawPrice','priceText','searchPrice','sell_price','sell_price_text','raw_price_text','displayPriceText'], 0), 0) || priceFromUrl(rawUrlForPrice, ['gm_coupang_price','gm_ali_price','mall_sale_price','raw_price','priceText','searchPrice','sell_price','sell_price_text','gm_price']);
    const customerUnit = money(itemVal(src, ['customer_order_price','sale_price','price','normal_price','gm_price','priceText','searchPrice','sell_price','sell_price_text','displayPriceText'], 0), 0) || priceFromUrl(rawUrlForPrice, ['gm_price','customer_order_price','priceText','searchPrice','sell_price','sell_price_text']) || mallUnit;
    const unit = customerUnit || mallUnit;
    const amount = money(itemVal(src, ['product_amount','amount','line_amount'], 0), 0) || (unit * qty);
    const sourceMall = sourceMallFrom(itemVal(src, ['source_mall','sourceMall','source_code','sourceCode'], ''), itemVal(src, ['source_uid','sourceUid'], ''), itemVal(src, ['product_url','source_url','url'], ''), mallCode);
    const sourceUid = sourceUidFrom(itemVal(src, ['source_uid','sourceUid','product_uid','uid'], ''), sourceMall, itemVal(src, ['source_key','sourceKey','key'], '')) || pi;
    const supply = await resolveSupplyPriceFromExactOption(client, src, mallCode, sourceMall, sourceUid, pi);
    try{
      console.log('[GM_ORDER_SUPPLY_PRICE]', JSON.stringify({
        order_no:orderRow.order_no,
        mall:sourceMall || mallCode,
        pi_ii_vi:sourcePiKey(pi, sourceMall || mallCode),
        source_uid:sourceUid,
        final_supply_price:supply.price,
        source:supply.source,
        lookup_key:supply.key || ''
      }));
    }catch(_supplyLog){}
    const cpKey=[pi,sourceUid].find(k=>/^(?:CPKR_)?\d+_\d+_\d+$/i.test(k));
    const productLink=cpKey && (sourceMall==='CPKR'||mallCode==='CPKR')
      ? await orderLanding(client,cpKey,src,previousLinks.get(sourceUid||pi))
      : externalProductUrl(rawUrlForPrice);
    const tax = await resolveOrderTaxType(client, src, mallCode, sourceMall, sourceUid, pi);
    const taxAmounts = splitTaxIncludedAmount(amount, tax.tax_type);
    try{
      console.log('[GM_ORDER_TAX_SNAPSHOT]',JSON.stringify({order_no:orderRow.order_no,pi_ii_vi:pi,source_mall:sourceMall,tax_type:tax.tax_type||null,tax_source:tax.source,supply_amount:taxAmounts.supply_amount,vat_amount:taxAmounts.vat_amount,product_amount:amount}));
    }catch(_taxLog){}
    const inserted = await client.query(`
      INSERT INTO gm_order_item (
        order_no, pi_ii_vi, product_name, option_name, option_value, quantity,
        mall_sale_price, customer_order_price, final_supply_price, product_amount,
        delivery_type, delivery_fee, extra_area_delivery_fee, mall_code, supplier_id, supplier_name,
        product_url, thumb_file_name, hs_code, origin_country, carrier_name, tracking_number,
        item_order_status, item_shipping_status, created_at, updated_at, cafe24_order_no, source_mall, source_uid,
        tax_type, supply_amount, vat_amount
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$25,$26,$27,$28,$29,$30,$31
      )
      RETURNING *
    `, [
      orderRow.order_no, pi, clean(itemVal(src, ['product_name','productName','name','title'], '')),
      clean(itemVal(src, ['option_name','optionName'], '')), clean(itemVal(src, ['option_value','optionValue','selected_option','selectedOption'], '')),
      qty, mallUnit || unit, unit,
      supply.price,
      amount, clean(itemVal(src, ['delivery_type','ship_type','shipping_type'], '')),
      money(itemVal(src, ['delivery_fee','shipping_fee'], 0), 0), money(itemVal(src, ['extra_area_delivery_fee','extra_fee'], 0), 0),
      mallCode, clean(itemVal(src, ['supplier_id','supplierId'], '')), clean(itemVal(src, ['supplier_name','supplierName','seller','seller_name'], '')),
      productLink, clean(itemVal(src, ['thumb_file_name','thumb','thumb_url','image','image_url'], '')),
      clean(itemVal(src, ['hs_code','hsCode'], '')), clean(itemVal(src, ['origin_country','origin','country'], '')),
      clean(itemVal(src, ['carrier_name','carrier'], '')), clean(itemVal(src, ['tracking_number','tracking'], '')),
      'READY_TO_ORDER', clean(itemVal(src, ['item_shipping_status','shipping_status'], 'pending')),
      nowKst(), orderRow.cafe24_order_no || null, sourceMall, sourceUid,
      tax.tax_type || null, taxAmounts.supply_amount, taxAmounts.vat_amount
    ]);
    itemCount++;
    if(inserted.rows[0]) savedItems.push(inserted.rows[0]);
  }
  return { itemCount, items:savedItems };
}

async function replaceCafe24InternalItems(client, orderRow, inputItems){
  await client.query("DELETE FROM gm_order_item WHERE order_no=$1 AND (source_mall='GMKR' OR mall_code='GMKR')", [orderRow.order_no]);
  let itemCount=0;
  for(const src of inputItems || []){
    /*
     * Cafe24 내부주문 저장 원칙
     * - mall_code='GMKR' : 고객이 Cafe24 내부상품으로 주문했다는 주문채널
     * - source_mall/source_uid/pi_ii_vi : 실제 발주처와 PID_IID_VID
     * ORDERFORM 수집기가 상품간략설명에서 복원한 CPKR UID를 다시 GMKR item key로 덮지 않는다.
     */
    const cafe24Key=clean(itemVal(src,['cafe24_item_key','key'],'') || ('ITEM_'+itemCount));
    const rawPi=clean(itemVal(src,['pi_ii_vi','product_uid','uid'],''));
    const rawSourceMall=clean(itemVal(src,['source_mall','sourceMall'],'')).toUpperCase();
    const rawSourceUid=clean(itemVal(src,['source_uid','sourceUid'],'')).replace(/^CPKR_/i,'');
    const piCandidate=(rawPi||rawSourceUid).replace(/^CPKR_/i,'');
    const cpkrValid=/^\d+_\d+_\d+$/.test(piCandidate);
    const pi=cpkrValid?piCandidate:(cafe24Key||rawPi);
    const sourceMall=cpkrValid?'CPKR':'GMKR';
    const sourceUid=cpkrValid?('CPKR_'+pi):('GMKR_'+cafe24Key);
    const qty=Math.max(1,money(itemVal(src,['quantity','qty'],1),1));
    const line=money(itemVal(src,['product_amount','amount','line_amount','customer_order_price'],0),0);
    const unit=money(itemVal(src,['customer_order_price','sale_price','price'],0),0) || (qty?Math.round(line/qty):line);
    const productUrl=cpkrValid
      ? await orderLanding(client,pi,src) || ('https://www.coupang.com/vp/products/'+encodeURIComponent(pi.split('_')[0])+'?itemId='+encodeURIComponent(pi.split('_')[1])+'&vendorItemId='+encodeURIComponent(pi.split('_')[2]))
      : normalizeUrl(itemVal(src,['product_url','url'],''));
    await client.query(`
      INSERT INTO gm_order_item (
        order_no, pi_ii_vi, product_name, option_name, option_value, quantity,
        mall_sale_price, customer_order_price, final_supply_price, product_amount,
        delivery_type, delivery_fee, extra_area_delivery_fee, mall_code, supplier_id, supplier_name,
        product_url, thumb_file_name, hs_code, origin_country, carrier_name, tracking_number,
        item_order_status, item_shipping_status, created_at, updated_at, cafe24_order_no, source_mall, source_uid
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,NULL,$9,
        'CAFE24',0,0,'GMKR','','',$10,$11,'','','','',
        'READY_TO_ORDER','pending',$12,$12,$13,$14,$15
      )
    `,[
      orderRow.order_no,pi,clean(itemVal(src,['product_name','name','title'],'')),
      clean(itemVal(src,['option_name'],'')),clean(itemVal(src,['option_value','option_text'],'')),qty,
      unit,unit,line||(unit*qty),productUrl,
      clean(itemVal(src,['thumb_file_name','image','thumb_url'],'')),nowKst(),orderRow.cafe24_order_no||null,sourceMall,sourceUid
    ]);
    itemCount++;
  }
  return itemCount;
}


function kstDate8(){
  const d = new Date(Date.now() + 9*60*60*1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth()+1).padStart(2,'0');
  const day = String(d.getUTCDate()).padStart(2,'0');
  return String(y)+m+day;
}
function orderDateFromCafeNo(cafeNo){
  const m = clean(cafeNo).match(/^(\d{8})-\d{7}$/);
  return m ? m[1] : kstDate8();
}
async function allocateServerOrderNo(client, cafeNo, memberId, guestKey){
  cafeNo=clean(cafeNo);
  const orderDate = orderDateFromCafeNo(cafeNo);
  const prefix = 'A';

  /* 새 테이블/클라이언트 카운터 없이 기존 gm_order만 기준으로 번호를 발급한다.
     같은 날짜 번호 발급은 이 짧은 transaction 구간에서만 직렬화한다. */
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ['gm-order-seq:'+orderDate+':'+prefix]);

  /* Cafe24 주문결과 재요청이면 기존 번호를 그대로 반환한다. */
  if(cafeNo){
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, ['gm-order-cafe24:'+cafeNo]);
    const already = await client.query(`
      SELECT order_no, order_status
        FROM gm_order
       WHERE cafe24_order_no=$1
       ORDER BY created_at ASC
       LIMIT 1
    `,[cafeNo]);
    if(already.rows[0]){
      return { order_no:clean(already.rows[0].order_no), existing:true, order_status:clean(already.rows[0].order_status) };
    }
  }

  const maxRow = await client.query(`
    SELECT COALESCE(MAX(CAST(SUBSTRING(order_no FROM 11 FOR 7) AS BIGINT)),0)::bigint AS max_seq
      FROM gm_order
     WHERE order_no ~ ('^' || $1 || '-' || $2 || '[0-9]{7}$')
  `,[orderDate,prefix]);
  let nextSeq = (Number(maxRow.rows[0] && maxRow.rows[0].max_seq) || 0) + 1;

  for(let attempt=0; attempt<10; attempt++){
    const orderNo = orderDate + '-' + prefix + String(nextSeq).padStart(7,'0');
    const now = nowKst();
    const inserted = await client.query(`
      INSERT INTO gm_order (
        order_no, cafe24_order_no, member_id, guest_key,
        orderer_name, orderer_mobile,
        receiver_name, receiver_mobile, receiver_zipcode, receiver_address1,
        payment_method, payment_method_display,
        expected_payment_amount, total_product_price, total_delivery_fee, total_payment_price,
        order_status, payment_status, shipping_status,
        ordered_at, created_at, updated_at
      ) VALUES (
        $1,$2,$3,$4,
        '','',
        '','','','',
        'pending','pending',
        0,0,0,0,
        'PENDING_DETAIL','pending','pending',
        $5,$5,$5
      )
      ON CONFLICT (order_no) DO NOTHING
      RETURNING order_no
    `,[orderNo,cafeNo||null,memberId||null,guestKey||null,now]);

    if(inserted.rowCount){
      return { order_no:orderNo, existing:false, order_status:'PENDING_DETAIL' };
    }
    nextSeq++;
  }
  throw new Error('order_no_allocate_conflict');
}

// GM_GPAY_V080: durable external-order PREPARATION only. NO payment/debit/auto-order here.
// Repeated snapshot_id must return the same order and amounts; never mint a second payable order.
router.post('/api/gm/order/gpay/prepare',async(req,res)=>{
  res.set('Cache-Control','no-store');
  const b=req.body||{},memberId=clean(b.member_id),snapshotId=clean(b.snapshot_id);
  if(!/^[A-Za-z0-9._@-]{2,80}$/.test(memberId)||!/^GPS-[A-Za-z0-9-]{8,100}$/.test(snapshotId))
    return res.status(400).json({ok:false,code:'INVALID_PREPARE_REFERENCE'});
  if(String(b.order_mode||'external').toLowerCase()!=='external')
    return res.status(409).json({ok:false,code:'MIXED_ORDER_PREPARE_NOT_SUPPORTED'});
  gmGpayRecoveryStart(req);
  const pool=db(req);
  if(!pool)return res.status(503).json({ok:false,code:'DB_UNAVAILABLE'});
  const pointService=require('../services/member_point_service');
  const quoteContract=require('../services/bank/gpay_settlement_contract');
  let client;
  let prepareStage='POINT_SUMMARY';
  try{
    // This quote does not validate actual basket prices; no payment authorization is issued.
    const summary=await pointService.getSummary(pool,memberId);
    if(!summary.found)return res.status(404).json({ok:false,code:'MEMBER_NOT_FOUND'});
    prepareStage='SETTLEMENT_QUOTE';
    const rewardRate=await require('../services/gpay_reward_policy').getRate(pool);
    const amounts=quoteContract.quote({reward_rate:rewardRate,product_amount_krw:b.product_amount_krw,
      shipping_amount_krw:b.shipping_amount_krw,point_use_krw:b.point_use_krw,
      available_point_krw:summary.point.available_point});
    const crypto=require('crypto');
    const txId='GPSAGA-'+crypto.createHash('sha256').update(memberId+'|'+snapshotId).digest('hex');
    prepareStage='DB_CONNECT';
    client=await pool.connect();prepareStage='DB_BEGIN';await client.query('BEGIN');
    // V110: Glomart owns catalog prices, delivery, discounts and the payable amount.
    // G-PAY does NOT reprice or compare against old basket contents.
    // Only validate order-item structure needed for durable recovery / duplicate protection.
    prepareStage='ORDER_IDENTITY_CHECK';
    const requested=Array.isArray(b.items)?b.items:[];
    if(requested.length<1||requested.length>100){await client.query('ROLLBACK');return res.status(409).json({ok:false,code:'GPAY_ORDER_ITEMS_INVALID'});}
    for(const item of requested){
      if(!/^[A-Z0-9_-]{2,16}$/.test(clean(item.mall_code).toUpperCase())||
         !clean(item.pi_ii_vi)||clean(item.pi_ii_vi).length>160||
         !Number.isSafeInteger(Number(item.quantity))||Number(item.quantity)<=0){
        await client.query('ROLLBACK');return res.status(409).json({ok:false,code:'GPAY_ORDER_ITEM_IDENTITY_INVALID'});
      }
    }
    prepareStage='SAGA_LOCK';await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[txId]);
    prepareStage='SAGA_SELECT';let existing=await client.query('SELECT * FROM public.gm_purchase_saga WHERE tx_id=$1 FOR UPDATE',[txId]);
    let orderNo;
    if(existing.rowCount){
      const x=existing.rows[0];orderNo=x.order_no;
      if(x.member_id!==memberId || Number(x.product_amount_krw)!==amounts.product_amount_krw ||
         Number(x.shipping_amount_krw)!==amounts.shipping_amount_krw ||
         Number(x.point_used_krw)!==amounts.point_used_amount_krw ||
         Number(x.gpay_amount)!==amounts.pay_amount_g)
        {await client.query('ROLLBACK');return res.status(409).json({ok:false,code:'PREPARE_REPLAY_CONTRACT_MISMATCH'});}
    }else{
      prepareStage='ORDER_NO_ALLOCATE';
      const alloc=await allocateServerOrderNo(client,'',memberId,'');orderNo=alloc.order_no;
      prepareStage='SAGA_INSERT';
      await client.query(`INSERT INTO public.gm_purchase_saga(tx_id,order_no,member_id,product_amount_krw,
        shipping_amount_krw,point_used_krw,gpay_amount,status)
        VALUES($1,$2,$3,$4,$5,$6,$7,'ORDER_PENDING')`,
        [txId,orderNo,memberId,amounts.product_amount_krw,amounts.shipping_amount_krw,
         amounts.point_used_amount_krw,amounts.pay_amount_g]);
      prepareStage='SAGA_EVENT_INSERT';
      await client.query(`INSERT INTO public.gm_purchase_saga_event(tx_id,event_key,step,result,details)
        VALUES($1,'ORDER_PREPARED','ORDER_PREPARE','COMMITTED',$2::jsonb)
        ON CONFLICT(tx_id,event_key) DO NOTHING`,
        [txId,JSON.stringify({snapshot_id:snapshotId,checkout_state:'NOT_PAID'})]);
    }
    // V108: a recovery snapshot must be committed BEFORE any G-PAY debit.
    // It is tied to the validated basket, member, settlement and server order number.
    prepareStage='RECOVERY_SNAPSHOT';
    const snapshot=b.order_payload;
    if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot)||
       clean(snapshot.member_id)!==memberId||
       !Array.isArray(snapshot.items)||snapshot.items.length!==requested.length||
       !requested.every((it,i)=>clean(snapshot.items[i]&&snapshot.items[i].mall_code).toUpperCase()===clean(it.mall_code).toUpperCase()&&
          clean(snapshot.items[i]&&snapshot.items[i].pi_ii_vi)===clean(it.pi_ii_vi)&&
          Number(snapshot.items[i]&&snapshot.items[i].quantity)===Number(it.quantity))||
       !Number.isSafeInteger(Number(snapshot.total_payment_price))||
       Number(snapshot.total_payment_price)!==Number(amounts.order_amount_krw)){
      await client.query('ROLLBACK');return res.status(409).json({ok:false,code:'GPAY_RECOVERY_SNAPSHOT_INVALID'});
    }
    const safeSnapshot=JSON.parse(JSON.stringify(snapshot));
    delete safeSnapshot.evidence;
    safeSnapshot.order_no=orderNo;safeSnapshot.gm_order_no=orderNo;
    delete safeSnapshot.gpay_payment_key;delete safeSnapshot.gpay_tx_id;
    const snapshotJson=JSON.stringify(safeSnapshot);
    if(snapshotJson.length>120000){await client.query('ROLLBACK');return res.status(413).json({ok:false,code:'GPAY_RECOVERY_SNAPSHOT_TOO_LARGE'});}
    const saved=await client.query(`INSERT INTO public.gm_purchase_saga_event(tx_id,event_key,step,result,details)
      VALUES($1,'RECOVERY_SNAPSHOT','ORDER_SNAPSHOT','COMMITTED',$2::jsonb)
      ON CONFLICT(tx_id,event_key) DO NOTHING RETURNING event_id`,[txId,JSON.stringify({payload:safeSnapshot})]);
    if(!saved.rowCount){
      const old=await client.query(`SELECT details->'payload' AS payload FROM public.gm_purchase_saga_event
        WHERE tx_id=$1 AND event_key='RECOVERY_SNAPSHOT'`,[txId]);
      const p=old.rows[0]&&old.rows[0].payload;
      if(!p||clean(p.order_no)!==orderNo||clean(p.member_id)!==memberId||
         !Array.isArray(p.items)||p.items.length!==requested.length||
         !requested.every((item,i)=>clean(p.items[i]&&p.items[i].mall_code).toUpperCase()===clean(item.mall_code).toUpperCase()&&
           clean(p.items[i]&&p.items[i].pi_ii_vi)===clean(item.pi_ii_vi)&&
           Number(p.items[i]&&p.items[i].quantity)===Number(item.quantity))||
         Number(p.total_payment_price)!==Number(amounts.order_amount_krw)){
        await client.query('ROLLBACK');return res.status(409).json({ok:false,code:'GPAY_RECOVERY_SNAPSHOT_CONFLICT'});
      }
    }
    if(existing.rowCount){
      // Never send an already finalized order back through debit and create.
      const current=await client.query('SELECT order_status FROM gm_order WHERE order_no=$1 AND member_id=$2',[orderNo,memberId]);
      if(current.rowCount!==1||clean(current.rows[0].order_status).toUpperCase()!=='PENDING_DETAIL'){
        await client.query('ROLLBACK');
        return res.status(409).json({ok:false,code:'GPAY_ORDER_ALREADY_FINALIZED',ready_for_payment:false});
      }
    }
    if(b.entry!==undefined){
      if(b.entry===null&&existing.rowCount){
        if((await client.query("SELECT to_regclass('public.gm_delivery_entry') AS present")).rows[0]?.present)
          await client.query('DELETE FROM public.gm_delivery_entry WHERE order_no=$1',[orderNo]);
      }else await require('../services/order_entry').save(client,orderNo,snapshot,b.entry);
    }
    prepareStage='EXTERNAL_EVIDENCE';
    await require('../services/external_evidence').save(client,orderNo,'external',b.evidence,false);
    prepareStage='DB_COMMIT';await client.query('COMMIT');
    console.info('[GM_GPAY_V080] ORDER_PREPARED',{order_no:orderNo,replay:!!existing.rowCount,payment_committed:false});
    return res.json({ok:true,order_no:orderNo,tx_id:txId,idempotency_key:txId,
      settlement:amounts,payment_committed:false,ready_for_payment:true});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});
    if(e.message==='INVALID_EXTERNAL_EVIDENCE')return res.status(400).json({ok:false,code:e.message});
    console.error('[GM_GPAY_V099] PREPARE_FAILED',JSON.stringify({
      stage:prepareStage,pg_code:String(e&&e.code||''),constraint:String(e&&e.constraint||''),
      table:String(e&&e.table||''),error_name:String(e&&e.name||'Error')
    }));
    return res.status(500).json({ok:false,code:'PREPARE_FAILED',stage:prepareStage});
  }finally{if(client)client.release();}
});

router.post('/api/gm/order/allocate-no', async (req,res)=>{
  const pool=db(req);
  if(!pool)return fail(res,500,'DB pool is not attached');
  const raw=req.body||{};
  const cafeNo=clean(raw.cafe24_order_no||raw.cafe24OrderNo||raw.order_id||raw.orderId);
  const memberId=clean(raw.member_id||raw.memberId);
  const guestKey=clean(raw.guest_key||raw.guestKey);
  if(!cafeNo)return fail(res,400,'cafe24_order_no required');
  if(!/^\d{8}-\d{7}$/.test(cafeNo))return fail(res,400,'invalid cafe24_order_no');
  if(!memberId&&!guestKey)return fail(res,400,'member_id or guest_key required');

  const client=await pool.connect().catch(()=>null);
  if(!client)return fail(res,500,'DB client connect failed');
  try{
    await client.query('BEGIN');
    const allocated=await allocateServerOrderNo(client,cafeNo,memberId,guestKey);
    await client.query('COMMIT');
    console.log('[GM_ORDER_ALLOCATE_NO_OK]',JSON.stringify({cafe24_order_no:cafeNo,order_no:allocated.order_no,existing:allocated.existing,status:allocated.order_status}));
    ok(res,{action:'order.allocate-no',cafe24_order_no:cafeNo,order_no:allocated.order_no,existing:allocated.existing,order_status:allocated.order_status});
  }catch(e){
    await client.query('ROLLBACK').catch(()=>{});
    console.error('[GM_ORDER_ALLOCATE_NO_ERROR]',String(e&&e.message||e));
    fail(res,500,'order_no allocate failed',{detail:String(e&&e.message||e)});
  }finally{client.release();}
});

router.post('/api/gm/order/cafe24-confirm', async (req,res)=>{
  const pool=db(req);
  if(!pool)return fail(res,500,'DB pool is not attached');
  const raw=req.body||{};
  const cafeNo=clean(raw.cafe24_order_no||raw.cafe24OrderNo||raw.order_id||raw.orderId);
  const orderNo=clean(raw.order_no||raw.gm_order_no);
  const items=Array.isArray(raw.items)?raw.items:(Array.isArray(raw.internal_items)?raw.internal_items:normalizeItems(raw));
  if(!cafeNo||!orderNo)return fail(res,400,'order_no/cafe24_order_no required');
  if(!items.length)return fail(res,400,'items required');
  if(!clean(raw.member_id)&&!clean(raw.guest_key))return fail(res,400,'member_id or guest_key required');

  const client=await pool.connect().catch(()=>null);
  if(!client)return fail(res,500,'DB client connect failed');
  try{
    await client.query('BEGIN');
    const existing=await client.query(`
      SELECT *
        FROM gm_order
       WHERE order_no=$1
       FOR UPDATE
    `,[orderNo]);
    if(!existing.rows[0]){
      await client.query('ROLLBACK');
      return fail(res,404,'allocated order_no not found',{order_no:orderNo});
    }
    const ex=existing.rows[0];
    const status=clean(ex.order_status).toUpperCase();
    if(status!=='PENDING_DETAIL'){
      await client.query('ROLLBACK');
      if(clean(ex.cafe24_order_no)===cafeNo){
        return ok(res,{action:'order.cafe24-confirm',order_no:orderNo,cafe24_order_no:cafeNo,existing:true,item_count:0,basket_deleted:0});
      }
      return fail(res,409,'order already completed',{order_no:orderNo,order_status:ex.order_status||null});
    }
    if(clean(ex.cafe24_order_no)&&clean(ex.cafe24_order_no)!==cafeNo){
      await client.query('ROLLBACK');
      return fail(res,409,'cafe24_order_no mismatch',{order_no:orderNo});
    }

    const input=Object.assign({},raw,{
      order_no:orderNo,
      gm_order_no:orderNo,
      cafe24_order_no:cafeNo,
      items:items,
      order_status:raw.order_status||'ordered',
      payment_status:raw.payment_status||'pending',
      shipping_status:raw.shipping_status||'pending'
    });
    const row=buildOrderRow(input,items);
    if(!row.member_id)row.member_id=ex.member_id;
    if(!row.guest_key)row.guest_key=ex.guest_key;

    const action=await upsertOrder(client,row);
    const itemResult=await replaceOrderItems(client,row,items);
    const taxTotals=await updateOrderTaxTotals(client,row.order_no);

    await client.query(`
      UPDATE gm_order_item
         SET cafe24_order_no=$2, updated_at=$3
       WHERE order_no=$1
         AND mall_code='GMKR'
    `,[orderNo,cafeNo,nowKst()]);

    const basketCleanup=await client.query(`
      DELETE FROM gm_basket b
      USING gm_order_item oi
      WHERE oi.order_no=$1
        AND oi.mall_code <> 'GMKR'
        AND b.mall_code=oi.mall_code
        AND b.pi_ii_vi=oi.pi_ii_vi
        AND (($2<>'' AND b.member_id=$2) OR ($3<>'' AND b.guest_key=$3))
      RETURNING b.mall_code,b.pi_ii_vi
    `,[orderNo,clean(row.member_id),clean(row.guest_key)]);
    const basketDeleted=basketCleanup.rowCount||0;

    await client.query('COMMIT');
    void require('../services/shop_attribution').wake(pool);
    console.log('[GM_CAFE24_ORDER_CONFIRM_OK]',JSON.stringify({
      order_no:orderNo,cafe24_order_no:cafeNo,items:itemResult.itemCount,action,basket_deleted:basketDeleted,tax_complete:taxTotals.complete,supply_amount:taxTotals.supply_amount,vat_amount:taxTotals.vat_amount
    }));
    ok(res,{
      action:'order.cafe24-confirm',
      order_no:orderNo,
      cafe24_order_no:cafeNo,
      item_count:itemResult.itemCount,
      order_action:action,
      basket_deleted:basketDeleted
    });
    orderCompletedAfterResponse(req,orderNo,{ source:'cafe24-confirm', order_mode:clean(raw.order_mode||'internal').toLowerCase() });
  }catch(e){
    await client.query('ROLLBACK').catch(()=>{});
    console.error('[GM_CAFE24_ORDER_CONFIRM_ERROR]',String(e&&e.message||e));
    fail(res,500,'cafe24 order confirm failed',{detail:String(e&&e.message||e)});
  }finally{client.release();}
});

// GM_GPAY_V070: payment-first server verification for explicitly marked G-PAY orders.
// Server-to-server credentials must never be sent to the browser.
async function gmVerifyGpayPaidBeforeOrder(raw,orderNo,memberId,orderRow){
  const method=String(raw.payment_method||'').trim().toUpperCase();
  const gpayMarked=method==='GPAY'||method==='G-PAY'||String(raw.gpay_payment_key||'').trim()!=='';
  if(!gpayMarked)return {applicable:false};
  const key=String(raw.gpay_payment_key||'').trim();
  if(!orderNo||!memberId||!key)throw new Error('GPAY_PAYMENT_REFERENCE_REQUIRED');
  const base=String(process.env.GPAY_API_BASE_URL||'').replace(/\/$/,'');
  const secret=String(process.env.GPAY_TRUSTED_CALLER_KEY||'');
  if(!/^https:\/\//.test(base)||secret.length<32)throw new Error('GPAY_VERIFY_SERVER_NOT_CONFIGURED');
  const url=base+'/api/gpay/ledger/payment/verify?'+new URLSearchParams({order_no:orderNo,member_id:memberId,idempotency_key:key});
  const abort=new AbortController();const timeout=setTimeout(()=>abort.abort(),6500);
  let response,body;
  try{
    response=await fetch(url,{method:'GET',headers:{'x-gpay-trusted-caller':secret,'Accept':'application/json'},signal:abort.signal});
    body=await response.json();
  }catch(e){throw new Error('GPAY_PAYMENT_VERIFICATION_UNAVAILABLE')}
  finally{clearTimeout(timeout)}
  if(!response.ok||!body||body.ok!==true||body.verified!==true)throw new Error('GPAY_PAYMENT_NOT_VERIFIED');
  const p=body.payment||{};
  if(p.order_no!==orderNo||p.member_id!==memberId||p.idempotency_key!==key||p.status!=='PAID')throw new Error('GPAY_PAYMENT_IDENTITY_MISMATCH');
  const original=Number(orderRow.total_payment_price); // Glomart's finalized order amount, not recomputed by G-PAY
  const pointUsed=Number(raw.point_used_amount ?? raw.point_used_amount_krw ?? 0);
  if(!Number.isSafeInteger(pointUsed)||pointUsed<0||pointUsed%10!==0||pointUsed>Math.floor(Number(orderRow.total_product_price)*0.2/10)*10)throw new Error('GPAY_POINT_AMOUNT_INVALID');
  // G-PAY is a payment processor, not the authority for product prices or Glomart points.
  // Compare only the amount actually debited with Glomart's approved payable amount.
  if(!Number.isSafeInteger(original)||original<=0||!Number.isSafeInteger(Number(p.pay_amount_g))||
     Number(p.pay_amount_g)!==original-pointUsed)throw new Error('GPAY_PAYMENT_AMOUNT_MISMATCH');
  return {applicable:true,pointUsed,paymentId:p.id};
}

async function gmOrderCreateHandler(req, res) {
  try{
    const body=req.body||{};
    const items=normalizeItems(body);
    console.log('[GM_ORDER_CREATE_IN_V045]',JSON.stringify({
      order_no:clean(body.order_no||body.gm_order_no||body.orderNo),
      member_id:clean(body.member_id||body.memberId),
      guest_key:clean(body.guest_key||body.guestKey),
      order_mode:clean(body.order_mode||body.orderMode||'external'),
      item_count:items.length,
      mall_codes:items.map(x=>clean(itemVal(x,['mall_code','mallCode','source_mall','sourceMall'],'')).toUpperCase()).filter(Boolean).slice(0,20)
    }));
  }catch(e){
    console.error('[GM_ORDER_CREATE_IN_LOG_ERROR_V045]',String(e&&e.message||e));
  }
  const pool = db(req);
  if(!pool) return fail(res, 500, 'DB pool is not attached');
  gmGpayRecoveryStart(req);
  const raw = req.body || {};
  let gpayLedgerRecorded=false;
  let gpayRemoteVerified=false;
  let gpaySagaTxId='';
  const inputItems = normalizeItems(raw);
  if(!inputItems.length) return fail(res, 400, 'items required');
  const client = await pool.connect().catch(()=>null);
  if(!client) return fail(res, 500, 'DB client connect failed');
  try{
    const orderMode=clean(raw.order_mode||raw.orderMode||'external').toLowerCase();
    let suppliedOrderNo=clean(raw.gm_order_no||raw.order_no);
    // G-PAY: verify ledger and durably record the debit BEFORE beginning order storage.
    // A paid G-PAY order must already have an allocated order number.
    const gpayIntent=String(raw.payment_method||'').toUpperCase()==='GPAY'||String(raw.gpay_payment_key||'').trim()!=='';
    let gmVerified=null;
    if(gpayIntent){
      if(!suppliedOrderNo)throw new Error('GPAY_ORDER_NO_REQUIRED_BEFORE_DEBIT');
      raw.order_no=suppliedOrderNo;raw.gm_order_no=suppliedOrderNo;
      const preliminary=buildOrderRow(raw,inputItems);
      gmVerified=await gmVerifyGpayPaidBeforeOrder(raw,suppliedOrderNo,clean(preliminary.member_id),preliminary);
      gpayRemoteVerified=!!gmVerified.applicable;
      const recordedGpay=await gmGpayTransactionV072.recordPaid(pool,{
        tx_id:clean(raw.gpay_tx_id||raw.gpay_payment_key),order_no:suppliedOrderNo,
        member_id:clean(preliminary.member_id),payment_key:clean(raw.gpay_payment_key),
        product:Number(preliminary.total_product_price),
        shipping:Number(preliminary.total_delivery_fee),
        points:gmVerified.pointUsed,gpay:Number(preliminary.total_payment_price)-gmVerified.pointUsed
      });
      gpaySagaTxId=recordedGpay.tx_id;
      gpayLedgerRecorded=true;
    }
    await client.query('BEGIN');

    /* 외부 단독 주문은 이 저장 transaction 안에서 서버가 번호를 발급한다.
       INTERNAL/MIXED는 Cafe24 주문결과의 /allocate-no에서 먼저 예약된 번호만 사용한다. */
    if(!suppliedOrderNo){
      if(orderMode==='mixed'||orderMode==='internal'){
        await client.query('ROLLBACK');
        return fail(res,400,'order_no required after cafe24 result allocation');
      }
      const allocated=await allocateServerOrderNo(
        client,'',
        clean(raw.member_id||raw.memberId),
        clean(raw.guest_key||raw.guestKey)
      );
      suppliedOrderNo=allocated.order_no;
      raw.order_no=suppliedOrderNo;
      raw.gm_order_no=suppliedOrderNo;
    }

    const orderRow = buildOrderRow(raw, inputItems);
    // GM_GPAY_V070: G-PAY ledger must have committed before an order is stored.
    // IMPORTANT: this does not itself debit points; paid-order point atomicity is pending.
    const gmGpayVerification=gmVerified||await gmVerifyGpayPaidBeforeOrder(raw,orderRow.order_no,clean(orderRow.member_id),orderRow);
    if(gmGpayVerification.applicable){
      orderRow.payment_method='GPAY';
      orderRow.payment_status='paid';
      orderRow.actual_payment_amount=Number(orderRow.total_payment_price)-gmGpayVerification.pointUsed;
      orderRow.point_used_amount=gmGpayVerification.pointUsed;
      console.info('[GM_GPAY_V070] PAYMENT_VERIFIED_BEFORE_ORDER',{order_no:orderRow.order_no,payment_present:true});
    }


    /* 기존 완료 주문 덮어쓰기는 금지하고, 서버가 만든 PENDING_DETAIL row만 완성한다. */
    const existingCreate=await client.query('SELECT order_status,cafe24_order_no FROM gm_order WHERE order_no=$1 FOR UPDATE',[orderRow.order_no]);
    if(existingCreate.rows[0]){
      const existingStatus=clean(existingCreate.rows[0].order_status).toUpperCase();
      if(existingStatus!=='PENDING_DETAIL'){
        await client.query('ROLLBACK');
        return fail(res,409,'order_no already exists',{order_no:orderRow.order_no,order_status:existingCreate.rows[0].order_status||null});
      }
    }

    const orderAction = await upsertOrder(client, orderRow);
    const evidence=require('../services/external_evidence');
    if(gmGpayVerification.applicable)await evidence.finalize(client,orderRow.order_no);
    else await evidence.save(client,orderRow.order_no,orderMode,raw.evidence,true);
    if(!gmGpayVerification.applicable && raw.entry)await require('../services/order_entry').save(client,orderRow.order_no,orderRow,raw.entry);
    const itemResult = await replaceOrderItems(client, orderRow, inputItems);
    const taxTotals = await updateOrderTaxTotals(client, orderRow.order_no);
    // V124: Preserve the orderform's locked-in reward for purchase confirmation.
    if(gmGpayVerification.applicable){
      const expectedReward=Number(raw.reward_expected);
      const paidProduct=Number(orderRow.total_product_price)-gmGpayVerification.pointUsed;
      if(raw.reward_expected===undefined||!Number.isSafeInteger(expectedReward)||expectedReward<0||expectedReward%10!==0||
         expectedReward!==gmGpayPointV072.rewardForPaidProduct(paidProduct,await require('../services/gpay_reward_policy').getRate(client))){
        throw new Error('GPAY_ORDERFORM_REWARD_MISMATCH');
      }
      await client.query(`UPDATE gm_order SET point_reward_pending_amount=$2,point_reward_status='PENDING',
        payment_completed_at=COALESCE(payment_completed_at,(SELECT min(created_at) FROM gm_purchase_saga_event
          WHERE tx_id=$3 AND event_key='GPAY_PAID' AND step='GPAY_DEBIT' AND result='COMMITTED')),
        updated_at=NOW() WHERE order_no=$1`,[orderRow.order_no,expectedReward,gpaySagaTxId]);
    }
    // Point debit and order write succeed or roll back together on Glomart DB.
    if(gmGpayVerification.applicable){
      await gmGpayPointV072.applyOrderPointInTransaction(client,{
        order_no:orderRow.order_no,member_id:clean(orderRow.member_id),point_used_amount:gmGpayVerification.pointUsed
      });
      await gmGpayTransactionV072.completed(client,gpaySagaTxId,orderRow.order_no,gmGpayVerification.pointUsed);
    }


    /* 외부 단독 주문은 결과 페이지 JavaScript에 의존하지 않고 주문 저장 트랜잭션 안에서
       이번 주문에 실제 저장된 상품만 gm_basket에서 삭제한다. 혼합 주문은 Cafe24 확정 전이므로
       여기서 삭제하지 않고 /cafe24-confirm 단계의 기존 정리 로직에 맡긴다. */
    let basketBefore=0;
    let basketDeleted=0;
    let basketRemain=0;
    let basketDeletedRows=[];
    if(orderMode!=='mixed'){
      const basketBeforeResult = await client.query(`
        SELECT COUNT(*)::int AS count
          FROM gm_basket
         WHERE (($1<>'' AND member_id=$1) OR ($2<>'' AND guest_key=$2))
      `,[clean(orderRow.member_id),clean(orderRow.guest_key)]);
      basketBefore=Number(basketBeforeResult.rows[0]&&basketBeforeResult.rows[0].count)||0;

      const basketCleanup = await client.query(`
        DELETE FROM gm_basket b
        USING gm_order_item oi
        WHERE oi.order_no=$1
          AND COALESCE(oi.source_mall,oi.mall_code,'') <> 'GMKR'
          AND b.mall_code=oi.mall_code
          AND b.pi_ii_vi=oi.pi_ii_vi
          AND (($2<>'' AND b.member_id=$2) OR ($3<>'' AND b.guest_key=$3))
        RETURNING b.mall_code,b.pi_ii_vi,b.cart_item_key
      `,[orderRow.order_no,clean(orderRow.member_id),clean(orderRow.guest_key)]);
      basketDeleted=basketCleanup.rowCount||0;
      basketDeletedRows=basketCleanup.rows||[];

      const basketRemainResult = await client.query(`
        SELECT COUNT(*)::int AS count
          FROM gm_basket
         WHERE (($1<>'' AND member_id=$1) OR ($2<>'' AND guest_key=$2))
      `,[clean(orderRow.member_id),clean(orderRow.guest_key)]);
      basketRemain=Number(basketRemainResult.rows[0]&&basketRemainResult.rows[0].count)||0;
    }

    await client.query('COMMIT');
    void require('../services/shop_attribution').wake(pool);
    console.log('[GM_ORDER_CREATE_BASKET_DELETE]', JSON.stringify({
      order_no:orderRow.order_no,
      before:basketBefore,
      requested:itemResult.itemCount,
      deleted:basketDeleted,
      remain:basketRemain,
      deleted_keys:basketDeletedRows.map(row=>row.cart_item_key||((row.mall_code||'')+'_'+(row.pi_ii_vi||'')))
    }));
    console.log('[GM_ORDER_CREATE_OK]', JSON.stringify({ order_no:orderRow.order_no, action:orderAction, items:itemResult.itemCount, total:orderRow.total_payment_price, tax_complete:taxTotals.complete, supply_amount:taxTotals.supply_amount, vat_amount:taxTotals.vat_amount, basket_deleted:basketDeleted, basket_remain:basketRemain }));
    ok(res, { action:'order.create', order_no:orderRow.order_no, cafe24_order_no:orderRow.cafe24_order_no, order_action:orderAction, item_count:itemResult.itemCount, total_payment_price:orderRow.total_payment_price, basket_deleted:basketDeleted, basket_before:basketBefore, basket_remain:basketRemain });
    // Clean normal paid G-PAY event rows; retain main Saga row and all exceptional histories.
    if(gmGpayVerification.applicable && gpaySagaTxId){
      enqueueAfterResponse('[GM_GPAY_V109] CLEANUP_FAILED',()=>
        gmGpayCleanCompletedEvents(pool,gpaySagaTxId,orderRow.order_no));
    }
    // 혼합 주문은 Cafe24 내부상품이 합쳐지기 전이므로 여기서 집계하지 않는다.
    // 외부 전용 주문만 저장 완료 직후 직접 집계하고, 실패할 때만 큐로 넘긴다.
    if(orderMode!=='mixed'){
      orderCompletedAfterResponse(req,orderRow.order_no,{ source:'order-create', order_mode:orderMode });
    }else if(orderMode==='mixed'){
      console.log('[EVENT_ORDER_COMPLETED_DEFER]',JSON.stringify({order_no:orderRow.order_no,reason:'wait_cafe24_confirm'}));
    }
  }catch(e){
    await client.query('ROLLBACK').catch(()=>{});
    if(!gpayRemoteVerified&&e.message==='INVALID_EXTERNAL_EVIDENCE')return fail(res,400,e.message);
    if(gpayRemoteVerified){
      try{
        if(!gpaySagaTxId){
          const lookup=await pool.query('SELECT tx_id FROM public.gm_purchase_saga WHERE order_no=$1 LIMIT 1',[clean(raw.order_no||raw.gm_order_no)]);
          gpaySagaTxId=clean(lookup.rows[0]&&lookup.rows[0].tx_id);
        }
        if(gpaySagaTxId)await gmGpayTransactionV072.reconcile(pool,gpaySagaTxId,String(e&&e.message||e));
        else console.error('[GM_GPAY_V103] RECONCILE_MISSING_TX',JSON.stringify({order_no:clean(raw.order_no||raw.gm_order_no)}));
      }catch(re){console.error('[GM_GPAY_V103] RECONCILE_ENQUEUE_FAILED',String(re&&re.code||re&&re.message||re));}
    }
    const errorCode=String(e&&e.code||e&&e.message||'UNKNOWN').slice(0,100);
    const stage=gpayLedgerRecorded?'ORDER_SAVE_AFTER_PAID':
      (gpayRemoteVerified?'GPAY_PAID_SAGA_RECORD_FAILURE':(gpayIntentForError(raw)?'GPAY_LEDGER_VERIFY_OR_RECORD':'ORDER_SAVE'));
    console.error('[GM_GPAY_V102] ORDER_STAGE_FAILURE',JSON.stringify({
      order_no:clean(raw.order_no||raw.gm_order_no),stage,
      debited_or_verified:gpayRemoteVerified,error_code:errorCode
    }));
    console.error('[GM_ORDER_CREATE_ERROR]', String(e && e.message || e));
    // A committed G-PAY debit must never be exposed as a plain unpaid order failure.
    if(gpayRemoteVerified&&gpaySagaTxId)gmGpayRecoveryV108.enqueue(gpaySagaTxId);
    if(gpayRemoteVerified)return res.status(503).json({ok:false,
      error:'GPAY_PAID_ORDER_RECOVERY_REQUIRED',stage,order_no:clean(raw.order_no||raw.gm_order_no),
      auto_debit_retry:false,order_retry_allowed:true});
    fail(res, 500, 'order create failed', { detail:String(e && e.message || e) });
  }finally{
    client.release();
  }
}

// V109: compact ONLY cleanly completed G-PAY transactions.
// Runs after COMMIT/response. Never makes order/payment contingent on cleanup.
// Any failed, uncertain, or recovery-attempt history is retained for the Builder.
async function gmGpayCleanCompletedEvents(pool,txId,orderNo){
  if(!pool||!txId||!orderNo)return;
  const r=await pool.query(`
    DELETE FROM public.gm_purchase_saga_event e
     USING public.gm_purchase_saga s
     WHERE s.tx_id=$1 AND s.order_no=$2 AND e.tx_id=s.tx_id
       AND s.status='ORDER_PAID' AND s.last_error_code IS NULL
       AND s.gpay_payment_ref IS NOT NULL
       AND s.point_use_ref IS NOT NULL
       AND EXISTS (SELECT 1 FROM gm_order o WHERE o.order_no=s.order_no
                     AND UPPER(COALESCE(o.payment_method,''))='GPAY'
                     AND LOWER(COALESCE(o.payment_status,''))='paid')
       AND EXISTS (SELECT 1 FROM gm_order_item i WHERE i.order_no=s.order_no)
       AND NOT EXISTS (
         SELECT 1 FROM public.gm_purchase_saga_event x
          WHERE x.tx_id=s.tx_id AND (
            UPPER(COALESCE(x.result,'')) IN ('FAILED','ERROR','UNKNOWN')
            OR x.event_key LIKE 'ORDER_FAILED:%'
            OR (x.event_key LIKE 'RECOVERY_%' AND x.event_key<>'RECOVERY_SNAPSHOT')
          )
       )
  `,[txId,orderNo]);
  console.info('[GM_GPAY_V109] CLEAN_COMPLETED_EVENTS',JSON.stringify({order_no:orderNo,deleted:r.rowCount||0}));
}

router.post('/api/gm/order/create',gmOrderCreateHandler);

// V108: event-driven recovery. No periodic Saga table scan.
const gmGpayRecoveryV108=require('../services/bank/gpay_recovery_worker');
let gmGpayRecoveryInit=false;
function gmGpayRecoveryStart(req){
  if(gmGpayRecoveryInit)return;
  gmGpayRecoveryInit=true;
  gmGpayRecoveryV108.initialize({
    getPool:()=>db(req),
    replay:async(payload)=>{
      const fakeReq={body:payload,app:req.app};
      let result;
      const fakeRes={status(code){this.statusCode=code;return this;},json(body){result={status:this.statusCode||200,body};return this;}};
      await gmOrderCreateHandler(fakeReq,fakeRes);
      if(!result)throw Error('RECOVERY_NO_RESPONSE');
      if(result.status!==200||!result.body||result.body.ok!==true)throw Error('RECOVERY_ORDER_CREATE_'+result.status+':'+String(result.body&&result.body.error||''));
      return result.body;
    }
  });
}

router.get('/api/gm/order/diagnostic', async (req,res)=>{
  const pool=db(req);
  if(!pool) return fail(res,500,'DB pool is not attached');
  try{
    const data=await gmOrderDiagnostic(pool);
    console.log('[GM_ORDER_DIAGNOSTIC_V044]',JSON.stringify({
      counts:data.counts,
      recent_basket:data.recent_basket.length,
      recent_orders:data.recent_orders.length,
      recent_order_items:data.recent_order_items.length
    }));
    ok(res,{action:'order.diagnostic',data});
  }catch(e){
    console.error('[GM_ORDER_DIAGNOSTIC_ERROR_V044]',String(e&&e.stack||e));
    fail(res,500,'order diagnostic failed',{detail:String(e&&e.message||e)});
  }
});

router.get('/api/gm/order/get', async (req, res) => {
  const pool = db(req);
  if(!pool) return fail(res, 500, 'DB pool is not attached');
  const orderNo = clean(req.query.order_no || req.query.gm_order_no);
  if(!orderNo) return fail(res, 400, 'order_no required');
  try{
    const order = await pool.query('SELECT * FROM gm_order WHERE order_no=$1 LIMIT 1', [orderNo]);
    const items = await pool.query('SELECT * FROM gm_order_item WHERE order_no=$1 ORDER BY created_at ASC, pi_ii_vi ASC', [orderNo]);
    ok(res, { action:'order.get', order:order.rows[0] || null, items:publicOrderItems(items.rows) });
  }catch(e){
    console.error('[GM_ORDER_GET_ERROR]', String(e && e.message || e));
    fail(res, 500, 'order get failed', { detail:String(e && e.message || e) });
  }
});
router.post('/api/gm/order/link', async (req, res) => {
  const pool = db(req);
  if(!pool) return fail(res, 500, 'DB pool is not attached');
  const body = req.body || {};
  const orderNo = clean(body.order_no || body.gm_order_no);
  const cafeNo = clean(body.cafe24_order_no || body.cafe24OrderNo || body.order_id || body.orderId);
  if(!orderNo || !cafeNo) return fail(res, 400, 'order_no/cafe24_order_no required');
  const client = await pool.connect().catch(()=>null);
  if(!client) return fail(res, 500, 'DB client connect failed');
  try{
    await client.query('BEGIN');
    await client.query('UPDATE gm_order SET cafe24_order_no=$2, updated_at=$3 WHERE order_no=$1', [orderNo, cafeNo, nowKst()]);
    await client.query('UPDATE gm_order_item SET cafe24_order_no=$2, updated_at=$3 WHERE order_no=$1', [orderNo, cafeNo, nowKst()]);
    await client.query('COMMIT');
    ok(res, { action:'order.link', order_no:orderNo, cafe24_order_no:cafeNo });
  }catch(e){
    await client.query('ROLLBACK').catch(()=>{});
    console.error('[GM_ORDER_LINK_ERROR]', String(e && e.message || e));
    fail(res, 500, 'order link failed', { detail:String(e && e.message || e) });
  }finally{
    client.release();
  }
});

router.post('/api/gm/order/deposit-payment/apply', async (req,res)=>{
  const pool=req.app.locals.db||req.app.locals.pool;
  if(!pool)return res.status(500).json({ok:false,error:'DB pool is not attached'});
  try{
    const data=await paymentConfirm.applyOrderDepositPayment(pool,{...req.body,confirmed_cash_amount:undefined});
    return res.json(data);
  }catch(e){
    const msg=String(e&&e.message||e);
    const status=/required|mismatch|invalid/.test(msg)?400:/not_found/.test(msg)?404:500;
    return res.status(status).json({ok:false,error:msg});
  }
});

// 기존 GET 호환 URL 유지
router.get('/api/order/:order_no', async (req,res)=>{
  req.query.order_no = req.params.order_no;
  const pool = db(req);
  if(!pool) return fail(res, 500, 'DB pool is not attached');
  try{
    const order = await pool.query('SELECT * FROM gm_order WHERE order_no=$1 LIMIT 1', [req.params.order_no]);
    const items = await pool.query('SELECT * FROM gm_order_item WHERE order_no=$1 ORDER BY created_at ASC, pi_ii_vi ASC', [req.params.order_no]);
    ok(res, { action:'order.get', order:order.rows[0] || null, items:publicOrderItems(items.rows) });
  }catch(e){ fail(res, 500, 'order get failed', { detail:String(e && e.message || e) }); }
});
// GM_BANK_TRANSACTION_ROUTE_V001
// Bank payment import is mounted through the existing order router so server.js remains untouched.
try {
  router.use(require('./bank/bank_transaction'));
  console.log('[GM_BANK_TRANSACTION_ROUTE_V001] mounted via routes/order');
} catch (e) {
  console.error('[GM_BANK_TRANSACTION_ROUTE_V001] mount failed:', String(e && e.message || e));
}

module.exports = router;
