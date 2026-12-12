import {randomBytes,randomUUID} from 'node:crypto';
const issued=new Set();
const runPattern=/^[a-f0-9]{32}$/;
export const scenarioPattern='^qa-auth-[a-z0-9-]+-[a-f0-9]{32}-[a-f0-9]{32}@example[.]test$';
export function password(){return 'Qa!'+randomBytes(32).toString('base64url');}
export function scenario(label,runId=process.env.JM_ACCEPTANCE_RUN_ID){
 if(!/^[a-z0-9-]{1,30}$/.test(label)||!runPattern.test(runId??''))throw new Error('QA invalid scenario identity');
 const email=`qa-auth-${label}-${runId}-${randomUUID().replaceAll('-','')}@example.test`;issued.add(email);return {email,password:password()};
}
export function assertOwnedScenario(email){if(!issued.has(email)||!new RegExp(scenarioPattern).test(email))throw new Error('QA non-scenario account');}
