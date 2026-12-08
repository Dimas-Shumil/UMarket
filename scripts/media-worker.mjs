import { processImage } from '../lib/image.js';
try{const result=await processImage(process.argv[2],process.argv[3]);process.stdout.write(JSON.stringify(result));}catch{process.exitCode=1;}
