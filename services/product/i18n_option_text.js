'use strict';
// Internal table aliases only. Never persist a search title as a detail label.
module.exports=function optionTextSql(alias){
  if(!['o','s','gm_product_option'].includes(alias))throw Error('Invalid option alias');
  return `(CASE WHEN ${alias}.mall_code='ALKR' AND coalesce(${alias}.option_display_name,'') !~ '[^[:space:]]'
    THEN ${alias}.option_name ELSE ${alias}.option_display_name END)`;
};
