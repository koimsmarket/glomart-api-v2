'use strict';

/*
 * GM_AUTO_ORDER_CONTROL_TOWER_SERVICE_V006_GMKR_TO_CPKR
 *
 * Source of truth:
 *   gm_order + gm_order_item
 *
 * Control tower:
 *   gm_auto_order + gm_auto_order_item + gm_auto_order_work
 *
 * Rules:
 * - GMKR/internal items ALSO create auto-order work.
 *   Until suppliers are directly registered, GMKR is treated as an order destination
 *   and remains in the same control tower flow as CPKR/ALKR.
 * - One auto_order row per order_no + order destination (GMKR/CPKR/ALKR).
 * - New work starts WAIT_PAYMENT unless the order is already paid.
 * - A later sync promotes WAIT_PAYMENT -> READY after payment confirmation.
 * - Existing work that already started/finished is never reset by reconciliation.
 */

function clean(v){
  return String(v == null ? '' : v).trim();
}
function upper(v){ return clean(v).toUpperCase(); }
function num(v){
  const n = Number(String(v == null ? '' : v).replace(/,/g,''));
  return Number.isFinite(n) ? n : 0;
}
function int(v, def){
  const n = Number.parseInt(String(v == null ? '' : v),10);
  return Number.isFinite(n) ? n : (def == null ? 0 : def);
}
function sourceMall(row){
  const direct = upper(row && (row.source_mall || row.mall_code || row.source_code));
  if(['GMKR','CPKR','ALKR'].includes(direct)) return direct;

  const uid = upper(row && (row.source_uid || row.product_uid));
  if(uid.startsWith('GMKR_')) return 'GMKR';
  if(uid.startsWith('CPKR_')) return 'CPKR';
  if(uid.startsWith('ALKR_')) return 'ALKR';

  const url = clean(row && (row.product_url || row.source_url || row.url)).toLowerCase();
  if(url.includes('coupang.com') || url.includes('link.coupang.com')) return 'CPKR';
  if(url.includes('aliexpress.com')) return 'ALKR';
  return '';
}
function isPaid(status){
  const s = upper(status).replace(/[\s-]+/g,'_');
  return [
    'PAID','PAYMENT_COMPLETE','PAYMENT_COMPLETED','COMPLETED',
    'COMPLETE','DONE','SUCCESS','SETTLED'
  ].includes(s);
}
function autoOrderNo(orderNo, mall){
  return clean(orderNo) + ':' + upper(mall);
}
function stripIdentityPrefix(value){
  return clean(value).replace(/^(CPKR|GMKR|CAFE24)_/i,'');
}
function parseCpkrUrl(value){
  const raw=clean(value);
  if(!raw) return null;
  try{
    const u=new URL(raw);
    const m=u.pathname.match(/\/vp\/products\/(\d+)/i);
    const productId=m&&m[1]||'';
    const itemId=clean(u.searchParams.get('itemId'));
    const vendorItemId=clean(u.searchParams.get('vendorItemId'));
    if(productId&&itemId&&vendorItemId) return {productId,itemId,vendorItemId};
  }catch(_e){}
  return null;
}
function parseCpkrIdentity(row){
  const src=row||{};
  const candidates=[
    src.pi_ii_vi,src.source_uid,src.product_uid,
    [src.product_id,src.item_id,src.vendor_item_id].filter(Boolean).join('_')
  ];
  for(const candidate of candidates){
    const normalized=stripIdentityPrefix(candidate);
    const m=normalized.match(/^(\d+)_(\d+)_(\d+)$/);
    if(m) return {ok:true,uid:normalized,product_id:m[1],item_id:m[2],vendor_item_id:m[3]};
  }
  for(const candidate of [src.product_url,src.source_url,src.url]){
    const ids=parseCpkrUrl(candidate);
    if(ids) return {ok:true,uid:[ids.productId,ids.itemId,ids.vendorItemId].join('_'),product_id:ids.productId,item_id:ids.itemId,vendor_item_id:ids.vendorItemId};
  }
  return {ok:false,uid:''};
}
async function resolvePurchaseIdentity(client,row,mall){
  if(upper(mall)!=='CPKR') return {pi_ii_vi:clean(row.pi_ii_vi),source_uid:clean(row.source_uid||row.product_uid),source:'direct'};

  let parsed=parseCpkrIdentity(row);
  if(parsed.ok) return {pi_ii_vi:parsed.uid,source_uid:'CPKR_'+parsed.uid,source:'gm_order_item'};

  const keys=[row.source_uid,row.product_uid,row.pi_ii_vi].map(clean).filter(Boolean);
  const full=[...new Set(keys)];
  const stripped=[...new Set(keys.map(stripIdentityPrefix).filter(Boolean))];
  if(full.length||stripped.length){
    const product=(await client.query(`
      SELECT *
        FROM gm_product
       WHERE product_uid = ANY($1::text[])
          OR source_uid = ANY($1::text[])
          OR pi_ii_vi = ANY($2::text[])
          OR internal_product_code = ANY($2::text[])
       ORDER BY
         CASE WHEN source_uid = ANY($1::text[]) THEN 0
              WHEN product_uid = ANY($1::text[]) THEN 1
              WHEN pi_ii_vi = ANY($2::text[]) THEN 2
              ELSE 3 END,
         updated_at DESC NULLS LAST
       LIMIT 1
    `,[full,stripped])).rows[0];
    parsed=parseCpkrIdentity(product);
    if(parsed.ok) return {pi_ii_vi:parsed.uid,source_uid:'CPKR_'+parsed.uid,source:'gm_product_link'};
  }
  return {pi_ii_vi:clean(row.pi_ii_vi),source_uid:clean(row.source_uid||row.product_uid),source:'unresolved'};
}
function normalizeTaxType(v){
  const s=upper(v);
  if(!s) return '';
  if(s==='TAXABLE'||s==='TAX'||s==='과세'||/부가세\s*포함|VAT\s*INCLUDED/i.test(s)) return 'TAXABLE';
  if(s==='EXEMPT'||s==='면세'||/면세/.test(s)) return 'EXEMPT';
  if(s==='ZERO'||s==='ZERO_RATED'||s==='영세'||/영세/.test(s)) return 'ZERO';
  return '';
}
function splitTaxIncludedAmount(total,taxType){
  const gross=Number(total);
  const type=normalizeTaxType(taxType);
  if(!Number.isFinite(gross)||gross<0||!type) return {supply_amount:null,vat_amount:null};
  const won=Math.round(gross);
  if(type==='EXEMPT'||type==='ZERO') return {supply_amount:won,vat_amount:0};
  const supply=Math.ceil((won*10)/11);
  return {supply_amount:supply,vat_amount:won-supply};
}
function purchaseGross(row){
  const qty=Math.max(1,int(row&&row.quantity,1));
  const unit=num(row&&(row.final_supply_price||row.mall_sale_price));
  return unit>0?Math.round(unit*qty):null;
}
function groupTaxTotals(items){
  let supply=0,vat=0,known=0;
  for(const row of items||[]){
    const type=normalizeTaxType(row&&row.tax_type);
    const gross=purchaseGross(row);
    const split=splitTaxIncludedAmount(gross,type);
    if(type&&split.supply_amount!==null&&split.vat_amount!==null){
      known++; supply+=split.supply_amount; vat+=split.vat_amount;
    }
  }
  const total=(items||[]).length;
  return {complete:total>0&&known===total,supply_amount:(total>0&&known===total)?supply:null,vat_amount:(total>0&&known===total)?vat:null,known_count:known,total_count:total};
}

