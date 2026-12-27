'use strict';

const express = require('express');
const router = express.Router();
const controlTower = require('../services/control_tower_service');
const assignment = require('../services/assignment_service');
const paymentConfirm = require('../services/payment_confirm_service');
const accountService = require('../services/account_service');

/*
 * GM_AUTO_ORDER_DASHBOARD_API_V019_DETAIL
 *
 * This is the ONLY auto-order dashboard server route file.
 *
 * Browser:
 *   auto-order/dashboard.js
 *
 * Server API:
 *   auto-order/routes/auto_order_dashboard.js
 *
 * No Coupang/Ali access occurs here. This module reads Glomart DB only.
 */

function qIdent(name){
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function num(v){
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

async function tableExists(pool, table){
  const r = await pool.query(`
    SELECT 1
    FROM information_schema.tables
    WHERE table_schema='public' AND table_name=$1
    LIMIT 1
  `, [table]);
  return r.rows.length > 0;
}

async function firstExistingTable(pool, names){
  for(const name of names){
    if(await tableExists(pool, name)) return name;
  }
  return '';
}

async function columnNames(pool, table){
  const r = await pool.query(`
    SELECT column_name
    FROM information_schema.columns
    WHERE table_schema='public' AND table_name=$1
    ORDER BY ordinal_position
  `, [table]);
  return r.rows.map(x => x.column_name);
}

function firstCol(cols, names){
  for(const name of names){
    if(cols.includes(name)) return name;
  }
  return '';
}

function rawExpr(alias, cols, names, fallback="''"){
  const c = firstCol(cols, names);
  return c ? `${alias}.${qIdent(c)}` : fallback;
}

function textExpr(alias, cols, names){
  return `COALESCE(${rawExpr(alias, cols, names, "''")}::text,'')`;
}

function numericExpr(alias, cols, names){
  const c = firstCol(cols, names);
  if(!c) return '0';
  const e = `${alias}.${qIdent(c)}`;
  return `COALESCE(NULLIF(regexp_replace(COALESCE(${e}::text,''),'[^0-9.\\\\-]','','g'),'')::numeric,0)`;
}

function dateExpr(alias, cols, names){
  const c = firstCol(cols, names);
  return c ? `${alias}.${qIdent(c)}` : '';
}

function today(expr){
  return expr ? `${expr} >= date_trunc('day', now())` : 'FALSE';
}

function month(expr){
  return expr ? `${expr} >= date_trunc('month', now())` : 'FALSE';
}

function blankSummary(){
  return {
    mode: process.env.GM_AUTO_ORDER_MODE || 'SEMI_AUTO',
    updated_at: new Date().toISOString(),

    today_order_amount:0,
    month_order_amount:0,
    today_orders:0,
    month_orders:0,

    today_paid_amount:0,
    month_paid_amount:0,
    today_paid_count:0,
    month_paid_count:0,

    today_refund_amount:0,
    month_refund_amount:0,
    today_refund_count:0,
    month_refund_count:0,

    auto_order_waiting:0,
    preparing:0,
    delivery_hold:0,
    delivery_ready:0,
    shipping:0,

    cancel_request:0,
    cancel_processing:0,
    exchange_request:0,
    exchange_processing:0,
    return_request:0,
    return_processing:0,
    refund_waiting:0,

    auto_order_success:0,
    payment_done:0,
    delivery_ready_done:0,
    shipping_started:0,
    delivered:0,
    cancel_done:0,
    exchange_done:0,
    return_done:0,
    refund_done:0,

    client_online:0,
    cpkr_ready:0,
    alkr_ready:0,
    payment_waiting:0,

    auto_order_failed:0,
    login_required:0,
    price_changed:0,
    stock_or_option_error:0,
    no_invoice:0,
    delivery_delay:0,
    pending_cs:0
  };
}

async function buildSummary(pool){
  const out = blankSummary();

  const orderTable = await firstExistingTable(pool, ['gm_order','gm_orders']);
  const itemTable = await firstExistingTable(pool, ['gm_order_item','gm_order_items']);
  if(!orderTable) return out;

  const oc = await columnNames(pool, orderTable);

  const orderedAt = dateExpr('o', oc, ['ordered_at','created_at','order_date','updated_at']);
  const updatedAt = dateExpr('o', oc, ['updated_at','created_at','ordered_at']);
  let paidAt = dateExpr('o', oc, ['payment_completed_at','payment_confirmed_at','paid_at','updated_at','ordered_at','created_at']);
  const refundAt = dateExpr('o', oc, ['refund_completed_at','refunded_at','updated_at','created_at','ordered_at']);

  const totalAmount = numericExpr('o', oc, [
    'total_payment_price',
    'expected_payment_amount',
    'total_order_amount',
    'order_amount',
    'total_amount',
    'total_product_price'
  ]);

  const paidAmount = numericExpr('o', oc, [
    'actual_payment_amount',
    'paid_amount',
    'payment_amount',
    'total_paid_amount'
  ]);

  // Earlier G-PAY orders can have a verified debit but no completion timestamp.
  // One event per order at most. Never infer payment from the order/update date.
  let paymentJoin = '';
  if (['order_no','payment_method','payment_completed_at','actual_payment_amount'].every(c=>oc.includes(c))
      && await tableExists(pool,'gm_purchase_saga') && await tableExists(pool,'gm_purchase_saga_event')) {
    paymentJoin = `LEFT JOIN LATERAL (
      SELECT min(e.created_at) AS debit_at
      FROM gm_purchase_saga s JOIN gm_purchase_saga_event e ON e.tx_id=s.tx_id
      WHERE o.payment_completed_at IS NULL AND upper(o.payment_method)='GPAY'
        AND o.actual_payment_amount>0 AND s.order_no=o.order_no AND s.gpay_amount=o.actual_payment_amount
        AND s.gpay_payment_ref IS NOT NULL AND e.event_key='GPAY_PAID'
        AND e.step='GPAY_DEBIT' AND e.result='COMMITTED'
    ) verified_payment ON true`;
    paidAt = 'COALESCE(o.payment_completed_at, verified_payment.debit_at::timestamp)';
  }

  const refundAmount = numericExpr('o', oc, [
    'refund_amount',
    'refunded_amount',
    'total_refund_amount'
  ]);

  const orderStatus = textExpr('o', oc, ['order_status','status','total_status','item_order_status']);
  const sellerStatus = textExpr('o', oc, ['seller_status','order_status','status','total_status']);
  const customerStatus = textExpr('o', oc, ['customer_status']);
  const shippingStatus = textExpr('o', oc, ['shipping_status','delivery_status']);
  const csStatus = textExpr('o', oc, ['cs_status']);

  const r = await pool.query(`
    SELECT
      COUNT(*) FILTER (WHERE ${today(orderedAt)})::int AS today_orders,
      COUNT(*) FILTER (WHERE ${month(orderedAt)})::int AS month_orders,

      COALESCE(SUM(${totalAmount}) FILTER (WHERE ${today(orderedAt)}),0)::numeric AS today_order_amount,
      COALESCE(SUM(${totalAmount}) FILTER (WHERE ${month(orderedAt)}),0)::numeric AS month_order_amount,

      COUNT(*) FILTER (WHERE ${today(paidAt)} AND ${paidAmount}>0)::int AS today_paid_count,
      COUNT(*) FILTER (WHERE ${month(paidAt)} AND ${paidAmount}>0)::int AS month_paid_count,
      COALESCE(SUM(${paidAmount}) FILTER (WHERE ${today(paidAt)}),0)::numeric AS today_paid_amount,
      COALESCE(SUM(${paidAmount}) FILTER (WHERE ${month(paidAt)}),0)::numeric AS month_paid_amount,

      COUNT(*) FILTER (WHERE ${today(refundAt)} AND ${refundAmount}>0)::int AS today_refund_count,
      COUNT(*) FILTER (WHERE ${month(refundAt)} AND ${refundAmount}>0)::int AS month_refund_count,
      COALESCE(SUM(${refundAmount}) FILTER (WHERE ${today(refundAt)}),0)::numeric AS today_refund_amount,
      COALESCE(SUM(${refundAmount}) FILTER (WHERE ${month(refundAt)}),0)::numeric AS month_refund_amount,

      COUNT(*) FILTER (
        WHERE lower(${orderStatus}) NOT IN (
          'complete','completed','done','purchased','paid','delivered',
          'cancel','cancelled','error','failed',
          '주문완료','처리완료','발주완료','취소','오류'
        )
      )::int AS auto_order_waiting,

      COUNT(*) FILTER (
        WHERE upper(${sellerStatus}) IN ('PREPARING','PRODUCT_PREPARING')
      )::int AS preparing,

      COUNT(*) FILTER (
        WHERE upper(${shippingStatus}) IN ('HOLD','ON_HOLD','DELIVERY_HOLD')
      )::int AS delivery_hold,

      COUNT(*) FILTER (
        WHERE upper(${shippingStatus}) IN ('READY','READY_TO_SHIP','DELIVERY_READY','PREPARING')
      )::int AS delivery_ready,

      COUNT(*) FILTER (
        WHERE upper(${shippingStatus}) IN ('SHIPPING','IN_TRANSIT','SHIPPED','DISPATCHED')
           OR upper(${sellerStatus}) IN ('SHIPPING','IN_TRANSIT','SHIPPED','DISPATCHED')
      )::int AS shipping,

      COUNT(*) FILTER (WHERE upper(${customerStatus})='CANCEL_REQUESTED')::int AS cancel_request,
      COUNT(*) FILTER (WHERE upper(${customerStatus})='CANCEL_PROCESSING')::int AS cancel_processing,
      COUNT(*) FILTER (WHERE upper(${customerStatus})='EXCHANGE_REQUESTED')::int AS exchange_request,
      COUNT(*) FILTER (WHERE upper(${customerStatus})='EXCHANGE_PROCESSING')::int AS exchange_processing,
      COUNT(*) FILTER (WHERE upper(${customerStatus})='RETURN_REQUESTED')::int AS return_request,
      COUNT(*) FILTER (WHERE upper(${customerStatus})='RETURN_PROCESSING')::int AS return_processing,

      COUNT(*) FILTER (
        WHERE upper(${customerStatus}) IN ('CANCEL_COMPLETED','RETURN_COMPLETED')
          AND ${refundAmount}=0
      )::int AS refund_waiting,

      COUNT(*) FILTER (
        WHERE lower(${orderStatus}) IN (
          'complete','completed','done','purchased','paid',
          '주문완료','처리완료','발주완료'
        )
          AND ${today(updatedAt || orderedAt)}
      )::int AS auto_order_success,

      COUNT(*) FILTER (
        WHERE ${paidAmount}>0
          AND ${today(paidAt)}
      )::int AS payment_done,

      COUNT(*) FILTER (
        WHERE upper(${shippingStatus}) IN ('READY','READY_TO_SHIP','DELIVERY_READY','PREPARING')
          AND ${today(updatedAt || orderedAt)}
      )::int AS delivery_ready_done,

      COUNT(*) FILTER (
        WHERE upper(${shippingStatus}) IN ('SHIPPING','IN_TRANSIT','SHIPPED','DISPATCHED')
          AND ${today(updatedAt || orderedAt)}
      )::int AS shipping_started,

      COUNT(*) FILTER (
        WHERE lower(${orderStatus})='delivered'
          AND ${today(updatedAt || orderedAt)}
      )::int AS delivered,

      COUNT(*) FILTER (
        WHERE upper(${customerStatus})='CANCEL_COMPLETED'
          AND ${today(updatedAt || orderedAt)}
      )::int AS cancel_done,

      COUNT(*) FILTER (
        WHERE upper(${customerStatus})='EXCHANGE_COMPLETED'
          AND ${today(updatedAt || orderedAt)}
      )::int AS exchange_done,

      COUNT(*) FILTER (
        WHERE upper(${customerStatus})='RETURN_COMPLETED'
          AND ${today(updatedAt || orderedAt)}
      )::int AS return_done,

      COUNT(*) FILTER (
        WHERE ${refundAmount}>0
          AND ${today(refundAt)}
      )::int AS refund_done,

      COUNT(*) FILTER (
        WHERE upper(${csStatus}) NOT IN ('','NONE','DONE','COMPLETED','CLOSED')
      )::int AS pending_cs
    FROM ${qIdent(orderTable)} o
    ${paymentJoin}
  `);

  Object.assign(out, r.rows[0] || {});

  if(itemTable){
    const ic = await columnNames(pool, itemTable);
    const itemStatus = textExpr('i', ic, ['item_order_status','order_status','status']);
    const itemShipping = textExpr('i', ic, ['item_shipping_status','shipping_status','delivery_status']);
    const tracking = textExpr('i', ic, ['tracking_number','invoice_no']);

    const ex = await pool.query(`
      SELECT
        COUNT(*) FILTER (
          WHERE upper(${itemStatus}) IN ('FAILED','ORDER_FAILED','AUTO_ORDER_FAILED','ERROR')
        )::int AS auto_order_failed,

        COUNT(*) FILTER (
          WHERE upper(${itemStatus}) IN ('LOGIN_REQUIRED','AUTH_REQUIRED')
        )::int AS login_required,

        COUNT(*) FILTER (
          WHERE upper(${itemStatus}) IN ('PRICE_CHANGED','PRICE_MISMATCH')
        )::int AS price_changed,

        COUNT(*) FILTER (
          WHERE upper(${itemStatus}) IN ('OUT_OF_STOCK','OPTION_ERROR','OPTION_MISMATCH','STOCK_ERROR')
        )::int AS stock_or_option_error,

        COUNT(*) FILTER (
          WHERE upper(${itemShipping}) IN ('SHIPPING','IN_TRANSIT','SHIPPED','DISPATCHED')
            AND btrim(${tracking})=''
        )::int AS no_invoice,

        COUNT(*) FILTER (
          WHERE upper(${itemShipping}) IN ('DELAYED','DELIVERY_DELAY')
        )::int AS delivery_delay
      FROM ${qIdent(itemTable)} i
    `);

    Object.assign(out, ex.rows[0] || {});
  }

  for(const [key, value] of Object.entries(out)){
    if(key === 'mode' || key === 'updated_at') continue;
    out[key] = num(value);
  }
  out.updated_at = new Date().toISOString();
  return out;
}

async function buildAttention(pool){
  const orderTable = await firstExistingTable(pool, ['gm_order','gm_orders']);
  const itemTable = await firstExistingTable(pool, ['gm_order_item','gm_order_items']);
  if(!orderTable) return [];

  const oc = await columnNames(pool, orderTable);

  const orderNo = rawExpr('o', oc, ['order_no','order_id','cafe24_order_id','gm_order_id'], "''");
  const orderedAt = rawExpr('o', oc, ['ordered_at','created_at','order_date','updated_at'], 'now()');
  const orderStatus = textExpr('o', oc, ['order_status','status','total_status','item_order_status']);
  const customerStatus = textExpr('o', oc, ['customer_status']);
  const shippingStatus = textExpr('o', oc, ['shipping_status','delivery_status']);
  const csStatus = textExpr('o', oc, ['cs_status']);

  let join = '';
  let productName = "''";
  let sourceMall = "''";
  let itemStatus = "''";

  if(itemTable){
    const ic = await columnNames(pool, itemTable);
    const itemOrderNo = firstCol(ic, ['order_no','order_id','cafe24_order_id','gm_order_id']);

    if(itemOrderNo){
      join = `
        LEFT JOIN LATERAL (
          SELECT *
          FROM ${qIdent(itemTable)} ix
          WHERE ix.${qIdent(itemOrderNo)}::text = ${orderNo}::text
          LIMIT 1
        ) i ON TRUE
      `;
      productName = textExpr('i', ic, ['product_name','name']);
      sourceMall = textExpr('i', ic, ['source_mall','mall_code','source_code']);
      itemStatus = textExpr('i', ic, ['item_order_status','order_status','status']);
    }
  }

  const r = await pool.query(`
    SELECT
      ${orderedAt} AS ordered_at,
      ${orderNo}::text AS order_no,
      ${sourceMall} AS source_mall,
      ${productName} AS product_name,
      ${orderStatus} AS auto_order_status,
      ${shippingStatus} AS delivery_status,

      CASE
        WHEN upper(${itemStatus}) IN ('FAILED','ORDER_FAILED','AUTO_ORDER_FAILED','ERROR')
          THEN '자동주문 실패'
        WHEN upper(${itemStatus}) IN ('LOGIN_REQUIRED','AUTH_REQUIRED')
          THEN '로그인 필요'
        WHEN upper(${itemStatus}) IN ('PRICE_CHANGED','PRICE_MISMATCH')
          THEN '가격변경'
        WHEN upper(${itemStatus}) IN ('OUT_OF_STOCK','OPTION_ERROR','OPTION_MISMATCH','STOCK_ERROR')
          THEN '품절/옵션 오류'
        WHEN upper(${customerStatus}) LIKE '%REQUESTED'
          OR upper(${customerStatus}) LIKE '%PROCESSING'
          THEN '취소/교환/반품'
        WHEN upper(${csStatus}) NOT IN ('','NONE','DONE','COMPLETED','CLOSED')
          THEN '미처리 CS'
        ELSE '확인 필요'
      END AS attention_reason

    FROM ${qIdent(orderTable)} o
    ${join}

    WHERE
      lower(${orderStatus}) IN ('error','failed','hold','오류','보류')
      OR upper(${itemStatus}) IN (
        'FAILED','ORDER_FAILED','AUTO_ORDER_FAILED','ERROR',
        'LOGIN_REQUIRED','AUTH_REQUIRED',
        'PRICE_CHANGED','PRICE_MISMATCH',
        'OUT_OF_STOCK','OPTION_ERROR','OPTION_MISMATCH','STOCK_ERROR'
      )
      OR upper(${customerStatus}) LIKE '%REQUESTED'
      OR upper(${customerStatus}) LIKE '%PROCESSING'
      OR upper(${csStatus}) NOT IN ('','NONE','DONE','COMPLETED','CLOSED')

    ORDER BY ${orderedAt} DESC NULLS LAST
    LIMIT 30
  `);

  return r.rows;
}

function safeInt(v, fallback, min, max){
  const n = Number.parseInt(String(v == null ? '' : v), 10);
  if(!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

async function buildOrderList(pool, opts){
  const orderTable = await firstExistingTable(pool, ['gm_order','gm_orders']);
  const itemTable = await firstExistingTable(pool, ['gm_order_item','gm_order_items']);
  if(!orderTable) return { rows:[], total:0, limit:opts.limit, offset:opts.offset };

  const oc = await columnNames(pool, orderTable);
  const orderNoCol = firstCol(oc, ['order_no','order_id','cafe24_order_id','gm_order_id']);
  if(!orderNoCol) throw new Error('order number column not found');

  const orderNo = `o.${qIdent(orderNoCol)}`;
  const orderedAt = rawExpr('o', oc, ['ordered_at','created_at','order_date','updated_at'], 'NULL');
  const memberId = textExpr('o', oc, ['member_id']);
  const guestKey = textExpr('o', oc, ['guest_key']);
  const orderMode = textExpr('o', oc, ['order_mode']);
  const paymentStatus = textExpr('o', oc, ['payment_status']);
  const orderStatus = textExpr('o', oc, ['order_status','status','total_status']);
  const shippingStatus = textExpr('o', oc, ['shipping_status','delivery_status']);
  const totalPayment = numericExpr('o', oc, ['total_payment_price','expected_payment_amount','total_order_amount','order_amount','total_amount']);
  const totalProduct = numericExpr('o', oc, ['total_product_price']);
  const totalDelivery = numericExpr('o', oc, ['total_delivery_fee']);
  const extraDelivery = numericExpr('o', oc, ['extra_area_delivery_fee']);
  const receiverName = textExpr('o', oc, ['receiver_name']);
  const receiverZip = textExpr('o', oc, ['receiver_zipcode']);
  const receiverAddress = textExpr('o', oc, ['receiver_address1']);
  const paymentMethod = textExpr('o', oc, ['payment_method_display','payment_method']);

  const where = [];
  const params = [];
  function addParam(value){ params.push(value); return '$' + params.length; }

  if(opts.q){
    const p = addParam('%' + opts.q + '%');
    where.push(`(${orderNo}::text ILIKE ${p} OR ${memberId} ILIKE ${p} OR ${receiverName} ILIKE ${p})`);
  }
  if(opts.order_mode){ const p=addParam(opts.order_mode); where.push(`lower(${orderMode}) = lower(${p})`); }
  if(opts.payment_status){ const p=addParam(opts.payment_status); where.push(`lower(${paymentStatus}) = lower(${p})`); }
  if(opts.order_status){ const p=addParam(opts.order_status); where.push(`lower(${orderStatus}) = lower(${p})`); }

  let itemJoin='';
  let itemSelect=`0::int AS item_count, ''::text AS malls, ''::text AS product_names, ''::text AS item_order_status`;
  if(itemTable){
    const ic = await columnNames(pool, itemTable);
    const itemOrderNo = firstCol(ic, ['order_no','order_id','cafe24_order_id','gm_order_id']);
    if(itemOrderNo){
      const mall=textExpr('ix',ic,['mall_code','source_mall','source_code']);
      const product=textExpr('ix',ic,['product_name','name']);
      const itemStatus=textExpr('ix',ic,['item_order_status','order_status','status']);
      itemJoin=`LEFT JOIN LATERAL (SELECT COUNT(*)::int AS item_count, COALESCE(string_agg(DISTINCT NULLIF(${mall},''), ', '),'') AS malls, COALESCE(string_agg(NULLIF(${product},''), ' / ' ORDER BY NULLIF(${product},'')),'') AS product_names, COALESCE(string_agg(DISTINCT NULLIF(${itemStatus},''), ', '),'') AS item_order_status FROM ${qIdent(itemTable)} ix WHERE ix.${qIdent(itemOrderNo)}::text = ${orderNo}::text) ia ON TRUE`;
      itemSelect=`COALESCE(ia.item_count,0)::int AS item_count, COALESCE(ia.malls,'')::text AS malls, COALESCE(ia.product_names,'')::text AS product_names, COALESCE(ia.item_order_status,'')::text AS item_order_status`;
    }
  }

  const whereSql = where.length ? 'WHERE ' + where.join('\\n AND ') : '';
  const countParams = params.slice();
  const countSql=`SELECT COUNT(*)::int AS total FROM ${qIdent(orderTable)} o ${whereSql}`;
  const limitParam=addParam(opts.limit), offsetParam=addParam(opts.offset);
  const listSql=`SELECT ${orderNo}::text AS order_no, ${orderedAt} AS ordered_at, ${memberId} AS member_id, ${guestKey} AS guest_key, ${orderMode} AS order_mode, ${paymentStatus} AS payment_status, ${orderStatus} AS order_status, ${shippingStatus} AS shipping_status, ${textExpr('o',oc,['seller_status'])} AS seller_status, ${paymentMethod} AS payment_method, ${totalProduct}::numeric AS total_product_price, ${totalDelivery}::numeric AS total_delivery_fee, ${extraDelivery}::numeric AS extra_area_delivery_fee, ${totalPayment}::numeric AS total_payment_price, ${receiverName} AS receiver_name, ${receiverZip} AS receiver_zipcode, ${receiverAddress} AS receiver_address1, ${itemSelect} FROM ${qIdent(orderTable)} o ${itemJoin} ${whereSql} ORDER BY ${orderedAt} DESC NULLS LAST, ${orderNo}::text DESC LIMIT ${limitParam} OFFSET ${offsetParam}`;
  const [countResult,listResult]=await Promise.all([pool.query(countSql,countParams),pool.query(listSql,params)]);
  return {rows:listResult.rows||[],total:Number(countResult.rows?.[0]?.total||0),limit:opts.limit,offset:opts.offset};
}

function poolFrom(req){
  return req && req.app && req.app.locals ? req.app.locals.pool : null;
}

router.get('/api/auto-order/dashboard/summary', async (req, res) => {
  const pool = poolFrom(req);
  if(!pool){
    return res.status(503).json({
      ok:false,
      version:'GM_AUTO_ORDER_DASHBOARD_API_V019_DETAIL',
      error:'database pool not ready'
    });
  }

  try{
    const data = await buildSummary(pool);
    return res.json({
      ok:true,
      version:'GM_AUTO_ORDER_DASHBOARD_API_V019_DETAIL',
      data
    });
  }catch(e){
    console.error('[GM_AUTO_ORDER_DASHBOARD_SUMMARY_V018]', String(e && e.stack || e));
    return res.status(500).json({
      ok:false,
      version:'GM_AUTO_ORDER_DASHBOARD_API_V019_DETAIL',
      error:'dashboard summary failed',
      detail:String(e && e.message || e)
    });
  }
});

router.get('/api/auto-order/orders', async (req, res) => {
  const pool = poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,version:'GM_AUTO_ORDER_DASHBOARD_API_V019_DETAIL',error:'database pool not ready'});
  const opts={q:String(req.query.q||'').trim().slice(0,120),order_mode:String(req.query.order_mode||'').trim().slice(0,40),payment_status:String(req.query.payment_status||'').trim().slice(0,40),order_status:String(req.query.order_status||'').trim().slice(0,40),limit:safeInt(req.query.limit,100,1,500),offset:safeInt(req.query.offset,0,0,1000000)};
  try{
    const data=await buildOrderList(pool,opts);
    console.log('[GM_AUTO_ORDER_LIST_V001]',JSON.stringify({q:opts.q,order_mode:opts.order_mode,payment_status:opts.payment_status,order_status:opts.order_status,total:data.total,rows:data.rows.length}));
    return res.json({ok:true,version:'GM_AUTO_ORDER_ORDER_LIST_V001',data});
  }catch(e){
    console.error('[GM_AUTO_ORDER_LIST_FAIL_V001]',String(e&&e.stack||e));
    return res.status(500).json({ok:false,version:'GM_AUTO_ORDER_ORDER_LIST_V001',error:'order list failed',detail:String(e&&e.message||e)});
  }
});

router.get('/api/auto-order/dashboard/clients', (req, res) => {
  // PC PWA / Android client registry is connected in the next auto-order phase.
  return res.json({
    ok:true,
    version:'GM_AUTO_ORDER_DASHBOARD_API_V019_DETAIL',
    data:[]
  });
});

router.get('/api/auto-order/dashboard/attention', async (req, res) => {
  const pool = poolFrom(req);
  if(!pool){
    return res.status(503).json({
      ok:false,
      version:'GM_AUTO_ORDER_DASHBOARD_API_V019_DETAIL',
      error:'database pool not ready'
    });
  }

  try{
    const data = await buildAttention(pool);
    return res.json({
      ok:true,
      version:'GM_AUTO_ORDER_DASHBOARD_API_V019_DETAIL',
      data
    });
  }catch(e){
    console.error('[GM_AUTO_ORDER_DASHBOARD_ATTENTION_V018]', String(e && e.stack || e));
    return res.status(500).json({
      ok:false,
      version:'GM_AUTO_ORDER_DASHBOARD_API_V019_DETAIL',
      error:'dashboard attention failed',
      detail:String(e && e.message || e)
    });
  }
});


router.post('/api/auto-order/control-tower/sync', async (req, res) => {
  const pool = poolFrom(req);
  if(!pool) return res.status(503).json({ ok:false, version:'GM_AUTO_ORDER_CONTROL_TOWER_API_V005', error:'database pool not ready' });

  try{
    const limit = safeInt((req.body && req.body.limit) || req.query.limit, 200, 1, 1000);
    const data = await controlTower.syncRecentOrders(pool, { limit });
    console.log('[GM_AUTO_ORDER_CONTROL_TOWER_SYNC_V004]', JSON.stringify({
      scanned:data.scanned,
      actionable_orders:data.actionable_orders,
      external_orders:data.external_orders,
      auto_orders:data.auto_orders,
      works:data.works,
      wait_payment:data.wait_payment,
      ready:data.ready,
      skipped_internal:data.skipped_internal
    }));
    return res.json({ ok:true, version:'GM_AUTO_ORDER_CONTROL_TOWER_API_V005', data });
  }catch(e){
    console.error('[GM_AUTO_ORDER_CONTROL_TOWER_SYNC_FAIL_V004]', String(e && e.stack || e));
    return res.status(500).json({
      ok:false,
      version:'GM_AUTO_ORDER_CONTROL_TOWER_API_V005',
      error:'control tower sync failed',
      detail:String(e && e.message || e)
    });
  }
});

router.get('/api/auto-order/control-tower', async (req, res) => {
  const pool = poolFrom(req);
  if(!pool) return res.status(503).json({ ok:false, version:'GM_AUTO_ORDER_CONTROL_TOWER_API_V005', error:'database pool not ready' });

  try{
    // Reconcile first so a newly-created gm_order is visible immediately
    // when the operator opens the control tower.
    const sync = await controlTower.syncRecentOrders(pool, {
      limit:safeInt(req.query.sync_limit, 200, 1, 1000)
    });
    const data = await controlTower.listControlTower(pool, {
      q:String(req.query.q || '').trim().slice(0,120),
      work_status:String(req.query.work_status || '').trim().slice(0,40),
      mall_code:String(req.query.mall_code || '').trim().slice(0,20),
      limit:safeInt(req.query.limit, 200, 1, 500),
      offset:safeInt(req.query.offset, 0, 0, 1000000)
    });
    return res.json({
      ok:true,
      version:'GM_AUTO_ORDER_CONTROL_TOWER_API_V005',
      sync,
      data
    });
  }catch(e){
    console.error('[GM_AUTO_ORDER_CONTROL_TOWER_LIST_FAIL_V004]', String(e && e.stack || e));
    return res.status(500).json({
      ok:false,
      version:'GM_AUTO_ORDER_CONTROL_TOWER_API_V005',
      error:'control tower list failed',
      detail:String(e && e.message || e)
    });
  }
});



router.get('/api/auto-order/control-tower/order/:order_no/detail', async (req,res)=>{
  const pool=poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,version:'GM_AUTO_ORDER_CONTROL_TOWER_DETAIL_API_V002',error:'database pool not ready'});

  const orderNo=String(req.params.order_no||'').trim().slice(0,120);
  if(!orderNo) return res.status(400).json({ok:false,version:'GM_AUTO_ORDER_CONTROL_TOWER_DETAIL_API_V002',error:'order_no required'});

  const pick=(row,keys)=>{
    const out={};
    if(!row) return out;
    for(const k of keys){ if(Object.prototype.hasOwnProperty.call(row,k)) out[k]=row[k]; }
    return out;
  };

  try{
    const orderTable=await firstExistingTable(pool,['gm_order','gm_orders']);
    const itemTable=await firstExistingTable(pool,['gm_order_item','gm_order_items']);
    if(!orderTable) return res.status(404).json({ok:false,version:'GM_AUTO_ORDER_CONTROL_TOWER_DETAIL_API_V002',error:'order table not found'});

    const orderR=await pool.query(`SELECT * FROM ${qIdent(orderTable)} WHERE order_no=$1 LIMIT 1`,[orderNo]);
    if(!orderR.rows.length) return res.status(404).json({ok:false,version:'GM_AUTO_ORDER_CONTROL_TOWER_DETAIL_API_V002',error:'order not found'});

    let itemRows=[];
    if(itemTable){
      const rr=await pool.query(`SELECT * FROM ${qIdent(itemTable)} WHERE order_no=$1 ORDER BY created_at NULLS LAST, ctid`,[orderNo]);
      itemRows=rr.rows||[];
    }

    let autoOrders=[],autoItems=[],works=[],logs=[];
    const hasAutoOrder=await tableExists(pool,'gm_auto_order');
    const hasAutoItem=await tableExists(pool,'gm_auto_order_item');
    const hasWork=await tableExists(pool,'gm_auto_order_work');
    const hasLog=await tableExists(pool,'gm_auto_order_log');

    if(hasAutoOrder){
      const rr=await pool.query(`SELECT * FROM gm_auto_order WHERE order_no=$1 ORDER BY auto_order_no`,[orderNo]);
      autoOrders=rr.rows||[];
    }
    if(hasAutoItem){
      const rr=await pool.query(`SELECT * FROM gm_auto_order_item WHERE order_no=$1 ORDER BY auto_order_no, auto_order_item_id`,[orderNo]);
      autoItems=rr.rows||[];
    }
    if(hasWork && hasAutoOrder){
      const rr=await pool.query(`
        SELECT w.*
        FROM gm_auto_order_work w
        JOIN gm_auto_order a ON a.auto_order_no=w.auto_order_no
        WHERE a.order_no=$1
        ORDER BY w.work_id
      `,[orderNo]);
      works=rr.rows||[];
    }
    if(hasLog && hasAutoOrder){
      const rr=await pool.query(`
        SELECT l.*
        FROM gm_auto_order_log l
        JOIN gm_auto_order a ON a.auto_order_no=l.auto_order_no
        WHERE a.order_no=$1
          AND COALESCE(l.action_type,'') <> 'CONTROL_TOWER_SYNC'
        ORDER BY l.created_at DESC, l.log_id DESC
        LIMIT 10
      `,[orderNo]);
      logs=rr.rows||[];
    }

    const order=pick(orderR.rows[0],[
      'order_no','cafe24_order_no','member_id','orderer_name','receiver_name','receiver_mobile',
      'receiver_zipcode','receiver_address1','receiver_address2','delivery_memo','payment_method','payment_method_display',
      'expected_payment_amount','actual_payment_amount','payment_difference_amount','total_product_price','total_delivery_fee',
      'extra_area_delivery_fee','total_payment_price','order_status','payment_status','shipping_status','seller_status','customer_status',
      'ordered_at','payment_completed_at','created_at','updated_at'
    ]);

    // Use the customer history policy for the read-only HQ preview.
    const preview=require('../../services/order_history_service').normalizeOrder(orderR.rows[0], itemRows);
    order.display_status=preview.display_status;
    order.cancel_label=preview.actions.direct_cancel?'주문취소':preview.actions.cancel_request?
      (preview.cancellation.blocked?'부분 취소 신청':'취소신청'):'';
    const items=itemRows.map(x=>pick(x,[
      'pi_ii_vi','product_name','option_name','option_value','quantity','mall_sale_price','customer_order_price','final_supply_price',
      'product_amount','delivery_type','delivery_fee','extra_area_delivery_fee','mall_code','source_mall','source_uid','supplier_name',
      'product_url','item_order_status','item_shipping_status'
    ]));

    const ao=autoOrders.map(x=>pick(x,[
      'auto_order_no','mall_code','mode','admin_id','mall_account_id','received_item_count','ordered_item_count','order_status','process_status',
      'total_product_price','discount_amount','total_delivery_fee','extra_area_delivery_fee','actual_payment_amount','mall_order_no',
      'payment_method','payment_completed_at','last_error_code','last_error_message','created_at','updated_at'
    ]));

    const ai=autoItems.map(x=>pick(x,[
      'auto_order_item_id','auto_order_no','pi_ii_vi','mall_code','source_uid','product_name','option_name','option_value','quantity',
      'ordered_quantity','mall_sale_price','order_attempt_price','ordered_price','item_discount_amount','product_amount','item_order_status',
      'process_status','mall_order_no','mall_order_item_no','ordered_at','error_code','error_message'
    ]));

    const ww=works.map(x=>pick(x,[
      'work_id','auto_order_no','work_type','work_status','priority','admin_id','mall_account_id','lock_admin_id','lock_mall_account_id',
      'requested_at','started_at','completed_at','error_code','error_message','updated_at'
    ]));

    const ll=logs.map(x=>pick(x,[
      'log_id','auto_order_no','auto_order_item_id','work_id','action_type','status_before','status_after','admin_id','mall_account_id','message','created_at'
    ]));

    return res.json({
      ok:true,
      version:'GM_AUTO_ORDER_CONTROL_TOWER_DETAIL_API_V002',
      data:{order,items,auto_orders:ao,auto_items:ai,works:ww,logs:ll}
    });
  }catch(e){
    console.error('[GM_AUTO_ORDER_CONTROL_TOWER_DETAIL_FAIL_V002]',String(e&&e.stack||e));
    return res.status(500).json({ok:false,version:'GM_AUTO_ORDER_CONTROL_TOWER_DETAIL_API_V002',error:'order detail failed',detail:String(e&&e.message||e)});
  }
});

