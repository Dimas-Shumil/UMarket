// Pure helpers: no production clock overrides or database changes.
export function relativeTime(offsetMs, now=Date.now()){
  if(!Number.isSafeInteger(offsetMs)||!Number.isFinite(+now))throw new TypeError('Invalid QA clock');
  const result=new Date(+now+offsetMs);if(!Number.isFinite(+result))throw new TypeError('Invalid QA date');return result;
}
