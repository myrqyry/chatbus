#!/usr/bin/env node
import {runCli} from './main';

// Provider diagnostics must not pollute machine output or echo credentials.
console.log=console.info=console.debug=console.warn=console.error=()=>{};
process.stdout.on('error',()=>process.exit(1));
const code=await runCli(process.argv.slice(2),{
 env:process.env,isTTY:Boolean(process.stdout.isTTY),stdin:process.stdin,
 stdout:s=>{process.stdout.write(s);},stderr:s=>{process.stderr.write(s);},
 isBackpressured:()=>process.stdout.writableLength>2*1024*1024
});
// The bounded CLI owns this process, never a caller's connection. Provider
// shutdown is best effort; do not let a third-party timer keep an agent hung.
// Flush all result packets before terminating any remaining process handles.
const timeout=setTimeout(()=>process.exit(1),2000);
await new Promise<void>(resolve=>process.stdout.write('',()=>resolve()));
await new Promise<void>(resolve=>process.stderr.write('',()=>resolve()));
clearTimeout(timeout);
process.exit(code);
