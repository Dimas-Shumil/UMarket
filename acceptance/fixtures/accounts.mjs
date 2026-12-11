import { employeeDefinitions,buyerAliases,absentAliases,fixtureId } from './definitions.mjs';
import { qaCredentials } from '../helpers/credentials.mjs';
import { hashPassword,verifyPassword } from '../../config/auth.js';
import assert from 'node:assert/strict';
export async function createAccounts(db,runId,base){
  const definitions=[...employeeDefinitions.filter(x=>x.alias!=='OWNER'),...buyerAliases.map(alias=>({alias}))];
  const rows=[];
  for(const d of definitions){const c=qaCredentials(runId,d.alias);rows.push({d,email:c.email,passwordHash:await hashPassword(c.password)});}
  await db.$transaction(async tx=>{
    for(const {d,email,passwordHash} of rows){
      const id=fixtureId(runId,d.alias),person={firstName:'QA',lastName:d.alias};
      await tx.user.create({data:{id,email,emailKey:email,passwordHash,status:'ACTIVE',emailVerifiedAt:new Date(),...(d.role?{employee:{create:{id:fixtureId(runId,d.alias+':employee'),...person,role:d.role,active:true,assignments:{create:d.branches.map(b=>({branchId:base.branchIds[b]}))}}}}:{profile:{create:{id:fixtureId(runId,d.alias+':profile'),...person,consents:{create:{versionId:base.consentId,purpose:'personal-data-consent',action:'ACCEPT'}}}}})}});
    }
  },{timeout:30000});
}
export async function verifyAccounts(db,runId,base){
  const result={OWNER:{id:base.ownerId,employeeId:base.ownerEmployeeId,email:qaCredentials(runId,'OWNER').email,role:'OWNER'}};
  for(const d of [...employeeDefinitions.filter(x=>x.alias!=='OWNER'),...buyerAliases.map(alias=>({alias}))]){
    const c=qaCredentials(runId,d.alias),u=await db.user.findUnique({where:{id:fixtureId(runId,d.alias)},include:{employee:{include:{assignments:true}},profile:{include:{consents:true}}}});
    assert.ok(u&&u.email===c.email&&u.emailKey===c.email&&u.status==='ACTIVE'&&u.emailVerifiedAt&&await verifyPassword(c.password,u.passwordHash),`QA account ${d.alias}`);
    if(d.role){assert.ok(!u.profile&&u.employee?.active&&!u.employee.deletedAt&&u.employee.role===d.role&&u.employee.id===fixtureId(runId,d.alias+':employee'),`QA employee ${d.alias}`);assert.deepEqual(u.employee.assignments.map(x=>x.branchId).sort(),d.branches.map(b=>base.branchIds[b]).sort());}
    else{assert.ok(!u.employee&&u.profile?.id===fixtureId(runId,d.alias+':profile')&&u.profile.consents.some(x=>x.versionId===base.consentId&&x.action==='ACCEPT'&&x.purpose==='personal-data-consent'),`QA customer ${d.alias}`);}
    result[d.alias]={id:u.id,email:c.email,...(d.role?{employeeId:u.employee.id,role:d.role}:{customerId:u.profile.id})};
  }
  for(const alias of absentAliases){const {email}=qaCredentials(runId,alias);assert.equal(await db.user.count({where:{emailKey:email}}),0,`QA absent ${alias}`);result[alias]={email,exists:false};}
  return result;
}