router.get('/api/auto-order/control-tower/accounts', async (req,res)=>{
  const pool = poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,version:'GM_AUTO_ORDER_ASSIGNMENT_API_V002',error:'database pool not ready'});
  try{
    const data = await assignment.listAccounts(pool, {
      mall_code:String(req.query.mall_code || '').trim(),
      enabled:req.query.enabled
    });
    return res.json({ok:true,version:'GM_AUTO_ORDER_ASSIGNMENT_API_V002',data});
  }catch(e){
    console.error('[GM_AUTO_ORDER_ACCOUNT_LIST_FAIL_V001]', String(e && e.stack || e));
    return res.status(500).json({
      ok:false,version:'GM_AUTO_ORDER_ASSIGNMENT_API_V002',
      error:'account list failed',detail:String(e && e.message || e)
    });
  }
});

router.post('/api/auto-order/control-tower/assign-ready', async (req,res)=>{
  const pool = poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,version:'GM_AUTO_ORDER_ASSIGNMENT_API_V002',error:'database pool not ready'});
  try{
    const data = await assignment.assignReady(pool, {
      limit:safeInt((req.body && req.body.limit) || req.query.limit, 100, 1, 500)
    });
    console.log('[GM_AUTO_ORDER_ASSIGN_READY_V001]', JSON.stringify({
      scanned:data.scanned,assigned:data.assigned,
      no_account:data.no_account,already_assigned:data.already_assigned
    }));
    return res.json({ok:true,version:'GM_AUTO_ORDER_ASSIGNMENT_API_V002',data});
  }catch(e){
    console.error('[GM_AUTO_ORDER_ASSIGN_READY_FAIL_V001]', String(e && e.stack || e));
    return res.status(500).json({
      ok:false,version:'GM_AUTO_ORDER_ASSIGNMENT_API_V002',
      error:'ready assignment failed',detail:String(e && e.message || e)
    });
  }
});

