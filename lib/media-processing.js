import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
const execute=promisify(execFile), worker=fileURLToPath(new URL('../scripts/media-worker.mjs',import.meta.url));
export async function convertImage(input,output){
  // A hard timeout terminates the native decoder process, not the HTTP process.
  try{const {stdout}=await execute(process.execPath,[worker,input,output],{timeout:75000,killSignal:'SIGKILL',maxBuffer:65536,windowsHide:true,env:{...Object.fromEntries(Object.entries(process.env).filter(([key])=>['PATH','SYSTEMROOT','WINDIR','TEMP','TMP','TMPDIR','LANG','LC_ALL','LD_LIBRARY_PATH'].includes(key.toUpperCase()))),VIPS_CONCURRENCY:'1'}});return JSON.parse(stdout);}catch{throw Object.assign(new Error('Image processing failed'),{status:422});}
}
