import { loadEnv } from '../config/env.js';
import { cleanupMedia } from '../services/media-cleanup.service.js';
let db;
try{const env=loadEnv();if(env.NODE_ENV==='test')throw new Error('Use isolated media tests instead of this script');if(process.argv.slice(2).some(a=>a!=='--dry-run'))throw new Error('Unknown argument');const {createDatabase}=await import('../lib/prisma.js');db=createDatabase(env);await db.connect();const report=await cleanupMedia(db.prisma,env,{dryRun:process.argv.includes('--dry-run')});console.log(JSON.stringify(report,null,2));if(report.failed)process.exitCode=1;}catch(e){console.error('Не удалось выполнить очистку:',e.name);process.exitCode=1;}finally{await db?.disconnect();}
