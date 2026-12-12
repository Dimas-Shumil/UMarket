import {createHash} from 'node:crypto';
import {relative,resolve} from 'node:path';
// Node test reporter: ignore stdout/stderr, errors, diagnostics and raw names.
export function safeNodeRow(event,root=process.cwd(),platform=process.platform){
 if(!['test:pass','test:fail'].includes(event.type))return null;
 const d=event.data,source=relative(root,resolve(d.file??'')).replaceAll('\\','/');
 if(!/^(?:tests|acceptance)\/[a-z0-9/.-]+\.test\.mjs$/i.test(source)||!Number.isInteger(d.line)||d.line<1||d.details?.type==='suite')return null;
 const id=createHash('sha256').update(source+'\0'+d.line+'\0'+d.name).digest('hex').slice(0,24);
 const status=d.skip?'skipped':d.todo?'todo':event.type==='test:pass'?'passed':d.details?.error?.failureType==='cancelledByParent'?'cancelled':'failed';
 const allowedSkip=status==='skipped'&&((source==='tests/database.test.mjs'&&d.name==='PostgreSQL: connect, query, migrated schema and seed marker')||(platform==='win32'&&source==='tests/media.test.mjs'&&d.name==='06.5: symlink escape from media directory rejected'));
 return {id,source,line:d.line,status,allowedSkip,duration:Math.max(0,Math.round(Number(d.details?.duration_ms)||0))};
}
export default async function* (events){
 const rows=[];let summary;
 for await(const e of events){const row=safeNodeRow(e);if(row)rows.push(row);if(e.type==='test:summary'&&!e.data.file)summary=e.data;}
 const counts=Object.fromEntries(['tests','passed','failed','cancelled','skipped','todo'].map(k=>[k,Number(summary?.counts?.[k]??-1)]));
 yield JSON.stringify({schemaVersion:1,success:summary?.success===true,counts,rows})+'\n';
}
