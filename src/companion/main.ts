/** Child entry: stdin is an owner-lifetime pipe, stdout carries one readiness line.
 * Never log the readiness line or expose it to browser scripts. */
import {createCompanionHost} from './host';
import {COMPANION_STREAMERBOT_ENV,parseCompanionStreamerbotConfig} from './streamerbot-config';
let stopping=false;
let host:Awaited<ReturnType<typeof createCompanionHost>>|undefined;
const stop=async()=>{
 if(stopping)return;
 stopping=true;
 const deadline=setTimeout(()=>process.exit(1),3000);deadline.unref();
 try{await host?.close();process.exit(0);}catch{process.exit(1);}
};
process.stdin.on('end',()=>void stop());
process.stdin.on('error',()=>void stop());
process.on('SIGTERM',()=>void stop());
process.on('SIGINT',()=>void stop());
process.stdin.resume();
try{
 const rawConfig=process.env[COMPANION_STREAMERBOT_ENV];
 delete process.env[COMPANION_STREAMERBOT_ENV];
 host=await createCompanionHost({streamerbot:parseCompanionStreamerbotConfig(rawConfig)});
 if(stopping){await host.close();process.exit(0);}
 process.stdout.write(JSON.stringify({type:'ready',protocol:1,origin:host.origin,token:host.token})+'\n');
}catch{
 process.stderr.write('Chatbus companion startup failed\n');
 process.exit(1);
}
