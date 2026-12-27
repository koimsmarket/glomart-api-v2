'use strict';
// The GET transport has its own encoded length limit independent of the text budget.
async function gmTranslateParts(text,url,send){
  const points=Array.from(text);
  const capacity=12000-url('').length;
  let result='',start=0;
  while(start<points.length){
    let end=start,chars=0,size=0,cut=0;
    while(end<points.length){
      const c=points[end];
      chars+=c.length;
      size+=encodeURIComponent(c).length;
      if(chars>4000||size>capacity)break;
      end++;
      if(/[\s,，。;；!?]/u.test(c))cut=end;
    }
    if(end<points.length&&cut>start+(end-start)*0.65)end=cut;
    if(end===start)throw Error('TRANSLATION_URL_LIMIT');
    const raw=points.slice(start,end).join('');
    const part=raw.trim();
    if(part){
      const translated=await send(part);
      if(translated===null)return null;
      if(!translated?.trim()||(/[가-힣]/.test(part)&&part===translated.trim()))throw Error('INCOMPLETE_TRANSLATION');
      if(result&&(/^\s/.test(raw)||/[\s,，。;；!?]/.test(points[start-1])))result+=' ';
      result+=translated.trim();
    }
    start=end;
  }
  return result;
}
