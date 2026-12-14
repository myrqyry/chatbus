import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {copyFileSync,chmodSync,mkdirSync,mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('..',import.meta.url));
if(process.argv.length!==3)throw Error('Usage: node scripts/pack-cli.mjs OUTPUT_DIRECTORY');
const dest=resolve(process.argv[2]);mkdirSync(dest,{recursive:true});
const stage=mkdtempSync(join(tmpdir(),'chatbus-cli-pack-'));
try{
 execFileSync(process.execPath,[join(root,'scripts/build-cli.mjs')],{cwd:root,stdio:'inherit'});
 for(const [source,target] of [
  ['packaging/cli/package.json','package.json'],['dist/cli.mjs','cli.mjs'],
  ['LICENSE','LICENSE'],['NOTICE','NOTICE'],['packaging/cli/README.md','README.md']
 ])copyFileSync(join(root,source),join(stage,target));
 chmodSync(join(stage,'cli.mjs'),0o755);
 const manifest=JSON.parse(readFileSync(join(stage,'package.json'),'utf8'));
 const version=JSON.parse(execFileSync(process.execPath,[join(stage,'cli.mjs'),'--version','--json'],{encoding:'utf8'}));
 assert.equal(version.data.version,manifest.version);
 const expected=['LICENSE','NOTICE','README.md','cli.mjs','package.json'];
 const args=['pack','--ignore-scripts','--json','--pack-destination',dest];
 const inspect=extra=>JSON.parse(execFileSync('npm',[...args,...extra],{cwd:stage,encoding:'utf8'}))[0];
 const check=p=>assert.deepEqual(p.files.map(f=>f.path).sort(),expected);
 check(inspect(['--dry-run']));
 const packed=inspect([]);check(packed);
 console.log(JSON.stringify({path:join(dest,packed.filename),integrity:packed.integrity,files:expected}));
}finally{rmSync(stage,{recursive:true,force:true});}