function itemPrice(row){
  const qty = Math.max(1,int(row.quantity,1));
  const explicit = num(row.product_amount || row.total_price || row.line_amount);
  if(explicit > 0) return explicit;
  const unit = num(
    row.final_supply_price ||
    row.mall_sale_price ||
    row.customer_order_price ||
    row.final_supply_price ||
    row.final_price
  );
  return unit * qty;
}

async function tableExists(pool, name){
  const r = await pool.query(`
    SELECT EXISTS(
      SELECT 1 FROM information_schema.tables
      WHERE table_schema='public' AND table_name=$1
    ) AS ok
  `,[name]);
  return !!(r.rows[0] && r.rows[0].ok);
}

async function ensureTables(pool){
  const names = ['gm_order','gm_order_item','gm_auto_order','gm_auto_order_item','gm_auto_order_work'];
  const out = {};
  for(const name of names) out[name] = await tableExists(pool,name);
  const missing = names.filter(n=>!out[n]);
  if(missing.length) throw new Error('missing control tower tables: ' + missing.join(','));
  return out;
}

async function loadOrder(pool, orderNo){
  const o = await pool.query(`SELECT * FROM gm_order WHERE order_no=$1 LIMIT 1`,[orderNo]);
  if(!o.rows.length) return null;

  const items = await pool.query(
    `SELECT * FROM gm_order_item WHERE order_no=$1 ORDER BY created_at ASC NULLS LAST, pi_ii_vi ASC NULLS LAST`,
    [orderNo]
  ).catch(()=>pool.query(`SELECT * FROM gm_order_item WHERE order_no=$1`,[orderNo]));

  return { order:o.rows[0], items:items.rows || [] };
}

