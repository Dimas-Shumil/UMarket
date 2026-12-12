import {concurrencyCases} from './concurrency-definitions.mjs';
import {securityCases,scenarioEmployees} from './security-definitions.mjs';
import {assertRunId,fixtureId,fixtureDefinitions} from './definitions.mjs';
// Each case owns every physical item it will touch. No test borrows another case's item.
export const tradeCases=Object.freeze({
 checkout:{guest:'A',merge:'BB',price:'C',unavailable:'D'},
 'admin-orders':{discount:'A',cancel:'B',reject:'D'},
 pickup:{cash:'A',card:'B',remote:'C'},
 delivery:{local:'A',split:'AB',combined:'BCD',cancel:'D'},
 transfers:{receive:'A',cancel:'B',return:'C'},
 fittings:{guest:'A',cancel:'B',remote:'B',expire:'D',visit:'C',sale:'A',noShow:'D'},
 consultations:{guest:'',customer:''},
 account:{profile:'',addressbook:'',addresscheckout:'AA',listsmerge:'AB',listsstate:'ABC',ordershistory:'AA',fittingremote:'B',fittingexpire:'D',fittingvisit:'A',consultation:''},
 collection:{pickup:'AA',fittingpurchase:'A',reserve:'B',historymedia:'A'},
 claims:{cookie:'A',email:'A',emailexpiry:'A',offline:'B',offlineexpiry:'C',employeeclaim:'B'},
 concurrency:concurrencyCases, security:securityCases,
});
export const tradeGroups=Object.keys(tradeCases);
export const legacyTradeGroups=tradeGroups.slice(0,7);
export const tradePrefix='qa-trade-v1:';
export const tradeStates=['INITIALIZING','READY','RUNNING','COMPLETED','FAILED','ABORTED'];
export function tradeKey(runId,group,state){assertRunId(runId);if(!tradeGroups.includes(group)||!tradeStates.includes(state))throw new Error('ACCEPTANCE_TRADE: неверный маркер.');return `${tradePrefix}${runId}:${tradeGroups.indexOf(group)}:${state}`;}
export function parseTradeKey(key){const m=/^qa-trade-v1:([a-f0-9]{32}):(0|[1-9][0-9]*):([A-Z]+)$/.exec(key);if(!m||tradeKey(m[1],tradeGroups[Number(m[2])],m[3])!==key)throw new Error('ACCEPTANCE_TRADE: повреждён маркер.');return {runId:m[1],group:tradeGroups[Number(m[2])],state:m[3]};}
export function tradeDefinitions(runId,group){assertRunId(runId);if(!tradeGroups.includes(group))throw new Error('ACCEPTANCE_TRADE: неизвестная группа.');const template=fixtureDefinitions(runId).items[0],products=[],items=[],cases={};for(const [name,branches] of Object.entries(tradeCases[group])){const aliases=[];for(const [index,branch] of [...branches].entries()){const alias=`QA-TRADE-${group.toUpperCase()}-${name.toUpperCase()}-${index+1}`,p=alias+'-MODEL';const product={alias:p,id:fixtureId(runId,p),slug:`${p.toLowerCase()}-${runId}`,name:`${p} ${runId}`,category:template.category,collections:['new']};products.push(product);items.push({...template,...(group==='collection'&&name==='historymedia'||group==='claims'&&name==='offline'||group==='security'&&name==='materials'?{document:true}:{}),alias,id:fixtureId(runId,alias),sku:`${alias}-${runId.toUpperCase()}`,productId:product.id,branch,priceKopecks:String(3990000+items.length*125000),oldPriceKopecks:String(4190000+items.length*125000)});aliases.push(alias);}
 const buyerAlias=`CUSTOMER-TRADE-${name.toUpperCase()}`;cases[name]={aliases,buyerAlias,...(!legacyTradeGroups.includes(group)&&{otherAlias:`CUSTOMER-TRADE-OTHER${name.toUpperCase()}`}),...(scenarioEmployees(group,name).length&&{employees:scenarioEmployees(group,name)})};}
 return {runId,group,products,items,cases};}
export const tradeEmailPattern=/^qa-(?:customer|guest)-trade-([a-z]+)-([a-f0-9]{32})@example\.test$/;
export function tradeEmail(runId,name,guest=false){assertRunId(runId);if(!/^[a-z]+$/i.test(name))throw new Error('ACCEPTANCE_TRADE: неверный сценарий.');return `qa-${guest?'guest':'customer'}-trade-${name.toLowerCase()}-${runId}@example.test`;}
