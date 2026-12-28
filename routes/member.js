/*
===============================================================================
GLOMART MEMBER SERVER POLICY: LOGIN / JOIN / MODIFY / RECOMMENDER
===============================================================================
1. Cafe24 is the login/session authority. This route stores and enriches Glomart
   member data but must not be treated as the sole source of login truth.
2. Join/modify upsert must preserve existing nonblank values when a client omits
   fields. Invalid or blank device_lang must never erase the previous value.
3. Modify email duplicate checking excludes the current member.
4. Recommender is immutable after first successful registration.
5. Late recommender attachment allows any number of existing descendants in
   levels 1 through 3. If even one descendant exists at level 4 or 5, attachment
   is blocked. This bounded policy keeps verification load predictable while
   preventing a deeper level-6-or-below candidate from escaping the five-level
   cycle inspection range. Both the former '100 descendants' threshold and the
   temporary 'any level 1-5 descendant blocks' rule are discarded.
6. Direct self, mutual recommendation, and candidate-within-downline cycle checks
   remain as independent defenses.
7. Member synchronization must not auto-create/update gm_member_address. Address
   writes belong only to the dedicated address API.
===============================================================================
*/

const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const {pickPasswordPlain,hashPasswordIfPresent,gmVerifyHash}=require('./GM_MEMBER_PASSWORD');
const {issue:gmIssueMemberAccess}=require('./gm_member_access_guard');
function db(req){ return req.app.locals.db || req.app.locals.pool; }
function s(v,d=''){ return v===undefined||v===null ? d : String(v).trim(); }
function yn(v){ return String(v || '').toUpperCase() === 'Y' || v === true ? 'Y' : 'N'; }
function validDeviceLang(v){
  const x=s(v);
  if(!x || /^(und|unknown|null|undefined|false)$/i.test(x) || x.length>35) return '';
  return /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(x) ? x : '';
}
function validFcmToken(v){
  const x=s(v);
  if(!x || x.length<20 || x.length>4096 || /\s/.test(x)) return '';
  return x;
}
function validDeviceType(v){
  const x=s(v).toUpperCase();
  return /^(PHONE|TABLET|ANDROID|IOS|WEB)$/.test(x) ? x : 'ANDROID';
}
function id(prefix){ return `${prefix}${Date.now()}${Math.random().toString(36).slice(2,8)}`; }
function pick(b, names, d=''){
  for(const n of names){ if(b[n] !== undefined && b[n] !== null && String(b[n]).trim() !== '') return s(b[n]); }
  return d;
}

function redactMember(row){
  if(!row) return row;
  const x = Object.assign({}, row);
  delete x.cafe24_raw_json;
  delete x.password_hash;
  delete x.password_algo;
  delete x.password_updated_at;
  delete x.password_migrated;
  return x;
}
function redactMembers(rows){ return Array.isArray(rows) ? rows.map(redactMember) : rows; }
function fullAddress(zip, a1, a2, old){
  const first = [zip ? `[${zip}]` : '', a1, a2].filter(Boolean).join(' ').trim();
  return old ? `${first} (${old})`.trim() : first;
}
function memberPayload(b){
  const zipcode = pick(b, ['default_zipcode','zipcode','receiver_zipcode','postcode','zip_code']);
  const address1 = pick(b, ['default_address1','address1','road_address','receiver_address1','addr1']);
  const address2 = pick(b, ['default_address2','address2','detail_address','receiver_address2','addr2']);
  const oldAddress = pick(b, ['default_address_old','address_old','jibun_address','old_address']);
  const addressFull = pick(b, ['default_address_full','address_full','receiver_address_full'], fullAddress(zipcode, address1, address2, oldAddress));
  return {
    member_id: pick(b, ['member_id','memberId','id']),
    cafe24_member_id: pick(b, ['cafe24_member_id','cafe24MemberId']),
    member_name: pick(b, ['member_name','memberName','name']),
    member_name_en: pick(b, ['member_name_en','memberNameEn','name_en']),
    email: pick(b, ['email','member_email']),
    phone: pick(b, ['phone','mobile','cellphone','member_phone']),
    country_code: pick(b, ['country_code','countryCode','country']),
    nationality: pick(b, ['nationality','citizenship']),
    language_code: pick(b, ['language_code','languageCode','lang'],'ko'),
    cs_language: pick(b, ['cs_language','csLanguage','cs_lang','csLang','language_code','languageCode','lang'],'ko'),
    device_lang: validDeviceLang(pick(b, ['device_lang','deviceLang','device_language','deviceLanguage'])),
    recommender_id: pick(b, ['recommender_id','recommenderId','referrer_id','reco_id','recoId']),
    member_grade: pick(b, ['member_grade','memberGrade']),
    member_status: pick(b, ['member_status','memberStatus'],'active'),
    refund_bank_name: pick(b, ['refund_bank_name','refundBankName','bank_name']),
    refund_account_no: pick(b, ['refund_account_no','refundAccountNo','account_no']),
    refund_account_holder: pick(b, ['refund_account_holder','refundAccountHolder','account_holder']),
    default_receiver_name: pick(b, ['default_receiver_name','receiver_name','receiverName'], pick(b, ['member_name','name'])),
    default_receiver_phone: pick(b, ['default_receiver_phone','receiver_phone','receiver_tel','receiverPhone','tel','phone1']),
    default_receiver_mobile: pick(b, ['default_receiver_mobile','receiver_mobile','receiver_cellphone','receiverMobile','mobile','cellphone'], pick(b, ['phone','member_phone'])),
    default_zipcode: zipcode,
    default_address1: address1,
    default_address2: address2,
    default_address_old: oldAddress,
    default_address_full: addressFull,
    default_sido: pick(b, ['default_sido','sido']),
    default_sigungu: pick(b, ['default_sigungu','sigungu']),
    default_eup_myeon_dong: pick(b, ['default_eup_myeon_dong','eup_myeon_dong','dong']),
    customs_clearance_code: pick(b, ['customs_clearance_code','customsClearanceCode','pccc']),
    delivery_memo: pick(b, ['delivery_memo','deliveryMemo','default_delivery_memo','defaultDeliveryMemo'])
  };
}

function addressFingerprint(a){
  a = a || {};
  const key = [a.member_id, a.receiver_name, a.receiver_mobile || a.receiver_phone, a.zipcode, a.address1, a.address2].map(x=>s(x).toLowerCase()).join('|');
  return crypto.createHash('sha1').update(key).digest('hex').slice(0,24);
}
function stableAddressId(a, memberId){
  const given = s(a && (a.address_id || a.addressId || a.id || a.ma_idx));
  if(given) return given;
  const x = Object.assign({}, a || {}, { member_id: memberId });
  return `CAF24_${memberId}_${addressFingerprint(x)}`;
}
function addressPayload(b, memberId){
  const zipcode = pick(b, ['zipcode','default_zipcode','receiver_zipcode','postcode','zip_code']);
  const address1 = pick(b, ['address1','default_address1','road_address','receiver_address1','addr1']);
  const address2 = pick(b, ['address2','default_address2','detail_address','receiver_address2','addr2']);
  const oldAddress = pick(b, ['address_old','default_address_old','jibun_address','old_address']);
  const addressFull = pick(b, ['address_full','default_address_full','receiver_address_full'], fullAddress(zipcode, address1, address2, oldAddress));
  return {
    address_id: stableAddressId(b, memberId),
    member_id: memberId,
    address_name: pick(b, ['address_name','addressName'],'기본배송지'),
    receiver_name: pick(b, ['receiver_name','default_receiver_name','receiverName']),
    receiver_phone: pick(b, ['receiver_phone','receiver_tel','default_receiver_phone','receiverPhone','tel','phone1']),
    receiver_mobile: pick(b, ['receiver_mobile','receiver_cellphone','default_receiver_mobile','receiverMobile','mobile','cellphone'], pick(b, ['default_receiver_phone'])),
    zipcode,
    address1,
    address2,
    address_old: oldAddress,
    address_full: addressFull,
    sido: pick(b, ['sido','default_sido']),
    sigungu: pick(b, ['sigungu','default_sigungu']),
    eup_myeon_dong: pick(b, ['eup_myeon_dong','default_eup_myeon_dong','dong']),
    customs_clearance_code: pick(b, ['customs_clearance_code','customsClearanceCode','pccc']),
    delivery_memo: pick(b, ['delivery_memo','deliveryMemo','default_delivery_memo','defaultDeliveryMemo']),
    is_default: yn(b.is_default === undefined ? 'Y' : b.is_default)
  };
}


async function canonicalMember(client, value){
  const v=s(value); if(!v) return null;
  const r=await client.query(`SELECT member_id,cafe24_member_id,recommender_id,created_at
    FROM gm_member
    WHERE LOWER(COALESCE(member_id,''))=LOWER($1)
       OR LOWER(COALESCE(cafe24_member_id,''))=LOWER($1)
    ORDER BY CASE WHEN LOWER(COALESCE(member_id,''))=LOWER($1) THEN 0 ELSE 1 END
    LIMIT 1`,[v]);
  return r.rows[0] || null;
}
async function validateRecommenderAttach(client, memberId, recommenderId){
  const requested=s(recommenderId), ownerInput=s(memberId);
  if(!requested) return {ok:true,blank:true};
  const candidate=await canonicalMember(client,requested);
  if(!candidate) return {ok:false,error:'등록되지 않은 추천인입니다.'};
  const canonical=s(candidate.member_id);
  const owner=ownerInput ? await canonicalMember(client,ownerInput) : null;
  const ownerCanonical=s((owner&&owner.member_id)||ownerInput);
  if(ownerCanonical && canonical.toLowerCase()===ownerCanonical.toLowerCase()) return {ok:false,error:'본인 아이디는 추천인으로 등록할 수 없습니다.'};
  if(owner && s(owner.recommender_id)){
    if(s(owner.recommender_id).toLowerCase()===canonical.toLowerCase()) return {ok:true,recommender_id:canonical,locked:true};
    return {ok:false,error:'추천인은 최초 등록 후 변경할 수 없습니다.'};
  }
  if(ownerCanonical && s(candidate.recommender_id) && s(candidate.recommender_id).toLowerCase()===ownerCanonical.toLowerCase()){
    return {ok:false,error:'상호 추천인은 등록할 수 없습니다.'};
  }
  if(owner){
    // Late recommender attachment depth policy:
    // - Existing downline levels 1-3 are allowed regardless of member count.
    //   The recursive check is bounded and this range is acceptable for server load.
    // - If even one member already exists at level 4 or 5, block late attachment.
    //   Once level 4 exists, a deeper level-6-or-below candidate may exist outside the
    //   five-level candidate-cycle inspection range, so changing the owner's recommender
    //   can no longer be treated as safely verifiable.
    // - The old '100 total descendants' rule and the V028 'any level 1-5 member blocks'
    //   rule are both intentionally discarded.
    const deepDownline=await client.query(`WITH RECURSIVE down(member_id,path,depth) AS (
      SELECT m.member_id,ARRAY[$1::text,m.member_id::text],1
      FROM gm_member m
      WHERE LOWER(COALESCE(m.recommender_id,''))=LOWER($1)
      UNION ALL
      SELECT m.member_id,d.path||m.member_id::text,d.depth+1
      FROM gm_member m
      JOIN down d ON LOWER(COALESCE(m.recommender_id,''))=LOWER(d.member_id)
      WHERE d.depth<5 AND NOT (m.member_id::text=ANY(d.path))
    ) SELECT member_id,depth FROM down
      WHERE depth>=4
      ORDER BY depth
      LIMIT 1`,[owner.member_id]);
    if(deepDownline.rowCount){
      return {
        ok:false,
        error:'하위 4촌 이상 관계망이 이미 있어 추천인을 추가할 수 없습니다.',
        downline_exists:true,
        downline_depth:Number(deepDownline.rows[0]&&deepDownline.rows[0].depth||0)
      };
    }

    // Independent cycle defense: keep this even though the no-downline rule above
    // normally rejects first. It protects legacy/inconsistent data and future policy edits.
    const cycle=await client.query(`WITH RECURSIVE down(member_id,path,depth) AS (
      SELECT m.member_id,ARRAY[$1::text,m.member_id::text],1
      FROM gm_member m WHERE LOWER(COALESCE(m.recommender_id,''))=LOWER($1)
      UNION ALL
      SELECT m.member_id,d.path||m.member_id::text,d.depth+1
      FROM gm_member m JOIN down d ON LOWER(COALESCE(m.recommender_id,''))=LOWER(d.member_id)
      WHERE d.depth<5 AND NOT (m.member_id::text=ANY(d.path))
    ) SELECT 1 FROM down WHERE LOWER(member_id)=LOWER($2) LIMIT 1`,[owner.member_id,canonical]);
    if(cycle.rowCount) return {ok:false,error:'하위 1~5촌 회원은 추천인으로 등록할 수 없습니다.'};
  }
  return {ok:true,recommender_id:canonical};
}


