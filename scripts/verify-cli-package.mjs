import {strict as assert} from 'node:assert';
import {execFileSync} from 'node:child_process';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
const repo=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'));
const manifest=JSON.parse(readFileSync(new URL('../packaging/cli/package.json',import.meta.url),'utf8'));
assert.equal(repo.private,true);
assert.equal(manifest.name,'@myrqyry/chatbus-cli');
assert.equal(manifest.private,undefined);
assert.deepEqual(manifest.bin,{chatbus:'./cli.mjs'});
assert.deepEqual(manifest.dependencies,{'youtube-chat-next':repo.dependencies['youtube-chat-next']});
assert.equal(manifest.peerDependencies['tiktok-live-connector'],repo.devDependencies['tiktok-live-connector']);
assert.equal(manifest.peerDependenciesMeta['tiktok-live-connector'].optional,true);
assert.equal(manifest.scripts,undefined);
const tarball=resolve(process.argv[2]??'');
const files=execFileSync('tar',['-tzf',tarball],{encoding:'utf8'}).trim().split('\n').sort();
assert.deepEqual(files,['package/LICENSE','package/NOTICE','package/README.md','package/cli.mjs','package/package.json']);
const packed=JSON.parse(execFileSync('tar',['-xOzf',tarball,'package/package.json'],{encoding:'utf8'}));
assert.deepEqual(packed,manifest);
const prefix=mkdtempSync(join(tmpdir(),'chatbus-npm-test-'));
try{
 // Real installation from this archive, not a workspace link. No install scripts.
 execFileSync('npm',['install','--global','--prefix',prefix,'--ignore-scripts','--no-audit','--no-fund','--registry=https://registry.npmjs.org','--fetch-retries=0','--fetch-timeout=15000',tarball],{stdio:'inherit',timeout:120000});
 const installed=join(prefix,'lib','node_modules','@myrqyry','chatbus-cli','cli.mjs');
 const bin=join(prefix,'bin','chatbus');
 const version=JSON.parse(execFileSync(bin,['--json','--version'],{encoding:'utf8'}));
 assert.equal(version.data.version,manifest.version);
 const doctor=JSON.parse(execFileSync(bin,['doctor','--relay-url','http://127.0.0.1:1'],{encoding:'utf8'}));
 assert.equal(doctor.data.dependencies['youtube-chat-next'],true);
 assert.equal(doctor.data.dependencies['tiktok-live-connector'],false);
 // Execute the exact installed bundle through the existing full subprocess contract.
 execFileSync(process.execPath,[new URL('./verify-cli.mjs',import.meta.url).pathname,installed],{stdio:'inherit',timeout:30000});
 console.log('CLI archive allowlist, isolated npm install, executable and transport contract PASS');
}finally{rmSync(prefix,{recursive:true,force:true});}
