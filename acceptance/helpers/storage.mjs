import { lstat, mkdir, realpath, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
const PREFIX='qa-storage-v1:';
export async function checkedDirectory(dir){
  const absolute=path.resolve(dir);
  await mkdir(absolute,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
  const st=await lstat(absolute);
  if(!st.isDirectory()||st.isSymbolicLink()||path.relative(absolute,await realpath(absolute))!=='')throw new Error('ACCEPTANCE_FIXTURES: небезопасный путь хранилища.');
  return absolute;
}
async function scan(dir){
  for(const entry of await readdir(dir,{withFileTypes:true})){
    const file=path.join(dir,entry.name),st=await lstat(file);
    if(st.isSymbolicLink()||(!st.isDirectory()&&!st.isFile())||path.relative(file,await realpath(file))!==''||(st.isFile()&&st.nlink!==1))throw new Error('ACCEPTANCE_FIXTURES: обнаружена небезопасная ссылка в хранилище.');
    if(st.isDirectory())await scan(file);
  }
}
export async function storagePaths(root){
  const tmp=await checkedDirectory(path.join(root,'tmp'));
  const base=await checkedDirectory(path.join(tmp,'acceptance-data'));
  await scan(base);
  return {base,uploads:path.join(base,'uploads'),manifests:path.join(base,'manifests'),ownership:path.join(base,'ownership.json')};
}
export async function bindStorage(db,paths,{create=false}={}){
  const markers=await db.infrastructureMarker.findMany({where:{key:{startsWith:PREFIX}}});
  if(markers.length>1)throw new Error('ACCEPTANCE_FIXTURES: конфликт идентификаторов хранилища.');
  let marker=markers[0]?.key, local;
  try{local=JSON.parse(await readFile(paths.ownership,'utf8'));}catch(e){if(e.code!=='ENOENT')throw new Error('ACCEPTANCE_FIXTURES: повреждён маркер хранилища.');}
  if(!marker&&!local&&create){
    if((await readdir(paths.base)).length)throw new Error('ACCEPTANCE_FIXTURES: неизвестное непустое хранилище.');
    if(await db.asset.count({where:{storageKind:'UPLOAD'}}))throw new Error('ACCEPTANCE_FIXTURES: в базе уже есть загрузки без маркера хранилища.');
    marker=PREFIX+randomUUID();await db.infrastructureMarker.create({data:{key:marker}});
  }
  if(marker&&!local&&create){
    if((await readdir(paths.base)).length||await db.asset.count({where:{storageKind:'UPLOAD'}}))throw new Error('ACCEPTANCE_FIXTURES: отсутствует маркер непустого хранилища.');
    await writeFile(paths.ownership,JSON.stringify({marker}),{flag:'wx',mode:0o600});local={marker};
  }
  if(!marker||local?.marker!==marker)throw new Error('ACCEPTANCE_FIXTURES: база и хранилище не связаны. Выполните seed для нового окружения или восстановите исходное хранилище.');
  if(!create){for(const dir of [paths.uploads,paths.manifests]){const st=await lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('ACCEPTANCE_FIXTURES: отсутствует каталог хранилища.');}}
  else{await checkedDirectory(paths.uploads);await checkedDirectory(paths.manifests);}
}