router.post('/api/auto-order/control-tower/work/:work_id/assign', async (req,res)=>{
  const pool = poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,version:'GM_AUTO_ORDER_ASSIGNMENT_API_V002',error:'database pool not ready'});
  try{
    const b=req.body||{};
    const data = await assignment.assignWork(pool, {
      work_id:req.params.work_id,
      account_admin_id:b.account_admin_id,
      admin_id:b.admin_id,
      mall_account_id:b.mall_account_id
    });
    return res.json({ok:true,version:'GM_AUTO_ORDER_ASSIGNMENT_API_V002',data});
  }catch(e){
    console.error('[GM_AUTO_ORDER_ASSIGN_WORK_FAIL_V001]', String(e && e.stack || e));
    return res.status(400).json({
      ok:false,version:'GM_AUTO_ORDER_ASSIGNMENT_API_V002',
      error:'work assignment failed',detail:String(e && e.message || e)
    });
  }
});



router.post('/api/auto-order/control-tower/work/:work_id/retry', async (req,res)=>{
  const pool=poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,version:'GM_AUTO_ORDER_RETRY_API_V001',error:'database pool not ready'});
  try{
    const data=await controlTower.retryFailedWork(pool,{
      work_id:req.params.work_id,
      admin_id:String((req.body&&req.body.admin_id)||'MANUAL').trim()
    });
    return res.json({ok:true,version:'GM_AUTO_ORDER_RETRY_API_V001',data});
  }catch(e){
    console.error('[GM_AUTO_ORDER_RETRY_FAIL_V001]',String(e&&e.stack||e));
    return res.status(400).json({ok:false,version:'GM_AUTO_ORDER_RETRY_API_V001',error:'retry failed',detail:String(e&&e.message||e)});
  }
});

