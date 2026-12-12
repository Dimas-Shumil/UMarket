import {test,responsiveTest} from '../helpers/ui-context.mjs';
import {adminRoutes} from '../ui-matrix.mjs';
test('UI:ADMIN_LOGIN',async({context})=>responsiveTest({context},{id:'ADMIN_LOGIN',path:'/admin/login',widths:[1440,768,390,360]}));
for(const row of adminRoutes)test('UI:'+row.id,async({context})=>responsiveTest({context},row,'ADMIN'));