function executionMall(row){
  const source = sourceMall(row);
  if(source === 'GMKR') return 'CPKR';
  if(source === 'CPKR' || source === 'ALKR') return source;

  const url = clean(row && (row.product_url || row.source_url || row.url)).toLowerCase();
  if(url.includes('coupang.com') || url.includes('link.coupang.com')) return 'CPKR';
  if(url.includes('aliexpress.com')) return 'ALKR';

  return 'CPKR';
}

function groupOrderTargets(items, order){
  const groups = new Map();
  for(const row of items || []){
    const mall = executionMall(row);
    if(!groups.has(mall)) groups.set(mall,[]);
    groups.get(mall).push(row);
  }
  return groups;
}

async function existingWork(client, aoNo){
  const r = await client.query(`
    SELECT *
    FROM gm_auto_order_work
    WHERE auto_order_no=$1 AND work_type='ORDER'
    ORDER BY work_id DESC
    LIMIT 1
  `,[aoNo]);
  return r.rows[0] || null;
}

// Apply once per pool. A busy database can retry on the next sync.
const urlReady=new WeakMap();
function ensureDispatchUrl(pool){
  if(!urlReady.has(pool))urlReady.set(pool,(async()=>{
    const col=await pool.query("SELECT 1 FROM pg_attribute WHERE attrelid='gm_auto_order_item'::regclass AND attname='product_url' AND NOT attisdropped");
    if(col.rows.length)return;
    const sql=require('fs').readFileSync(require('path').join(__dirname,'../../migrations/165_dispatch_product_url.sql'),'utf8');
    await pool.query(sql);
  })().catch(e=>{urlReady.delete(pool);throw e;}));
  return urlReady.get(pool);
}
async function ingestOrder(pool, orderNo, meta){
  const loaded = await loadOrder(pool,orderNo);
  if(!loaded) return { order_no:orderNo, created:0, works:0, reason:'order_not_found' };

  await ensureDispatchUrl(pool);
  const order = loaded.order;
  const groups = groupOrderTargets(loaded.items, order);
  if(!groups.size){
    return { order_no:orderNo, created:0, works:0, skipped_unroutable:true, reason:'no_order_target' };
  }

  const paid = isPaid(order.payment_status);
  const workTarget = paid ? 'READY' : 'WAIT_PAYMENT';
  const client = await pool.connect();

  let autoOrders = 0;
  let works = 0;
  let itemsWritten = 0;

  try{
    await client.query('BEGIN');
    // Serialize sync against manual claims and freeze the item list after handoff.
    await client.query('SELECT order_no FROM gm_order WHERE order_no=$1 FOR UPDATE',[orderNo]);

    const targetMalls = [...groups.keys()];
    const stale = await client.query(`
      SELECT a.auto_order_no
      FROM gm_auto_order a
      WHERE a.order_no=$1
        AND NOT (a.mall_code = ANY($2::text[]))
        AND NOT EXISTS (
          SELECT 1 FROM gm_auto_order_work w
          WHERE w.auto_order_no=a.auto_order_no
            AND upper(COALESCE(w.work_status,'')) NOT IN ('WAIT_PAYMENT','READY','PENDING')
        )
    `,[clean(orderNo),targetMalls]);

    for(const row of stale.rows){
      await client.query(`DELETE FROM gm_auto_order_log WHERE auto_order_no=$1`,[row.auto_order_no]);
      await client.query(`DELETE FROM gm_auto_order_work WHERE auto_order_no=$1`,[row.auto_order_no]);
      await client.query(`DELETE FROM gm_auto_order_item WHERE auto_order_no=$1`,[row.auto_order_no]);
      await client.query(`DELETE FROM gm_auto_order WHERE auto_order_no=$1`,[row.auto_order_no]);
      console.log('[GM_AUTO_ORDER_STALE_TARGET_REMOVED_V001]',JSON.stringify({
        order_no:clean(orderNo),auto_order_no:row.auto_order_no,replacement_malls:targetMalls
      }));
    }

    for(const [mall, items] of groups.entries()){
      const aoNo = autoOrderNo(orderNo,mall);
      const previousWork = await existingWork(client,aoNo);
      const protectedWork = previousWork && !['WAIT_PAYMENT','READY','PENDING'].includes(upper(previousWork.work_status));

      if(protectedWork) continue;
      const productTotal = items.reduce((sum,row)=>sum+itemPrice(row),0);
      const taxTotals = groupTaxTotals(items);
      const itemDelivery = items.reduce((sum,row)=>sum + num(row.delivery_fee || row.total_delivery_fee),0);
      const singleMall = groups.size === 1;
      const deliveryFee = itemDelivery > 0
        ? itemDelivery
        : (singleMall ? num(order.total_delivery_fee) : 0);
      const extraFee = singleMall ? num(order.extra_area_delivery_fee) : 0;
      const actualPayment = singleMall
        ? num(order.actual_payment_amount || order.total_payment_price)
        : productTotal + deliveryFee + extraFee;

      await client.query(`
        INSERT INTO gm_auto_order (
          auto_order_no,order_no,ordered_at,member_id,mall_code,mode,
          received_item_count,ordered_item_count,
          order_status,process_status,
          total_product_price,total_delivery_fee,extra_area_delivery_fee,
          actual_payment_amount,supply_amount,vat_amount,payment_method,payment_completed_at,
          created_at,updated_at
        ) VALUES (
          $1,$2,COALESCE($3::date,CURRENT_DATE),$4,$5,'SEMI_AUTO',
          $6,0,'NOT_ORDERED',$7,
          $8,$9,$10,$11,$12,$13,$14,
          CASE WHEN $15::boolean THEN COALESCE($16::timestamp,now()) ELSE NULL END,
          now(),now()
        )
        ON CONFLICT (auto_order_no) DO UPDATE SET
          member_id=EXCLUDED.member_id,
          received_item_count=EXCLUDED.received_item_count,
          total_product_price=EXCLUDED.total_product_price,
          total_delivery_fee=EXCLUDED.total_delivery_fee,
          extra_area_delivery_fee=EXCLUDED.extra_area_delivery_fee,
          actual_payment_amount=EXCLUDED.actual_payment_amount,
          supply_amount=EXCLUDED.supply_amount,
          vat_amount=EXCLUDED.vat_amount,
          payment_method=EXCLUDED.payment_method,
          payment_completed_at=CASE
            WHEN gm_auto_order.payment_completed_at IS NOT NULL THEN gm_auto_order.payment_completed_at
            ELSE EXCLUDED.payment_completed_at
          END,
          process_status=CASE
            WHEN gm_auto_order.process_status IN ('COMPLETED','RUNNING','ORDERED','FAILED')
              THEN gm_auto_order.process_status
            ELSE EXCLUDED.process_status
          END,
          updated_at=now()
      `,[
        aoNo,
        clean(orderNo),
        order.ordered_at || order.created_at || null,
        clean(order.member_id || order.guest_key || 'GUEST'),
        mall,
        items.length,
        workTarget,
        productTotal,
        deliveryFee,
        extraFee,
        actualPayment,
        taxTotals.supply_amount,
        taxTotals.vat_amount,
        clean(order.payment_method || order.payment_method_display),
        paid,
        order.payment_completed_at || order.updated_at || null
      ]);
      autoOrders += 1;

      if(!protectedWork){
        // Before execution starts, item snapshot may safely follow gm_order_item.
        await client.query(`DELETE FROM gm_auto_order_item WHERE auto_order_no=$1`,[aoNo]);
        for(const row of items){
          const qty = Math.max(1,int(row.quantity,1));
          const identity = await resolvePurchaseIdentity(client,row,mall);
          const itemTaxType = normalizeTaxType(row.tax_type);
          const itemTax = splitTaxIncludedAmount(purchaseGross(row), itemTaxType);
          await client.query(`
            INSERT INTO gm_auto_order_item (
              auto_order_no,order_no,pi_ii_vi,mall_code,source_uid,product_url,original_line,
              product_name,option_name,option_value,
              quantity,ordered_quantity,mall_sale_price,product_amount,
              tax_type,supply_amount,vat_amount,
              item_order_status,process_status,created_at,updated_at
            ) VALUES (
              $1,$2,$3,$4,$5,$16,$17,$6,$7,$8,$9,0,$10,$11,$12,$13,$14,
              'NOT_ORDERED',$15,now(),now()
            )
          `,[
            aoNo,
            clean(orderNo),
            identity.pi_ii_vi,
            mall,
            identity.source_uid,
            clean(row.product_name),
            clean(row.option_name),
            clean(row.option_value),
            qty,
            num(row.mall_sale_price || row.final_supply_price || row.customer_order_price),
            itemPrice(row),
            itemTaxType || null,
            itemTax.supply_amount,
            itemTax.vat_amount,
            workTarget,
            clean(row.product_url)||null,clean(row.pi_ii_vi)||null
          ]);
          itemsWritten += 1;
        }
      }

      if(!previousWork){
        await client.query(`
          INSERT INTO gm_auto_order_work (
            auto_order_no,work_type,work_status,priority,requested_at,created_at,updated_at
          ) VALUES ($1,'ORDER',$2,100,now(),now(),now())
        `,[aoNo,workTarget]);
        works += 1;
      }else if(['WAIT_PAYMENT','READY','PENDING'].includes(upper(previousWork.work_status))){
        await client.query(`
          UPDATE gm_auto_order_work
          SET work_status=$2,updated_at=now()
          WHERE work_id=$1
        `,[previousWork.work_id,workTarget]);
      }

      await client.query(`
        INSERT INTO gm_auto_order_log (
          auto_order_no,work_id,action_type,status_before,status_after,message,detail_json,created_at
        )
        SELECT
          $1,
          w.work_id,
          'CONTROL_TOWER_SYNC',
          NULL,
          w.work_status,
          $2,
          $3::jsonb,
          now()
        FROM gm_auto_order_work w
        WHERE w.auto_order_no=$1 AND w.work_type='ORDER'
        ORDER BY w.work_id DESC
        LIMIT 1
      `,[
        aoNo,
        'gm_order -> control tower sync',
        JSON.stringify({ source:meta && meta.source || 'reconcile', payment_status:order.payment_status || '', mall, identity_reconcile:'V007' })
      ]).catch(()=>{});
    }

    await client.query('COMMIT');
    return {
      order_no:orderNo,
      order_targets:[...groups.keys()],
      external_malls:[...groups.keys()],
      auto_orders:autoOrders,
      works,
      items:itemsWritten,
      paid,
      target_status:workTarget
    };
  }catch(e){
    await client.query('ROLLBACK').catch(()=>{});
    throw e;
  }finally{
    client.release();
  }
}