router.post('/api/auto-order/control-tower/order/:order_no/payment-confirm', async (req,res)=>{
  const pool = poolFrom(req);
  if(!pool){
    return res.status(503).json({
      ok:false,
      version:'GM_AUTO_ORDER_PAYMENT_CONFIRM_API_V001',
      error:'database pool not ready'
    });
  }

  try{
    const data = await paymentConfirm.confirmOrderPayment(pool, {
      order_no:req.params.order_no,
      admin_id:String((req.body && req.body.admin_id) || 'MANUAL').trim(),
      memo:String((req.body && req.body.memo) || '').trim().slice(0,500),
      actual_payment_amount:req.body && req.body.actual_payment_amount
    });

    console.log('[GM_AUTO_ORDER_PAYMENT_CONFIRM_V001]', JSON.stringify({
      order_no:data.order_no,
      auto_orders:data.auto_orders,
      works_ready:data.works_ready,
      already_paid:data.already_paid
    }));

    return res.json({
      ok:true,
      version:'GM_AUTO_ORDER_PAYMENT_CONFIRM_API_V001',
      data
    });
  }catch(e){
    console.error('[GM_AUTO_ORDER_PAYMENT_CONFIRM_FAIL_V001]', String(e && e.stack || e));
    return res.status(400).json({
      ok:false,
      version:'GM_AUTO_ORDER_PAYMENT_CONFIRM_API_V001',
      error:'payment confirm failed',
      detail:String(e && e.message || e)
    });
  }
});


