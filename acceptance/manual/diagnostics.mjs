// The manual contour must match the complete, unchanged 09.8 migration set.
export function assertManualMigrationSet(expected, applied) {
  const valid = names => Array.isArray(names) && names.length === 37 &&
    new Set(names).size === 37 && names.every(name => typeof name === 'string' && /^\d{14}_[a-z0-9_]+$/.test(name));
  if (!valid(expected) || !valid(applied) || [...expected].sort().join('\n') !== [...applied].sort().join('\n')) {
    throw new Error('MANUAL: требуется точный набор из 37 успешно применённых миграций этапа 09.8.');
  }
}

const methods = new Set(['GET','HEAD','POST','PUT','PATCH','DELETE','OPTIONS','OTHER']);
const targets = new Set([
  '/api/admin/finances','/api/admin/finances/:section','/api/admin/finances/payments/:id',
  '/api/admin/finances/problems/:id/review','/api/admin/orders/:id/refunds/:action?',
  '/api/admin/orders/:id/paid-fulfillment/:operationId?','/api/payments/yookassa/webhook',
  '/admin/finances','/site/js/admin-financial.js','/site/css/admin.min.css','/favicon.ico',
  '/site/images/','/site/fonts/','/site/icons/','/site/js/','/site/css/','/media/','/api/admin/','/api/','CHROME_DEVTOOLS_PROBE','OTHER'
]);
// Never forward arbitrary server logs, params, headers or message bodies.
export function manual404Record(line) {
  let row;
  try { row = JSON.parse(line); } catch { return null; }
  if (!row || row.msg !== 'QA HTTP 404' || row.status !== 404 || !methods.has(row.method) ||
    !targets.has(row.target) || typeof row.requestId !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(row.requestId)) return null;
  return {method:row.method,target:row.target,status:404,requestId:row.requestId};
}
