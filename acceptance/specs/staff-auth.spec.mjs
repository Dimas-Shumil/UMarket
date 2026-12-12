import {test,expect,scenario,uiLogin,login,status,fresh} from '../helpers/auth.mjs';
import {fixtureContext} from '../helpers/fixture-context.mjs';
import {employeeDefinitions} from '../fixtures/definitions.mjs';

// Keep the real global IP rate limit intact. The runner uses a fresh server
// for the owner/manager and staff groups (each browser dashboard makes API calls).
const staffGroup=process.env.JM_ACCEPTANCE_GROUP==='staff-auth-staff';
const definitions=employeeDefinitions.filter(d=>staffGroup?d.role==='STAFF':d.role!=='STAFF');
async function http(response,wanted,check){
  const actual=response.status();
  if(actual!==wanted)throw new Error(`QA_HTTP ${check} expected=${wanted} actual=${actual}`);
  return response;
}
for(const d of definitions){
  test(`STAFF: ${d.alias} browser login, branch access, reload and logout`,async({browser})=>{
    const qa=await fixtureContext();
    await fresh(browser,async c=>{
      const page=await c.newPage();
      await uiLogin(page,qa.credentials(d.alias),'ADMIN');
      await expect(page.locator('[data-admin-content]')).toBeVisible();
      await expect(page.locator('[data-admin-role]')).toHaveText(d.role);
      const me=await http(await c.request.get('/api/admin/me'),200,'STAFF_ME');
      expect((await me.json()).role).toBe(d.role);
      await http(await c.request.get('/api/admin/employees'),d.role==='OWNER'?200:403,'STAFF_EMPLOYEES');
      const allowed=Object.values(qa.items).find(i=>d.role==='OWNER'||d.branches.some(b=>qa.branches[b]===i.branchId));
      expect(Boolean(allowed)).toBe(true);
      await http(await c.request.get('/api/admin/items/'+allowed.id),200,'STAFF_ALLOWED_ITEM');
      if(d.role!=='OWNER'){
        const denied=Object.values(qa.items).find(i=>!d.branches.some(b=>qa.branches[b]===i.branchId));
        expect(Boolean(denied)).toBe(true);
        await http(await c.request.get('/api/admin/items/'+denied.id),404,'STAFF_DENIED_ITEM');
      }
      await page.reload();
      await expect(page.locator('[data-admin-content]')).toBeVisible();
      await expect(page.locator('[data-admin-role]')).toHaveText(d.role);
      await http(await c.request.get('/api/admin/me'),200,'STAFF_RELOAD');
      // Stop dashboard background requests before revoking the session.
      await page.close();
      await status(c,'/auth/logout',{},204,'ADMIN');
      await http(await c.request.get('/api/admin/me'),401,'STAFF_LOGOUT');
    });
  });
}
if(!staffGroup){
  test('STAFF: buyer and admin scopes, unknown email and wrong password',async({browser})=>{
    const qa=await fixtureContext();
    await fresh(browser,async c=>{
      await login(c,qa.credentials('CUSTOMER-A'),'ADMIN',401);
      await login(c,qa.credentials('OWNER'),'BUYER',401);
      await login(c,scenario('staff-unknown'),'ADMIN',401);
      await login(c,{...qa.credentials('OWNER'),password:'bad-password'},'ADMIN',401);
    });
  });
}