router.get(['/api/gm/member/recommender/check','/api/member/recommender/check'], async (req,res)=>{
  const pool=db(req);
  if(!pool) return res.status(500).json({ok:false,valid:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const recommenderId=s(req.query.recommender_id || req.query.reco_id || req.query.id);
  const memberId=s(req.query.member_id);
  if(!recommenderId) return res.json({ok:true,valid:true,blank:true});
  try{
    const result=await validateRecommenderAttach(pool,memberId,recommenderId);
    if(!result.ok) return res.status(400).json({ok:false,valid:false,error:result.error,downline_exists:!!result.downline_exists,downline_depth:result.downline_depth||0});
    return res.json({ok:true,valid:true,recommender_id:result.recommender_id,locked:!!result.locked});
  }catch(e){
    console.error('[GM_RECOMMENDER_CHECK_ERROR]',{code:e&&e.code,message:e&&e.message});
    return res.status(500).json({ok:false,valid:false,error:'추천인 아이디를 확인하지 못했습니다.'});
  }
});


router.post(['/api/gm/member/upsert','/api/member/upsert'], async (req,res)=>{
  const pool=db(req), b=req.body||{}; if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const p=memberPayload(b); if(!p.member_id) return res.status(400).json({ok:false,error:'회원 정보가 필요합니다.'});
  // GM_MEMBER_PASSWORD_GUARD_V001: Never accept a password change from a public
  // profile upsert. A client-supplied member_id or sync_mode is not an identity proof.
  // Password enrolment/change must use a separately verified member session.
  const submittedPassword = !!pickPasswordPlain(b);
  if(submittedPassword){
    console.warn('[GM_MEMBER_PASSWORD_GUARD_V001]', JSON.stringify({stage:'BLOCK_UNVERIFIED_PROFILE_PASSWORD', sync_mode:s(b.sync_mode).slice(0,32)}));
    return res.status(403).json({ok:false,error:'PASSWORD_REQUIRES_VERIFIED_MEMBER_SESSION'});
  }
  const passwordMeta=null; // PASSWORD_V019: profile upsert cannot write password hash.
  const client=await pool.connect().catch(()=>null); if(!client) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  try{
    await client.query('BEGIN');
    const existingLookup=await canonicalMember(client,p.member_id);
    if(existingLookup) p.member_id=s(existingLookup.member_id);
    const existing=(await client.query(`SELECT member_id,recommender_id,created_at FROM gm_member WHERE member_id=$1 FOR UPDATE`,[p.member_id])).rows[0] || null;
    const isNewMember=!existing;

    // 회원수정 이메일 중복검사는 현재 회원 본인을 제외한다.
    // 기존 이메일 그대로 저장하는 경우에는 충돌로 판단하지 않는다.
    const syncMode=s(req.body&&req.body.sync_mode).toLowerCase();
    if(syncMode==='modify' && p.email){
      const emailOwner=await client.query(`SELECT member_id FROM gm_member
        WHERE LOWER(COALESCE(email,''))=LOWER($1)
          AND LOWER(COALESCE(member_id,''))<>LOWER($2)
        LIMIT 1`,[p.email,p.member_id]);
      if(emailOwner.rows[0]){
        await client.query('ROLLBACK');
        return res.status(409).json({ok:false,error:'다른 회원이 사용 중인 이메일입니다.'});
      }
    }
    let requestedRecommender=s(p.recommender_id);
    let attachRecommender=false;
    if(requestedRecommender){
      const relationValidation=await validateRecommenderAttach(client,p.member_id,requestedRecommender);
      if(!relationValidation.ok){
        await client.query('ROLLBACK');
        return res.status(400).json({ok:false,error:relationValidation.error,down_total_count:relationValidation.down_total_count});
      }
      requestedRecommender=s(relationValidation.recommender_id);
      p.recommender_id=requestedRecommender;
    }
    if(!isNewMember && requestedRecommender && !s(existing.recommender_id)){
      const enforceWindow=String(process.env.GM_RECOMMENDER_ATTACH_WINDOW_ENFORCE || 'Y').toUpperCase()==='Y';
      const windowDays=Math.max(1,Number(process.env.GM_RECOMMENDER_ATTACH_WINDOW_DAYS || 7));
      if(enforceWindow){
        const ageCheck=await client.query(`SELECT (NOW() <= $1::timestamptz + ($2::text || ' days')::interval) AS allowed`,[existing.created_at,String(windowDays)]);
        if(!(ageCheck.rows[0] && ageCheck.rows[0].allowed)){
          await client.query('ROLLBACK');
          return res.status(400).json({ok:false,error:`추천인은 가입 후 ${windowDays}일 이내에만 최초 등록할 수 있습니다.`});
        }
      }
      attachRecommender=true;
    }
    if(!isNewMember && requestedRecommender && s(existing.recommender_id) && requestedRecommender!==s(existing.recommender_id)){
      await client.query('ROLLBACK');
      return res.status(400).json({ok:false,error:'추천인은 최초 등록 후 변경할 수 없습니다.'});
    }
    // Cafe24 login repair is insert-only. Never authorize an account change
    // or grant benefits based on client-supplied session display fields.
    const repair=syncMode==='login_repair';
    if(repair && (existing || !p.member_name || p.cafe24_member_id!==p.member_id || requestedRecommender)){
      await client.query('ROLLBACK');
      return res.status(409).json({ok:false,error:'LOGIN_REPAIR_CONFLICT'});
    }
    const sql=`INSERT INTO gm_member (
      member_id,cafe24_member_id,member_name,member_name_en,email,phone,country_code,nationality,language_code,cs_language,device_lang,
      recommender_id,member_grade,member_status,refund_bank_name,refund_account_no,refund_account_holder,
      default_receiver_name,default_receiver_phone,default_receiver_mobile,default_zipcode,default_address1,default_address2,default_address_old,default_address_full,
      default_sido,default_sigungu,default_eup_myeon_dong,customs_clearance_code,delivery_memo,
      password_hash,password_algo,password_updated_at,password_migrated,recommender_updated_at,relation_calculated_yn,last_sync_at,created_at,updated_at
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,NOW(),NOW(),NOW()
    ) ON CONFLICT (member_id) DO UPDATE SET
      cafe24_member_id=COALESCE(NULLIF(EXCLUDED.cafe24_member_id,''),gm_member.cafe24_member_id),
      member_name=COALESCE(NULLIF(EXCLUDED.member_name,''),gm_member.member_name),
      member_name_en=COALESCE(NULLIF(EXCLUDED.member_name_en,''),gm_member.member_name_en),
      email=COALESCE(NULLIF(EXCLUDED.email,''),gm_member.email),
      phone=COALESCE(NULLIF(EXCLUDED.phone,''),gm_member.phone),
      country_code=COALESCE(NULLIF(EXCLUDED.country_code,''),gm_member.country_code),
      nationality=COALESCE(NULLIF(EXCLUDED.nationality,''),gm_member.nationality),
      language_code=COALESCE(NULLIF(EXCLUDED.language_code,''),gm_member.language_code),
      cs_language=COALESCE(NULLIF(EXCLUDED.cs_language,''),gm_member.cs_language),
      device_lang=COALESCE(NULLIF(EXCLUDED.device_lang,''),gm_member.device_lang),
      recommender_id=CASE WHEN COALESCE(gm_member.recommender_id,'')='' AND COALESCE(EXCLUDED.recommender_id,'')<>'' THEN EXCLUDED.recommender_id ELSE gm_member.recommender_id END,
      recommender_updated_at=CASE WHEN COALESCE(gm_member.recommender_id,'')='' AND COALESCE(EXCLUDED.recommender_id,'')<>'' THEN NOW() ELSE gm_member.recommender_updated_at END,
      relation_calculated_yn=CASE WHEN COALESCE(gm_member.recommender_id,'')='' AND COALESCE(EXCLUDED.recommender_id,'')<>'' THEN 'N' ELSE gm_member.relation_calculated_yn END,
      member_grade=COALESCE(NULLIF(EXCLUDED.member_grade,''),gm_member.member_grade),
      member_status=COALESCE(NULLIF(EXCLUDED.member_status,''),gm_member.member_status),
      refund_bank_name=COALESCE(NULLIF(EXCLUDED.refund_bank_name,''),gm_member.refund_bank_name),
      refund_account_no=COALESCE(NULLIF(EXCLUDED.refund_account_no,''),gm_member.refund_account_no),
      refund_account_holder=COALESCE(NULLIF(EXCLUDED.refund_account_holder,''),gm_member.refund_account_holder),
      default_receiver_name=COALESCE(NULLIF(EXCLUDED.default_receiver_name,''),gm_member.default_receiver_name),
      default_receiver_phone=COALESCE(NULLIF(EXCLUDED.default_receiver_phone,''),gm_member.default_receiver_phone),
      default_receiver_mobile=COALESCE(NULLIF(EXCLUDED.default_receiver_mobile,''),gm_member.default_receiver_mobile),
      default_zipcode=COALESCE(NULLIF(EXCLUDED.default_zipcode,''),gm_member.default_zipcode),
      default_address1=COALESCE(NULLIF(EXCLUDED.default_address1,''),gm_member.default_address1),
      default_address2=COALESCE(NULLIF(EXCLUDED.default_address2,''),gm_member.default_address2),
      default_address_old=COALESCE(NULLIF(EXCLUDED.default_address_old,''),gm_member.default_address_old),
      default_address_full=COALESCE(NULLIF(EXCLUDED.default_address_full,''),gm_member.default_address_full),
      default_sido=COALESCE(NULLIF(EXCLUDED.default_sido,''),gm_member.default_sido),
      default_sigungu=COALESCE(NULLIF(EXCLUDED.default_sigungu,''),gm_member.default_sigungu),
      default_eup_myeon_dong=COALESCE(NULLIF(EXCLUDED.default_eup_myeon_dong,''),gm_member.default_eup_myeon_dong),
      customs_clearance_code=COALESCE(NULLIF(EXCLUDED.customs_clearance_code,''),gm_member.customs_clearance_code),
      delivery_memo=COALESCE(NULLIF(EXCLUDED.delivery_memo,''),gm_member.delivery_memo),
      password_hash=COALESCE(EXCLUDED.password_hash,gm_member.password_hash),
      password_algo=COALESCE(NULLIF(EXCLUDED.password_algo,''),gm_member.password_algo),
      password_updated_at=COALESCE(EXCLUDED.password_updated_at,gm_member.password_updated_at),
      password_migrated=CASE WHEN EXCLUDED.password_hash IS NOT NULL THEN 'Y' ELSE gm_member.password_migrated END,
      last_sync_at=NOW(),updated_at=NOW()
    RETURNING *`;
    const vals=[p.member_id,p.cafe24_member_id,p.member_name,p.member_name_en,p.email,p.phone,p.country_code,p.nationality,p.language_code,p.cs_language,p.device_lang||null,
      p.recommender_id,p.member_grade,p.member_status,p.refund_bank_name,p.refund_account_no,p.refund_account_holder,p.default_receiver_name,p.default_receiver_phone,p.default_receiver_mobile,
      p.default_zipcode,p.default_address1,p.default_address2,p.default_address_old,p.default_address_full,p.default_sido,p.default_sigungu,p.default_eup_myeon_dong,p.customs_clearance_code,p.delivery_memo,
      passwordMeta ? passwordMeta.password_hash : null,
      passwordMeta ? passwordMeta.password_algo : null,
      passwordMeta ? passwordMeta.password_updated_at : null,
      passwordMeta ? passwordMeta.password_migrated : 'N',
      requestedRecommender ? new Date() : null,
      requestedRecommender ? 'N' : 'Y'];
    let mr;
    if(repair){
      const date=s(b.cafe24_join_date);
      const valid=/^20\d\d-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0,10)===date && Date.parse(date)<=Date.now()+9*3600000;
      mr=await client.query(`INSERT INTO gm_member
        (member_id,cafe24_member_id,member_name,language_code,cs_language,device_lang,cafe24_raw_json,last_sync_at)
        VALUES ($1,$1,$2,$3,$4,$5,$6::jsonb,NOW()) ON CONFLICT(member_id) DO NOTHING RETURNING *`,
        [p.member_id,p.member_name,p.language_code,p.cs_language,p.device_lang||'',
         valid?JSON.stringify({'회원 가입일':date}):null]);
      if(!mr.rows.length){
        await client.query('ROLLBACK');
        return res.status(409).json({ok:false,error:'LOGIN_REPAIR_CONFLICT'});
      }
    }else mr=await client.query(sql, vals);
    if(isNewMember){
      await client.query(`INSERT INTO gm_member_relation_count (member_id,calculated_yn)
        VALUES ($1,'F') ON CONFLICT (member_id) DO NOTHING`,[p.member_id]);
    }
    // 회원가입/회원수정에서 명시적으로 보낸 기본주소만 gm_member_address와 동기화한다.
    // 로그인/주문서/백그라운드 회원 동기화는 이 경로를 타지 않는다.
    let address=null;
    const syncDefaultAddress = yn(b.sync_default_address_yn || b.syncDefaultAddressYn) === 'Y';
    const hasProfileAddress = !!(p.default_zipcode && p.default_address1 && (p.default_receiver_name || p.member_name) && (p.default_receiver_mobile || p.default_receiver_phone || p.phone));
    if(!repair && syncDefaultAddress && hasProfileAddress){
      const sourceAddress=addressPayload({
        member_id:p.member_id,address_name:'기본배송지',
        receiver_name:p.default_receiver_name||p.member_name,
        receiver_phone:p.default_receiver_phone||p.phone,
        receiver_mobile:p.default_receiver_mobile||p.phone,
        zipcode:p.default_zipcode,address1:p.default_address1,address2:p.default_address2,
        address_old:p.default_address_old,address_full:p.default_address_full,
        sido:p.default_sido,sigungu:p.default_sigungu,eup_myeon_dong:p.default_eup_myeon_dong,
        customs_clearance_code:p.customs_clearance_code,delivery_memo:p.delivery_memo,is_default:'Y'
      },p.member_id);
      const currentDefault=await client.query(`SELECT address_id FROM gm_member_address WHERE member_id=$1 AND is_default='Y' ORDER BY updated_at DESC,created_at DESC LIMIT 1 FOR UPDATE`,[p.member_id]);
      let addressId=currentDefault.rows[0]&&s(currentDefault.rows[0].address_id);
      if(!addressId){
        const same=await client.query(`SELECT address_id FROM gm_member_address WHERE member_id=$1 AND COALESCE(zipcode,'')=$2 AND COALESCE(address1,'')=$3 AND COALESCE(address2,'')=$4 ORDER BY updated_at DESC LIMIT 1 FOR UPDATE`,[p.member_id,sourceAddress.zipcode,sourceAddress.address1,sourceAddress.address2]);
        addressId=same.rows[0]&&s(same.rows[0].address_id);
      }
      if(!addressId) addressId=stableAddressId(Object.assign({},sourceAddress,{address_id:''}),p.member_id);
      await client.query(`UPDATE gm_member_address SET is_default='N',updated_at=NOW() WHERE member_id=$1 AND address_id<>$2 AND is_default='Y'`,[p.member_id,addressId]);
      const ar=await client.query(`INSERT INTO gm_member_address (address_id,member_id,address_name,receiver_name,receiver_phone,receiver_mobile,zipcode,address1,address2,address_old,address_full,sido,sigungu,eup_myeon_dong,customs_clearance_code,delivery_memo,is_default,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'Y',NOW(),NOW())
        ON CONFLICT (address_id) DO UPDATE SET address_name=EXCLUDED.address_name,receiver_name=EXCLUDED.receiver_name,receiver_phone=EXCLUDED.receiver_phone,receiver_mobile=EXCLUDED.receiver_mobile,zipcode=EXCLUDED.zipcode,address1=EXCLUDED.address1,address2=EXCLUDED.address2,address_old=EXCLUDED.address_old,address_full=EXCLUDED.address_full,sido=EXCLUDED.sido,sigungu=EXCLUDED.sigungu,eup_myeon_dong=EXCLUDED.eup_myeon_dong,customs_clearance_code=EXCLUDED.customs_clearance_code,delivery_memo=EXCLUDED.delivery_memo,is_default='Y',updated_at=NOW() RETURNING *`,
        [addressId,p.member_id,'기본배송지',sourceAddress.receiver_name,sourceAddress.receiver_phone,sourceAddress.receiver_mobile,sourceAddress.zipcode,sourceAddress.address1,sourceAddress.address2,sourceAddress.address_old,sourceAddress.address_full,sourceAddress.sido,sourceAddress.sigungu,sourceAddress.eup_myeon_dong,sourceAddress.customs_clearance_code,sourceAddress.delivery_memo]);
      address=ar.rows[0]||null;
    }else if(!repair){
      const ar=await client.query(`SELECT * FROM gm_member_address WHERE member_id=$1 ORDER BY is_default DESC,last_used_at DESC NULLS LAST,updated_at DESC,created_at DESC LIMIT 1`,[p.member_id]);
      address=ar.rows[0]||null;
    }
    await client.query('COMMIT');
    res.json({ok:true,member:redactMember(mr.rows[0]),default_address:address,is_new_member:isNewMember,recommender_attach_pending:attachRecommender});
    if(isNewMember && req.app.locals.eventQueue){
      req.app.locals.eventQueue.enqueueMemberJoin(p.member_id, mr.rows[0] && mr.rows[0].recommender_id)
        .then(x=>console.log('[MEMBER_JOIN_EVENT_QUEUE]',JSON.stringify({member_id:p.member_id,result:x})))
        .catch(e=>console.error('[MEMBER_JOIN_EVENT_QUEUE_SKIP]',String(e&&e.message||e)));
    }
  }catch(e){ await client.query('ROLLBACK').catch(()=>{}); console.error('[GM_MEMBER_API_ERROR]', {code:e&&e.code, message:e&&e.message}); res.status(500).json({ok:false,error:'회원 정보를 처리하지 못했습니다. 다시 시도해 주세요.'}); }
  finally{ client.release(); }
});

/*
========================================================
GM_MEMBER DEVICE LANGUAGE POLICY
========================================================
- device_lang stores the original Android BCP-47 tag (ko-KR, vi-VN, zh-TW...).
- Join/modify/login may send it. Only a valid nonblank value updates the member row.
- null/blank/und/invalid input must never erase the previous value.
- Login-side synchronization is non-blocking; failure must not block login.
- Message language priority: device_lang -> language_code(gm_lang) -> en.
========================================================
*/
router.post(['/api/gm/member/device-language','/api/member/device-language'], async (req,res)=>{
  const pool=db(req), b=req.body||{};
  if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const memberId=pick(b,['member_id','memberId']);
  const deviceLang=validDeviceLang(pick(b,['device_lang','deviceLang','device_language','deviceLanguage']));
  if(!memberId) return res.status(400).json({ok:false,error:'회원 정보가 필요합니다.'});
  if(!deviceLang) return res.json({ok:true,skipped:true,reason:'유효한 휴대폰 언어가 없어 기존 값을 유지했습니다.'});
  try{
    const r=await pool.query(`UPDATE gm_member SET device_lang=$2,updated_at=NOW() WHERE member_id=$1 RETURNING member_id,device_lang`,[memberId,deviceLang]);
    if(!r.rowCount) return res.status(404).json({ok:false,error:'회원 정보를 찾을 수 없습니다.'});
    res.json({ok:true,member:r.rows[0]});
  }catch(e){ console.error('[GM_MEMBER_DEVICE_LANG_ERROR]',{code:e&&e.code,message:e&&e.message}); res.status(500).json({ok:false,error:'휴대폰 언어를 저장하지 못했습니다.'}); }
});

/*
========================================================
GM_MEMBER MULTI-DEVICE FCM POLICY
========================================================
- One member may own multiple rows, one row per unique fcm_token.
- fcm_token is the push delivery address; member_id alone cannot receive FCM.
- Re-registration refreshes member/device/language/last_seen and restores ACTIVE.
- Permanent FCM errors mark INVALID. Temporary errors never delete the token.
- Logout does not delete the token/member link; push consent is controlled separately.
========================================================
*/
router.post(['/api/gm/member/device/upsert','/api/member/device/upsert'], async (req,res)=>{
  const pool=db(req), b=req.body||{};
  if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const memberId=pick(b,['member_id','memberId']);
  const fcmToken=validFcmToken(pick(b,['fcm_token','fcmToken','push_token','pushToken']));
  const deviceLang=validDeviceLang(pick(b,['device_lang','deviceLang','device_language','deviceLanguage']));
  const deviceType=validDeviceType(pick(b,['device_type','deviceType','platform'],'ANDROID'));
  const pushEnabled=yn(b.push_enabled===undefined ? 'Y' : b.push_enabled);
  if(!memberId) return res.status(400).json({ok:false,error:'회원 정보가 필요합니다.'});
  if(!fcmToken) return res.status(400).json({ok:false,error:'유효한 FCM 토큰이 필요합니다.'});
  try{
    const r=await pool.query(`INSERT INTO gm_member_device (
      member_id,fcm_token,device_type,device_lang,push_enabled,token_status,
      failure_count,last_seen_at,created_at,updated_at
    ) VALUES ($1,$2,$3,$4,$5,'ACTIVE',0,NOW(),NOW(),NOW())
    ON CONFLICT (fcm_token) DO UPDATE SET
      gm_lang=CASE WHEN gm_member_device.member_id=EXCLUDED.member_id THEN gm_member_device.gm_lang END,
      push_install_hash=CASE WHEN gm_member_device.member_id=EXCLUDED.member_id THEN gm_member_device.push_install_hash END,
      member_id=EXCLUDED.member_id,
      device_type=COALESCE(NULLIF(EXCLUDED.device_type,''),gm_member_device.device_type),
      device_lang=COALESCE(NULLIF(EXCLUDED.device_lang,''),gm_member_device.device_lang),
      push_enabled=EXCLUDED.push_enabled,
      token_status='ACTIVE',
      failure_count=0,
      last_error_code='',
      last_seen_at=NOW(),
      updated_at=NOW()
    RETURNING member_id,device_type,device_lang,push_enabled,token_status,last_seen_at`,[memberId,fcmToken,deviceType,deviceLang||null,pushEnabled]);
    res.json({ok:true,device:r.rows[0]});
  }catch(e){
    console.error('[GM_MEMBER_DEVICE_UPSERT_ERROR]',{code:e&&e.code,message:e&&e.message});
    res.status(500).json({ok:false,error:'푸시 기기 정보를 저장하지 못했습니다.'});
  }
});

router.post(['/api/gm/member/device/push-result','/api/member/device/push-result'], async (req,res)=>{
  const pool=db(req), b=req.body||{};
  if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const fcmToken=validFcmToken(pick(b,['fcm_token','fcmToken','push_token','pushToken']));
  const ok=yn(b.success_yn===undefined ? b.ok : b.success_yn)==='Y';
  const permanent=yn(b.permanent_error_yn||b.permanentErrorYn)==='Y';
  const errorCode=pick(b,['error_code','errorCode','code']);
  if(!fcmToken) return res.status(400).json({ok:false,error:'유효한 FCM 토큰이 필요합니다.'});
  try{
    const r=await pool.query(`UPDATE gm_member_device SET
      token_status=CASE WHEN $2::boolean THEN 'ACTIVE' WHEN $3::boolean THEN 'INVALID' ELSE token_status END,
      failure_count=CASE WHEN $2::boolean THEN 0 ELSE failure_count+1 END,
      last_success_at=CASE WHEN $2::boolean THEN NOW() ELSE last_success_at END,
      last_failure_at=CASE WHEN $2::boolean THEN last_failure_at ELSE NOW() END,
      last_error_code=CASE WHEN $2::boolean THEN '' ELSE $4 END,
      updated_at=NOW()
      WHERE fcm_token=$1
      RETURNING *`,[fcmToken,ok,permanent,errorCode]);
    res.json({ok:true,found:!!r.rowCount,device:r.rows[0]||null});
  }catch(e){
    console.error('[GM_MEMBER_PUSH_RESULT_ERROR]',{code:e&&e.code,message:e&&e.message});
    res.status(500).json({ok:false,error:'푸시 결과를 저장하지 못했습니다.'});
  }
});


function memberMeResponse(row, addressRows){
  const member = redactMember(row || null);
  const rows = Array.isArray(addressRows) ? addressRows : [];
  const defaultAddress = rows.find(x => x.is_default === 'Y') || rows[0] || null;

  const receiverName = s((defaultAddress && defaultAddress.receiver_name) || (member && member.default_receiver_name) || (member && member.member_name));
  const receiverPhone = s((defaultAddress && defaultAddress.receiver_phone) || (member && member.default_receiver_phone) || (member && member.phone));
  const receiverMobile = s((defaultAddress && defaultAddress.receiver_mobile) || (member && member.default_receiver_mobile) || receiverPhone || (member && member.phone));
  const receiverZipcode = s((defaultAddress && defaultAddress.zipcode) || (member && member.default_zipcode));
  const receiverAddress1 = s((defaultAddress && defaultAddress.address1) || (member && member.default_address1));
  const receiverAddress2 = s((defaultAddress && defaultAddress.address2) || (member && member.default_address2));
  const receiverAddressOld = s((defaultAddress && defaultAddress.address_old) || (member && member.default_address_old));
  const receiverAddressFull = s((defaultAddress && defaultAddress.address_full) || (member && member.default_address_full) || fullAddress(receiverZipcode, receiverAddress1, receiverAddress2, receiverAddressOld));
  const deliveryMemo = s((defaultAddress && defaultAddress.delivery_memo) || (member && member.delivery_memo));

  const flat = {
    ok: true,
    found: !!member,
    member_id: s(member && member.member_id),
    cafe24_member_id: s(member && member.cafe24_member_id),
    member_name: s(member && member.member_name),
    order_name: s(member && member.member_name),
    email: s(member && member.email),
    order_email: s(member && member.email),
    phone: s(member && member.phone),
    mobile: receiverMobile || s(member && member.phone),
    country_code: s(member && member.country_code),
    nationality: s(member && member.nationality),
    language_code: s(member && member.language_code, 'ko'),
    cs_language: s(member && member.cs_language, 'ko'),
    device_lang: s(member && member.device_lang),
    member_grade: s(member && member.member_grade),
    member_grade_code: s(member && member.member_grade_code),
    member_status: s(member && member.member_status),
    deposit_balance: member && member.deposit_balance != null ? member.deposit_balance : 0,
    bonus_balance: member && member.bonus_balance != null ? member.bonus_balance : 0,
    point_balance: member && member.point_balance != null ? member.point_balance : 0,
    usable_balance: member && member.usable_balance != null ? member.usable_balance : 0,

    receiver_name: receiverName,
    receiver_phone: receiverPhone,
    receiver_mobile: receiverMobile,
    receiver_zipcode: receiverZipcode,
    receiver_address1: receiverAddress1,
    receiver_address2: receiverAddress2,
    receiver_address_old: receiverAddressOld,
    receiver_address_full: receiverAddressFull,

    // GM_ORDERFORM older aliases
    zipcode: receiverZipcode,
    addr1: receiverAddress1,
    addr2: receiverAddress2,
    address1: receiverAddress1,
    address2: receiverAddress2,
    address_full: receiverAddressFull,
    delivery_memo: deliveryMemo,
    customs_clearance_code: s((defaultAddress && defaultAddress.customs_clearance_code) || (member && member.customs_clearance_code)),

    member,
    addresses: rows,
    default_address: defaultAddress || (member ? {
      member_id: s(member.member_id),
      address_name: '기본배송지',
      receiver_name: receiverName,
      receiver_phone: receiverPhone,
      receiver_mobile: receiverMobile,
      zipcode: receiverZipcode,
      address1: receiverAddress1,
      address2: receiverAddress2,
      address_old: receiverAddressOld,
      address_full: receiverAddressFull,
      delivery_memo: deliveryMemo,
      is_default: 'Y'
    } : null)
  };
  return flat;
}

router.get(['/api/gm/member/me','/api/member/me','/api/gm/member/list','/api/gm/member/profile'], async (req,res)=>{
  const pool=db(req); if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const memberId=s(req.query.member_id || req.query.memberId || req.query.id);
  if(!memberId) return res.status(400).json({ok:false,error:'회원 정보가 필요합니다.'});
  try{
    const m=await pool.query('SELECT * FROM gm_member WHERE member_id=$1',[memberId]);
    const a=await pool.query('SELECT * FROM gm_member_address WHERE member_id=$1 ORDER BY is_default DESC, last_used_at DESC NULLS LAST, updated_at DESC, created_at DESC',[memberId]);
    res.json(memberMeResponse(m.rows[0]||null, a.rows));
  }catch(e){ console.error('[GM_MEMBER_API_ERROR]', {code:e&&e.code, message:e&&e.message}); res.status(500).json({ok:false,error:'회원 정보를 불러오지 못했습니다. 다시 시도해 주세요.'}); }
});

router.post(['/api/gm/member/address/upsert','/api/member/address/upsert'], async (req,res)=>{
  const pool=db(req), b=req.body||{}; if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const memberId=pick(b, ['member_id','memberId']); if(!memberId) return res.status(400).json({ok:false,error:'회원 정보가 필요합니다.'});

  const givenAddressId=s(b.address_id || b.addressId || b.id || b.ma_idx);
  const explicitNew = yn(b.new_address_yn || b.newAddressYn || b.direct_input_yn || b.directInputYn) === 'Y';
  const a=addressPayload(b, memberId);
  if(!a.receiver_name || (!a.receiver_mobile && !a.receiver_phone) || !a.zipcode || !a.address1){
    return res.status(400).json({ok:false,error:'받는 사람, 전화번호, 우편번호, 기본 주소를 모두 입력해 주세요.'});
  }
  const client=await pool.connect().catch(()=>null); if(!client) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  try{
    await client.query('BEGIN');
    let ar;
    let newAddressExisted=false;

    // 회원당 기본 배송지는 1개만 허용되므로 새 기본값 저장 전에 기존 기본값을 먼저 해제한다.
    if(a.is_default==='Y') {
      await client.query(`UPDATE gm_member_address
        SET is_default='N', updated_at=NOW()
        WHERE member_id=$1 AND is_default='Y'
          AND ($2::text='' OR address_id<>$2)`, [memberId, (givenAddressId&&!explicitNew)?givenAddressId:'']);
    }

    if(givenAddressId && !explicitNew){
      // 기존 배송지 수정: 존재하는 address_id만 UPDATE한다.
      ar=await client.query(`UPDATE gm_member_address SET
        address_name=$3,receiver_name=$4,receiver_phone=$5,receiver_mobile=$6,zipcode=$7,address1=$8,address2=$9,address_old=$10,address_full=$11,
        sido=$12,sigungu=$13,eup_myeon_dong=$14,customs_clearance_code=$15,delivery_memo=$16,is_default=$17,updated_at=NOW()
        WHERE address_id=$1 AND member_id=$2
        RETURNING *`,
        [givenAddressId,memberId,a.address_name,a.receiver_name,a.receiver_phone,a.receiver_mobile,a.zipcode,a.address1,a.address2,a.address_old,a.address_full,a.sido,a.sigungu,a.eup_myeon_dong,a.customs_clearance_code,a.delivery_memo,a.is_default]);
      if(!ar.rowCount){
        await client.query('ROLLBACK');
        return res.status(404).json({ok:false,error:'선택한 배송지를 찾을 수 없습니다. 신규 배송지는 새 배송지로 저장해 주세요.'});
      }
    }else{
      // 직접입력 신규 배송지는 Cafe24 임시 address_id가 함께 와도 새 주소로 처리한다.
      a.address_id = stableAddressId(Object.assign({}, b, {address_id:'',addressId:'',id:'',ma_idx:''}), memberId);
      // 새 배송지 추가: address_id가 없는 명시적 추가 요청에서만 INSERT한다.
      // 동일 주소가 이미 있으면 기존 행을 반환하고 UPDATE/UPSERT하지 않는다.
      const existing=await client.query(`SELECT * FROM gm_member_address WHERE address_id=$1 AND member_id=$2 LIMIT 1`, [a.address_id,memberId]);
      if(existing.rowCount){
        newAddressExisted=true;
        ar=await client.query(`UPDATE gm_member_address SET
          address_name=$3,receiver_name=$4,receiver_phone=$5,receiver_mobile=$6,zipcode=$7,address1=$8,address2=$9,address_old=$10,address_full=$11,
          sido=$12,sigungu=$13,eup_myeon_dong=$14,customs_clearance_code=$15,delivery_memo=$16,is_default=$17,last_used_at=NOW(),updated_at=NOW()
          WHERE address_id=$1 AND member_id=$2 RETURNING *`,
          [a.address_id,memberId,a.address_name,a.receiver_name,a.receiver_phone,a.receiver_mobile,a.zipcode,a.address1,a.address2,a.address_old,a.address_full,a.sido,a.sigungu,a.eup_myeon_dong,a.customs_clearance_code,a.delivery_memo,a.is_default]);
      }else{
        ar=await client.query(`INSERT INTO gm_member_address (address_id,member_id,address_name,receiver_name,receiver_phone,receiver_mobile,zipcode,address1,address2,address_old,address_full,sido,sigungu,eup_myeon_dong,customs_clearance_code,delivery_memo,is_default,created_at,updated_at,last_used_at)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,NOW(),NOW(),NULL)
          RETURNING *`,
          [a.address_id,a.member_id,a.address_name,a.receiver_name,a.receiver_phone,a.receiver_mobile,a.zipcode,a.address1,a.address2,a.address_old,a.address_full,a.sido,a.sigungu,a.eup_myeon_dong,a.customs_clearance_code,a.delivery_memo,a.is_default]);
      }
    }

    const saved=ar.rows[0];
    if(saved.is_default==='Y'){
      await client.query(`UPDATE gm_member SET default_receiver_name=$2,default_receiver_phone=$3,default_receiver_mobile=$4,default_zipcode=$5,default_address1=$6,default_address2=$7,default_address_old=$8,default_address_full=$9,default_sido=$10,default_sigungu=$11,default_eup_myeon_dong=$12,customs_clearance_code=$13,delivery_memo=$14,updated_at=NOW() WHERE member_id=$1`,
        [memberId,saved.receiver_name,saved.receiver_phone,saved.receiver_mobile,saved.zipcode,saved.address1,saved.address2,saved.address_old,saved.address_full,saved.sido,saved.sigungu,saved.eup_myeon_dong,saved.customs_clearance_code,saved.delivery_memo]);
    }
    await client.query('COMMIT'); res.json({ok:true,address:saved,action:(givenAddressId&&!explicitNew)?'updated':(newAddressExisted?'existing':'created')});
  }catch(e){
    await client.query('ROLLBACK').catch(()=>{});
    console.error('[GM_MEMBER_ADDRESS_SAVE_ERROR]', {code:e&&e.code, constraint:e&&e.constraint, message:e&&e.message});
    const duplicateDefault = e && (e.code==='23505' || String(e.constraint||'').indexOf('uq_gm_member_address_member_default')>=0);
    res.status(500).json({ok:false,error:duplicateDefault?'기본 배송지 지정 중 충돌이 발생했습니다. 다시 시도해 주세요.':'배송지를 저장하지 못했습니다. 다시 시도해 주세요.'});
  }
  finally{ client.release(); }
});


// 기존 배송지 선택: INSERT/UPSERT 없이 선택한 address_id만 기본/최근 사용으로 갱신한다.
router.post(['/api/gm/member/address/select','/api/member/address/select'], async (req,res)=>{
  const pool=db(req), b=req.body||{}; if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const memberId=pick(b, ['member_id','memberId']);
  const addressId=pick(b, ['address_id','addressId','id','ma_idx']);
  if(!memberId || !addressId) return res.status(400).json({ok:false,error:'회원 정보와 배송지 정보가 필요합니다.'});
  const client=await pool.connect().catch(()=>null); if(!client) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  try{
    await client.query('BEGIN');
    const exists=await client.query(`SELECT address_id FROM gm_member_address WHERE member_id=$1 AND address_id=$2 FOR UPDATE`, [memberId,addressId]);
    if(!exists.rowCount){
      await client.query('ROLLBACK');
      return res.status(404).json({ok:false,error:'선택한 배송지를 찾을 수 없습니다.'});
    }
    await client.query(`UPDATE gm_member_address
      SET is_default='N', updated_at=NOW()
      WHERE member_id=$1 AND address_id<>$2 AND is_default='Y'`, [memberId,addressId]);
    const ar=await client.query(`UPDATE gm_member_address
      SET is_default='Y', last_used_at=NOW(), updated_at=NOW()
      WHERE member_id=$1 AND address_id=$2
      RETURNING *`, [memberId,addressId]);
    const saved=ar.rows[0];
    await client.query(`UPDATE gm_member SET
      default_receiver_name=$2,default_receiver_phone=$3,default_receiver_mobile=$4,
      default_zipcode=$5,default_address1=$6,default_address2=$7,default_address_old=$8,default_address_full=$9,
      default_sido=$10,default_sigungu=$11,default_eup_myeon_dong=$12,customs_clearance_code=$13,delivery_memo=$14,updated_at=NOW()
      WHERE member_id=$1`,
      [memberId,saved.receiver_name,saved.receiver_phone,saved.receiver_mobile,saved.zipcode,saved.address1,saved.address2,saved.address_old,saved.address_full,saved.sido,saved.sigungu,saved.eup_myeon_dong,saved.customs_clearance_code,saved.delivery_memo]);
    await client.query('COMMIT');
    res.json({ok:true,address:saved,action:'selected'});
  }catch(e){
    await client.query('ROLLBACK').catch(()=>{});
    console.error('[GM_MEMBER_ADDRESS_SELECT_ERROR]', {code:e&&e.code, constraint:e&&e.constraint, message:e&&e.message});
    res.status(500).json({ok:false,error:'기본 배송지를 지정하지 못했습니다. 다시 시도해 주세요.'});
  }
  finally{ client.release(); }
});


router.post(['/api/gm/member/address/sync','/api/member/address/sync'], async (req,res)=>{
  const pool=db(req), b=req.body||{}; if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const memberId=pick(b, ['member_id','memberId']); if(!memberId) return res.status(400).json({ok:false,error:'회원 정보가 필요합니다.'});

  // 주문서 진입·회원 자동 동기화에서는 주소록을 생성/삭제하지 않는다.
  // 주소록 전체 동기화는 관리 화면에서 명시적으로 address_sync_yn=Y를 보낸 경우에만 허용한다.
  const explicitSync = yn(b.address_sync_yn || b.sync_addresses_yn || b.explicit_sync_yn) === 'Y';
  if(!explicitSync){
    return res.json({ok:true,skipped:true,reason:'배송지 전체 동기화 요청이 없어 처리를 건너뛰었습니다.'});
  }
  const input = Array.isArray(b.addresses) ? b.addresses : [];
  const currentRaw = b.current_address && typeof b.current_address === 'object' ? b.current_address : null;
  const rawList = input.slice();
  if(currentRaw) rawList.unshift(Object.assign({}, currentRaw, {is_default:'Y'}));
  const seen = new Set();
  const addresses = [];
  for(const raw of rawList){
    const a = addressPayload(raw || {}, memberId);
    if(!a.address1 && !a.zipcode && !a.receiver_name && !a.receiver_mobile) continue;
    const key = a.address_id || addressFingerprint(a);
    if(seen.has(key)) continue;
    seen.add(key);
    addresses.push(a);
  }
  if(!addresses.length) return res.status(400).json({ok:false,error:'저장할 수 있는 배송지 정보가 없습니다.'});
  const deleteMissing = yn(b.delete_missing) === 'Y' || b.delete_missing === true;
  const client=await pool.connect().catch(()=>null); if(!client) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  try{
    await client.query('BEGIN');
    const keepIds=[]; const upserted=[];
    if(addresses.some(a=>a.is_default==='Y')) await client.query(`UPDATE gm_member_address SET is_default='N', updated_at=NOW() WHERE member_id=$1`, [memberId]);
    for(let i=0;i<addresses.length;i++){
      const a = addresses[i];
      if(i===0 && !addresses.some(x=>x.is_default==='Y')) a.is_default='Y';
      const ar=await client.query(`INSERT INTO gm_member_address (address_id,member_id,address_name,receiver_name,receiver_phone,receiver_mobile,zipcode,address1,address2,address_old,address_full,sido,sigungu,eup_myeon_dong,customs_clearance_code,delivery_memo,is_default,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,NOW(),NOW())
        ON CONFLICT (address_id) DO UPDATE SET address_name=EXCLUDED.address_name,receiver_name=EXCLUDED.receiver_name,receiver_phone=EXCLUDED.receiver_phone,receiver_mobile=EXCLUDED.receiver_mobile,zipcode=EXCLUDED.zipcode,address1=EXCLUDED.address1,address2=EXCLUDED.address2,address_old=EXCLUDED.address_old,address_full=EXCLUDED.address_full,sido=EXCLUDED.sido,sigungu=EXCLUDED.sigungu,eup_myeon_dong=EXCLUDED.eup_myeon_dong,customs_clearance_code=EXCLUDED.customs_clearance_code,delivery_memo=EXCLUDED.delivery_memo,is_default=EXCLUDED.is_default,updated_at=NOW() RETURNING *`,
        [a.address_id,a.member_id,a.address_name,a.receiver_name,a.receiver_phone,a.receiver_mobile,a.zipcode,a.address1,a.address2,a.address_old,a.address_full,a.sido,a.sigungu,a.eup_myeon_dong,a.customs_clearance_code,a.delivery_memo,a.is_default]);
      keepIds.push(a.address_id); upserted.push(ar.rows[0]);
    }
    let deleted=[];
    if(deleteMissing && keepIds.length){
      const dr = await client.query(`DELETE FROM gm_member_address WHERE member_id=$1 AND NOT (address_id = ANY($2::text[])) RETURNING address_id`, [memberId, keepIds]);
      deleted = dr.rows || [];
    }
    const def = upserted.find(a=>a.is_default==='Y') || upserted[0];
    if(def){
      await client.query(`UPDATE gm_member SET default_receiver_name=$2,default_receiver_phone=$3,default_receiver_mobile=$4,default_zipcode=$5,default_address1=$6,default_address2=$7,default_address_old=$8,default_address_full=$9,default_sido=$10,default_sigungu=$11,default_eup_myeon_dong=$12,customs_clearance_code=$13,delivery_memo=$14,updated_at=NOW() WHERE member_id=$1`,
        [memberId,def.receiver_name,def.receiver_phone,def.receiver_mobile,def.zipcode,def.address1,def.address2,def.address_old,def.address_full,def.sido,def.sigungu,def.eup_myeon_dong,def.customs_clearance_code,def.delivery_memo]);
    }
    await client.query('COMMIT');
    res.json({ok:true,upserted_count:upserted.length,deleted_count:deleted.length,items:upserted,deleted});
  }catch(e){ await client.query('ROLLBACK').catch(()=>{}); console.error('[GM_MEMBER_API_ERROR]', {code:e&&e.code, message:e&&e.message}); res.status(500).json({ok:false,error:'회원 정보를 처리하지 못했습니다. 다시 시도해 주세요.'}); }
  finally{ client.release(); }
});

// GM_CAFE24_ADDRESS_KEY_V009: Cafe24 ma_idx is the external identity.
// Mirror ONLY explicit Cafe24 address actions. Never infer identity from address text.
router.post(['/api/gm/member/address/cafe24/action','/api/member/address/cafe24/action'],async(req,res)=>{
  const pool=db(req),b=req.body||{};
  if(!pool)return res.status(500).json({ok:false,error:'DB_UNAVAILABLE'});
  const {validate:validateMemberAccess}=require('./gm_member_access_guard');
  const verified=validateMemberAccess(req);
  if(!verified)return res.status(401).json({ok:false,error:'MEMBER_ACCESS_REQUIRED'});
  const memberId=pick(b,['member_id','memberId']);
  if(!memberId||verified!==memberId)return res.status(403).json({ok:false,error:'MEMBER_ACCESS_DENIED'});
  const action=s(b.action).toLowerCase();
  if(!['register','modify','delete','select'].includes(action))return res.status(400).json({ok:false,error:'INVALID_ACTION'});
  const maIdx=s(b.cafe24_ma_idx||b.ma_idx);
  if(!/^[0-9]{1,20}$/.test(maIdx))return res.status(400).json({ok:false,error:'CAFE24_MA_IDX_REQUIRED'});
  // The Cafe24 registration callback must first obtain its newly issued ma_idx.
  const a=addressPayload(Object.assign({},b,{is_default:b.is_default===undefined?'N':b.is_default}),memberId);
  if((action==='register'||action==='modify')&&(!a.receiver_name||(!a.receiver_phone&&!a.receiver_mobile)||!a.zipcode||!a.address1))
    return res.status(400).json({ok:false,error:'INCOMPLETE_ADDRESS'});
  const client=await pool.connect().catch(()=>null);
  if(!client)return res.status(500).json({ok:false,error:'DB_UNAVAILABLE'});
  try{
    await client.query('BEGIN');
    // Serializes default changes and prevents races for the same member.
    const owner=await client.query('SELECT member_id FROM gm_member WHERE member_id=$1 FOR UPDATE',[memberId]);
    if(!owner.rowCount){await client.query('ROLLBACK');return res.status(404).json({ok:false,error:'MEMBER_NOT_FOUND'});}
    const found=await client.query('SELECT address_id FROM gm_member_address WHERE member_id=$1 AND cafe24_ma_idx=$2 FOR UPDATE',[memberId,maIdx]);
    if(action==='delete'){
      const removed=await client.query('DELETE FROM gm_member_address WHERE member_id=$1 AND cafe24_ma_idx=$2 RETURNING address_id',[memberId,maIdx]);
      await client.query('COMMIT');
      return res.json({ok:true,action,cafe24_ma_idx:maIdx,affected:removed.rowCount});
    }
    if(action==='select'&&!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({ok:false,error:'ADDRESS_NOT_FOUND'});}
    const makeDefault=action==='select'||a.is_default==='Y';
    if(makeDefault)await client.query("UPDATE gm_member_address SET is_default='N',updated_at=NOW() WHERE member_id=$1 AND is_default='Y'",[memberId]);
    let saved;
    if(action==='select'){
      const result=await client.query("UPDATE gm_member_address SET is_default='Y',updated_at=NOW(),last_used_at=NOW() WHERE member_id=$1 AND cafe24_ma_idx=$2 RETURNING *",[memberId,maIdx]);
      saved=result.rows[0];
    }else if(found.rowCount){
      const result=await client.query(`UPDATE gm_member_address SET
        address_name=$3,receiver_name=$4,receiver_phone=$5,receiver_mobile=$6,zipcode=$7,address1=$8,address2=$9,address_old=$10,address_full=$11,
        sido=$12,sigungu=$13,eup_myeon_dong=$14,customs_clearance_code=$15,delivery_memo=$16,is_default=$17,updated_at=NOW()
        WHERE member_id=$1 AND cafe24_ma_idx=$2 RETURNING *`,
        [memberId,maIdx,a.address_name,a.receiver_name,a.receiver_phone,a.receiver_mobile,a.zipcode,a.address1,a.address2,a.address_old,a.address_full,a.sido,a.sigungu,a.eup_myeon_dong,a.customs_clearance_code,a.delivery_memo,makeDefault?'Y':'N']);
      saved=result.rows[0];
    }else{
      // 36 bytes; the original address_id VARCHAR(40) remains untouched.
      const addressId='C24_'+crypto.randomBytes(16).toString('hex');
      const result=await client.query(`INSERT INTO gm_member_address
        (address_id,member_id,cafe24_ma_idx,address_name,receiver_name,receiver_phone,receiver_mobile,zipcode,address1,address2,address_old,address_full,sido,sigungu,eup_myeon_dong,customs_clearance_code,delivery_memo,is_default,created_at,updated_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,NOW(),NOW()) RETURNING *`,
        [addressId,memberId,maIdx,a.address_name,a.receiver_name,a.receiver_phone,a.receiver_mobile,a.zipcode,a.address1,a.address2,a.address_old,a.address_full,a.sido,a.sigungu,a.eup_myeon_dong,a.customs_clearance_code,a.delivery_memo,makeDefault?'Y':'N']);
      saved=result.rows[0];
    }
    // Follow pre-existing member.js behavior when the default address changes.
    if(saved&&saved.is_default==='Y'){
      await client.query(`UPDATE gm_member SET
        default_receiver_name=$2,default_receiver_phone=$3,default_receiver_mobile=$4,default_zipcode=$5,default_address1=$6,default_address2=$7,default_address_old=$8,default_address_full=$9,
        default_sido=$10,default_sigungu=$11,default_eup_myeon_dong=$12,customs_clearance_code=$13,delivery_memo=$14,updated_at=NOW() WHERE member_id=$1`,
        [memberId,saved.receiver_name,saved.receiver_phone,saved.receiver_mobile,saved.zipcode,saved.address1,saved.address2,saved.address_old,saved.address_full,saved.sido,saved.sigungu,saved.eup_myeon_dong,saved.customs_clearance_code,saved.delivery_memo]);
    }
    await client.query('COMMIT');
    return res.json({ok:true,action,cafe24_ma_idx:maIdx,address_id:saved.address_id,address:saved});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error('[GM_CAFE24_ADDRESS_KEY_V009]',{action,code:e&&e.code});return res.status(500).json({ok:false,error:'ADDRESS_MIRROR_FAILED'});}
  finally{client.release();}
});

router.get(['/api/gm/member/address/list','/api/member/address/list'], async (req,res)=>{
  const pool=db(req); if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const memberId=s(req.query.member_id || req.query.memberId); if(!memberId) return res.status(400).json({ok:false,error:'회원 정보가 필요합니다.'});
  try{
    const a=await pool.query('SELECT * FROM gm_member_address WHERE member_id=$1 ORDER BY is_default DESC, last_used_at DESC NULLS LAST, updated_at DESC, created_at DESC',[memberId]);
    res.json({ok:true,items:a.rows,default_address:a.rows.find(x=>x.is_default==='Y')||a.rows[0]||null});
  }catch(e){ console.error('[GM_MEMBER_API_ERROR]', {code:e&&e.code, message:e&&e.message}); res.status(500).json({ok:false,error:'회원 정보를 불러오지 못했습니다. 다시 시도해 주세요.'}); }
});

router.get(['/api/gm/member/address/default','/api/member/address/default'], async (req,res)=>{
  const pool=db(req); if(!pool) return res.status(500).json({ok:false,error:'서버 데이터베이스에 연결할 수 없습니다.'});
  const memberId=s(req.query.member_id || req.query.memberId); if(!memberId) return res.status(400).json({ok:false,error:'회원 정보가 필요합니다.'});
  try{
    const a=await pool.query(`
      SELECT *
      FROM gm_member_address
      WHERE member_id=$1
      ORDER BY is_default DESC, last_used_at DESC NULLS LAST, updated_at DESC, created_at DESC
      LIMIT 1
    `,[memberId]);
    res.json({ok:true,address:a.rows[0]||null});
  }catch(e){ console.error('[GM_MEMBER_API_ERROR]', {code:e&&e.code, message:e&&e.message}); res.status(500).json({ok:false,error:'회원 정보를 불러오지 못했습니다. 다시 시도해 주세요.'}); }
});


// GM_MEMBER_AUTH_V011: independently testable hash enrolment / verification.
// Bootstrap is OFF by default because Cafe24 completion pages cannot attest to this API.
function gmAuthError(res,status,code){return res.status(status).json({ok:false,error:code});}
function gmAuthInput(b){return {memberId:s(b.member_id),password:typeof b.password==='string'?b.password:'',oldPassword:typeof b.old_password==='string'?b.old_password:''};}
function gmValidMemberInput(x){return /^[A-Za-z0-9._@-]{2,80}$/.test(x.memberId)&&x.password.length>=8&&x.password.length<=256;}
// GM_MEMBER_AUTH_V015 — temporary prelaunch bootstrap, disabled by default.
// This is NOT authentication of a Cafe24 login. Remove the opt-in after enrollment.
function gmPrelaunchEnabled(){
  const until=String(process.env.GM_MEMBER_AUTH_PRELAUNCH_UNTIL||'');
  if(process.env.GM_MEMBER_AUTH_BOOTSTRAP!=='Y'||process.env.GM_MEMBER_AUTH_PRELAUNCH!=='Y')return false;
  if(!/^\d{4}-\d{2}-\d{2}$/.test(until))return false;
  const deadline=Date.parse(until+'T23:59:59.999Z');
  return Number.isFinite(deadline)&&Date.now()<=deadline;
}
function gmPrelaunchExistingAllowed(id){
  const ids=String(process.env.GM_MEMBER_AUTH_PRELAUNCH_IDS||'').split(',').map(x=>x.trim()).filter(Boolean);
  return ids.length>0&&ids.includes(String(id));
}
// V032: deliberate, temporary enrollment; original prelaunch flags and allowlist
// remain mandatory. Do not print member IDs or passwords.
console.info('[GM_MEMBER_AUTH_V032] prelaunch_enabled='+gmPrelaunchEnabled()+' allowlist_configured='+Boolean(String(process.env.GM_MEMBER_AUTH_PRELAUNCH_IDS||'').trim())+' profile_probe_required=false');
// V030 stage beacon: diagnostic only; never changes membership or authentication.
const gmAuthTraceStagesV030=/^(?:0[1-9]_|10_|V029_|V030_)[A-Z0-9_]{1,60}$/;
const gmAuthTraceRateV030=new Map();
router.post('/api/gm/member/auth/trace',(req,res)=>{
  const body=req.body||{},stage=typeof body.stage==='string'?body.stage:'',id=typeof body.trace_id==='string'?body.trace_id:'',page=body.page;
  const reason=typeof body.reason==='string'?body.reason:'';
  const allowedReasons=new Set(['CANDIDATE_INVALID_OR_EXPIRED','PASSWORD_CHANGE_PENDING','CAFE24_PROFILE_UNAVAILABLE','MEMBER_ID_MISMATCH','PROBE_NETWORK_ERROR','PROBE_HTTP_ERROR','CAFE24_LOGGED_OUT','SESSION_UNCONFIRMED','PROFILE_ID_MISSING','PROFILE_ID_MATCH','LOGIN_OR_SERVER_UNAVAILABLE','NO_PENDING']);
  if(!gmAuthTraceStagesV030.test(stage)|| !/^[a-z0-9-]{8,64}$/.test(id)||!['login','other'].includes(page))return res.status(400).json({ok:false});
  const now=Date.now(),key=id,entry=gmAuthTraceRateV030.get(key)||{at:now,n:0};
  if(now-entry.at>60000){entry.at=now;entry.n=0;}entry.n++;gmAuthTraceRateV030.set(key,entry);
  if(gmAuthTraceRateV030.size>1000){for(const [k,v] of gmAuthTraceRateV030){if(now-v.at>60000)gmAuthTraceRateV030.delete(k);}}
  if(entry.n>60)return res.status(429).json({ok:false});
  console.info('[GM_MEMBER_AUTH_TRACE_V031] source=CLIENT trace_id='+id+' stage='+stage+' page='+page+' reason='+(allowedReasons.has(reason)?reason:'NONE'));
  return res.json({ok:true});
});
// V035: one DB hash-write and recheck implementation for JOIN and CHANGE.
// Callers retain distinct authorization requirements: JOIN can only fill a new,
// recently created empty hash during prelaunch; CHANGE needs old-hash proof.
async function gmSaveAndVerifyPasswordV035(client,x,mode){
  const meta=await hashPasswordIfPresent({password:x.password});
  const where=mode==='JOIN'
    ? "member_id=$1 AND NULLIF(password_hash,'') IS NULL AND created_at > NOW() - INTERVAL '10 minutes'"
    : 'member_id=$1';
  const saved=await client.query(`UPDATE gm_member
    SET password_hash=$2,password_algo=$3,password_updated_at=NOW(),password_migrated='Y',updated_at=NOW()
    WHERE ${where} RETURNING member_id,password_hash`,[x.memberId,meta.password_hash,meta.password_algo]);
  if(saved.rowCount!==1)return false;
  const checked=await client.query('SELECT password_hash FROM gm_member WHERE member_id=$1',[x.memberId]);
  if(!checked.rows[0]||!(await gmVerifyHash(x.password,checked.rows[0].password_hash)))throw Error('HASH_RECHECK_FAILED');
  console.info('[GM_MEMBER_AUTH_V035] stage='+mode+'_HASH_SAVED verified=true');
  return true;
}
router.post('/api/gm/member/auth/enroll',async(req,res)=>{
  console.info('[GM_MEMBER_AUTH_V035] stage=JOIN_ENROLL_API_ENTER');
  // Explicit stage-1 bootstrap switch. Never enable on an untrusted public deployment.
  if(!gmPrelaunchEnabled()){ console.info('[GM_MEMBER_AUTH_V018] stage=ENROLL_DENIED reason=PRELAUNCH_DISABLED route='+req.path); return gmAuthError(res,404,'NOT_ENABLED'); }
  const x=gmAuthInput(req.body||{});
  if(!gmValidMemberInput(x))return gmAuthError(res,400,'INVALID_INPUT');
  const pool=db(req);if(!pool)return gmAuthError(res,503,'DB_UNAVAILABLE');
  let client;
  try{
    client=await pool.connect();await client.query('BEGIN');
    const saved=await gmSaveAndVerifyPasswordV035(client,x,'JOIN');
    if(!saved){await client.query('ROLLBACK');console.info('[GM_MEMBER_AUTH_V035] stage=ENROLL_DENIED reason=MEMBER_MISSING_OR_HASH_EXISTS_OR_AGE');return gmAuthError(res,409,'MEMBER_MISSING_OR_HASH_EXISTS');}
    await client.query('COMMIT');console.info('[GM_MEMBER_AUTH_V035] stage=ENROLL_COMMITTED verified=true');return res.json({ok:true,member_id:x.memberId,hash_saved:true,verified:true});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('[GM_MEMBER_AUTH_V010]',e.code||e.message);return gmAuthError(res,500,'ENROLL_FAILED');}
  finally{if(client)client.release();}
});
// GM_MEMBER_AUTH_V015: prelaunch bootstrap for explicitly allowlisted existing members.
// Caveat: browser-reported Cafe24 login is NOT server-side identity proof.
router.post('/api/gm/member/auth/bootstrap-login',async(req,res)=>{
  console.info('[GM_MEMBER_AUTH_TRACE_V032] source=SERVER stage=06_BOOTSTRAP_API_ENTER');
  if(!gmPrelaunchEnabled()){ console.info('[GM_MEMBER_AUTH_TRACE_V023] stage=06_BOOTSTRAP_BLOCKED reason=PRELAUNCH_DISABLED'); return gmAuthError(res,404,'NOT_ENABLED'); }
  const x=gmAuthInput(req.body||{});
  if(!gmValidMemberInput(x)){console.info('[GM_MEMBER_AUTH_TRACE_V030] source=SERVER stage=06_BOOTSTRAP_BLOCKED reason=INVALID_INPUT');return gmAuthError(res,400,'INVALID_INPUT');}
  // Prelaunch rollout is restricted to the explicitly listed existing accounts.
  if(!gmPrelaunchExistingAllowed(x.memberId)){console.info('[GM_MEMBER_AUTH_TRACE_V023] stage=06_BOOTSTRAP_BLOCKED reason=MEMBER_NOT_ALLOWLISTED');return gmAuthError(res,403,'MEMBER_NOT_ALLOWLISTED');}
  const pool=db(req);if(!pool){console.info('[GM_MEMBER_AUTH_TRACE_V030] source=SERVER stage=06_BOOTSTRAP_BLOCKED reason=DB_UNAVAILABLE');return gmAuthError(res,503,'DB_UNAVAILABLE');}
  let client;
  try{
    console.info('[GM_MEMBER_AUTH_TRACE_V030] source=SERVER stage=08_BOOTSTRAP_HASHING');
    client=await pool.connect();
    const meta=await hashPasswordIfPresent({password:x.password});
    await client.query('BEGIN');
    const written=await client.query(`UPDATE gm_member
      SET password_hash=$2,password_algo=$3,password_updated_at=NOW(),password_migrated='Y',updated_at=NOW()
      WHERE member_id=$1 AND NULLIF(password_hash,'') IS NULL
      RETURNING member_id,password_hash`,[x.memberId,meta.password_hash,meta.password_algo]);
    console.info('[GM_MEMBER_AUTH_TRACE_V030] source=SERVER stage=09_PASSWORD_HASH_UPDATE changed='+(written.rowCount===1));
    if(written.rowCount!==1){await client.query('ROLLBACK');return gmAuthError(res,409,'HASH_EXISTS_OR_MEMBER_MISSING');}
    const check=await client.query('SELECT password_hash FROM gm_member WHERE member_id=$1',[x.memberId]);
    if(!check.rows[0]||!(await gmVerifyHash(x.password,check.rows[0].password_hash))){console.info('[GM_MEMBER_AUTH_TRACE_V030] source=SERVER stage=10_PASSWORD_HASH_VERIFY result=FAILED');throw Error('HASH_RECHECK_FAILED');}
    console.info('[GM_MEMBER_AUTH_TRACE_V030] source=SERVER stage=10_PASSWORD_HASH_VERIFY result=OK');
    await client.query('COMMIT');
    console.info('[GM_MEMBER_AUTH_TRACE_V023] stage=07_BOOTSTRAP_COMMITTED verified=true');
    return res.json({ok:true,hash_saved:true,verified:true});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});
    console.error('[GM_MEMBER_AUTH_V014] bootstrap_failed code='+(e.code||'DB_ERROR'));
    return gmAuthError(res,500,'BOOTSTRAP_FAILED');
  }finally{if(client)client.release();}
});


