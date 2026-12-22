'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const {pipeline} = require('node:stream');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function atomic(file, bytes) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, file);
}
function write(file, data) {
  atomic(file+'.gz', zlib.gzipSync(JSON.stringify(data), {level: 6}));
}
function read(file) {
  return JSON.parse(zlib.gunzipSync(fs.readFileSync(file+'.gz')).toString('utf8'));
}
function send(res,file) {
  const gz = file+'.gz';
  res.vary('Accept-Encoding');
  res.type('application/json');
  const encoding = res.req.acceptsEncodings('gzip','identity');
  if (!encoding) return res.sendStatus(406);
  if (encoding==='gzip') {
    res.set('Content-Encoding','gzip');
    res.set('Content-Length',String(fs.statSync(gz).size));
  }
  const streams=[fs.createReadStream(gz)];
  if(encoding!=='gzip') streams.push(zlib.createGunzip());
  pipeline(...streams,res,err=>{if(err&&!res.destroyed)res.destroy(err);});
}

// The primary key names a release and one of its fixed, server-defined files.
// Never use a database value as a path. A missing or damaged part invalidates the set.
async function init(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS gm_category_pack_archive (
    release_key text NOT NULL, part text NOT NULL, digest text NOT NULL,
    payload bytea NOT NULL, saved_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY(release_key,part))`);
}
function parts(meta) {
  const {base_started_at:b,last_updated_at:u,languages:langs}=meta;
  if (![b,u].every(t=>/^\d{8}_\d{4}$/.test(t))||!langs.every(l=>/^[a-z]{2}$/.test(l))) throw Error('INVALID_PACK_PATH');
  return [
    ...langs.map(l=>'base/'+b+'/'+l+'.json.gz'),
    ...((meta.download_base||b)===u?[]:langs.map(l=>'delta/'+u+'/'+l+'.json.gz')),
    'hnsw/'+u+'/index.json.gz','_state/category_base_snapshot.json.gz'
  ];
}
function release(b,u,bv,dv) { return ['v1',b,u,bv,b===u?0:dv].join(':'); }
async function save(db,root,meta,onPublish,snapshot) {
  await init(db);
  const key=release(meta.base_started_at,meta.last_updated_at,meta.base_version,meta.delta_versions.at(-1));
  const client=await db.connect();
  try {
    await client.query('BEGIN');
    for(const name of [...parts(meta),'meta']) {
      const bytes=name==='meta'?Buffer.from(JSON.stringify(meta)):
        (snapshot&&name.startsWith('_state/'))?snapshot:fs.readFileSync(path.join(root,name));
      await client.query(`INSERT INTO gm_category_pack_archive(release_key,part,digest,payload)
        VALUES($1,$2,$3,$4) ON CONFLICT(release_key,part) DO UPDATE
        SET digest=excluded.digest,payload=excluded.payload,saved_at=now()`,[key,name,hash(bytes),bytes]);
    }
    await client.query(`DELETE FROM gm_category_pack_archive WHERE release_key NOT IN
      (SELECT release_key FROM gm_category_pack_archive WHERE part='meta' ORDER BY saved_at DESC LIMIT 2)`);
    if(onPublish)await onPublish(client);
    await client.query('COMMIT');
  } catch(e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {client.release();}
}
async function restore(db,root,b,u,bv,dv,langs) {
  await init(db);
  const key=release(b,u,bv,dv);
  const get=async name=>{
    const {rows:[row]}=await db.query('SELECT digest,payload FROM gm_category_pack_archive WHERE release_key=$1 AND part=$2',[key,name]);
    if(!row&&name==='meta')return null;
    if(!row||hash(row.payload)!==row.digest)throw Error('BAD_ARCHIVE_PART '+name);
    return row.payload;
  };
  const raw=await get('meta');
  if(!raw)return null;
  const m=JSON.parse(raw);
  if(m.base_started_at!==b||m.last_updated_at!==u||JSON.stringify(m.languages)!==JSON.stringify(langs))throw Error('BAD_ARCHIVE_META');
  for(const name of parts(m))atomic(path.join(root,name),await get(name));
  atomic(path.join(root,'meta.json'),raw);
  return m;
}
module.exports={atomic,write,read,send,save,restore};