async function syncRecentOrders(pool, opts){
  await ensureTables(pool);
  opts = opts || {};
  const limit = Math.max(1,Math.min(1000,int(opts.limit,200)));

  const r = await pool.query(`
    SELECT order_no,ordered_at,created_at
    FROM gm_order
    ORDER BY COALESCE(ordered_at,created_at) DESC NULLS LAST, order_no DESC
    LIMIT $1
  `,[limit]);

  const result = {
    scanned:r.rows.length,
    actionable_orders:0,
    external_orders:0,
    auto_orders:0,
    works:0,
    items:0,
    wait_payment:0,
    ready:0,
    skipped_internal:0,
    skipped_unroutable:0,
    errors:[]
  };

  for(const row of r.rows){
    try{
      const one = await ingestOrder(pool,row.order_no,{ source:'control-tower-reconcile' });
      if(one.skipped_unroutable){
        result.skipped_unroutable += 1;
        continue;
      }
      if(one.auto_orders){
        result.actionable_orders += 1;
        if((one.external_malls || []).some(m => m !== 'GMKR')) result.external_orders += 1;
        result.auto_orders += one.auto_orders || 0;
        result.works += one.works || 0;
        result.items += one.items || 0;
        if(one.target_status === 'READY') result.ready += one.auto_orders || 0;
        else result.wait_payment += one.auto_orders || 0;
      }
    }catch(e){
      result.errors.push({ order_no:row.order_no, error:String(e && e.message || e) });
    }
  }
  return result;
}

