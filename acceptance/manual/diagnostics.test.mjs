import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readdir} from 'node:fs/promises';
import {assertManualMigrationSet,manual404Record} from './diagnostics.mjs';
import {safe404} from '../../lib/financial-qa-diagnostics.js';

test('manual contour requires all 37 distinct migration names and no substitutions',async()=>{
  const names=(await readdir(new URL('../../prisma/migrations/',import.meta.url),{withFileTypes:true})).filter(x=>x.isDirectory()).map(x=>x.name);
  assert.doesNotThrow(()=>assertManualMigrationSet(names,[...names].reverse()));
  assert.throws(()=>assertManualMigrationSet(names,names.slice(0,30)));
  assert.throws(()=>assertManualMigrationSet(names,[...names.slice(0,36),names[0]]));
  assert.throws(()=>assertManualMigrationSet(names,[...names.slice(0,36),'20261220000000_unknown']));
  assert.throws(()=>assertManualMigrationSet(names.slice(0,30),names.slice(0,30)));
});
test('manual 404 output exposes only fixed categories and request ID',()=>{
  const requestId='00000000-0000-4000-8000-000000000001';
  const fields=safe404('GET','/site/images/example@test.invalid');
  const row={...fields,requestId,msg:'QA HTTP 404',body:'private',token:'secret'};
  assert.deepEqual(manual404Record(JSON.stringify(row)),{...fields,requestId});
  for(const bad of [{target:'/private/secret'},{requestId:'private'},{method:'SECRET'},{status:200},{msg:'other'}]){
    assert.equal(manual404Record(JSON.stringify({...row,...bad})),null);
  }
  assert.equal(manual404Record('non-json private data'),null);
  assert.equal(manual404Record('null'),null);
  const probe=safe404('GET','/.well-known/appspecific/com.chrome.devtools.json');
  assert.equal(probe.target,'CHROME_DEVTOOLS_PROBE');
  assert.deepEqual(manual404Record(JSON.stringify({...probe,requestId,msg:'QA HTTP 404'})),{...probe,requestId});
  assert.equal(safe404('GET','/.well-known/appspecific/private.json').target,'OTHER');
});
