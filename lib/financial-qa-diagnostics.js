// Fixed route patterns: never export query strings, path parameters or unknown text.
const uuid='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const routes=[
 ['/api/admin/finances','/api/admin/finances'],
 ['/api/admin/finances/(?:history|problems|monitor|reconcile)','/api/admin/finances/:section'],
 ['/api/admin/finances/payments/'+uuid,'/api/admin/finances/payments/:id'],
 ['/api/admin/finances/problems/'+uuid+'/review','/api/admin/finances/problems/:id/review'],
 ['/api/admin/orders/'+uuid+'/refunds(?:/'+uuid+'/advance)?','/api/admin/orders/:id/refunds/:action?'],
 ['/api/admin/orders/'+uuid+'/paid-fulfillment(?:/'+uuid+')?','/api/admin/orders/:id/paid-fulfillment/:operationId?'],
 ['/api/payments/yookassa/webhook','/api/payments/yookassa/webhook'],
 ['/admin/finances','/admin/finances'],
 ['/site/js/admin-financial\\.js','/site/js/admin-financial.js'],
 ['/site/css/admin\\.min\\.css','/site/css/admin.min.css'],
 ['/favicon\\.ico','/favicon.ico'],
 ['/\\.well-known/appspecific/com\\.chrome\\.devtools\\.json','CHROME_DEVTOOLS_PROBE']
].map(([pattern,label])=>[new RegExp('^'+pattern+'$','i'),label]);
export function safe404(method,path){
 const target=routes.find(([re])=>re.test(path))?.[1]??(
  ['/site/images/','/site/fonts/','/site/icons/','/site/js/','/site/css/','/media/','/api/admin/','/api/'].find(p=>path.startsWith(p))??'OTHER');
 return {method:['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS'].includes(method)?method:'OTHER',target,status:404};
}
export function attachQa404(app,env,logger){
 if(process.env.JM_QA_404_TRACE!=='1'||env.NODE_ENV==='production'||process.env.NODE_ENV==='production'||!['localhost','127.0.0.1','::1'].includes(env.HOST))return;
 app.use((req,res,next)=>{
  // originalUrl is inspected in memory only; never logged as supplied.
  const path=req.originalUrl.split('?')[0];
  res.once('finish',()=>{if(res.statusCode===404)logger.info({...safe404(req.method,path),requestId:req.id},'QA HTTP 404');});
  next();
 });
}
