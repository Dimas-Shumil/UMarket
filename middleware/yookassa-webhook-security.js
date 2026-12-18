import {BlockList,isIP} from 'node:net';
const ranges=new BlockList();
for(const [address,bits] of [['185.71.76.0',27],['185.71.77.0',27],['77.75.153.0',25],['77.75.156.11',32],['77.75.156.35',32],['77.75.154.128',25]])ranges.addSubnet(address,bits,'ipv4');
ranges.addSubnet('2a02:5180::',32,'ipv6');
export function isYooKassaIp(ip){
 if(typeof ip!=='string'||!isIP(ip))return false;
 return ranges.check(ip,isIP(ip)===6?'ipv6':'ipv4');
}
const loopback=new BlockList();loopback.addAddress('127.0.0.1','ipv4');loopback.addAddress('::1','ipv6');
// Only an explicitly trusted local proxy may supply a single overwritten client IP.
// Never use Express's generic numeric trust-proxy setting for this endpoint.
export function notificationSource(req,trustProxy){
 const remote=req.socket?.remoteAddress;
 if(!remote||!isIP(remote))return null;
 if(!trustProxy)return remote;
 if(!loopback.check(remote,isIP(remote)===6?'ipv6':'ipv4'))return null;
 const forwarded=req.headers['x-forwarded-for'];
 return typeof forwarded==='string'&&isIP(forwarded.trim())?forwarded.trim():null;
}
export function trustedWebhook(req,trustProxy){return isYooKassaIp(notificationSource(req,trustProxy));}
