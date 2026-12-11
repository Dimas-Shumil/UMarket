import { readFile } from 'node:fs/promises';
import { assertRunId } from '../fixtures/definitions.mjs';
import { qaCredentials } from './credentials.mjs';
export async function fixtureContext(env=process.env){
  if(env.JM_ACCEPTANCE_RUN!=='1'||!env.JM_ACCEPTANCE_MANIFEST)throw new Error('Run via npm run test:e2e.');
  const data=JSON.parse(await readFile(env.JM_ACCEPTANCE_MANIFEST,'utf8'));
  if(data.version!==1||assertRunId(data.runId)!==env.JM_ACCEPTANCE_RUN_ID)throw new Error('Invalid QA manifest.');
  return {...data,credentials(alias){if(!Object.hasOwn(data.accounts,alias))throw new Error('Unknown QA alias.');return qaCredentials(data.runId,alias,env.AUTH_MASTER_KEY);},item(alias){if(!Object.hasOwn(data.items,alias))throw new Error('Unknown QA item.');return data.items[alias];}};
}
