import {mkdir,writeFile} from 'node:fs/promises';
import {basename,join} from 'node:path';
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const safeLocation=loc=>loc&&/^[a-z0-9-]+(?:\.(?:spec|test))?\.mjs$/i.test(basename(loc.file??''))?`${basename(loc.file)}:${Number(loc.line)||0}`:'';
// Deliberate allowlist. Never serialize errors, steps, stdout/stderr, attachments,
// annotations, request bodies, locator values, page URLs or browser storage.
// Classify in memory, export only fixed labels, never raw error text.
function failureCategory(error){
 const message=typeof error?.message==='string'?error.message:'';
 const http=message.match(/^(?:Error: )?QA_HTTP (STAFF_ME|STAFF_EMPLOYEES|STAFF_ALLOWED_ITEM|STAFF_DENIED_ITEM|STAFF_RELOAD|STAFF_LOGOUT|AUTH_CONTEXT|AUTH_STATUS|TRADE_CONTEXT|TRADE_REQUEST|CHECKOUT_QUOTE|CHECKOUT_SUBMIT|FITTING_SUBMIT|FITTING_CANCEL|RACE_CONTEXT|SECURITY) expected=([1-5]\d{2}) actual=([1-5]\d{2})$/);
 const race=message.match(/^(?:Error: )?QA_RACE unexpected statuses: ([1-5]\d{2}(?:,[1-5]\d{2}){1,2})$/);
 if(race)return `RACE HTTP ${race[1]}`;
 if(http)return `HTTP ${http[1]} expected=${http[2]} actual=${http[3]}`;
 const stage=message.match(/^(?:Error: )?QA_CHECKOUT (QUOTE_READY|CHECKOUT_QUOTE|QUOTE_CONFIRM_LABEL|SUBMIT_READY|CHECKOUT_SUBMIT|ORDER_RENDERED)$/);
 if(stage)return `CHECKOUT ${stage[1]}`;
 const fittingStage=message.match(/^(?:Error: )?QA_FITTING (LOGIN|CONTEXT|OPEN_FORM|FORM_FIELDS|SUBMIT|RESULT|DATABASE|STOCK|CREATE_MAIL_STAFF|CREATE_MAIL_BUYER|CANCEL_READY|CANCEL_SUBMIT|CANCEL_RENDERED|CANCEL_DATABASE|CANCEL_STOCK)$/);
 if(fittingStage)return `FITTING ${fittingStage[1]}`;
 if(/strict mode violation/i.test(message))return 'LOCATOR_AMBIGUOUS';
 if(/QA Mailpit API failure|QA Mailpit search schema/.test(message))return 'MAILPIT_API';
 if(/QA database identity failed|QA database guard missing/.test(message))return 'DATABASE_GUARD';
 if(/QA timeout: new Mailpit message/.test(message))return 'MAIL_WAIT_TIMEOUT';
 if(/QA fitting check-in requires branch working hours|QA fitting: no valid visit slot/.test(message))return 'FITTING_BRANCH_HOURS';
 if(/QA timeout: trade outbox|QA trade mail terminal failure/.test(message))return 'TRADE_OUTBOX';
 if(/QA timeout: trade Mailpit message/.test(message))return 'TRADE_MAIL';
 if(/QA timeout: outbox state/.test(message))return 'OUTBOX_WAIT_TIMEOUT';
 if(/timeout|timed out/i.test(message))return 'TIMEOUT';
 if(/expect\(|Expected:|AssertionError/.test(message))return 'ASSERTION';
 return '';
}
function failureLocation(error){
 const direct=safeLocation(error?.location);if(direct)return direct;
 // Only extract basename and numeric line from an acceptance source stack frame.
 const frames=String(error?.stack??'').split('\n').slice(1);
 for(const folder of ['specs','helpers'])for(const frame of frames){
  const match=frame.match(/(?:^|[\\/])acceptance[\\/](helpers|specs)[\\/]([a-z0-9-]+(?:\.(?:spec|test))?\.mjs):(\d+):\d+\)?\s*$/i);
  if(match&&match[1].toLowerCase()===folder)return `${match[2]}:${Number(match[3])}`;
 }
 return 'see source; sensitive diagnostics omitted';
}
export function safeRow(test,result){
 const location=failureLocation(result.error),category=failureCategory(result.error);
 return {title:test.title,source:safeLocation(test.location),status:result.status,duration:Math.round(result.duration),failure:result.status==='passed'?'':category?`${location} [${category}]`:location};
}
export function renderReport(group,status,rows){return `<!doctype html><html lang="ru"><meta charset="utf-8"><title>UMarket QA ${esc(group)}</title><style>body{font:16px system-ui;margin:32px;color:#24302a}table{border-collapse:collapse;width:100%}td,th{padding:10px;text-align:left;border-bottom:1px solid #ddd}h1{font-size:24px}.passed{color:#17683b}.failed,.timedOut{color:#a62323}</style><h1>UMarket — ${esc(group)}</h1><p>Результат: ${esc(status)}. Только разрешённые диагностические поля; секреты, ошибки и вложения не экспортируются.</p><table><thead><tr><th>Тест</th><th>Результат</th><th>мс</th><th>Исходник</th><th>Место ошибки</th></tr></thead><tbody>${rows.map(r=>`<tr><td>${esc(r.title)}</td><td class="${esc(r.status)}">${esc(r.status)}</td><td>${r.duration}</td><td>${esc(r.source)}</td><td>${esc(r.failure)}</td></tr>`).join('')}</tbody></table></html>`;}
export default class SafeReporter{
 constructor({directory,group}){this.directory=directory;this.group=group;this.rows=[];this.errors=0;}
 printsToStdio(){return true;}
 onTestEnd(test,result){this.rows.push(safeRow(test,result));}
 onError(){this.errors++;}
 async onEnd(result){await mkdir(this.directory,{recursive:true});const report={group:this.group,status:result.status,globalErrors:this.errors,tests:this.rows};await writeFile(join(this.directory,this.group+'.json'),JSON.stringify(report,null,2));await writeFile(join(this.directory,this.group+'.html'),renderReport(this.group,result.status,this.rows));}
}