/* GM_AGENT_LOGIN_V002: attach an agency credential only after existing hash verification succeeds.
 * The Cafe24 login flow, password hashing, and Guppy lifetime identity are unchanged.
 * Validation always compares the agency owner against G-PAY's CURRENT ACTIVE assignment.
 */
const gmAgentBase=()=>String(process.env.GPAY_API_BASE_URL||'').trim().replace(/\/$/,'');
const gmAgentCaller=()=>String(process.env.GPAY_TRUSTED_CALLER_KEY||'').trim();
function gmAgentSessionKey(){const k=gmAgentCaller();return k.length>=32?crypto.createHmac('sha256',k).update('GLOMART_AGENT_SESSION_V002').digest():null;}
async function gmAgentAssignment(memberId){
  const base=gmAgentBase(),caller=gmAgentCaller();
  if(!base||caller.length<32)throw new Error('AGENT_BRIDGE_UNCONFIGURED');
  const url=base+'/api/gpay/customer-agents/internal/member-assignment?member_id='+encodeURIComponent(memberId);
  const response=await fetch(url,{headers:{'Accept':'application/json','x-gpay-trusted-caller':caller},signal:AbortSignal.timeout(5000)});
  if(!response.ok)throw new Error('AGENT_LOOKUP_HTTP_'+response.status);
  const result=await response.json();
  if(!result||result.ok!==true)throw new Error('AGENT_LOOKUP_BAD_REPLY');
  return result;
}
function gmAgentSessionCreate(memberId,agencyId){
  const secret=gmAgentSessionKey();if(!secret)throw new Error('AGENT_SIGNING_KEY_MISSING');
  const issued=Math.floor(Date.now()/1000);
  const body=Buffer.from(JSON.stringify({v:2,sub:memberId,agent:String(agencyId),iat:issued,exp:issued+365*86400,jti:crypto.randomBytes(12).toString('hex')})).toString('base64url');
  const signature=crypto.createHmac('sha256',secret).update(body).digest('base64url');
  return body+'.'+signature;
}
function gmAgentSessionDecode(token){
  if(typeof token!=='string'||token.length>2048||!/^[-_A-Za-z0-9]+\.[-_A-Za-z0-9]+$/.test(token))return null;
  const parts=token.split('.'),key=gmAgentSessionKey();if(!key)return null;
  const expected=crypto.createHmac('sha256',key).update(parts[0]).digest();
  let supplied;try{supplied=Buffer.from(parts[1],'base64url')}catch(_e){return null}
  if(expected.length!==supplied.length||!crypto.timingSafeEqual(expected,supplied))return null;
  try{
    const obj=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
    const now=Math.floor(Date.now()/1000);
    if(obj.v!==2||!obj.sub||!/^\d+$/.test(String(obj.agent||''))||!obj.iat||obj.iat>now+60||obj.exp<=now)return null;
    return obj;
  }catch(_e){return null;}
}
router.post('/api/gm/member/agent-session/verify',async(req,res)=>{
  res.set('Cache-Control','no-store');
  const claims=gmAgentSessionDecode(req.body&&req.body.token);
  if(!claims)return res.status(401).json({ok:false,active:false,error:'AGENT_SESSION_INVALID'});
  try{
    const assigned=await gmAgentAssignment(claims.sub);
    const active=!!assigned.assigned&&String(assigned.agency_id)===String(claims.agent);
    return res.status(active?200:403).json({ok:active,active,agency_id:active?claims.agent:null,error:active?undefined:'AGENT_PERMISSION_REVOKED'});
  }catch(_e){return res.status(503).json({ok:false,active:false,error:'AGENT_AUTH_UNAVAILABLE'});}
});

