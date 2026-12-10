import test from 'node:test';
import assert from 'node:assert/strict';
import {visitInHours,validVisit,hours,minutes} from '../services/fitting-policy.js';
import {requestMailCurrent} from '../services/request-notification.service.js';
const branch={timezone:'Asia/Krasnoyarsk',hours:[{weekday:1,opensAt:new Date('1970-01-01T10:00:00Z'),closesAt:new Date('1970-01-01T19:00:00Z')}]};
const date=s=>new Date('2026-12-07T'+s+'Z');
test('08.4: local branch hours and boundaries',()=>{assert.equal(visitInHours(branch,date('02:59:00')),false);assert.equal(visitInHours(branch,date('03:00:00')),true);assert.equal(visitInHours(branch,date('11:59:00')),true);assert.equal(visitInHours(branch,date('12:00:00')),false);assert.equal(visitInHours(branch,new Date('2026-12-08T03:00:00Z')),false);assert.equal(visitInHours({...branch,timezone:'invalid'},date('03:00:00')),false);});
test('08.4: visit must fit hold including lateness',()=>{assert.equal(validVisit(date('04:00:00'),date('03:00:00'),date('04:31:00'),branch,30),true);assert.equal(validVisit(date('04:00:00'),date('03:00:00'),date('04:30:00'),branch,30),false);assert.equal(validVisit(date('03:00:00'),date('04:00:00'),date('06:00:00'),branch,30),false);assert.equal(hours(24),86400000);assert.equal(minutes(30),1800000);});
test('08.4: outdated or cancelled reminder is suppressed',async()=>{const row={version:2,email:'customer@example.test',status:'SCHEDULED',scheduledVisitAt:new Date(Date.now()+3600000)};const db={fittingRequest:{findUnique:async()=>row}};const job={kind:'FITTING_EVENT',operationId:'id'};assert.equal(await requestMailCurrent(db,job,row.email,{version:1,event:'REMINDER',staff:false}),false);assert.equal(await requestMailCurrent(db,job,row.email,{version:2,event:'REMINDER',staff:false}),true);row.status='CANCELLED';assert.equal(await requestMailCurrent(db,job,row.email,{version:2,event:'REMINDER',staff:false}),false);});


test('08.4: transfer cancellation audit preserves actual actor context',async()=>{
 const {auditTransfer}=await import('../services/transfer-policy.js');
 const entries=[],tx={auditEvent:{create:async({data})=>entries.push(data)}};
 const row={id:'transfer',itemId:'item',sourceBranchId:'source',destinationBranchId:'dest',reservationId:null,status:'CANCELLED',version:2};
 const previous={...row,status:'REQUESTED',version:1};
 const context={kind:'CUSTOMER',fittingId:'fitting',customerId:'customer',operationId:'operation'};
 await auditTransfer(tx,row,null,'test','TRANSFER_CANCEL',previous,'CUSTOMER_CANCELLED',null,context);
 assert.equal(entries.length,2);assert.equal(entries[0].actorId,null);assert.deepEqual(entries[0].changes.cancellationContext,context);assert.equal(entries[0].changes.previous.version,1);
 entries.length=0;await auditTransfer(tx,row,'employee','test','TRANSFER_CANCEL',previous,'reason');assert.equal(entries[0].actorId,'employee');assert.equal('cancellationContext' in entries[0].changes,false);
});


test('08.4: date and problem filters preserve independent constraints',async()=>{
 const {fittingExtraFilters,requestDateFilter}=await import('../services/fitting-policy.js');
 const time=new Date('2026-12-10T12:00:00Z');
 const filters=fittingExtraFilters({sourceBranchId:'a',destinationBranchId:'b',reservationStatus:'ACTIVE',problem:'yes',overdue:'yes',dateField:'scheduled',from:'2026-12-10T00:00:00Z'},time,{fittingLateMinutes:45,fittingVisitMinutes:90});
 assert.deepEqual(filters.slice(0,3),[{sourceBranchId:'a'},{destinationBranchId:'b'},{reservation:{status:'ACTIVE'}}]);
 assert.equal(filters[3].OR[1].transfers.some.issue.not,null);
 assert.equal(filters[4].OR[1].scheduledVisitAt.lte.toISOString(),'2026-12-10T11:15:00.000Z');
 assert.equal(filters[4].OR[2].checkedInAt.lte.toISOString(),'2026-12-10T10:30:00.000Z');
 assert.equal(filters[5].scheduledVisitAt.gte.toISOString(),'2026-12-10T00:00:00.000Z');
 assert.deepEqual(requestDateFilter({},'createdAt'),{});
 assert.equal(fittingExtraFilters({problem:'no'})[0].issue,null);
});
test('08.4: admin uses select lists, branch-scoped assignment and historical photos',async()=>{
 const {readFile}=await import('node:fs/promises');
 const read=name=>readFile(new URL('../'+name,import.meta.url),'utf8');
 const ui=await read('site/js/admin-requests.js'),routes=await read('routes/admin-fittings.routes.js'),migration=await read('prisma/migrations/20261210080403_fitting_history/migration.sql');
 assert.doesNotMatch(ui,/ID сотрудника/);assert.match(ui,/select\('employeeId'/);assert.match(ui,/sourceBranchId/);assert.match(ui,/reservationStatus/);assert.match(routes,/assignmentOptions\(db,req.employee,row.destinationBranchId\)/);
 assert.match(migration,/DEFERRABLE INITIALLY DEFERRED/);assert.match(migration,/fitting_one_open_issue/);assert.match(migration,/fitting_asset_guard/);
 for(const name of ['services/media.service.js','services/media-cleanup.service.js'])assert.match(await read(name),/fittingMedia:\{none:\{\}\}/);
});
