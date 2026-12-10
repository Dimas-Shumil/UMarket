import pg from 'pg';
import { loadEnv } from '../config/env.js';
import { createDatabaseConfig } from '../config/database.js';
// Read-only gate. Run before deploying 07.3 to each local database.
let client;
try {
 const env=loadEnv();client=new pg.Client(createDatabaseConfig(env));await client.connect();
 await client.query('BEGIN READ ONLY');
 const table=(await client.query(`SELECT to_regclass('"Transfer"') IS NOT NULL AS installed`)).rows[0].installed;
 const rows=(await client.query(`SELECT i.id,i.sku,i.uin,i."branchId",b.name AS branch FROM "Item" i LEFT JOIN "Branch" b ON b.id=i."branchId" WHERE i.status='IN_TRANSIT' ${table?`AND NOT EXISTS(SELECT 1 FROM "Transfer" t WHERE t."itemId"=i.id AND t.status IN ('IN_TRANSIT','RETURNING'))`:''} ORDER BY i.sku`)).rows;
 await client.query('ROLLBACK');
 if(rows.length){console.table(rows);console.error('Найдены экземпляры в пути без подтверждённого перемещения. Не запускайте миграцию до сверки фактического местонахождения. Скрипт ничего не изменил.');process.exitCode=1;}
 else console.log('Предварительная проверка 07.3 пройдена: бесхозных IN_TRANSIT нет.');
} catch(e){console.error('Предварительная проверка не выполнена: '+(e.code??e.name));process.exitCode=1;}
finally{await client?.end();}