router.get('/api/auto-order/accounts', async (req,res)=>{
  const pool=poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,error:'database pool not ready'});
  try{
    const data=await accountService.listAccounts(pool,{
      q:String(req.query.q||'').trim(),
      mall_code:String(req.query.mall_code||'').trim(),
      enabled:String(req.query.enabled||'').trim()
    });
    res.json({ok:true,version:'GM_AUTO_ORDER_ACCOUNT_API_V001',data});
  }catch(e){
    console.error('[GM_AUTO_ORDER_ACCOUNT_LIST_FAIL_V001]',String(e&&e.stack||e));
    res.status(500).json({ok:false,error:'account list failed',detail:String(e&&e.message||e)});
  }
});

router.post('/api/auto-order/accounts', async (req,res)=>{
  const pool=poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,error:'database pool not ready'});
  try{
    const data=await accountService.saveAccount(pool,req.body||{});
    console.log('[GM_AUTO_ORDER_ACCOUNT_SAVE_V001]',JSON.stringify({
      account_admin_id:data.account_admin_id,mall_code:data.mall_code,admin_id:data.admin_id
    }));
    res.json({ok:true,version:'GM_AUTO_ORDER_ACCOUNT_API_V001',data});
  }catch(e){
    console.error('[GM_AUTO_ORDER_ACCOUNT_SAVE_FAIL_V001]',String(e&&e.stack||e));
    res.status(400).json({ok:false,error:'account save failed',detail:String(e&&e.message||e)});
  }
});

router.patch('/api/auto-order/accounts/:id/enabled', async (req,res)=>{
  const pool=poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,error:'database pool not ready'});
  try{
    const data=await accountService.setEnabled(pool,{
      account_admin_id:req.params.id,enabled:req.body&&req.body.enabled
    });
    res.json({ok:true,version:'GM_AUTO_ORDER_ACCOUNT_API_V001',data});
  }catch(e){
    res.status(400).json({ok:false,error:'account enabled update failed',detail:String(e&&e.message||e)});
  }
});


/* GM_AUTO_ORDER_CONTROL_TOWER_CS_API_V007
 * READ ONLY.
 *
 * Sources:
 *  1) item_cs       : gm_cs with pi_ii_vi -> exact gm_auto_order_item -> exact gm_auto_order
 *  2) order_cs      : gm_cs without pi_ii_vi -> one row per gm_auto_order of that Glomart order
 *  3) legacy_order  : existing gm_order CANCEL_x / RETURN_x request flow when no matching gm_cs exists
 *
 * Existing ORDER control tower APIs / Runner are unchanged.
 */
