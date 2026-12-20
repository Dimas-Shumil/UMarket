import {tradeCases,tradeGroups} from '../fixtures/trade-definitions.mjs';
import {uiCaseNames,publicRoutes,adminRoutes,accountRoutes} from '../ui-matrix.mjs';
export const legacyGroups=Object.freeze({smoke:6,'customer-registration':2,'customer-auth':2,'customer-recovery':1,'staff-auth':4,'staff-auth-staff':4,'staff-invitation':2,'rate-limit':1,mail:5});
export const expectedE2e=Object.freeze([...Object.entries(legacyGroups).map(([name,count])=>({name,count})),...tradeGroups.flatMap(g=>Object.keys(tradeCases[g]).map(c=>({name:g+'-'+c.toLowerCase(),count:1}))),...Object.entries(uiCaseNames).flatMap(([g,cs])=>cs.map(c=>({name:g+'-'+c.toLowerCase(),count:1,caseName:c})))]);
const matrixRows=[...publicRoutes,...accountRoutes,...adminRoutes,{id:'ADMIN_LOGIN',widths:[1440,768,390,360]}];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const states=new Set(['passed','failed','skipped','timedOut','interrupted','cancelled','todo']);
const finite=n=>Number.isSafeInteger(n)&&n>=0;
export function validNode(report){
 if(report?.schemaVersion!==1||report.success!==true||!Array.isArray(report.rows)||!report.rows.length||!report.counts||!['tests','passed','failed','cancelled','skipped','todo'].every(k=>finite(report.counts[k])))return false;
 const rows=report.rows;if(rows.length!==report.counts.tests||new Set(rows.map(r=>r.id)).size!==rows.length)return false;
 if(!rows.every(r=>/^[a-f0-9]{24}$/.test(r.id)&&/^(tests|acceptance)\/[a-z0-9/.-]+\.test\.mjs$/i.test(r.source)&&finite(r.line)&&finite(r.duration)&&(r.status==='passed'||r.status==='skipped'&&r.allowedSkip===true)))return false;
 return rows.filter(r=>r.status==='passed').length===report.counts.passed&&rows.filter(r=>r.status==='skipped').length===report.counts.skipped&&report.counts.failed===0&&report.counts.cancelled===0&&report.counts.todo===0;
}
export function validE2e(report,plan){
 if(report?.group!==plan.name||report.status!=='passed'||report.globalErrors!==0||!Array.isArray(report.tests)||report.tests.length!==plan.count)return false;
 if(new Set(report.tests.map(t=>t.title)).size!==plan.count||!report.tests.every(t=>t.status==='passed'&&finite(t.duration)))return false;
 if(plan.caseName&&report.tests[0].title!=='UI:'+plan.caseName)return false;
 const matrix=matrixRows.find(r=>r.id===plan.caseName);if(!matrix)return true;
 const vs=report.tests[0].viewports;
 return Array.isArray(vs)&&vs.length===matrix.widths.length&&matrix.widths.every(w=>vs.filter(v=>v.width===w&&v.status==='passed').length===1);
}
export function mergeNodeReports(reports){
 const map=new Map();let duplicates=0;
 for(const r of reports.flatMap(r=>r?.rows??[])){if(!/^[a-f0-9]{24}$/.test(r.id)||!states.has(r.status))continue;const prev=map.get(r.id);if(prev){duplicates++;if(prev.status==='skipped'&&r.status==='passed')map.set(r.id,r);else if(r.status!=='passed'&&r.status!=='skipped')map.set(r.id,r);}else map.set(r.id,r);}
 const rows=[...map.values()];return {unique:rows.length,passed:rows.filter(r=>r.status==='passed').length,skipped:rows.filter(r=>r.status==='skipped').length,failed:rows.filter(r=>!['passed','skipped'].includes(r.status)).length,duplicates};
}
export function e2eSummary(reports){
 const cases=expectedE2e.map(plan=>{const report=reports.get(plan.name);return {group:plan.name,expected:plan.count,status:!report?'BLOCKED':validE2e(report,plan)?'PASS':'FAIL',passed:(report?.tests??[]).filter(t=>t.status==='passed').length,failed:(report?.tests??[]).filter(t=>t.status!=='passed').length,duration:(report?.tests??[]).reduce((n,t)=>n+(finite(t.duration)?t.duration:0),0)};});
 const coverage=matrixRows.map(row=>{const plan=expectedE2e.find(p=>p.caseName===row.id),report=reports.get(plan?.name);return {route:row.id,viewports:row.widths.map(width=>({width,status:report?.tests?.[0]?.viewports?.find(v=>v.width===width)?.status??'not-run'}))};});
 return {expected:expectedE2e.reduce((n,p)=>n+p.count,0),passed:cases.reduce((n,p)=>n+p.passed,0),failed:cases.reduce((n,p)=>n+p.failed,0),complete:cases.every(p=>p.status==='PASS'),cases,coverage};
}
export function renderSummary(data){
 const groupRows=data.groups.map(g=>`<tr><td>${esc(g.id)}</td><td class="${esc(g.status)}">${esc(g.status)}</td><td>${esc(g.durationMs)}</td></tr>`).join('');
 const cases=data.e2e.cases.map(g=>`<tr><td>${esc(g.group)}</td><td class="${esc(g.status)}">${esc(g.status)}</td><td>${g.passed}/${g.expected}</td><td>${g.duration}</td></tr>`).join('');
 const columns=[1920,1440,1280,768,390,360];const matrix=data.e2e.coverage.map(r=>`<tr><td>${esc(r.route)}</td>${columns.map(w=>{const v=r.viewports.find(x=>x.width===w);return `<td class="${esc(v?.status)}">${esc(v?.status??'—')}</td>`;}).join('')}</tr>`).join('');
 return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>UMarket — приёмка</title><style>body{font:15px system-ui;color:#242420;background:#f8f4ee;margin:0}main{max-width:1200px;margin:auto;padding:28px}h1,h2{color:#35391f}table{width:100%;border-collapse:collapse;background:white}td,th{padding:9px;text-align:left;border-bottom:1px solid #e8d9ca}section{overflow-x:auto;margin:24px 0}.PASS,.passed{color:#17683b}.FAIL,.failed{color:#a62323}.BLOCKED,.not-run{color:#805600}.metric{font-size:22px;font-weight:bold}.muted{color:#626746}</style></head><body><main><p class="muted">SHUMDEV / JEWELRY MARKET / ${esc(data.stage??'08.6.7')}</p><h1>Комплексная автоматизированная приёмка</h1><p class="metric ${esc(data.status)}">${esc(data.status)}</p><p>Запуск ${esc(data.runId)} · ${esc(data.startedAt)} · Git ${esc(data.commit??'unknown')} · Рабочее дерево: ${data.worktreeDirty===null||data.worktreeDirty===undefined?'не проверено':data.worktreeDirty?'изменено':'чистое'} · Node ${esc(data.environment.node)}</p><p>Уникальные Node-тесты: ${data.node.passed}/${data.node.unique}; штатные пропуски: ${data.node.skipped}. E2E: ${data.e2e.passed}/${data.e2e.expected}. Не выполненные проверки не считаются успешными.</p><section><h2>Группы</h2><table><thead><tr><th>Группа</th><th>Статус</th><th>мс</th></tr></thead><tbody>${groupRows}</tbody></table></section><section><h2>Защитный контур и сохранность</h2><pre>${esc(JSON.stringify({phases:data.phases,integrity:data.integrity,audit:data.audit},null,2))}</pre></section><section><h2>Матрица адаптивности (CSS px)</h2><table><thead><tr><th>Маршрут</th>${columns.map(w=>`<th>${w}</th>`).join('')}</tr></thead><tbody>${matrix}</tbody></table></section><section><h2>E2E</h2><table><thead><tr><th>Группа</th><th>Результат</th><th>Тесты</th><th>мс</th></tr></thead><tbody>${cases}</tbody></table></section>${data.financialAcceptance?'<h2>Финансовая приёмка</h2><pre>'+esc(JSON.stringify(data.financialAcceptance,null,2))+'</pre>':''}<h2>Ограничения</h2><ul>${data.limitations.map(x=>`<li>${esc(x)}</li>`).join('')}</ul></main></body></html>`;
}