async function listControlTower(pool, opts){
  await ensureTables(pool);
  opts = opts || {};
  const q = clean(opts.q);
  const workStatus = upper(opts.work_status);
  const mallCode = upper(opts.mall_code);
  const limit = Math.max(1,Math.min(500,int(opts.limit,200)));
  const offset = Math.max(0,int(opts.offset,0));

  const where = [];
  const params = [];
  const add = v => { params.push(v); return '$'+params.length; };

  if(q){
    const p = add('%'+q+'%');
    where.push(`(
      a.order_no ILIKE ${p}
      OR a.auto_order_no ILIKE ${p}
      OR a.member_id ILIKE ${p}
    )`);
  }
  if(workStatus){
    const p = add(workStatus);
    where.push(`upper(COALESCE(w.work_status,''))=${p}`);
  }
  if(mallCode){
    const p = add(mallCode);
    where.push(`upper(COALESCE(a.mall_code,''))=${p}`);
  }
  const whereSql = where.length ? 'WHERE '+where.join(' AND ') : '';

  const count = await pool.query(`
    SELECT COUNT(*)::int AS total
    FROM gm_auto_order a
    LEFT JOIN LATERAL (
      SELECT *
      FROM gm_auto_order_work x
      WHERE x.auto_order_no=a.auto_order_no AND x.work_type='ORDER'
      ORDER BY x.work_id DESC
      LIMIT 1
    ) w ON TRUE
    ${whereSql}
  `,params);

  const lp = add(limit);
  const op = add(offset);

  const list = await pool.query(`
    SELECT
      a.auto_order_no,
      a.order_no,
      a.ordered_at,
      a.member_id,
      a.mall_code,
      a.mode,
      a.received_item_count,
      a.ordered_item_count,
      a.order_status,
      a.process_status,
      a.total_product_price,
      a.total_delivery_fee,
      a.extra_area_delivery_fee,
      a.actual_payment_amount,
      a.payment_method,
      a.payment_completed_at,
      a.mall_order_no,
      a.last_error_code,
      a.last_error_message,
      w.work_id,
      w.work_type,
      w.work_status,
      w.priority,
      coalesce(j.member_id,w.admin_id) AS admin_id,j.cost AS supplier_cost,ct.taxable AS receipt_supply,ct.non_taxable AS receipt_non_taxable,ct.vat AS receipt_vat,j.state AS dispatch_state,prep.note AS preparation,
      coalesce(j.shop,d.shop) AS assigned_shop,r.payer_shop,r.confirmed_at AS payer_confirmed_at,
      coalesce(r.sales_shop,t.shop) AS sales_shop,
      w.mall_account_id,
      w.lock_admin_id,
      w.lock_mall_account_id,
      w.lock_at,
      w.lock_expires_at,
      w.requested_at,
      w.started_at,
      w.completed_at,
      COALESCE(i.product_names,'') AS product_names
    FROM gm_auto_order a
    LEFT JOIN LATERAL (
      SELECT *
      FROM gm_auto_order_work x
      WHERE x.auto_order_no=a.auto_order_no AND x.work_type='ORDER'
      ORDER BY x.work_id DESC
      LIMIT 1
    ) w ON TRUE
    LEFT JOIN gm_dispatch_assignment d ON d.work_id=w.work_id
    LEFT JOIN gm_dispatch_job j ON j.work_id=w.work_id AND j.state<>'RELEASED'
    LEFT JOIN gm_dispatch_auto prep ON prep.job_id=j.id
    LEFT JOIN gm_dispatch_result r ON r.job_id=j.id
    LEFT JOIN gm_dispatch_card_tax ct ON ct.job_id=j.id AND ct.vendor_no=j.vendor_no AND ct.total=j.cost
    LEFT JOIN gm_order_shop_attribution t ON t.order_no=a.order_no
    LEFT JOIN LATERAL (
      SELECT string_agg(NULLIF(product_name,''),' / ' ORDER BY auto_order_item_id) AS product_names
      FROM gm_auto_order_item ai
      WHERE ai.auto_order_no=a.auto_order_no
    ) i ON TRUE
    ${whereSql}
    ORDER BY
      CASE upper(COALESCE(w.work_status,''))
        WHEN 'READY' THEN 1
        WHEN 'WAIT_PAYMENT' THEN 2
        WHEN 'RUNNING' THEN 3
        WHEN 'FAILED' THEN 4
        ELSE 5
      END,
      w.priority DESC NULLS LAST,
      w.requested_at ASC NULLS LAST,
      a.ordered_at DESC,
      a.auto_order_no DESC
    LIMIT ${lp} OFFSET ${op}
  `,params);

  const counts = {};
  let assignedVisible = 0;
  let unassignedVisible = 0;
  for(const row of list.rows){
    const s = upper(row.work_status || 'NONE');
    counts[s] = (counts[s] || 0) + 1;
    if(s === 'READY'){
      if(clean(row.admin_id) || clean(row.mall_account_id)) assignedVisible += 1;
      else unassignedVisible += 1;
    }
  }

  return {
    rows:list.rows || [],
    total:Number(count.rows[0] && count.rows[0].total || 0),
    limit,
    offset,
    visible_status_counts:counts,
    assigned_visible:assignedVisible,
    unassigned_visible:unassignedVisible
  };
}


