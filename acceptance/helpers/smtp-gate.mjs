import net from 'node:net';
import { readFile,writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
export async function startGate(runtime,{upstreamPort=1026}={}){
 const file=resolve(runtime,'smtp-gate-mode');await writeFile(file,'pass',{flag:'wx',mode:0o600});const sockets=new Set();let closing=false;
 const track=s=>{sockets.add(s);s.on('error',()=>s.destroy());s.once('close',()=>sockets.delete(s));return s;};
 const server=net.createServer({pauseOnConnect:true},async client=>{track(client);try{const mode=await readFile(file,'utf8');if(closing||mode!=='pass'){client.destroy();return;}const upstream=track(net.connect({host:'127.0.0.1',port:upstreamPort}));client.on('close',()=>upstream.destroy());upstream.on('close',()=>client.destroy());upstream.once('connect',()=>{if(client.destroyed||closing){upstream.destroy();return;}client.pipe(upstream);upstream.pipe(client);client.resume();});}catch{client.destroy();}});
 await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
 return {port:server.address().port,file,async close(){closing=true;for(const s of sockets)s.destroy();await new Promise(ok=>server.close(ok));}};
}
export async function gateMode(mode){const file=process.env.JM_ACCEPTANCE_SMTP_GATE;if(process.env.JM_ACCEPTANCE_RUN!=='1'||process.env.JM_ACCEPTANCE_GROUP!=='mail'||!file||!['pass','fail'].includes(mode))throw new Error('QA SMTP gate unavailable');await writeFile(file,mode);if(await readFile(file,'utf8')!==mode)throw new Error('QA SMTP gate mode not confirmed');}
