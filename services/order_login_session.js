'use strict';
const crypto=require('node:crypto');
const digest=s=>crypto.createHash('sha256').update(s).digest('hex');
const key=req=>{
 const match=/^Bearer (oc1_[A-Za-z0-9_-]{43})$/.exec(req.get('authorization')||'');
 return match?digest(match[1]):null;
};
let ready;
async function init(pool){
 if(!ready)ready=pool.query(`CREATE TABLE IF NOT EXISTS gm_order_login_session(
 token_hash text PRIMARY KEY,member_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now())`).catch(e=>{ready=null;throw e});
 await ready;
}
exports.issue=async(pool,id,verifiedHash)=>{
 await init(pool);
 const token='oc1_'+crypto.randomBytes(32).toString('base64url');
 const r=await pool.query('INSERT INTO gm_order_login_session(token_hash,member_id) SELECT $1,member_id FROM gm_member WHERE member_id=$2 AND password_hash=$3',[digest(token),id,verifiedHash]);
 return r.rowCount===1?token:null;
};
exports.owner=async(req,pool)=>{
 const h=key(req);if(!h)return null;
 const r=await pool().query(`SELECT s.member_id FROM gm_order_login_session s JOIN gm_member m ON m.member_id=s.member_id
 WHERE s.token_hash=$1 AND m.password_hash IS NOT NULL AND (m.password_updated_at IS NULL OR m.password_updated_at<=s.created_at)`,[h]);
 return r.rowCount===1?r.rows[0].member_id:null;
};
exports.revoke=async(pool,req)=>{
 const h=key(req);if(h)await pool.query('DELETE FROM gm_order_login_session WHERE token_hash=$1',[h]);
};
