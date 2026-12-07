import { test } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { loadEnv } from '../config/env.js';

// Every fixture lives inside a rolled-back transaction in the verified test database.
test('05.2: directory, identity, legal history and physical stock constraints', async () => {
  assert.equal(process.env.NODE_ENV, 'test');
  const db = new pg.Client({ connectionString: loadEnv().DATABASE_URL });
  await db.connect();
  const id = () => crypto.randomUUID();
  async function reject(sql, args, code) {
    await db.query('SAVEPOINT invalid_input');
    try {
      await assert.rejects(db.query(sql, args), { code });
    } finally {
      await db.query('ROLLBACK TO SAVEPOINT invalid_input');
    }
  }
  try {
    await db.query('BEGIN');
    const codes = ['abakan-piryatinskaya','abakan-chertygasheva','abakan-nekrasova','abakan-torgovaya'];
    const directory = await db.query(`SELECT b.id, b.code,
      (SELECT count(*)::int FROM "BranchHours" h WHERE h."branchId"=b.id
       AND h."opensAt"='09:00' AND h."closesAt"='20:00') AS days,
      (SELECT count(*)::int FROM "BranchContact" c WHERE c."branchId"=b.id
       AND c.kind='phone' AND c.value IN ('+73902355000','+79835855000')) AS phones
      FROM "Branch" b WHERE b.code=ANY($1)`, [codes]);
    assert.equal(directory.rowCount, 4);
    assert.ok(directory.rows.every(row => row.days === 7 && row.phones === 2));
    const branch = directory.rows[0].id;
    const user = id(), customer = id(), session = id(), list = id();
    const email = user + '@example.test';
    const newUser = 'INSERT INTO "User" (id,email,"emailKey","passwordHash") VALUES ($1,$2,$3,$4)';
    await db.query(newUser, [user,email,email,'test-only']);
    await reject(newUser,[id(),email,email,'test-only'],'23505');
    await db.query('INSERT INTO "CustomerProfile" (id,"userId") VALUES ($1,$2)', [customer,user]);
    await db.query(`INSERT INTO "Session" (id,"tokenDigest","idleExpiresAt","expiresAt")
      VALUES ($1,$2,now()+interval '1 hour',now()+interval '2 hours')`,[session,id()]);
    const newList = 'INSERT INTO "ShoppingList" (id,"customerId","guestSessionId") VALUES ($1,$2,$3)';
    await reject(newList,[id(),null,null],'23514');
    await reject(newList,[id(),customer,session],'23514');
    await db.query(newList,[list,customer,null]);
    await db.query(newList,[id(),null,session]);
    await reject(newList,[id(),customer,null],'23505');

    const category = id(), product = id(), item = id(), sku = item.toUpperCase();
    await db.query('INSERT INTO "Category" (id,slug,name) VALUES ($1,$2,$3)',[category,category,'Кольца']);
    await db.query('INSERT INTO "Product" (id,slug,name,"categoryId") VALUES ($1,$2,$3,$4)',[product,product,'Кольцо',category]);
    const newItem = `INSERT INTO "Item" (id,sku,uin,condition,status,"productId","branchId","priceKopecks","weightGrams")
      VALUES ($1,$2,$3,'NEW','AT_BRANCH',$4,$5,$6,3.257)`;
    await db.query(newItem,[item,sku,'0000123',product,branch,10001]);
    await reject(newItem,[id(),sku,null,product,branch,1],'23505');
    await reject(newItem,[id(),id().toUpperCase(),'0000123',product,branch,1],'23505');
    await reject(newItem,[id(),id().toUpperCase(),null,product,null,1],'23514');
    await reject(newItem,[id(),id().toUpperCase(),null,product,branch,-1],'23514');
    assert.equal((await db.query('SELECT "weightGrams" FROM "Item" WHERE id=$1',[item])).rows[0].weightGrams,'3.257');
    const cart = 'INSERT INTO "CartLine" (id,"listId","itemId") VALUES ($1,$2,$3)';
    await db.query(cart,[id(),list,item]);
    await reject(cart,[id(),list,item],'23505');
    await reject(cart,[id(),list,id()],'23503');
    const legal = id(), version = id();
    await db.query('INSERT INTO "LegalDocument" (id,code,title) VALUES ($1,$2,$3)',[legal,legal,'Условия']);
    const publish = `INSERT INTO "LegalVersion" (id,"documentId",revision,content,"contentHash",status,"publishedAt")
      VALUES ($1,$2,$3,'text','fixture','PUBLISHED',now())`;
    await db.query(publish,[version,legal,1]);
    await reject(publish,[id(),legal,2],'23505');
    await reject('UPDATE "LegalVersion" SET content=$1 WHERE id=$2',['replacement',version],'P0001');
    const audit = id();
    await db.query('INSERT INTO "AuditEvent" (id,action,"objectType","objectId") VALUES ($1,$2,$3,$4)',[audit,'READ','Item',item]);
    await reject('DELETE FROM "AuditEvent" WHERE id=$1',[audit],'P0001');
  } finally {
    try { await db.query('ROLLBACK'); } finally { await db.end(); }
  }
});
