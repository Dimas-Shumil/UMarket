import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const variants = Object.freeze({large:{size:2400,quality:92},medium:{size:1200,quality:88},thumb:{size:600,quality:85}});
export const limits = Object.freeze({bytes:25*1024*1024,pixels:50_000_000,side:12000,gallery:20,staged:40,ttl:86400000,parallel:2});
export const uploadsRoot = env => {
  const root=path.resolve(env.UPLOADS_DIR || fileURLToPath(new URL('../uploads/',import.meta.url)));
  if(root===path.parse(root).root) throw new Error('Invalid uploads directory');
  if(env.NODE_ENV==='test'&&(!env.UPLOADS_DIR||path.dirname(root)!==path.resolve(os.tmpdir())||!path.basename(root).startsWith('umarket-media-test-'))) throw new Error('Tests require an isolated UPLOADS_DIR');
  return root;
};
export function assetKey(id,variant='large') {
  if(!uuidPattern.test(id)||!Object.hasOwn(variants,variant))throw new Error('Invalid media key');
  id=id.toLowerCase();return `media/${id.slice(0,2)}/${id}/${variant}.webp`;
}
export function uploadedUrl(asset,variant='medium') {
  if(asset.storageKind!=='UPLOAD'||asset.state!=='READY'||asset.access!=='PUBLIC'||asset.mimeType!=='image/webp'||!uuidPattern.test(asset.id)||asset.objectKey!==assetKey(asset.id)||!Object.hasOwn(variants,variant))return null;
  return `/media/${asset.id}/${variant}.webp`;
}
