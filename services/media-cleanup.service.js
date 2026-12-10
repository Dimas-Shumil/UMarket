import { readdir, lstat, rm } from 'node:fs/promises';
import path from 'node:path';
import { limits, uuidPattern, assetKey } from '../config/media.js';
import { mediaStorage } from '../lib/media-storage.js';
const empty={orderMedia:{none:{}},fittingMedia:{none:{}},saleMedia:{none:{}},orderDocuments:{none:{}},saleDocuments:{none:{}},productMediaLinks:{none:{}},itemMediaLinks:{none:{}},branchMediaLinks:{none:{}},itemDocumentLinks:{none:{}}};
const candidates=now=>({storageKind:'UPLOAD',...empty,OR:[{state:'DELETING'},{state:{in:['STAGED','UPLOADING']},expiresAt:{lte:now}},{state:'READY',createdAt:{lte:new Date(+now-limits.ttl)}}]});
// Same advisory lock as ownerTransaction: no gallery attach can race a cleanup claim.
async function locked(db,fn){return db.$transaction(async tx=>{await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended('umarket:first-owner', 601))`;return fn(tx);},{timeout:20000});}
export async function cleanupMedia(db,env,{dryRun=false,now=new Date()}={}){
  const storage=mediaStorage(env),where=candidates(now),report={dryRun,candidates:0,removed:0,temporary:0,failed:0};
  const rows=await db.asset.findMany({where,select:{id:true,objectKey:true},orderBy:{id:'asc'}});report.candidates=rows.length;
  for(const row of rows){try{
    if(row.objectKey!==assetKey(row.id))throw new Error('Invalid stored key');if(dryRun)continue;
    const claimed=await locked(db,async tx=>(await tx.asset.updateMany({where:{id:row.id,...where},data:{state:'DELETING',access:'PRIVATE',expiresAt:now}})).count===1);
    if(!claimed)continue;await storage.remove(row.id);
    await locked(db,async tx=>{const deleted=await tx.asset.deleteMany({where:{id:row.id,storageKind:'UPLOAD',state:'DELETING',...empty}});if(deleted.count){await tx.auditEvent.create({data:{objectType:'Asset',objectId:row.id,action:'MEDIA_CLEANED',changes:{reason:'unreferenced_or_expired'}}});report.removed++;}});
  }catch{report.failed++;}}
  // Incoming temp directories never contain published data. A 24-hour grace period exceeds upload/worker deadlines.
  const tmp=path.join(storage.root,'tmp');try{const rootStat=await lstat(storage.root),tmpStat=await lstat(tmp);if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||!tmpStat.isDirectory()||tmpStat.isSymbolicLink())throw new Error('Unsafe temporary directory');
    for(const entry of await readdir(tmp,{withFileTypes:true})){if(!entry.isDirectory()||entry.isSymbolicLink()||!/^upload-[a-zA-Z0-9]+$/.test(entry.name))continue;const dir=path.join(tmp,entry.name),st=await lstat(dir);if(st.isSymbolicLink()||!st.isDirectory()||st.mtimeMs>+now-limits.ttl)continue;report.temporary++;if(!dryRun)await rm(dir,{recursive:true,force:true});}
  }catch(e){if(e.code!=='ENOENT')report.failed++;}
  return report;
}
