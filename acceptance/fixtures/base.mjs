import { createHash } from 'node:crypto';
import { branchDefinitions, categories, collections, legalContent } from './definitions.mjs';
import { qaCredentials } from '../helpers/credentials.mjs';
import { createFirstOwner } from '../../services/owner.service.js';
import { verifyPassword } from '../../config/auth.js';
const BASE='qa-base-v1';
const legalHash=createHash('sha256').update(legalContent).digest('hex');
const check=(ok,message)=>{if(!ok)throw new Error(`ACCEPTANCE_FIXTURES: ${message}`);};
const time=hour=>new Date(Date.UTC(1970,0,1,hour));
const sorted=values=>[...values].sort().join('|');
export async function baseData(db,{create=false}={}){
  const marker=await db.infrastructureMarker.findUnique({where:{key:BASE}});
  if(!marker){
    check(create,'не подготовлена постоянная инфраструктура.');
    await db.$transaction(async tx=>{
      // Refuse to adopt a copied or previously manually populated database.
      for(const model of ['user','product','item','asset','legalDocument','legalVersion','order','offlineSale','reservation','fittingRequest','consultationRequest','outboxMessage'])check(await tx[model].count()===0,`неизвестные данные ${model}; автоматическая замена запрещена.`);
      const existing=await tx.branch.findMany({include:{contacts:true,hours:true,services:true}});
      check(existing.length===4,'ожидались четыре филиала из миграций.');
      for(const d of branchDefinitions){
        const b=existing.find(x=>x.code===d.code);
        check(b&&b.version===1&&b.name===d.original&&b.address===d.original&&b.city==='Абакан'&&b.active&&b.timezone==='Asia/Krasnoyarsk'&&b.publicSlug===d.code&&b.latitude===null&&b.longitude===null&&b.sortOrder===0&&b.description===(d.alias==='A'?'Скупка: адрес указан в выписке лицензии; актуальность уточняется.':null)&&b.hours.length===7&&new Set(b.hours.map(x=>x.weekday)).size===7&&b.hours.every(x=>+x.opensAt===+time(9)&&+x.closesAt===+time(20))&&sorted(b.contacts.map(x=>`${x.kind}:${x.value}`))==='phone:+73902355000|phone:+79835855000'&&sorted(b.services.map(x=>x.code))==='FITTING|PICKUP',`филиал ${d.alias} отличается от миграции.`);
        await tx.branch.update({where:{id:b.id},data:{name:d.name,address:d.address,description:'Синтетический филиал QA',version:{increment:1},sortOrder:branchDefinitions.indexOf(d),contacts:{deleteMany:{},create:{kind:'email',value:d.email}},hours:{deleteMany:{},create:Array.from({length:7},(_,i)=>({weekday:i+1,opensAt:time(d.opens),closesAt:time(d.closes)}))}}});
      }
      await tx.legalDocument.create({data:{code:'personal-data-consent',title:'QA — тестовое согласие',versions:{create:{revision:1,content:legalContent,contentHash:legalHash,status:'PUBLISHED',publishedAt:new Date()}}}});
      await tx.infrastructureMarker.create({data:{key:BASE}});
    },{timeout:30000});
  }
  const branches=await db.branch.findMany({include:{contacts:true,hours:true,services:true}});
  check(branches.length===4,'неверное количество филиалов.');
  const branchIds={};
  for(const d of branchDefinitions){const b=branches.find(x=>x.code===d.code);check(b&&b.active&&b.name===d.name&&b.address===d.address&&b.city==='Абакан'&&b.timezone==='Asia/Krasnoyarsk'&&b.publicSlug===d.code&&b.contacts.length===1&&b.contacts[0].kind==='email'&&b.contacts[0].value===d.email&&b.hours.length===7&&new Set(b.hours.map(x=>x.weekday)).size===7&&b.hours.every(x=>+x.opensAt===+time(d.opens)&&+x.closesAt===+time(d.closes))&&sorted(b.services.map(x=>x.code))==='FITTING|PICKUP',`конфликт филиала ${d.alias}.`);branchIds[d.alias]=b.id;}
  const dictionaries={};
  for(const [model,slugs] of [['category',categories],['collection',collections]]){
    const rows=await db[model].findMany({where:{slug:{in:slugs}}});check(rows.length===slugs.length&&rows.every(x=>x.status==='PUBLISHED'&&x.isSystem),`справочник ${model} изменён.`);dictionaries[model]=Object.fromEntries(rows.map(x=>[x.slug,x.id]));
  }
  const versions=await db.legalVersion.findMany({where:{document:{code:'personal-data-consent'},status:'PUBLISHED'}});
  check(versions.length===1&&versions[0].revision===1&&versions[0].content===legalContent&&versions[0].contentHash===legalHash,'неверное тестовое согласие.');
  const credentials=qaCredentials('0'.repeat(32),'OWNER');
  let owner=await db.user.findUnique({where:{emailKey:credentials.email},include:{employee:{include:{assignments:true}},profile:true}});
  if(!owner&&create){check(await db.employee.count({where:{role:'OWNER'}})===0,'неизвестный OWNER.');check(await createFirstOwner(db,credentials)==='CREATED','не удалось создать OWNER.');owner=await db.user.findUnique({where:{emailKey:credentials.email},include:{employee:{include:{assignments:true}},profile:true}});}
  check(owner&&owner.email===credentials.email&&owner.status==='ACTIVE'&&!owner.profile&&owner.employee?.role==='OWNER'&&owner.employee.active&&!owner.employee.deletedAt&&!owner.employee.assignments.length&&await verifyPassword(credentials.password,owner.passwordHash)&&await db.employee.count({where:{role:'OWNER'}})===1,'неверный OWNER или изменился ключ QA.');
  return {branchIds,...dictionaries,ownerId:owner.id,ownerEmployeeId:owner.employee.id,consentId:versions[0].id};
}
