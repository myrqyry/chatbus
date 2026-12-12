import {build} from 'esbuild';
import {mkdirSync,writeFileSync} from 'node:fs';
// Keep dependencies external and installed from the existing lockfile.
// Native packaging must supply Node and production dependencies together.
const result=await build({entryPoints:[{in:'src/companion/main.ts',out:'companion'},{in:'src/companion/tiktok-pipe-main.ts',out:'tiktok-pipe'},{in:'src/companion/youtube-pipe-main.ts',out:'youtube-pipe'},{in:'src/companion/streamerbot-pipe-main.ts',out:'streamerbot-pipe'},{in:'src/companion/launcher.ts',out:'companion-launcher'}],outdir:'dist',outExtension:{'.js':'.mjs'},bundle:true,platform:'node',target:'node24',format:'esm',packages:'external',write:false,legalComments:'inline'});
mkdirSync('dist',{recursive:true});
for(const file of result.outputFiles)writeFileSync(file.path,file.contents);
console.log('Built Chatbus managed companion entry (requires Node 24 and runtime dependencies)');
