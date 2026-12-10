import {createYouTubePipe} from './youtube-pipe';
let owner:ReturnType<typeof createYouTubePipe>|undefined,stopping=false;
function stop(){if(stopping)return;stopping=true;owner?.close();process.exitCode=0;process.stdin.pause();setTimeout(()=>process.exit(),500).unref();}
process.stdin.on('end',stop);process.stdin.on('error',stop);process.on('SIGTERM',stop);process.on('SIGINT',stop);
process.stdout.on('error',stop);
process.stdin.resume();
try{
 owner=createYouTubePipe(process.argv[2]??'',packet=>{
  if(stopping)return;
  const line=JSON.stringify(packet)+'\n';
  if(Buffer.byteLength(line)>262144||process.stdout.writableLength>524288){stop();return;}
  process.stdout.write(line);
  if(packet.type==='error'||packet.type==='state'&&packet.state==='disconnected')setImmediate(stop);
 });
}catch{process.stdout.write(JSON.stringify({type:'error',message:'Invalid YouTube room or unavailable transport'})+'\n');stop();}
