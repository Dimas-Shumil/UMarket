import {test,expect,scenario,status} from '../helpers/auth.mjs';
import {challenges} from '../helpers/database.mjs';
// Dedicated fresh server: never consume the request budget of other auth scenarios.
test('REG: real IP rate limit rejects the 51st request',async({context})=>{for(let i=0;i<50;i++){const a=scenario('limit');await status(context,'/auth/resend',{email:a.email},202);}const a=scenario('limit-denied');await status(context,'/auth/resend',{email:a.email},429);expect((await challenges(a.email,'VERIFY_EMAIL')).length).toBe(0);});
