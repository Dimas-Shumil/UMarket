import {withDatabase} from './database.mjs';
import {tradePrefix,parseTradeKey,tradeDefinitions} from '../fixtures/trade-definitions.mjs';
import {qaCredentials} from './credentials.mjs';
export async function historicalCase(){return withDatabase(async db=>{
 const {rows}=await db.query('SELECT key FROM infrastructure_markers WHERE key LIKE $1 ORDER BY created_at DESC,key DESC',[tradePrefix+'%']);
 for(const {key} of rows){const t=parseTradeKey(key);if(t.group!=='collection'||t.state!=='COMPLETED')continue;const defs=tradeDefinitions(t.runId,t.group),c=defs.cases.historymedia,item=defs.items.find(i=>i.alias===c.aliases[0]);const a=qaCredentials(t.runId,c.buyerAlias);
  const {rows:[r]}=await db.query(`SELECT s.id AS "saleId",l."orderId" FROM "OfflineSale" s JOIN "OrderItem" l ON l."itemId"=s."itemId" JOIN "Order" o ON o.id=l."orderId" JOIN "CustomerProfile" p ON p.id=o."customerId" JOIN "User" u ON u.id=p."userId" WHERE s."itemId"=$1 AND u."emailKey"=$2 AND o.status='COMPLETED'`,[item.id,a.email]);if(r)return {...r,credentials:a};
 }throw new Error('QA_UI HISTORY_UNAVAILABLE');
});}
