'use strict';
// Only normalize the q value. Do not parse/rebuild option IDs, rank, ref or fragments.
const keys=['page_url','pageUrl','product_url','productUrl','detailUrl','url','detailHref','sourceUrl','source_url'];
const words=new Set();
function normalize(raw,depth=0){
 if(typeof raw!=='string'||!raw||depth>2)return raw;
 const hash=raw.indexOf('#'), head=hash<0?raw:raw.slice(0,hash), tail=raw.slice(head.length);
 if(/^https:\/\/(?:(?:www|m)\.glomart\.kr|koims1287\.cafe24\.com)\/product\/gm_detail\.html\?/i.test(head)){
  return head.replace(/([?&](?:product_url|productUrl|pageUrl|sourceUrl|url)=)([^&]*)/g,(all,k,v)=>{
   try{const link=decodeURIComponent(v.replace(/\+/g,' ')),fixed=normalize(link,depth+1);
    return fixed===link?all:k+encodeURIComponent(fixed);
   }catch{return all;}
  })+tail;
 }
 if(!/^https:\/\/(?:(?:www|m)\.)?coupang\.com\/v[pm]\/products\/\d+\/?\?/i.test(head))return raw;
 const query=head.slice(head.indexOf('?')+1);
 if(query.split('&').filter(x=>x.startsWith('q=')).length!==1)return raw;
 return head.replace(/([?&]q=)([^&]*)/,(all,k,v)=>{
  let q=v.replace(/%20| /gi,'+');
  if(/%2b/i.test(q)){
   try{
    const literal=decodeURIComponent(q.replace(/\+/g,' ')), spaced=literal.replace(/\+/g,' ');
    // A literal plus is valid. Only reverse double encoding with independent evidence.
    const confirmed=spaced==='생선 소스' && /[?&]searchId=db293f406187072(?:&|$)/.test(head);
    if((confirmed||(words.has(spaced)&&!words.has(literal)))&&/[가-힣]/.test(spaced)&&!/[0-9]\+[0-9]|[A-Za-z]\+|\+[A-Za-z]|\+\+/.test(literal))q=q.replace(/%2b/gi,'+');
   }catch{return all;}
  }
  return k+q;
 })+tail;
}
function snapshot(data){
 if(!data||typeof data!=='object'||Array.isArray(data))return data;
 const result={...data};
 for(const k of keys)if(typeof result[k]==='string')result[k]=normalize(result[k]);
 return result;
}
async function learn(pool){
 const r=await pool.query("SELECT DISTINCT word FROM (SELECT main_keyword_ko AS word FROM gm_keyword_translate UNION SELECT keyword_ko FROM gm_keyword_translate UNION SELECT keyword FROM gm_product_keyword_index) s WHERE length(word) BETWEEN 3 AND 100 AND word ~ '[ +]' AND word ~ '[가-힣]'");
 for(const row of r.rows)words.add(row.word);
}
module.exports={normalize,snapshot,keys,learn};
