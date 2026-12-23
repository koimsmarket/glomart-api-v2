'use strict';
// Estimate for one qualifying resident personal-service payment. Never posts tax by itself.
const estimate=total=>require('../public/builder/GM_MONTHLY_POLICY').tax(total,'domestic');
// The caller must supply reviewed amounts for this recipient, month and gross.
// A registration flag alone cannot establish residency, exemptions or income classification.
function reviewedTax(total,review){
 if(!review||review.gross!==total||!['withheld','not_subject','small_exempt'].includes(review.tax_basis)
  ||typeof review.review_id!=='string'||!review.review_id.trim()||review.review_id.length>100)
  throw Error('tax review required');
 const {income_tax,local_tax,tax_basis}=review;
 if(![income_tax,local_tax].every(n=>Number.isSafeInteger(n)&&n>=0)
  ||income_tax+local_tax>total||(tax_basis==='withheld')!==(income_tax>0)
  ||(!income_tax&&local_tax!==0))throw Error('invalid reviewed tax');
 return {income_tax,local_tax};
}
module.exports={estimate,reviewedTax};
