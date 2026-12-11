import { DATABASE } from './environment.mjs';
// Only authentication handshakes; never issue SQL against other databases.
// A successful handshake is a blocker even if no tables happen to be readable.
export async function assertOtherDatabasesBlocked(client, url, makeClient){
  const {rows}=await client.query(`SELECT datname, has_database_privilege(current_user,oid,'CONNECT') AS can_connect FROM pg_database WHERE datallowconn AND datname<>current_database() ORDER BY datname`);
  const allowed=[];const inconclusive=[];
  for(const row of rows){
    const other=new URL(url); other.pathname='/'+encodeURIComponent(row.datname);
    const probe=makeClient(other.href);let connected=false;
    try{await probe.connect();connected=true;}
    catch(e){if(!['28000','42501'].includes(e?.code))inconclusive.push(row.datname);}
    finally{await probe.end().catch(()=>{});}
    if(connected)allowed.push(row.datname);
  }
  if(allowed.length||inconclusive.length){
    // Avoid leaking driver messages, URL or passwords. Names are escaped as JSON.
    throw new Error(`PostgreSQL: роль ${DATABASE} не изолирована от других баз. Доступны: ${JSON.stringify(allowed)}; не удалось подтвердить запрет: ${JSON.stringify(inconclusive)}. Требуется отдельное согласование pg_hba.conf/ACL.`);
  }
  console.log(`PostgreSQL: запрет подключения к ${rows.length} другим базам подтверждён (локальный TCP; ACL PUBLIC учитывается).`);
}