router.post('/api/gm/member/auth/verify',async(req,res)=>{
  console.info('[GM_MEMBER_AUTH_TRACE_V022] stage=05_VERIFY_API_ENTER');
  const x=gmAuthInput(req.body||{});
  if(!gmValidMemberInput(x))return gmAuthError(res,400,'INVALID_INPUT');
  const pool=db(req);if(!pool)return gmAuthError(res,503,'DB_UNAVAILABLE');
  try{
    const q=await pool.query('SELECT password_hash FROM gm_member WHERE member_id=$1',[x.memberId]);
    if(!q.rows[0]||!q.rows[0].password_hash){console.info('[GM_MEMBER_AUTH_TRACE_V023] stage=05_VERIFY_RESULT result=HASH_NOT_REGISTERED member_found='+Boolean(q.rows[0]));return gmAuthError(res,404,'HASH_NOT_REGISTERED');}
    const valid=await gmVerifyHash(x.password,q.rows[0].password_hash);
    console.info('[GM_MEMBER_AUTH_TRACE_V023] stage=05_VERIFY_RESULT result='+(valid?'VERIFIED':'INVALID_CREDENTIALS'));
    if(!valid)return res.status(401).json({ok:false,authenticated:false,error:'INVALID_CREDENTIALS'});
    res.set('Cache-Control','no-store');
    const access=require('./gm_member_access_guard');
    const withdrawal=req.body.withdrawal;
    if(withdrawal){
      if(!Number.isSafeInteger(withdrawal.amount)||withdrawal.amount<=0||!['cash','gpay'].includes(withdrawal.method)||
         typeof withdrawal.request_id!=='string'||!/^[a-f0-9-]{36}$/i.test(withdrawal.request_id))return gmAuthError(res,400,'INVALID_INPUT');
      const proof=access.issueWithdrawal(x.memberId,withdrawal);
      if(!proof)return gmAuthError(res,503,'MEMBER_AUTH_NOT_CONFIGURED');
      return res.json({ok:true,authenticated:true,withdrawal_token:proof});
    }
    const memberAccessToken=gmIssueMemberAccess(x.memberId);
    const memberAuthFields=memberAccessToken?{member_access_token:memberAccessToken,member_access_token_expires_in:900,shop_read_token:access.issueShopRead(x.memberId)}:{};
    if(req.body.order_session===true&&memberAccessToken){
      try{memberAuthFields.order_cancel_token=await require('../services/order_login_session').issue(pool,x.memberId,q.rows[0].password_hash);}
      catch(_){console.warn('[ORDER_SESSION] unavailable');}
    }
    try{
      const assignment=await gmAgentAssignment(x.memberId);
      if(!assignment.assigned)return res.json({ok:true,authenticated:true,agent_assigned:false,...memberAuthFields});
      const token=gmAgentSessionCreate(x.memberId,assignment.agency_id);
      console.info('[GM_AGENT_LOGIN_V002] stage=ISSUED agency_id='+String(assignment.agency_id));
      return res.json({ok:true,authenticated:true,agent_assigned:true,agency_id:String(assignment.agency_id),agency_name:String(assignment.agency_name||''),agent_session:token,...memberAuthFields});
    }catch(err){
      // Failure of the separate agent service must never reject a verified ordinary member login.
      console.warn('[GM_AGENT_LOGIN_V002] stage=LOOKUP_UNAVAILABLE type='+String(err&&err.message||'ERROR').slice(0,65));
      return res.json({ok:true,authenticated:true,agent_assigned:null,agent_error:'AGENT_AUTH_UNAVAILABLE',...memberAuthFields});
    }
  }catch(e){console.error('[GM_MEMBER_AUTH_V010]',e.code||e.message);return gmAuthError(res,500,'VERIFY_FAILED');}
});
router.post('/api/gm/member/auth/change-password',async(req,res)=>{
  console.info('[GM_MEMBER_AUTH_V034] stage=CHANGE_API_ENTER');
  const x=gmAuthInput(req.body||{});
  if(!gmValidMemberInput(x)||!x.oldPassword)return gmAuthError(res,400,'INVALID_INPUT');
  const pool=db(req);if(!pool)return gmAuthError(res,503,'DB_UNAVAILABLE');
  let client;
  try{
    client=await pool.connect();await client.query('BEGIN');
    const q=await client.query('SELECT password_hash FROM gm_member WHERE member_id=$1 FOR UPDATE',[x.memberId]);
    if(q.rows[0] && !q.rows[0].password_hash) console.info('[GM_MEMBER_AUTH_V019] stage=CHANGE_BLOCKED reason=HASH_NOT_REGISTERED');
    if(!q.rows[0]||!q.rows[0].password_hash || !(await gmVerifyHash(x.oldPassword,q.rows[0].password_hash))){await client.query('ROLLBACK');return gmAuthError(res,401,'INVALID_OLD_PASSWORD');}
    const saved=await gmSaveAndVerifyPasswordV035(client,x,'CHANGE');
    if(!saved)throw Error('CHANGE_MEMBER_MISSING');
    await client.query('COMMIT');console.info('[GM_MEMBER_AUTH_V035] stage=CHANGE_COMMITTED verified=true');return res.json({ok:true,updated:true,verified:true});
  }catch(e){if(client)await client.query('ROLLBACK').catch(()=>{});console.error('[GM_MEMBER_AUTH_V010]',e.code||e.message);return gmAuthError(res,500,'CHANGE_FAILED');}
  finally{if(client)client.release();}
});

