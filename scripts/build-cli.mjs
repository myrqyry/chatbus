import {build} from 'esbuild';
import {chmodSync,mkdirSync,writeFileSync} from 'node:fs';
const result=await build({entryPoints:['src/cli/entry.ts'],outfile:'dist/cli.mjs',bundle:true,
 platform:'node',target:'node24',format:'esm',packages:'external',write:false,legalComments:'inline'});
mkdirSync('dist',{recursive:true});
for(const file of result.outputFiles){writeFileSync(file.path,file.contents);chmodSync(file.path,0o755);}
console.log('Built Chatbus CLI at dist/cli.mjs');