async function retryFailedWork(pool, input){
  input=input||{};
  const workId=Number(input.work_id||0);
  const adminId=clean(input.admin_id)||'MANUAL';
  if(!workId) throw new Error('work_id required');

  const db=await pool.connect();
  try{
    await db.query('BEGIN');

    const before=(await db.query(
      `SELECT * FROM gm_auto_order_work WHERE work_id=$1 FOR UPDATE`,
      [workId]
    )).rows[0];

    if(!before) throw new Error('work not found: '+workId);

    const status=upper(before.work_status);

    /* Retry is intentionally idempotent.
       The control-tower list can be stale for a moment after the first click.
       If another request already restored the same work to READY/PENDING,
       do not report a false retry failure. */
    if(status==='READY' || status==='PENDING'){
      const work=(await db.query(`
        UPDATE gm_auto_order_work
        SET work_status='READY',
            lock_token=NULL,
            lock_admin_id=NULL,
            lock_mall_account_id=NULL,
            lock_at=NULL,
            lock_expires_at=NULL,
            error_code=NULL,
            error_message=NULL,
            updated_at=now()
        WHERE work_id=$1
        RETURNING *
      `,[workId])).rows[0];

      await db.query(`
        UPDATE gm_auto_order
        SET process_status='READY',
            last_error_code=NULL,
            last_error_message=NULL,
            updated_at=now()
        WHERE auto_order_no=$1
      `,[work.auto_order_no]);

      await db.query('COMMIT');

      return {
        work_id:work.work_id,
        auto_order_no:work.auto_order_no,
        work_status:work.work_status,
        already_retried:true
      };
    }

    if(status==='RUNNING' || status==='LOCKED' || status==='CLAIMED'){
      throw new Error('work is already active: '+status);
    }

    if(status!=='FAILED'){
      throw new Error('work cannot be retried from status: '+status);
    }

    const work=(await db.query(`
      UPDATE gm_auto_order_work
      SET work_status='READY',
          lock_token=NULL,
          lock_admin_id=NULL,
          lock_mall_account_id=NULL,
          lock_at=NULL,
          lock_expires_at=NULL,
          started_at=NULL,
          completed_at=NULL,
          error_code=NULL,
          error_message=NULL,
          updated_at=now()
      WHERE work_id=$1
      RETURNING *
    `,[workId])).rows[0];

    await db.query(`
      UPDATE gm_auto_order
      SET process_status='READY',
          last_error_code=NULL,
          last_error_message=NULL,
          updated_at=now()
      WHERE auto_order_no=$1
    `,[work.auto_order_no]);

    await db.query(`
      INSERT INTO gm_auto_order_log(
        auto_order_no,work_id,action_type,status_before,status_after,
        admin_id,mall_account_id,message,detail_json,created_at
      ) VALUES(
        $1,$2,'MANUAL_RETRY_FAILED',$3,'READY',$4,$5,$6,$7::jsonb,now()
      )
    `,[
      work.auto_order_no,
      work.work_id,
      before.work_status,
      adminId,
      work.mall_account_id||null,
      'FAILED work reset to READY from control tower',
      JSON.stringify({
        previous_error_code:before.error_code||'',
        previous_error_message:before.error_message||''
      })
    ]);

    await db.query('COMMIT');

    return {
      work_id:work.work_id,
      auto_order_no:work.auto_order_no,
      work_status:work.work_status,
      already_retried:false
    };

  }catch(e){
    await db.query('ROLLBACK').catch(()=>{});
    throw e;
  }finally{
    db.release();
  }
}

module.exports = {
  VERSION:'GM_AUTO_ORDER_CONTROL_TOWER_SERVICE_V006',
  ensureDispatchUrl,
  ingestOrder,
  syncRecentOrders,
  listControlTower,
  retryFailedWork,
  isPaid
};
