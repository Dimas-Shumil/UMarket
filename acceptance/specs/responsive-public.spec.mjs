import {test,responsiveTest} from '../helpers/ui-context.mjs';
import {publicRoutes,accountRoutes} from '../ui-matrix.mjs';
for(const row of publicRoutes)test('UI:'+row.id,async({context})=>responsiveTest({context},row));
for(const row of accountRoutes)test('UI:'+row.id,async({context})=>responsiveTest({context},row,'BUYER'));
