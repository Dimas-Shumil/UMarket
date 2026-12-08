import test from 'node:test';
import assert from 'node:assert/strict';
import { schemas,filters } from '../controllers/admin-catalog.controller.js';

test('06.4: strict administration input, no stock or publication fields in edit',()=>{
 const id=crypto.randomUUID(), cat={id,name:'Категория',description:null,sortOrder:0};
 const s=schemas('category');assert.ok(s.create.safeParse(cat).success);
 for(const extra of [{status:'PUBLISHED'},{isSystem:true},{sortOrder:-1},{slug:'../x'},{slug:'ABC'}])assert.equal(s.create.safeParse({...cat,...extra}).success,false);
 const p=schemas('product'), body={id,name:'Кольцо',description:null,manufacturer:null,categoryId:id,collectionIds:[]};
 assert.ok(p.create.safeParse(body).success);
 for(const extra of [{priceKopecks:100},{branchId:id},{items:[]},{collectionIds:[id,id]},{status:'PUBLISHED'}])assert.equal(p.create.safeParse({...body,...extra}).success,false);
 const {id:ignored,...fields}=body;
 assert.ok(p.patch.safeParse({...fields,version:1}).success);
 assert.equal(p.patch.safeParse({...fields,slug:'new-address',version:1}).success,false);
 assert.equal(p.revision.safeParse({version:0}).success,false);
 assert.ok(filters.safeParse({page:'1',limit:'30',stock:'empty'}).success);
 assert.equal(filters.safeParse({limit:'999'}).success,false);
});
