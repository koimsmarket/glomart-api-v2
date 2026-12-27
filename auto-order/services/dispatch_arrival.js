'use strict';
// Coupang shows month/day in Korea time. Keep ambiguous or missing dates unknown.
module.exports=function arrival(value,now=Date.now()){
 if(typeof value!=='string'||!/^\d{1,2}\/\d{1,2}$/.test(value))return null;
 const [m,d]=value.split('/').map(Number);
 const kst=new Date(now+9*3600000);
 const year=kst.getUTCFullYear();
 const today=Date.UTC(year,kst.getUTCMonth(),kst.getUTCDate());
 for(const y of [year,year+1]){
  const date=new Date(Date.UTC(y,m-1,d));
  if(date.getUTCMonth()===m-1&&date.getUTCDate()===d&&date>=today&&date-today<=90*86400000)
   return date.toISOString().slice(0,10);
 }
 return null;
};
