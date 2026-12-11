import { createHmac } from 'node:crypto';
import { accountEmail } from '../fixtures/definitions.mjs';
export function qaCredentials(runId,alias,key=process.env.AUTH_MASTER_KEY){
  if(!/^[a-f0-9]{64}$/i.test(key??''))throw new Error('ACCEPTANCE_FIXTURES: отсутствует ключ QA.');
  const email=accountEmail(runId,alias);
  return {email,password:'Qa!'+createHmac('sha256',Buffer.from(key,'hex')).update(`umarket-acceptance/password/v1\0${email}`).digest('base64url')};
}
