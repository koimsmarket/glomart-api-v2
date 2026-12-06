'use strict';
// V003: complete existing category language cells only; never overwrite translations.
// Admin-only finalization is enforced in routes/builder/admin_reauth.js.
const LANGS=require('../ui/ui_dictionary_v2').FOREIGN;
const quote=s=>'"'+s.replace(/"/g,'""')+'"';
async function columns(db){
 const r=await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='gm_category'");
 const cols=new Set(r.rows.map(x=>x.column_name));
 if(!cols.has('name_ko'))throw Error('CATEGORY_SOURCE_COLUMN_MISSING');
 if(LANGS.some(l=>!cols.has('name_'+l)))throw Error('CATEGORY_LANGUAGE_COLUMNS_MISSING');
 return cols;
}
function missingExpr(){return LANGS.map(l=>`NULLIF(BTRIM(${quote('name_'+l)}::text),'') IS NULL`).join(' OR ');}
async function inspect(db){
 await columns(db);
 const r=await db.query(`SELECT COUNT(*)::int AS n FROM gm_category WHERE NULLIF(BTRIM(name_ko),'') IS NOT NULL AND (${missingExpr()})`);
 return Number(r.rows[0].n||0);
}
// PC-only: legacy combined completion may inspect but must not translate categories.
async function complete(db,progress){
 progress.total.category=0;progress.done.category=0;progress.failed.category=0;
 progress.remaining.category=await inspect(db);
 return progress.remaining.category===0;
}
// Category BASE/DELTA ownership remains in the existing asset pack manager.
// This function is called only after both dictionaries pass final missing-cell checks.
async function publish(db){
 // Legacy combined finalization may reuse an already published category pack,
 // but must not create a new category version behind the administrator's back.
 const mgr=require('../../asset_pack_manager');
 const state=await mgr.versionState(db);
 if(!state.base_started_at||!await mgr.publishedCategoryMatches(db))throw Error('CATEGORY_MANUAL_JSON_AND_VERSION_REQUIRED');
 return {ok:true,unchanged:true,version:state.last_updated_at};
}
module.exports={inspect,complete,publish,LANGS};