// GM_CAFE24_ADDRESS_SYNC_V028_BEGIN — existing v015 endpoint, no second registration.
// Cafe24 ma_idx is authoritative. Mirror changes are atomic and member scoped.
router.post('/api/gm/member/address/cafe24/reconcile-v015',async(req,res)=>{
  const pool=db(req),body=req.body||{},memberId=pick(body,['member_id']);
  if(!pool)return res.status(503).json({ok:false,error:'DB_UNAVAILABLE'});
  // GM_CAFE24_ADDRESS_SYNC_V053: reuse EXISTING signed member / agency sessions.
  // The agency token was issued by the existing password-hash login, but must
  // ALSO still match the member's current active G-PAY assignment. Never trust
  // the member_id or agency_id supplied by the browser as proof of identity.
  let verified=require('./gm_member_access_guard').validate(req);
  if(!verified){
    const authorization=String(req.get('authorization')||'');
    const match=/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(authorization);
    const agent=match?gmAgentSessionDecode(match[1]):null;
    if(agent&&agent.sub===memberId){
      try{
        const assigned=await gmAgentAssignment(agent.sub);
        if(assigned&&assigned.assigned===true&&String(assigned.agency_id)===String(agent.agent))verified=agent.sub;
      }catch(_e){ /* fail closed if the current assignment cannot be verified */ }
    }
  }
  // Existing Guppy Life session, only if the token is already available to
  // this origin. The Life server must independently authenticate the session.
  if(!verified){
    const authorization=String(req.get('authorization')||'');
    const match=/^Bearer (life_[A-Za-z0-9_-]{12,256})$/.exec(authorization);
    if(match && memberId){
      try{
        const response=await fetch('https://port-0-glomart-life-api-mss6kcqn688f1333.sel3.cloudtype.app/api/life/membership/status',{
          headers:{'X-GM-Life-Member':memberId,'X-GM-Life-Token':match[1],'Accept':'application/json'},
          signal:AbortSignal.timeout(2500),redirect:'error',cache:'no-store'
        });
        if(response.ok){
          const answer=await response.json();
          if(answer&&answer.ok===true&&answer.member_id===memberId)verified=memberId;
        }
      }catch(_e){ /* fail closed */ }
    }
  }
  if(!verified||!memberId||verified!==memberId)return res.status(401).json({ok:false,error:'MEMBER_ACCESS_DENIED'});
  const action=s(body.action),full=body.full===true;
  if(!['add','update','delete','merge','reconcile'].includes(action)||full!==(action==='reconcile'))return res.status(400).json({ok:false,error:'INVALID_SYNC_ACTION'});
  const raw=body.addresses;
  if(!Array.isArray(raw)||raw.length<1||raw.length>50)return res.status(400).json({ok:false,error:'INVALID_ADDRESS_COUNT'});
  const norm=v=>s(v).replace(/\s+/g,' ').toLowerCase();
  const phone=v=>s(v).replace(/\D/g,'');
  const signature=a=>[norm(a.receiver_name),phone(a.receiver_mobile||a.receiver_phone),norm(a.zipcode),norm(a.address1),norm(a.address2)].join('\x1f');
  const items=[],keys=new Set();
  for(const v of raw){
    const key=s(v&&v.ma_idx);
    if(!/^\d{1,20}$/.test(key)||keys.has(key))return res.status(400).json({ok:false,error:'INVALID_CAFE24_KEY'});
    keys.add(key);
    if(action==='delete'){items.push({ma_idx:key});continue;}
    const a=addressPayload(Object.assign({},v,{address_id:''}),memberId);
    a.cafe24_ma_idx=key;
    if(!a.receiver_name||!a.zipcode||!a.address1||!phone(a.receiver_mobile||a.receiver_phone))return res.status(400).json({ok:false,error:'INCOMPLETE_ADDRESS'});
    if([a.address_name,a.receiver_name,a.receiver_phone,a.receiver_mobile,a.zipcode,a.address1,a.address2].some(x=>/[\*●•]/.test(s(x))))return res.status(400).json({ok:false,error:'MASKED_ADDRESS'});
    if(v.__gm_verified===false)return res.status(400).json({ok:false,error:'UNVERIFIED_ADDRESS'});
    a.is_default=yn(v.is_default);
    items.push(a);
  }
  // Default is unknown when Cafe24 does not expose it; leave existing default unchanged.
  if(items.filter(a=>a.is_default==='Y').length>1)return res.status(400).json({ok:false,error:'AMBIGUOUS_DEFAULT'});
  const client=await pool.connect().catch(()=>null);
  if(!client)return res.status(503).json({ok:false,error:'DB_UNAVAILABLE'});
  try{
    await client.query('BEGIN');
    // Serialize requests for this member; protect the same key across concurrent calls.
    const owner=await client.query('SELECT member_id FROM gm_member WHERE member_id=$1 FOR UPDATE',[memberId]);
    if(!owner.rowCount){await client.query('ROLLBACK');return res.status(404).json({ok:false,error:'MEMBER_NOT_FOUND'});}
    // Migration 138 must already exist; never auto-execute DDL.
    const current=await client.query('SELECT * FROM gm_member_address WHERE member_id=$1 ORDER BY created_at ASC,address_id ASC FOR UPDATE',[memberId]);
    const rows=current.rows,used=new Set(),updated=[],linked=[],inserted=[],deleted=[];
    if(action==='delete'){
      // Individual delete is only called AFTER the native Cafe24 deletion was confirmed.
      for(const a of items){for(const row of rows){if(s(row.cafe24_ma_idx)!==a.ma_idx)continue;
        await client.query('DELETE FROM gm_member_address WHERE member_id=$1 AND address_id=$2',[memberId,row.address_id]);deleted.push(row.address_id);
      }}
    }else{
      for(const a of items){
        // First preserve the Cafe24 key mapping, even for a changed address.
        let found=rows.find(r=>s(r.cafe24_ma_idx)===a.cafe24_ma_idx&&!used.has(s(r.address_id)));
        const exact=!!found;
        // An identical name, normalized phone and full address can backfill any
        // unlinked record, including when several identical rows exist.
        if(!found)found=rows.find(r=>!s(r.cafe24_ma_idx)&&!used.has(s(r.address_id))&&signature(r)===signature(a));
        const fields=[a.address_name,a.receiver_name,a.receiver_phone,a.receiver_mobile,a.zipcode,a.address1,a.address2,a.address_old,a.address_full,a.sido,a.sigungu,a.eup_myeon_dong,a.customs_clearance_code,a.delivery_memo,a.cafe24_ma_idx,memberId];
        if(found){
          // Preserve the row and updated_at when nothing actually changed.
          // This makes repeat page visits idempotent (updated_count=0).
          const compareFields=['address_name','receiver_name','receiver_phone','receiver_mobile',
            'zipcode','address1','address2','address_old','address_full','sido','sigungu',
            'eup_myeon_dong','customs_clearance_code','delivery_memo','cafe24_ma_idx'];
          const changed=compareFields.some(k=>s(found[k])!==s(a[k]));
          if(changed){
            await client.query(`UPDATE gm_member_address SET address_name=$1,receiver_name=$2,receiver_phone=$3,receiver_mobile=$4,zipcode=$5,address1=$6,address2=$7,address_old=$8,address_full=$9,sido=$10,sigungu=$11,eup_myeon_dong=$12,customs_clearance_code=$13,delivery_memo=$14,cafe24_ma_idx=$15,updated_at=NOW() WHERE member_id=$16 AND address_id=$17`,[...fields,found.address_id]);
            (exact?updated:linked).push(found.address_id);
          }
          used.add(s(found.address_id));
        }else{
          const newId=id('GMA_');
          await client.query(`INSERT INTO gm_member_address (address_id,member_id,address_name,receiver_name,receiver_phone,receiver_mobile,zipcode,address1,address2,address_old,address_full,sido,sigungu,eup_myeon_dong,customs_clearance_code,delivery_memo,is_default,cafe24_ma_idx,created_at,updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'N',$17,NOW(),NOW())`,[newId,memberId,a.address_name,a.receiver_name,a.receiver_phone,a.receiver_mobile,a.zipcode,a.address1,a.address2,a.address_old,a.address_full,a.sido,a.sigungu,a.eup_myeon_dong,a.customs_clearance_code,a.delivery_memo,a.cafe24_ma_idx]);
          used.add(newId);inserted.push(newId);
        }
      }
      if(full){
        // Includes duplicate Glomart rows and rows missing from the Cafe24 snapshot.
        // The caller must supply a fully checked nonpaginated Cafe24 address list.
        for(const row of rows){if(used.has(s(row.address_id)))continue;
          await client.query('DELETE FROM gm_member_address WHERE member_id=$1 AND address_id=$2',[memberId,row.address_id]);deleted.push(row.address_id);
        }
      }
      const defaults=items.filter(a=>a.is_default==='Y');
      if(defaults.length===1){
        await client.query("UPDATE gm_member_address SET is_default=CASE WHEN cafe24_ma_idx=$2 THEN 'Y' ELSE 'N' END,updated_at=NOW() WHERE member_id=$1 AND is_default IS DISTINCT FROM CASE WHEN cafe24_ma_idx=$2 THEN 'Y' ELSE 'N' END",[memberId,defaults[0].cafe24_ma_idx]);
      }
    }
    await client.query('COMMIT');
    console.info('[GM_CAFE24_ADDRESS_SYNC_V028]',{action,full,linked:linked.length,updated:updated.length,inserted:inserted.length,deleted:deleted.length});
    res.set('Cache-Control','no-store');res.json({ok:true,action,full,linked_count:linked.length,updated_count:updated.length,added_count:inserted.length,deleted_count:deleted.length});
  }catch(e){await client.query('ROLLBACK').catch(()=>{});console.error('[GM_CAFE24_ADDRESS_SYNC_V028]',e.code||'',e.message||'');res.status(500).json({ok:false,error:'CAFE24_SYNC_FAILED'});}
  finally{client.release();}
});
// GM_CAFE24_ADDRESS_SYNC_V028_END