router.get('/api/auto-order/control-tower/cs', async (req,res)=>{
  const pool=poolFrom(req);
  if(!pool){
    return res.status(503).json({
      ok:false,
      version:'GM_AUTO_ORDER_CONTROL_TOWER_CS_API_V007',
      error:'database pool not ready'
    });
  }

  try{
    const type=String(req.query.type||'').trim().toLowerCase();
    if(type!=='cancel'&&type!=='return'){
      return res.status(400).json({
        ok:false,
        version:'GM_AUTO_ORDER_CONTROL_TOWER_CS_API_V007',
        error:'type must be cancel or return'
      });
    }

    const csType=type.toUpperCase();
    const q=String(req.query.q||'').trim();
    const mall=String(req.query.mall_code||'').trim().toUpperCase();
    const filterStatus=String(req.query.work_status||'').trim().toUpperCase();
    const limit=safeInt(req.query.limit,200,1,500);

    const sql=`
      WITH item_cs AS (
        SELECT
          c.cs_no,
          c.request_at AS requested_at,
          c.order_no,
          c.pi_ii_vi,
          upper(c.cs_type) AS cs_type,
          c.cs_status,
          c.message_summary AS reason_text,
          COALESCE(oi.product_name,aoi.product_name,'') AS product_name,
          COALESCE(oi.quantity,aoi.quantity,0)::int AS quantity,
          COALESCE(ao.mall_code,aoi.mall_code,oi.mall_code,'') AS mall_code,
          COALESCE(aoi.mall_order_no,ao.mall_order_no,'') AS mall_order_no,
          CASE
            WHEN w.work_status IS NOT NULL THEN upper(w.work_status)
            WHEN lower(COALESCE(c.cs_status,'')) IN ('completed','return_confirmed') THEN 'COMPLETED'
            WHEN lower(COALESCE(c.cs_status,'')) IN ('processing','return_shipping','return_received','reshipped') THEN 'RUNNING'
            WHEN lower(COALESCE(c.cs_status,''))='cancelled' THEN 'CANCELLED'
            ELSE 'REQUESTED'
          END AS work_status,
          COALESCE(w.admin_id,ao.admin_id,'') AS admin_id,
          COALESCE(w.mall_account_id,ao.mall_account_id,'') AS mall_account_id,
          COALESCE(w.error_code,'') AS error_code,
          COALESCE(w.error_message,'') AS error_message,
          COALESCE(o.member_id,'') AS member_id
        FROM gm_cs c
        LEFT JOIN gm_order o
          ON o.order_no=c.order_no
        LEFT JOIN gm_order_item oi
          ON oi.order_no=c.order_no
         AND oi.pi_ii_vi=c.pi_ii_vi
        LEFT JOIN LATERAL (
          SELECT x.*
          FROM gm_auto_order_item x
          WHERE x.order_no=c.order_no
            AND x.pi_ii_vi=c.pi_ii_vi
          ORDER BY x.created_at DESC,x.auto_order_item_id DESC
          LIMIT 1
        ) aoi ON TRUE
        LEFT JOIN gm_auto_order ao
          ON ao.auto_order_no=aoi.auto_order_no
        LEFT JOIN LATERAL (
          SELECT ww.*
          FROM gm_auto_order_work ww
          WHERE ww.auto_order_no=ao.auto_order_no
            AND upper(ww.work_type)=$1
          ORDER BY ww.created_at DESC,ww.work_id DESC
          LIMIT 1
        ) w ON TRUE
        WHERE upper(c.cs_type) IN ($1,$1||'_REQUEST',$1||'_REQUESTED')
          AND NULLIF(trim(COALESCE(c.pi_ii_vi,'')),'') IS NOT NULL
      ),

      order_cs AS (
        SELECT
          c.cs_no,
          c.request_at AS requested_at,
          c.order_no,
          NULL::text AS pi_ii_vi,
          upper(c.cs_type) AS cs_type,
          c.cs_status,
          c.message_summary AS reason_text,
          COALESCE(ai.product_names,'') AS product_name,
          COALESCE(ai.quantity,0)::int AS quantity,
          COALESCE(ao.mall_code,'') AS mall_code,
          COALESCE(ao.mall_order_no,'') AS mall_order_no,
          CASE
            WHEN w.work_status IS NOT NULL THEN upper(w.work_status)
            WHEN lower(COALESCE(c.cs_status,'')) IN ('completed','return_confirmed') THEN 'COMPLETED'
            WHEN lower(COALESCE(c.cs_status,'')) IN ('processing','return_shipping','return_received','reshipped') THEN 'RUNNING'
            WHEN lower(COALESCE(c.cs_status,''))='cancelled' THEN 'CANCELLED'
            ELSE 'REQUESTED'
          END AS work_status,
          COALESCE(w.admin_id,ao.admin_id,'') AS admin_id,
          COALESCE(w.mall_account_id,ao.mall_account_id,'') AS mall_account_id,
          COALESCE(w.error_code,'') AS error_code,
          COALESCE(w.error_message,'') AS error_message,
          COALESCE(o.member_id,'') AS member_id
        FROM gm_cs c
        LEFT JOIN gm_order o
          ON o.order_no=c.order_no
        LEFT JOIN gm_auto_order ao
          ON ao.order_no=c.order_no
        LEFT JOIN LATERAL (
          SELECT
            string_agg(
              COALESCE(x.product_name,''),
              ' / '
              ORDER BY x.created_at,x.auto_order_item_id
            ) AS product_names,
            SUM(COALESCE(x.quantity,0))::int AS quantity
          FROM gm_auto_order_item x
          WHERE x.auto_order_no=ao.auto_order_no
        ) ai ON TRUE
        LEFT JOIN LATERAL (
          SELECT ww.*
          FROM gm_auto_order_work ww
          WHERE ww.auto_order_no=ao.auto_order_no
            AND upper(ww.work_type)=$1
          ORDER BY ww.created_at DESC,ww.work_id DESC
          LIMIT 1
        ) w ON TRUE
        WHERE upper(c.cs_type) IN ($1,$1||'_REQUEST',$1||'_REQUESTED')
          AND NULLIF(trim(COALESCE(c.pi_ii_vi,'')),'') IS NULL
      ),

      legacy_order AS (
        SELECT
          NULL::text AS cs_no,
          COALESCE(o.cs_requested_at,o.updated_at,o.ordered_at) AS requested_at,
          o.order_no,
          NULL::text AS pi_ii_vi,
          $1::text AS cs_type,
          o.cs_status,
          o.cs_reason_text AS reason_text,
          COALESCE(ai.product_names,'') AS product_name,
          COALESCE(ai.quantity,0)::int AS quantity,
          COALESCE(ao.mall_code,'') AS mall_code,
          COALESCE(ao.mall_order_no,'') AS mall_order_no,
          CASE
            WHEN w.work_status IS NOT NULL THEN upper(w.work_status)
            WHEN upper(COALESCE(o.cs_status,'')) LIKE $1||'%COMPLETED' THEN 'COMPLETED'
            WHEN upper(COALESCE(o.cs_status,'')) LIKE $1||'%PROCESSING' THEN 'RUNNING'
            WHEN upper(COALESCE(o.cs_status,'')) LIKE $1||'%REJECTED' THEN 'FAILED'
            WHEN upper(COALESCE(o.cs_status,'')) LIKE $1||'%WITHDRAWN' THEN 'CANCELLED'
            ELSE 'REQUESTED'
          END AS work_status,
          COALESCE(w.admin_id,ao.admin_id,'') AS admin_id,
          COALESCE(w.mall_account_id,ao.mall_account_id,'') AS mall_account_id,
          COALESCE(w.error_code,'') AS error_code,
          COALESCE(w.error_message,'') AS error_message,
          COALESCE(o.member_id,'') AS member_id
        FROM gm_order o
        LEFT JOIN gm_auto_order ao
          ON ao.order_no=o.order_no
        LEFT JOIN LATERAL (
          SELECT
            string_agg(
              COALESCE(x.product_name,''),
              ' / '
              ORDER BY x.created_at,x.auto_order_item_id
            ) AS product_names,
            SUM(COALESCE(x.quantity,0))::int AS quantity
          FROM gm_auto_order_item x
          WHERE x.auto_order_no=ao.auto_order_no
        ) ai ON TRUE
        LEFT JOIN LATERAL (
          SELECT ww.*
          FROM gm_auto_order_work ww
          WHERE ww.auto_order_no=ao.auto_order_no
            AND upper(ww.work_type)=$1
          ORDER BY ww.created_at DESC,ww.work_id DESC
          LIMIT 1
        ) w ON TRUE
        WHERE upper(COALESCE(o.cs_status,'')) LIKE $1||'_%'
          AND NOT EXISTS (
            SELECT 1
            FROM gm_cs c2
            WHERE c2.order_no=o.order_no
              AND upper(c2.cs_type) IN ($1,$1||'_REQUEST',$1||'_REQUESTED')
          )
      ),

      all_rows AS (
        SELECT * FROM item_cs
        UNION ALL
        SELECT * FROM order_cs
        UNION ALL
        SELECT * FROM legacy_order
      )

      SELECT *
      FROM all_rows
      WHERE ($2='' OR upper(COALESCE(mall_code,''))=$2)
        AND ($3='' OR upper(COALESCE(work_status,'REQUESTED'))=$3)
        AND (
          $4='' OR
          COALESCE(order_no,'') ILIKE '%'||$4||'%' OR
          COALESCE(mall_order_no,'') ILIKE '%'||$4||'%' OR
          COALESCE(product_name,'') ILIKE '%'||$4||'%' OR
          COALESCE(member_id,'') ILIKE '%'||$4||'%'
        )
      ORDER BY
        requested_at DESC NULLS LAST,
        order_no DESC,
        mall_code,
        pi_ii_vi NULLS LAST
      LIMIT $5
    `;

    const rr=await pool.query(sql,[csType,mall,filterStatus,q,limit]);

    const rows=rr.rows.map(x=>({
      cs_no:x.cs_no||'',
      requested_at:x.requested_at,
      order_no:x.order_no||'',
      pi_ii_vi:x.pi_ii_vi||'',
      cs_type:x.cs_type||csType,
      cs_status:x.cs_status||'',
      reason_text:x.reason_text||'',
      product_name:x.product_name||'',
      quantity:Number(x.quantity||0),
      mall_code:x.mall_code||'',
      mall_order_no:x.mall_order_no||'',
      work_status:x.work_status||'REQUESTED',
      admin_id:x.admin_id||'',
      mall_account_id:x.mall_account_id||'',
      error_code:x.error_code||'',
      error_message:x.error_message||''
    }));

    const counts={
      REQUESTED:0,
      READY:0,
      RUNNING:0,
      COMPLETED:0,
      FAILED:0,
      CANCELLED:0
    };

    for(const x of rows){
      const s=String(x.work_status||'REQUESTED').toUpperCase();
      counts[s]=(counts[s]||0)+1;
    }

    return res.json({
      ok:true,
      version:'GM_AUTO_ORDER_CONTROL_TOWER_CS_API_V007',
      data:{total:rows.length,counts,rows}
    });
  }catch(e){
    console.error(
      '[GM_AUTO_ORDER_CONTROL_TOWER_CS_FAIL_V007]',
      String(e&&e.stack||e)
    );
    return res.status(500).json({
      ok:false,
      version:'GM_AUTO_ORDER_CONTROL_TOWER_CS_API_V007',
      error:'cs list failed',
      detail:String(e&&e.message||e)
    });
  }
});


/* GM_AUTO_ORDER_OPERATIONS_API_V001
 * Read-only operation-center APIs.
 * No external mall access and no DB writes.
 */

function opsStatus(v){
  return String(v||'').trim().toUpperCase();
}

