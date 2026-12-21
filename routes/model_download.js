'use strict';

// Serve only versioned, public translation assets. Never accept a caller-supplied target.
const allowed = new Set(['en-uz','uz-en'].flatMap(pair =>
  ['config.json','model.bin','shared_vocabulary.json',`model.${pair}.spm`].map(name => pair+'/'+name)
));

function modelDownload(req, res) {
  const key = req.params.pair+'/'+req.params.file;
  if (!allowed.has(key)) return res.sendStatus(404);
  // SmartFit's R2_PUBLIC_BASE_URL may be the authenticated S3 endpoint.
  const base = process.env.GM_MODEL_PUBLIC_BASE_URL || 'https://pub-3af62418e8ea486eaa4809c2c62a9304.r2.dev';
  let url;
  try {
    url = new URL(base);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new Error('Invalid model storage URL');
  } catch {
    return res.set('Cache-Control','no-store').sendStatus(503);
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/language-models/hplt-v004/' + key;
  return res.set('Cache-Control','no-store').redirect(302,url.href);
}
module.exports = modelDownload;

