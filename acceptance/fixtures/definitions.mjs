import { createHash } from 'node:crypto';
export const branchDefinitions = [
  ['A','abakan-piryatinskaya','ул. Пирятинская, 7А','Центральный'],
  ['B','abakan-chertygasheva','ул. Чертыгашева, 79','Северный'],
  ['C','abakan-nekrasova','ул. Некрасова, 33','Восточный'],
  ['D','abakan-torgovaya','ул. Торговая, 14','Западный'],
].map(([alias,code,original,name],i)=>({alias,code,original,name:`QA — ${name}`,address:`Тестовый адрес QA-${alias}, помещение ${i+1}`,email:`branch-${alias.toLowerCase()}@example.test`,opens:9+i%2,closes:19+i%2}));
export const employeeDefinitions = [
  ['OWNER','OWNER',[]],['MANAGER-A','MANAGER',['A','C']],['MANAGER-B','MANAGER',['B','D']],
  ...['A','B','C','D'].map(b=>[`STAFF-${b}`,'STAFF',[b]])
].map(([alias,role,branches])=>({alias,role,branches}));
export const buyerAliases=['CUSTOMER-A','CUSTOMER-B','CUSTOMER-RESET','CUSTOMER-CLAIM','CUSTOMER-RACE-A','CUSTOMER-RACE-B'];
export const absentAliases=['CUSTOMER-REGISTER','CUSTOMER-GUEST'];
export const categories=['rings','earrings','necklaces','pendants','bracelets','chains','brooches','watches','diamonds'];
export const collections=['new','exclusive','history','gifts'];
export const legalContent='QA — ТЕСТОВОЕ согласие для автоматизированной приёмки. Не является документом рабочего магазина.';
export const runPattern=/^[0-9a-f]{32}$/;
export function assertRunId(runId){if(typeof runId!=='string'||!runPattern.test(runId))throw new Error('ACCEPTANCE_FIXTURES: некорректный идентификатор набора.');return runId;}
export function fixtureId(runId,alias){assertRunId(runId);const h=createHash('sha256').update(`umarket-qa-v1:${runId}:${alias}`).digest('hex');return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;}
export function accountEmail(runId,alias){if(alias==='OWNER')return 'qa-owner@example.test';assertRunId(runId);return `qa-${alias.toLowerCase()}-${runId}@example.test`;}
export function fixtureDefinitions(runId){
  assertRunId(runId);
  const groups=[['ORDER','AABBCD'],['DELIVERY','AABCCD'],['FITTING','ABBCDD'],['CLAIM','ABCD'],['SALE','ABCD'],['RACE','ABCD']];
  const products=[],items=[];
  for(const [g,[group,branches]] of groups.entries()){
    const count=branches.length;
    for(let p=0;p<3;p++){
      const alias=`QA-${group}-MODEL-${p+1}`,category=categories[(g*3+p)%categories.length];
      const used=p===2; // each group has at least one history model
      const exclusive=p===1&&g<3;
      products.push({alias,id:fixtureId(runId,alias),slug:`${alias.toLowerCase()}-${runId}`,name:`${alias} ${runId}`,category,collections:[used?'history':'new',...(g===5&&p===0?['history']:[]),...(exclusive?['exclusive']:[]),...(p===0?['gifts']:[])]});
    }
    for(let i=0;i<count;i++){
      // 6-item groups have two of each model; 4-item groups have 2/1/1.
      const p=count===6?Math.floor(i/2):Math.max(0,i-1);
      const product=products[g*3+p],alias=`QA-${group}-${String(i+1).padStart(2,'0')}`;
      // Ten history items: 6 + 3 from history models + one additional used item.
      const used=p===2||(g===5&&i===0),defect=used&&items.filter(x=>x.condition==='USED').length%2===0;
      const index=items.length;
      items.push({alias,id:fixtureId(runId,alias),sku:`${alias}-${runId.toUpperCase()}`,productId:product.id,branch:branches[i],category:product.category,
        condition:used?'USED':'NEW',defects:used?(defect?'Тестовая царапина':'Дефекты не обнаружены'):null,
        photos:defect?3:2,document:used,priceKopecks:String(3990000+index*125000),oldPriceKopecks:String(4190000+index*125000),
        metal:'Золото',color:index%2?'Белый':'Жёлтый',fineness:585,weightGrams:(3+index/10).toFixed(1),sizeValue:product.category==='rings'?String(16+i/2):null,sizeUnit:product.category==='rings'?'мм':null,
        stones:product.category==='diamonds'?[{kind:'Бриллиант',quantity:1,carats:'0.25',cut:'Круглая',color:null,clarity:null}]:[]});
    }
  }
  return {runId,products,items};
}
