import { mkdir, lstat, statfs, mkdtemp, rm, rename, realpath } from 'node:fs/promises';
import path from 'node:path';
import { assetKey, uploadsRoot } from '../config/media.js';
// Only the application service account may write this directory. Reject symlinks/junctions.
async function directory(dir){await mkdir(dir,{recursive:true,mode:0o700});const st=await lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('Unsafe media directory');return dir;}
export function mediaStorage(env){
  const root=uploadsRoot(env);
  async function base(){await directory(root);return realpath(root);}
  async function safeDir(parts){let dir=await base();for(const part of parts)dir=await directory(path.join(dir,part));return dir;}
  async function temporary(){const dir=await safeDir(['tmp']);const fs=await statfs(dir,{bigint:true});if(fs.bavail*fs.bsize<512n*1024n*1024n)throw Object.assign(new Error('Insufficient media disk space'),{status:507});return mkdtemp(path.join(dir,'upload-'));}
  const assetDir=async id=>{const key=assetKey(id).split('/');return path.join(await safeDir(key.slice(0,2)),key[2]);};
  return {root,temporary,async commit(id,source){const dest=await assetDir(id);await rename(source,dest);},async remove(id){const dest=await assetDir(id);try{const st=await lstat(dest);if(!st.isDirectory()||st.isSymbolicLink())throw new Error('Unsafe asset directory');await rm(dest,{recursive:true,force:true});}catch(e){if(e.code!=='ENOENT')throw e;}},async file(id,variant){const dest=await assetDir(id);const dir=await lstat(dest);if(!dir.isDirectory()||dir.isSymbolicLink())throw new Error('Unsafe asset directory');const file=path.join(dest,path.basename(assetKey(id,variant)));const st=await lstat(file);if(!st.isFile()||st.isSymbolicLink())throw new Error('Unsafe media file');return file;}};
}
