// @vitest-environment node
import {describe,it,expect,vi} from 'vitest';
import {build} from 'esbuild';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {createManagedCompanion} from '../src/companion/launcher';
describe('managed companion process',()=>{
 it('starts on demand, coalesces acquisitions, and shuts down after last owner releases',async()=>{
  const dir=await mkdtemp(resolve('node_modules/.companion-test-'));
  const entry=resolve(dir,'entry.mjs');
  const manager=createManagedCompanion({entry});
  try{
   await build({entryPoints:['src/companion/main.ts'],outfile:entry,bundle:true,platform:'node',format:'esm',packages:'external',target:'node24'});
   expect(manager.running()).toBe(false);
   const [a,b]=await Promise.all([manager.acquire(),manager.acquire()]);
   expect(a.origin).toBe(b.origin);expect(a.token).toBe(b.token);
   expect(manager.running()).toBe(true);
   await a.release();expect(manager.running()).toBe(true);
   await b.release();expect(manager.running()).toBe(false);
   const c=await manager.acquire();expect(c.token).not.toBe(a.token);
   await c.release();
  }finally{await manager.close();await rm(dir,{recursive:true,force:true});}
 },15000);
 it('reacquires a new generation after unexpected child exit',async()=>{
  const dir=await mkdtemp(resolve('node_modules/.companion-crash-')),entry=resolve(dir,'crash.mjs');
  await writeFile(entry,"import {randomBytes} from 'node:crypto';process.stdout.write(JSON.stringify({type:'ready',protocol:1,origin:'http://127.0.0.1:54321',token:randomBytes(32).toString('hex')})+'\\n');setTimeout(()=>process.exit(23),100);");
  const manager=createManagedCompanion({entry});
  try{
   const a=await manager.acquire();await a.exited;expect(manager.running()).toBe(false);
   const b=await manager.acquire();expect(b.token).not.toBe(a.token);
   await a.release();expect(manager.running()).toBe(true);await b.release();
  }finally{await manager.close();await rm(dir,{recursive:true,force:true});}
 });
 it('exits the real companion when its owning process disappears',async()=>{
  const dir=await mkdtemp(resolve('node_modules/.companion-owner-'));
  const ownerEntry=resolve(dir,'owner.mjs');
  let owner:ReturnType<typeof spawn>|undefined;
  try{
   await build({entryPoints:['src/companion/main.ts','src/companion/launcher.ts'],outdir:dir,outExtension:{'.js':'.mjs'},entryNames:'[name]',bundle:true,platform:'node',format:'esm',packages:'external',target:'node24'});
   await writeFile(ownerEntry,"import {createManagedCompanion} from './launcher.mjs';const manager=createManagedCompanion({entry:"+JSON.stringify(resolve(dir,'main.mjs'))+"});const lease=await manager.acquire();process.stdout.write(lease.origin+'\\n');setInterval(()=>{},1000);");
   owner=spawn(process.execPath,[ownerEntry],{stdio:['ignore','pipe','ignore']});
   const origin=await new Promise<string>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('owner startup timeout')),5000);owner!.stdout!.once('data',chunk=>{clearTimeout(timer);resolve(String(chunk).trim());});owner!.once('error',reject);});
   expect((await fetch(origin)).status).toBe(404);
   const gone=new Promise<void>(r=>owner!.once('exit',()=>r()));owner.kill('SIGKILL');await gone;
   await vi.waitFor(async()=>{await expect(fetch(origin,{signal:AbortSignal.timeout(300)})).rejects.toThrow();},{timeout:5000});
  }finally{owner?.kill();await rm(dir,{recursive:true,force:true});}
 },15000);
 it('fails closed on missing entry without leaving a child or a stuck acquisition',async()=>{
  const manager=createManagedCompanion({entry:resolve('does-not-exist.mjs'),startupMs:2000});
  try{await expect(manager.acquire()).rejects.toThrow();expect(manager.running()).toBe(false);await expect(manager.acquire()).rejects.toThrow();}
  finally{await manager.close();}
 });
});

it('settles a missing executable and permits clean manager shutdown',async()=>{
 const manager=createManagedCompanion({entry:resolve('does-not-exist.mjs'),nodeExecutable:resolve('missing-node-executable'),startupMs:500});
 try{await expect(manager.acquire()).rejects.toThrow();expect(manager.running()).toBe(false);}
 finally{await manager.close();}
});
