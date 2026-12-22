'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('main builder category drilldown, paging, selection and write authentication',async t=>{
 const {chromium}=require('playwright');
 const browser=await chromium.launch({channel:'msedge',headless:true});
 t.after(()=>browser.close());
 const p=await browser.newPage();
 p.setDefaultTimeout(4000);
 const errors=[],calls=[];
 p.on('pageerror',e=>errors.push(e.message));
 const text=file=>fs.readFileSync('public/'+file,'utf8');
 const html=text('gm_data_builder.html').replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'');
 const root='FD-00-000-0000-0000-0000',leaf='FD-02-000-0000-0000-0000';
 await p.route('**/*',async r=>{
  const u=new URL(r.request().url());
  if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:html});
  if(u.pathname==='/api/gm/category/menu'){
   const child=u.searchParams.get('parent_code')===root;
   return r.fulfill({json:{ok:true,items:[{gm_code:child?leaf:root,name_ko:child?'Noodles':'Food',has_children:!child}]}});
  }
  if(u.pathname==='/api/gm/builder/main-display/query'){
   const b=r.request().postDataJSON();calls.push(b);
   return r.fulfill({json:{ok:true,rows:[{product_uid:'pid'+b.offset,product_name:'Noodle',normal_price:3000}],more:b.offset===0}});
  }
  return r.abort();
 });
 await p.goto('http://localhost/');
 await p.addScriptTag({content:text('builder/GM_BUILDER_COMMON.js')});
 await p.addScriptTag({content:text('builder/GM_BUILDER_MAIN.js')});
 await p.locator('#gmMainDisplay').evaluate(el=>el.style.display='block');
 await p.click('#gmMainMenu summary');
 await p.selectOption('#gmMainLevels select',root);
 await p.selectOption('#gmMainLevels select:nth-child(2)',leaf);
 await p.click('#gmMainDisplay [name=next]');
 await p.getByText('pid50',{exact:true}).click();
 assert.equal(calls[0].category,leaf);
 assert.equal(calls[1].offset,50);
 await p.click('#gmMainDisplay [data-action=show]');
 await p.waitForSelector('input[type=password]:visible');
 await p.keyboard.press('Escape');
 await p.click('#gmMainReset');
 await p.click('#gmMainTerms button:first-child');
 await p.waitForSelector('#gmMainDisplay tbody button');
 assert.equal(calls.at(-1).category,'');
 assert.equal(calls.at(-1).term,'신라면');
 assert.deepEqual(errors,[]);
});
