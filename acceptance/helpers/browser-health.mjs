import {BASE_URL} from '../environment.mjs';
// Fixed diagnostic vocabulary. Never export the request URL, query, credentials,
// arbitrary browser error text, headers or IDs from the database.
const kinds=new Set(['DOCUMENT','STYLESHEET','IMAGE','MEDIA','FONT','SCRIPT','TEXTTRACK','XHR','FETCH','EVENTSOURCE','WEBSOCKET','MANIFEST','OTHER']);
const codes=new Set(['ERR_ABORTED','ERR_FAILED','ERR_BLOCKED_BY_CLIENT','ERR_BLOCKED_BY_ADMINISTRATOR','ERR_BLOCKED_BY_RESPONSE','ERR_CONNECTION_REFUSED','ERR_CONNECTION_RESET','ERR_CONNECTION_CLOSED','ERR_TIMED_OUT','ERR_INTERNET_DISCONNECTED','ERR_NAME_NOT_RESOLVED','ERR_ADDRESS_UNREACHABLE','ERR_EMPTY_RESPONSE','ERR_INVALID_RESPONSE','ERR_CONTENT_LENGTH_MISMATCH','ERR_CONTENT_DECODING_FAILED','ERR_HTTP2_PROTOCOL_ERROR','ERR_CACHE_MISS','ERR_FILE_NOT_FOUND','ERR_NETWORK_CHANGED','ERR_INSUFFICIENT_RESOURCES','ERR_TOO_MANY_REDIRECTS','UNKNOWN']);
const targets=new Set(['DOCUMENT','SITE_IMAGES','SITE_FONTS','SITE_CSS','SITE_JS','SITE_ICONS','MEDIA','API_CATALOG','API_SHOPPING','API_AUTH','API_ADMIN','API_OTHER','OTHER']);
export function requestFailureDetails(req){
 const rawKind=String(req.resourceType()).toUpperCase(),kind=kinds.has(rawKind)?rawKind:'OTHER';
 const rawCode=req.failure()?.errorText,code=typeof rawCode==='string'&&rawCode.startsWith('net::')&&codes.has(rawCode.slice(5))?rawCode.slice(5):'UNKNOWN';
 let path;try{path=new URL(req.url()).pathname;}catch{return {kind,code,target:'OTHER'};}
 const target=[['/site/images/','SITE_IMAGES'],['/site/fonts/','SITE_FONTS'],['/site/css/','SITE_CSS'],['/site/js/','SITE_JS'],['/site/icons/','SITE_ICONS'],['/media/','MEDIA'],['/api/catalog','API_CATALOG'],['/api/shopping','API_SHOPPING'],['/api/auth/','API_AUTH'],['/api/admin/','API_ADMIN'],['/api/','API_OTHER']].find(([prefix])=>prefix.endsWith('/')?path.startsWith(prefix):path===prefix||path.startsWith(prefix+'/'))?.[1]??(kind==='DOCUMENT'?'DOCUMENT':'OTHER');
 return {kind,code,target};
}
export function safeRequestFailureCategory(message){
 const m=String(message??'').match(/^(?:Error: )?QA_UI REQUEST_FAILED kind=([A-Z_]+) code=([A-Z0-9_]+) target=([A-Z_]+)$/);
 if(!m||!kinds.has(m[1])||!codes.has(m[2])||!targets.has(m[3]))return null;
 return `UI REQUEST_FAILED kind=${m[1]} code=${m[2]} target=${m[3]}`;
}
// Only fixed categories and numeric status codes leave browser event handlers.
export function classifyResponse(url,status,expected=[]){
 let u;try{u=new URL(url);}catch{return 'INVALID_URL';}
 if(u.origin!==BASE_URL)return 'EXTERNAL_RESPONSE';
 if(status<400)return null;
 if(expected.some(x=>x.path===u.pathname&&x.status===status))return null;
 return `HTTP_${status}`;
}
export function browserHealth(page,{expected=[]}={}){
 const issues=[];const add=x=>issues.push(x);const allowed=[];
 const onError=()=>add('PAGE_ERROR');
 const onResponse=res=>{const c=classifyResponse(res.url(),res.status(),expected);if(c)add(c);else if(res.status()>=400)allowed.push(res.url());};
 // Chromium may log a resource error for an explicitly expected response. Match exact URL
 // and status response, never globally ignore console errors or exception messages.
 const consoleErrors=[];
 const onConsole=msg=>{if(msg.type()==='error')consoleErrors.push({url:msg.location().url,text:msg.text()});};
 const onFailed=req=>{let url;try{url=new URL(req.url());}catch{add('INVALID_URL');return;}if(url.origin!==BASE_URL){add('EXTERNAL_REQUEST');return;}const {kind,code,target}=requestFailureDetails(req);if(code==='ERR_ABORTED'&&['DOCUMENT','FETCH','XHR'].includes(kind))return;add(`REQUEST_FAILED kind=${kind} code=${code} target=${target}`);};
 page.on('pageerror',onError);page.on('response',onResponse);page.on('console',onConsole);page.on('requestfailed',onFailed);
 return {assert(){const errors=[...issues,...consoleErrors.filter(m=>!(allowed.includes(m.url)&&/^Failed to load resource: the server responded with a status of \d{3}\b/.test(m.text))).map(()=> 'CONSOLE_ERROR')];if(errors.length)throw new Error('QA_UI '+errors[0]);},dispose(){page.off('pageerror',onError);page.off('response',onResponse);page.off('console',onConsole);page.off('requestfailed',onFailed);}};
}