router.get('/api/auto-order/operations/delivery', async (req,res)=>{
  const pool=poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,error:'database pool not ready'});
  try{
    const q=String(req.query.q||'').trim();
    const mall=String(req.query.mall_code||'').trim().toUpperCase();
    const status=String(req.query.status||'').trim().toUpperCase();
    const limit=safeInt(req.query.limit,300,1,500);

    if(!(await tableExists(pool,'gm_order_item'))){
      return res.json({ok:true,version:'GM_AUTO_ORDER_OPERATIONS_API_V001',data:{total:0,counts:{total:0,ready:0,shipping:0,delivered:0,no_invoice:0,exception:0},rows:[]}});
    }

    const sql=`
      SELECT
        i.order_no,
        COALESCE(o.member_id,'') AS member_id,
        o.ordered_at,
        i.pi_ii_vi,
        i.product_name,
        trim(COALESCE(i.option_name,'') || CASE WHEN COALESCE(i.option_value,'')<>'' THEN ' '||i.option_value ELSE '' END) AS option_text,
        i.quantity,
        COALESCE(i.mall_code,i.source_mall,'') AS mall_code,
        COALESCE(ao.mall_order_no,'') AS mall_order_no,
        COALESCE(ao.admin_id,'') AS admin_id,
        COALESCE(ao.mall_account_id,'') AS mall_account_id,
        COALESCE(i.item_order_status,'') AS item_order_status,
        COALESCE(i.item_shipping_status,'') AS item_shipping_status,
        COALESCE(o.shipping_status,'') AS order_shipping_status,
        COALESCE(NULLIF(i.item_shipping_status,''),NULLIF(o.shipping_status,''),'PENDING') AS shipping_status,
        COALESCE(i.carrier_name,'') AS carrier_name,
        COALESCE(i.tracking_number,'') AS tracking_number,
        i.shipping_started_at,
        i.shipping_completed_at,
        COALESCE(i.updated_at,i.created_at,o.updated_at,o.ordered_at) AS updated_at
      FROM gm_order_item i
      LEFT JOIN gm_order o ON o.order_no=i.order_no
      LEFT JOIN LATERAL (
        SELECT a.*
        FROM gm_auto_order a
        WHERE a.order_no=i.order_no
          AND upper(COALESCE(a.mall_code,''))=upper(COALESCE(i.mall_code,i.source_mall,''))
        ORDER BY a.created_at DESC
        LIMIT 1
      ) ao ON TRUE
      WHERE ($1='' OR upper(COALESCE(i.mall_code,i.source_mall,''))=$1)
        AND (
          $2='' OR
          i.order_no ILIKE '%'||$2||'%' OR
          COALESCE(o.member_id,'') ILIKE '%'||$2||'%' OR
          COALESCE(i.product_name,'') ILIKE '%'||$2||'%' OR
          COALESCE(ao.mall_order_no,'') ILIKE '%'||$2||'%'
        )
        AND (
          $3='' OR
          ($3='READY' AND upper(COALESCE(NULLIF(i.item_shipping_status,''),o.shipping_status,'')) IN ('PENDING','READY','READY_TO_SHIP','PREPARING','DELIVERY_READY')) OR
          ($3='SHIPPING' AND upper(COALESCE(NULLIF(i.item_shipping_status,''),o.shipping_status,'')) IN ('SHIPPING','IN_TRANSIT','SHIPPED','DISPATCHED')) OR
          ($3='DELIVERED' AND upper(COALESCE(NULLIF(i.item_shipping_status,''),o.shipping_status,'')) IN ('DELIVERED','COMPLETE','COMPLETED')) OR
          ($3='NO_INVOICE' AND upper(COALESCE(NULLIF(i.item_shipping_status,''),o.shipping_status,'')) IN ('SHIPPING','IN_TRANSIT','SHIPPED','DISPATCHED') AND btrim(COALESCE(i.tracking_number,''))='') OR
          ($3='EXCEPTION' AND upper(COALESCE(NULLIF(i.item_shipping_status,''),o.shipping_status,'')) IN ('DELAYED','DELIVERY_DELAY','HOLD','ON_HOLD','ERROR','FAILED'))
        )
      ORDER BY COALESCE(i.updated_at,i.created_at,o.ordered_at) DESC NULLS LAST,i.order_no DESC
      LIMIT $4
    `;
    const rr=await pool.query(sql,[mall,q,status,limit]);
    const rows=rr.rows;
    const counts={total:rows.length,ready:0,shipping:0,delivered:0,no_invoice:0,exception:0};
    for(const x of rows){
      const s=opsStatus(x.shipping_status);
      if(['PENDING','READY','READY_TO_SHIP','PREPARING','DELIVERY_READY'].includes(s)) counts.ready++;
      if(['SHIPPING','IN_TRANSIT','SHIPPED','DISPATCHED'].includes(s)) counts.shipping++;
      if(['DELIVERED','COMPLETE','COMPLETED'].includes(s)) counts.delivered++;
      if(['SHIPPING','IN_TRANSIT','SHIPPED','DISPATCHED'].includes(s) && !String(x.tracking_number||'').trim()) counts.no_invoice++;
      if(['DELAYED','DELIVERY_DELAY','HOLD','ON_HOLD','ERROR','FAILED'].includes(s)) counts.exception++;
    }
    res.json({ok:true,version:'GM_AUTO_ORDER_OPERATIONS_API_V001',data:{total:rows.length,counts,rows}});
  }catch(e){
    console.error('[GM_AUTO_ORDER_DELIVERY_LIST_FAIL_V001]',String(e&&e.stack||e));
    res.status(500).json({ok:false,error:'delivery list failed',detail:String(e&&e.message||e)});
  }
});

router.get('/api/auto-order/operations/unpaid-review',async(req,res)=>{
 try{
  const pool=poolFrom(req);
  const rows=(await pool.query(`SELECT o.order_no,o.member_id,o.total_payment_price,o.cancel_requested_at,
   o.cafe24_order_no,coalesce(r.points,0) points,coalesce(r.deposit,0) deposit,
   (SELECT string_agg(concat_ws('/',a.order_status,a.process_status,CASE WHEN nullif(a.mall_order_no,'') IS NOT NULL THEN '발주번호 있음' END),', ') FROM gm_auto_order a WHERE a.order_no=o.order_no) AS jobs
   FROM gm_order o LEFT JOIN gm_cancel_refund r ON r.order_no=o.order_no AND r.member_id=o.member_id
   WHERE upper(o.customer_status)='CANCEL_REQUESTED' AND lower(o.payment_method)='bank_transfer'
   AND o.actual_payment_amount=0 AND coalesce(r.cash,0)=0 ORDER BY o.cancel_requested_at LIMIT 100`)).rows;
  res.json({rows});
 }catch(e){res.status(500).json({error:'review_failed'});}
});
router.post('/api/auto-order/control-tower/unpaid-approval',async(req,res)=>{
 const b=req.body||{};
 try{
  await require('../../services/order_history_service').action(poolFrom(req),{
    order_no:b.order_no,member_id:b.member_id,action:'direct_cancel'
  },{version:b.version,reviewed:b.reviewed,cafe:b.cafe,remoteClosed:b.remoteClosed,points:b.points,deposit:b.deposit});
  res.json({ok:true});
 }catch(e){
  console.warn('[UNPAID_REVIEW]',e.code||e.message);
  res.status(409).json({error:/^[a-z_]+$/.test(e.message)?e.message:'approval_failed'});
 }
});
router.get('/api/auto-order/operations/claims', async (req,res)=>{
  const pool=poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,error:'database pool not ready'});
  try{
    const type=String(req.query.type||'').trim().toUpperCase();
    const q=String(req.query.q||'').trim();
    const mall=String(req.query.mall_code||'').trim().toUpperCase();
    const status=String(req.query.status||'').trim().toUpperCase();
    const limit=safeInt(req.query.limit,300,1,500);

    const sql=`
      WITH claims_source AS (
        SELECT v->>'cs_no' cs_no,v->>'order_no' order_no,v->>'pi_ii_vi' pi_ii_vi,
          coalesce(v->>'request_at',v->>'requested_at',v->>'created_at')::timestamp request_at,
          v->>'cs_type' cs_type,v->>'cs_status' cs_status,v->>'message_summary' message_summary,
          v->>'return_carrier' return_carrier,v->>'return_invoice_no' return_invoice_no,
          (v->>'return_received_at')::timestamp return_received_at,(v->>'reship_at')::timestamp reship_at,
          v->>'reship_carrier' reship_carrier,v->>'reship_invoice_no' reship_invoice_no
        FROM (SELECT to_jsonb(src) v FROM gm_cs src) raw
      ), cs_rows AS (
        SELECT
          c.cs_no,
          c.request_at AS requested_at,
          c.order_no,
          c.pi_ii_vi,
          upper(c.cs_type) AS claim_type,
          c.cs_status AS raw_status,
          c.message_summary AS reason_text,
          COALESCE(oi.product_name,aoi.product_name,'') AS product_name,
          COALESCE(oi.quantity,aoi.quantity,0)::int AS quantity,
          COALESCE(ao.mall_code,to_jsonb(aoi)->>'mall_code',to_jsonb(oi)->>'mall_code',to_jsonb(oi)->>'source_mall','') AS mall_code,
          COALESCE(to_jsonb(aoi)->>'mall_order_no',ao.mall_order_no,'') AS mall_order_no,
          c.return_carrier,c.return_invoice_no,c.return_received_at,
          c.reship_at,c.reship_carrier,c.reship_invoice_no,
          CASE
            WHEN lower(COALESCE(c.cs_status,'')) IN ('completed','return_confirmed') THEN 'COMPLETED'
            WHEN lower(COALESCE(c.cs_status,'')) IN ('processing','return_shipping','return_received','reshipped') THEN 'PROCESSING'
            WHEN lower(COALESCE(c.cs_status,''))='cancelled' THEN 'WITHDRAWN'
            ELSE 'REQUESTED'
          END AS normalized_status,
          COALESCE(w.work_status,'') AS work_status,
          COALESCE(w.admin_id,ao.admin_id,'') AS admin_id,
          COALESCE(w.mall_account_id,ao.mall_account_id,'') AS mall_account_id,
          COALESCE(w.error_code,'') AS error_code,
          COALESCE(w.error_message,'') AS error_message
        FROM claims_source c
        LEFT JOIN gm_order_item oi ON oi.order_no=c.order_no AND oi.pi_ii_vi=c.pi_ii_vi
        LEFT JOIN LATERAL (
          SELECT x.* FROM gm_auto_order_item x
          WHERE x.order_no=c.order_no AND (c.pi_ii_vi IS NULL OR x.pi_ii_vi=c.pi_ii_vi)
          ORDER BY CASE WHEN c.pi_ii_vi IS NOT NULL AND x.pi_ii_vi=c.pi_ii_vi THEN 0 ELSE 1 END,x.created_at DESC
          LIMIT 1
        ) aoi ON TRUE
        LEFT JOIN gm_auto_order ao ON ao.auto_order_no=aoi.auto_order_no
        LEFT JOIN LATERAL (
          SELECT ww.* FROM gm_auto_order_work ww
          WHERE ww.auto_order_no=ao.auto_order_no
            AND upper(ww.work_type) IN ('CANCEL','EXCHANGE','RETURN')
          ORDER BY ww.created_at DESC,ww.work_id DESC LIMIT 1
        ) w ON TRUE
        WHERE upper(c.cs_type) IN ('CANCEL','CANCEL_REQUEST','CANCEL_REQUESTED','EXCHANGE','EXCHANGE_REQUEST','EXCHANGE_REQUESTED','RETURN','RETURN_REQUEST','RETURN_REQUESTED')
      ),
      legacy AS (
        SELECT
          NULL::text AS cs_no,
          COALESCE(o.cs_requested_at,o.updated_at,o.ordered_at) AS requested_at,
          o.order_no,
          NULL::text AS pi_ii_vi,
          split_part(upper(o.customer_status),'_',1) AS claim_type,
          o.customer_status AS raw_status,
          o.cs_reason_text AS reason_text,
          COALESCE(ai.product_names,'') AS product_name,
          COALESCE(ai.quantity,0)::int AS quantity,
          COALESCE(ao.mall_code,'') AS mall_code,
          COALESCE(ao.mall_order_no,'') AS mall_order_no,
          NULL::text AS return_carrier,NULL::text AS return_invoice_no,NULL::timestamp AS return_received_at,
          NULL::timestamp AS reship_at,NULL::text AS reship_carrier,NULL::text AS reship_invoice_no,
          CASE
            WHEN upper(o.customer_status) LIKE '%COMPLETED' THEN 'COMPLETED'
            WHEN upper(o.customer_status) LIKE '%PROCESSING' THEN 'PROCESSING'
            WHEN upper(o.customer_status) LIKE '%REJECTED' THEN 'FAILED'
            WHEN upper(o.customer_status) LIKE '%WITHDRAWN' THEN 'WITHDRAWN'
            ELSE 'REQUESTED'
          END AS normalized_status,
          COALESCE(w.work_status,'') AS work_status,
          COALESCE(w.admin_id,ao.admin_id,'') AS admin_id,
          COALESCE(w.mall_account_id,ao.mall_account_id,'') AS mall_account_id,
          COALESCE(w.error_code,'') AS error_code,
          COALESCE(w.error_message,'') AS error_message
        FROM gm_order o
        LEFT JOIN gm_auto_order ao ON ao.order_no=o.order_no
        LEFT JOIN LATERAL (
          SELECT string_agg(COALESCE(x.product_name,''),' / ' ORDER BY x.created_at) AS product_names,
                 SUM(COALESCE(x.quantity,0))::int AS quantity
          FROM gm_auto_order_item x WHERE x.auto_order_no=ao.auto_order_no
        ) ai ON TRUE
        LEFT JOIN LATERAL (
          SELECT ww.* FROM gm_auto_order_work ww
          WHERE ww.auto_order_no=ao.auto_order_no
            AND upper(ww.work_type)=split_part(upper(o.customer_status),'_',1)
          ORDER BY ww.created_at DESC,ww.work_id DESC LIMIT 1
        ) w ON TRUE
        WHERE upper(COALESCE(o.customer_status,'')) ~ '^(CANCEL_PARTIAL|CANCEL|EXCHANGE|RETURN)_(REQUESTED|PROCESSING|COMPLETED|REJECTED|WITHDRAWN)$'
          AND NOT EXISTS (
            SELECT 1 FROM claims_source c2
            WHERE c2.order_no=o.order_no
              AND upper(c2.cs_type) LIKE split_part(upper(o.customer_status),'_',1)||'%'
          )
      ),
      all_rows AS (
        SELECT * FROM cs_rows
        UNION ALL
        SELECT * FROM legacy
      )
      SELECT * FROM all_rows
      WHERE ($1='' OR claim_type=$1)
        AND ($2='' OR upper(COALESCE(mall_code,''))=$2)
        AND ($3='' OR normalized_status=$3)
        AND ($4='' OR COALESCE(order_no,'') ILIKE '%'||$4||'%' OR COALESCE(mall_order_no,'') ILIKE '%'||$4||'%' OR COALESCE(product_name,'') ILIKE '%'||$4||'%' OR COALESCE(cs_no,'') ILIKE '%'||$4||'%')
      ORDER BY requested_at DESC NULLS LAST,order_no DESC
      LIMIT $5
    `;
    const rr=await pool.query(sql,[type,mall,status,q,limit]);
    const rows=rr.rows;
    const counts={total:rows.length,requested:0,processing:0,completed:0,failed:0,withdrawn:0};
    for(const x of rows){
      const s=opsStatus(x.normalized_status);
      if(s==='REQUESTED')counts.requested++;
      else if(s==='PROCESSING')counts.processing++;
      else if(s==='COMPLETED')counts.completed++;
      else if(s==='FAILED')counts.failed++;
      else if(s==='WITHDRAWN')counts.withdrawn++;
    }
    res.json({ok:true,version:'GM_AUTO_ORDER_OPERATIONS_API_V001',data:{total:rows.length,counts,rows}});
  }catch(e){
    console.error('[GM_AUTO_ORDER_CLAIMS_LIST_FAIL_V001]',String(e&&e.stack||e));
    res.status(500).json({ok:false,error:'claims list failed',detail:String(e&&e.message||e)});
  }
});

