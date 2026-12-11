import { randomBytes } from 'node:crypto';
import { assertRunId } from './definitions.mjs';
export const runPrefix='qa-run-v1:';
export const states=['INITIALIZING','READY','USED','FAILED'];
export const newRunId=()=>randomBytes(16).toString('hex');
export function runKey(runId,state){assertRunId(runId);if(!states.includes(state))throw new Error('ACCEPTANCE_FIXTURES: неизвестное состояние.');return `${runPrefix}${runId}:${state}`;}
export function parseRunKey(key){const m=/^qa-run-v1:([0-9a-f]{32}):(INITIALIZING|READY|USED|FAILED)$/.exec(key);if(!m)throw new Error('ACCEPTANCE_FIXTURES: повреждён маркер набора.');return {runId:m[1],state:m[2]};}
export function selectRun(rows){const runs=rows.map(row=>({...parseRunKey(row.key),createdAt:row.createdAt}));if(new Set(runs.map(r=>r.runId)).size!==runs.length)throw new Error('ACCEPTANCE_FIXTURES: конфликт состояния набора.');return runs[0]??null;}
export function planRun(mode,current){
  if(mode==='seed-new')return {runId:newRunId(),create:true};
  if(mode==='seed'&&!current)return {runId:newRunId(),create:true};
  if(!current||current.state!=='READY')throw new Error('ACCEPTANCE_FIXTURES: нет готового набора. Выполните seed (первый запуск) или seed:new (новый набор).');
  return {runId:current.runId,create:false};
}
export async function transition(db,runId,from,to){
  if(!((from==='INITIALIZING'&&['READY','FAILED'].includes(to))||(from==='READY'&&to==='USED')))throw new Error('ACCEPTANCE_FIXTURES: недопустимый переход набора.');
  const r=await db.infrastructureMarker.updateMany({where:{key:runKey(runId,from)},data:{key:runKey(runId,to)}});if(r.count!==1)throw new Error('ACCEPTANCE_FIXTURES: конфликт состояния набора.');
}
