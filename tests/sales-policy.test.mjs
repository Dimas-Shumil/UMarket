import test from 'node:test';
import assert from 'node:assert/strict';
import { saleBase, calculateSale, discountLimit } from '../services/sales-policy.js';
test('discount limits and exact rounding',()=>{
 const s={staffDiscountLimitBps:500,managerDiscountLimitBps:1500};
 assert.equal(discountLimit('OWNER',s),null);assert.equal(discountLimit('STAFF',s),500);assert.equal(discountLimit('MANAGER',s),1500);
 assert.deepEqual(calculateSale(10001n,'percent','500',500,'Причина'),{discount:500n,total:9501n});
 assert.equal(calculateSale(10001n,'rubles','501',500,'Причина'),null);
 assert.equal(calculateSale(10000n,'percent','501',500,'Причина'),null);
 assert.deepEqual(calculateSale(10000n,'total','8500',1500,'Причина'),{discount:1500n,total:8500n});
 assert.equal(calculateSale(10000n,'total','8499',1500,'Причина'),null);
 assert.deepEqual(calculateSale(10000n,'total','1',null,'Причина'),{discount:9999n,total:1n});
 assert.equal(calculateSale(10000n,'total','0',null,'Причина'),null);
 assert.equal(calculateSale(10000n,'total','10001',null,'Причина'),null);
 assert.equal(calculateSale(10000n,'rubles','100','500','   '),null);
 assert.equal(calculateSale(10000n,'rubles','-1',null,'Причина'),null);
 assert.deepEqual(calculateSale(10000n,'percent','0',500,''),{discount:0n,total:10000n});
});
test('reserved price is a ceiling, not a floor',()=>{
 assert.equal(saleBase(120000n,100000n),100000n);assert.equal(saleBase(95000n,100000n),95000n);assert.equal(saleBase(95000n),95000n);
 assert.deepEqual(calculateSale(saleBase(95000n,100000n),'percent','500',500,'Причина'),{discount:4750n,total:90250n});
});