router.get('/api/auto-order/operations/cs', async (req,res)=>{
  const pool=poolFrom(req);
  if(!pool) return res.status(503).json({ok:false,error:'database pool not ready'});
  try{
    const q=String(req.query.q||'').trim();
    const type=String(req.query.type||'').trim().toUpperCase();
    const status=String(req.query.status||'').trim().toUpperCase();
    const limit=safeInt(req.query.limit,300,1,500);

    if(!(await tableExists(pool,'gm_cs'))){
      return res.json({ok:true,version:'GM_AUTO_ORDER_OPERATIONS_API_V001',data:{total:0,counts:{total:0,requested:0,processing:0,completed:0,unread:0,delivery_payment:0},rows:[]}});
    }

    const sql=`
      SELECT
        c.cs_no,c.request_at AS requested_at,c.order_no,c.pi_ii_vi,upper(c.cs_type) AS cs_type,c.cs_status,
        c.message_summary,c.return_carrier,c.return_invoice_no,c.reship_carrier,c.reship_invoice_no,
        COALESCE(o.member_id,'') AS member_id,
        COALESCE(oi.product_name,'') AS product_name,
        COALESCE(ao.mall_order_no,'') AS mall_order_no,
        CASE
          WHEN lower(COALESCE(c.cs_status,'')) IN ('completed','return_confirmed') THEN 'COMPLETED'
          WHEN lower(COALESCE(c.cs_status,'')) IN ('processing','return_shipping','return_received','reshipped') THEN 'PROCESSING'
          WHEN lower(COALESCE(c.cs_status,''))='cancelled' THEN 'CANCELLED'
          ELSE 'REQUESTED'
        END AS normalized_status,
        COALESCE(msg.message_count,0)::int AS message_count,
        COALESCE(msg.unread_count,0)::int AS unread_count,
        COALESCE(msg.last_message,'') AS last_message,
        msg.last_message_at
      FROM gm_cs c
      LEFT JOIN gm_order o ON o.order_no=c.order_no
      LEFT JOIN gm_order_item oi ON oi.order_no=c.order_no AND oi.pi_ii_vi=c.pi_ii_vi
      LEFT JOIN LATERAL (
        SELECT a.* FROM gm_auto_order a WHERE a.order_no=c.order_no ORDER BY a.created_at DESC LIMIT 1
      ) ao ON TRUE
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::int AS message_count,
               COUNT(*) FILTER (WHERE upper(COALESCE(m.read_yn,'N'))<>'Y')::int AS unread_count,
               (array_agg(COALESCE(m.message_text,'') ORDER BY m.created_at DESC))[1] AS last_message,
               MAX(m.created_at) AS last_message_at
        FROM gm_cs_message m
        WHERE m.cs_no=c.cs_no
      ) msg ON TRUE
      WHERE ($1='' OR upper(c.cs_type)=$1)
        AND ($2='' OR
          CASE
            WHEN lower(COALESCE(c.cs_status,'')) IN ('completed','return_confirmed') THEN 'COMPLETED'
            WHEN lower(COALESCE(c.cs_status,'')) IN ('processing','return_shipping','return_received','reshipped') THEN 'PROCESSING'
            WHEN lower(COALESCE(c.cs_status,''))='cancelled' THEN 'CANCELLED'
            ELSE 'REQUESTED'
          END=$2)
        AND ($3='' OR COALESCE(c.cs_no,'') ILIKE '%'||$3||'%' OR COALESCE(c.order_no,'') ILIKE '%'||$3||'%' OR COALESCE(oi.product_name,'') ILIKE '%'||$3||'%' OR COALESCE(c.message_summary,'') ILIKE '%'||$3||'%' OR COALESCE(msg.last_message,'') ILIKE '%'||$3||'%')
      ORDER BY c.request_at DESC,c.cs_no DESC
      LIMIT $4
    `;
    const rr=await pool.query(sql,[type,status,q,limit]);
    const rows=rr.rows;
    const counts={total:rows.length,requested:0,processing:0,completed:0,unread:0,delivery_payment:0};
    for(const x of rows){
      const s=opsStatus(x.normalized_status);
      if(s==='REQUESTED')counts.requested++;
      else if(s==='PROCESSING')counts.processing++;
      else if(s==='COMPLETED')counts.completed++;
      counts.unread += Number(x.unread_count||0);
      if(['DELIVERY','PAYMENT'].includes(opsStatus(x.cs_type)))counts.delivery_payment++;
    }
    res.json({ok:true,version:'GM_AUTO_ORDER_OPERATIONS_API_V001',data:{total:rows.length,counts,rows}});
  }catch(e){
    console.error('[GM_AUTO_ORDER_CS_LIST_FAIL_V001]',String(e&&e.stack||e));
    res.status(500).json({ok:false,error:'cs list failed',detail:String(e&&e.message||e)});
  }
});

module.exports = router;
