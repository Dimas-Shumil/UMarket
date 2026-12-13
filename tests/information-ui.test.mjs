import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {branches} from '../site/js/branch-data.js';
import {validateFitting,selectedValue} from '../site/js/fitting.js';
import {catalogPreview} from '../services/catalog-preview.service.js';
const slugs=['about','stores','contacts','delivery','guarantees-returns','fitting','installments','exchange','privacy-policy','personal-data-consent','offer','marketing-consent','cookies'];
const html=path=>readFile(new URL('../public/'+path+'.html',import.meta.url),'utf8');
test('information: thirteen complete pages, valid local assets and shared links',async()=>{
 for(const slug of slugs){const source=await html(slug);assert.match(source,/<main class="info-page shell" id="main">/);assert.match(source,/<h1>/);for(const [,asset] of source.matchAll(/(?:src|href)="(\/site\/[^"#]+)(?:#[^"]*)?"/g))await access(new URL('..'+asset,import.meta.url));for(const dest of slugs)assert.ok(source.includes('href="/'+dest+'"'),slug+' -> '+dest);}
});
test('information: buyer navigation and legal document states',async()=>{
 for(const slug of ['index','catalog','product','cart','favorites','checkout','login','account/index']){const source=await html(slug);for(const dest of slugs)assert.ok(source.includes('href="/'+dest+'"'),slug+' -> '+dest);assert.doesNotMatch(source,/data-topic="(?:delivery|guarantees|stores|privacy|offer|exchange|installments)"/);}
 for(const slug of slugs.slice(-5).filter(slug=>slug!=='personal-data-consent')){const source=await html(slug);assert.match(source,/Проект документа\. Не вступил в действие/);}
 const consent=await html('personal-data-consent');assert.match(consent,/Редакция № 1\./);assert.doesNotMatch(consent,/Проект документа\. Не вступил в действие|\[УТОЧНИТЬ/);
});
test('information: store directory and catalog use consistent IDs without real inventory',async()=>{const stores=await html('stores');const data=catalogPreview({NODE_ENV:'development'});assert.equal(branches.length,4);for(const branch of branches){assert.ok(!stores.includes('id="'+branch.id+'"'));assert.ok(data.branches.some(b=>b.id===branch.id&&b.name===branch.name+' (демо)'));}assert.match(stores,/data-directory/);assert.match(await html('exchange'),/Пирятинская, 7А/);});
test('fitting: only known product and store, fake contact and explicit demo confirmation',()=>{const {products}=catalogPreview({NODE_ENV:'development'});const sample={product:products[0].slug,branch:branches[0].id,name:'Анна',phone:'+7 (900) 000-00-00',consent:true};assert.ok(validateFitting(sample,products));for(const update of [{product:'unknown'},{branch:'unknown'},{name:' '},{phone:'123'},{consent:false}])assert.equal(validateFitting({...sample,...update},products),false);assert.equal(selectedValue('unknown',branches),'');assert.equal(validateFitting(sample,[]),false);});