// GM_CAFE24_ADDRESS_TEST_V031_BEGIN
// Temporary authenticated mirror for the Cafe24 personal address test panel.
// The regular address/list API remains unchanged for existing clients.
router.get('/api/gm/member/address/cafe24/test-list-v031', async (req,res)=>{
  res.set('Cache-Control','no-store');
  const memberId=s(req.query&&req.query.member_id);
  const verified=require('./gm_member_access_guard').validate(req);
  if(!memberId||!verified||verified!==memberId)return res.status(401).json({ok:false,error:'MEMBER_ACCESS_DENIED'});
  const pool=db(req);
  if(!pool)return res.status(503).json({ok:false,error:'DB_UNAVAILABLE'});
  try{
    const result=await pool.query(`SELECT address_id,cafe24_ma_idx,address_name,receiver_name,receiver_phone,receiver_mobile,zipcode,address1,address2,is_default
      FROM gm_member_address WHERE member_id=$1
      ORDER BY is_default DESC,updated_at DESC,created_at DESC`,[verified]);
    return res.json({ok:true,items:result.rows});
  }catch(e){console.error('[GM_CAFE24_ADDRESS_TEST_V031]',e.code||'',e.message||'');return res.status(500).json({ok:false,error:'ADDRESS_TEST_READ_FAILED'});}
});
// GM_CAFE24_ADDRESS_TEST_V031_END

module.exports=router;
// Decoding authenticates the issuer only. Recheck the live G-PAY assignment before use.
module.exports.decodeAgentSession=gmAgentSessionDecode;
module.exports.activeShopOwner=async function(req,member){
 const match=/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(req.get('authorization')||'');
 const agent=match&&gmAgentSessionDecode(match[1]);
 if(!agent||agent.sub!==member)return null;
 try{
  const current=await gmAgentAssignment(agent.sub);
  return current.assigned===true&&String(current.agency_id)===String(agent.agent)?agent.sub:null;
 }catch(_){return null;}
};
