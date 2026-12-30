'use strict';
// Keep codes and model numbers searchable. English words need a Korean resolution.
function english(q){
 return /^[\x20-\x7e]+$/.test(q)&&/[a-z]/i.test(q)&&
  !/^(?:USB|SSD|HDD|CPU|GPU|PC|TV|HDMI|LED|RAM|SD|DVD|CD|[A-Z]+[-.]?\d[\w.-]*|\d+[A-Z]+)$/i.test(q);
}
async function korean(pool,input){
 const text=String(input||'').trim();
 if(!english(text))return text;
 if(text.length>90)return '';
 const {normalizeKeyword}=require('../../routes/search_keyword');
 const seed=/^fish\s+sauce$/i.test(text)?'피쉬소스':'';
 const result=await normalizeKeyword(pool,{keyword:text,lang:'en',translated_keyword:seed});
 const ko=[result.main_keyword_ko,result.keyword_ko,seed].find(v=>v&&/[가-힣]/.test(v));
 return ko&&ko.length<=90&&!/[<>\x00-\x1f]|https?:\/\//i.test(ko)?ko:'';
}
// Outbound Coupang queries only. Pass decoded text once. Spaces become +
// and literal + becomes %2B. Never reserialize an original supplier URL.
function formQuery(fields){
 return new URLSearchParams(fields).toString();
}
async function detailLink(pool,raw){
 if(!raw)return '';
 const u=new URL(raw),q=u.searchParams.get('q')||'';
 if(!english(q.trim()))return raw;
 const ko=await korean(pool,q);
 if(!ko||u.searchParams.getAll('q').length!==1)return '';
 // Only adjust the outgoing query. Do not reserialize other supplier parameters.
 return raw.replace(/([?&])q=[^&#]*/,(_,separator)=>separator+formQuery({q:ko}));
}
module.exports={english,korean,detailLink,formQuery};
