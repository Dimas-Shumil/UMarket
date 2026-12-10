export const terminal = ['COMPLETED','CANCELLED'];
export const hours = n => n * 3600000;
export const minutes = n => n * 60000;
export function visitInHours(branch, date) {
  try {
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:branch.timezone,weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(date).map(p=>[p.type,p.value]));
    const day=['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].indexOf(parts.weekday)+1, m=+parts.hour*60 + +parts.minute;
    return branch.hours.some(h=>h.weekday===day && m>=h.opensAt.getUTCHours()*60+h.opensAt.getUTCMinutes() && m<h.closesAt.getUTCHours()*60+h.closesAt.getUTCMinutes());
  } catch { return false; }
}
export function validVisit(date,time,expiry,branch,late=0){return +date>=+time && +date+minutes(late)<+expiry && visitInHours(branch,date);}

export function requestDateFilter(q,field){return q.from||q.to?{[field]:{...(q.from&&{gte:new Date(q.from)}),...(q.to&&{lt:new Date(q.to)})}}:{};}
export function fittingExtraFilters(q,time=new Date(),settings={fittingLateMinutes:30,fittingVisitMinutes:60}){
 return [...(q.sourceBranchId?[{sourceBranchId:q.sourceBranchId}]:[]),...(q.destinationBranchId?[{destinationBranchId:q.destinationBranchId}]:[]),...(q.reservationStatus?[{reservation:{status:q.reservationStatus}}]:[]),...(q.problem==='yes'?[{OR:[{issue:{not:null}},{transfers:{some:{status:{in:['REQUESTED','READY','IN_TRANSIT','RETURNING']},issue:{not:null}}}}]}]:q.problem==='no'?[{issue:null,transfers:{none:{status:{in:['REQUESTED','READY','IN_TRANSIT','RETURNING']},issue:{not:null}}}}]:[]),...(q.overdue==='yes'?[{status:{notIn:['COMPLETED','CANCELLED']},OR:[{reservation:{expiresAt:{lte:time}}},{status:'SCHEDULED',scheduledVisitAt:{lte:new Date(+time-minutes(settings.fittingLateMinutes))}},{status:'IN_PROGRESS',checkedInAt:{lte:new Date(+time-minutes(settings.fittingVisitMinutes))}},{transfers:{some:{status:{in:['REQUESTED','READY','IN_TRANSIT','RETURNING']},expectedArrivalAt:{lte:time}}}}]}]:[]),requestDateFilter(q,q.dateField==='scheduled'?'scheduledVisitAt':'requestedVisitAt')];
}
