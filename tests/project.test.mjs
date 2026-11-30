import './helpers/offline.mjs';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,realpath,mkdir,readFile,writeFile,rm,symlink,copyFile,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {buildRelease} from '../scripts/package.mjs';
import {main as installMain} from '../scripts/install.mjs';
import {main as cli} from '../cli.mjs';
import {TINKA_START,TINKA_END} from '../lib/project.mjs';

const exec=promisify(execFile);
const json=async file=>JSON.parse(await readFile(file,'utf8'));

test('a Git checkout restores its unpinned app offline when bundled and keeps board notes at a different path without a skill',async()=>{
  const temporary=await realpath(await mkdtemp(path.join(os.tmpdir(),'tinka-checkout-')));
  const project=path.join(temporary,'original');
  const checkout=path.join(temporary,'new-machine');
  await mkdir(project);
  const release=await buildRelease({outDir:path.join(temporary,'release')});
  const sourceArgs=['--zip',release.appZip,'--checksum',release.appChecksum];
  const config=path.join(project,'tinka/local/config.json');
  const restoredConfig=path.join(checkout,'tinka/local/config.json');
  const restoredCli=path.join(checkout,'tinka/app/cli.mjs');
  try{
    await writeFile(path.join(project,'AGENTS.md'),'# Product rules\n\nKeep this existing guidance.\n');
    await exec(process.execPath,[release.installer,'--project',project,'--label','Portable project',...sourceArgs]);
    assert((await json(config)).port>=45000&&(await json(config)).port<=45999);
    assert((await readFile(path.join(project,'tinka/.gitignore'),'utf8')).includes('/.app.operation-lock/'));
    const projectManifest=await json(path.join(project,'tinka/project.json'));
    assert.deepEqual(projectManifest,{schemaVersion:1,projectLabel:'Portable project',boards:'design/boards',repo:'bladnman/tinka'});
    assert.equal('version' in projectManifest,false);
    const firstGuide=await readFile(path.join(project,'AGENTS.md'),'utf8');
    assert(firstGuide.startsWith('# Product rules\n\nKeep this existing guidance.\n'));
    const board=path.join(project,'design/boards/style-guide');
    await exec(process.execPath,[path.join(project,'tinka/app/cli.mjs'),'board','create','style-guide','--config',config,'--title','Product style guide']);
    const manifest={rounds:[{id:'first',title:'Accepted styles',concepts:[{id:'palette',name:'Palette',path:'palette.html'}]}],revisions:{}};
    await writeFile(path.join(board,'rounds.json'),JSON.stringify(manifest));
    await writeFile(path.join(board,'palette.html'),'<!doctype html><title>Accepted palette</title><h1>Our design</h1>');
    const notes='{"first/palette":{"note":"Accepted project style","star":true,"updatedAt":123}}\n';
    await writeFile(path.join(board,'.state/notes.json'),notes);
    assert((await readFile(path.join(board,'AGENTS.md'),'utf8')).includes('rounds.json'));
    const manifestBefore=await readFile(path.join(project,'tinka/project.json'),'utf8');
    const setupBefore=await readFile(path.join(project,'tinka/setup.mjs'));
    assert(setupBefore.toString('utf8').includes('// tinka:managed-setup'));
    await mkdir(path.join(project,'tinka/packages'));
    await copyFile(release.appZip,path.join(project,'tinka/packages',path.basename(release.appZip)));
    await copyFile(release.appChecksum,path.join(project,'tinka/packages',path.basename(release.appChecksum)));
    await exec('git',['init','--quiet',project]);
    await exec('git',['-C',project,'add','.']);
    const tracked=(await exec('git',['-C',project,'ls-files'])).stdout.trim().split('\n');
    assert(tracked.includes('tinka/setup.mjs'));
    assert(tracked.includes('design/boards/style-guide/.state/notes.json'));
    assert(!tracked.some(file=>file.startsWith('tinka/app/')||file.startsWith('tinka/local/')));
    await exec('git',['-C',project,'-c','user.name=Tinka Test','-c','user.email=test@example.invalid','commit','--quiet','-m','Portable project fixture']);
    await exec('git',['clone','--quiet','--no-hardlinks',project,checkout]);
    await assert.rejects(readFile(restoredCli),{code:'ENOENT'});
    await assert.rejects(readFile(restoredConfig),{code:'ENOENT'});
    // Restore offline with only the checked-in helper and bundled local archive.
    await exec(process.execPath,[path.join(checkout,'tinka/setup.mjs')],{cwd:temporary});
    assert((await json(restoredConfig)).port>=45000&&(await json(restoredConfig)).port<=45999);
    assert.equal((await json(restoredConfig)).boardsRoot,path.join(checkout,'design/boards'));
    assert.equal(await readFile(path.join(checkout,'tinka/project.json'),'utf8'),manifestBefore);
    assert.deepEqual(await readFile(path.join(checkout,'tinka/setup.mjs')),setupBefore);
    assert.equal(await readFile(path.join(checkout,'design/boards/style-guide/.state/notes.json'),'utf8'),notes);
    assert.deepEqual(await json(path.join(checkout,'design/boards/style-guide/rounds.json')),manifest);
    assert.equal(await readFile(path.join(checkout,'AGENTS.md'),'utf8'),firstGuide);
    assert.equal((await exec('git',['-C',checkout,'status','--porcelain'])).stdout,'');
    const repeat=await exec(process.execPath,[path.join(checkout,'tinka/setup.mjs')]);
    assert(repeat.stdout.includes('already installed'));
    await exec(process.execPath,[restoredCli,'start','--config',restoredConfig]);
    const runtime=await json(`${restoredConfig}.pid.json`);
    const health=await (await fetch(`${runtime.url}api/health`)).json();
    assert.equal(health.configPath,restoredConfig);
    assert.equal(health.projectLabel,'Portable project');
    const exposed=await (await fetch(`${runtime.url}api/config`)).json();
    assert.equal(exposed.protocolPath,path.join(checkout,'tinka/app/docs/PROTOCOL.md'));
    const boards=await (await fetch(`${runtime.url}api/boards`)).json();
    assert.equal(boards.boards[0].id,'style-guide');
    assert.equal(await (await fetch(`${runtime.url}api/boards/style-guide/notes`)).text(),notes.trim());
    assert((await (await fetch(`${runtime.url}boards/style-guide/files/palette.html`)).text()).includes('Our design'));
  }finally{
    await exec(process.execPath,[restoredCli,'stop','--config',restoredConfig]).catch(()=>{});
    await rm(temporary,{recursive:true,force:true});
  }
});

test('explicit --version mismatches and external boards fail before installation; legacy project.json pins are ignored and stripped',async()=>{
  const temporary=await realpath(await mkdtemp(path.join(os.tmpdir(),'tinka-project-boundary-')));
  const project=path.join(temporary,'project');
  await mkdir(project);
  const release=await buildRelease({outDir:path.join(temporary,'release')});
  try{
    await cli(['project','init','--project',project]);
    const config=path.join(project,'tinka/local/config.json');
    await cli(['board','create','existing','--config',config,'--title','Existing']);
    const guide=path.join(project,'design/boards/existing/AGENTS.md');
    await writeFile(guide,'Project-specific board rules.\n');
    await cli(['board','guide','existing','--config',config]);
    assert.equal(await readFile(guide,'utf8'),'Project-specific board rules.\n');
    await rm(guide);
    await cli(['board','guide','existing','--config',config]);
    assert((await readFile(guide,'utf8')).includes('rounds.json'));
    // Explicit --version mismatch against --zip still fails closed before touching tinka/app.
    await assert.rejects(exec(process.execPath,[path.join(project,'tinka/setup.mjs'),'--version','99.99.99','--zip',release.appZip,'--checksum',release.appChecksum]),/Archive version does not match/);
    await assert.rejects(readFile(path.join(project,'tinka/app/package.json')),{code:'ENOENT'});
    // A legacy version key in project.json never blocks setup or acts as a pin; setup strips it cleanly.
    const manifest=path.join(project,'tinka/project.json');
    const currentManifest=await json(manifest);
    await writeFile(manifest,JSON.stringify({...currentManifest,version:'99.99.99'}));
    await exec(process.execPath,[path.join(project,'tinka/setup.mjs'),'--zip',release.appZip,'--checksum',release.appChecksum]);
    assert.equal((await json(path.join(project,'tinka/app/package.json'))).version,release.version);
    assert.equal('version' in await json(manifest),false);
    const other=path.join(temporary,'escape');await mkdir(other);
    await assert.rejects(cli(['project','init','--project',other,'--boards','../outside']),/relative path inside/);
    await symlink(path.join(temporary,'project'),path.join(other,'linked'));
    await assert.rejects(cli(['project','init','--project',other,'--boards','linked/boards']),/inside this checkout/);
  }finally{await rm(temporary,{recursive:true,force:true});}
});

test('legacy 1.11 project.json, frozen 0.2.0 setup.mjs, customized TINKA.md and setup.mjs online latest discovery self-heal cleanly',async()=>{
  const temporary=await realpath(await mkdtemp(path.join(os.tmpdir(),'tinka-project-heal-')));
  const project=path.join(temporary,'legacy');
  const release=await buildRelease({outDir:path.join(temporary,'release')});
  const appCli=path.join(project,'tinka/app/cli.mjs');
  const configPath=path.join(project,'tinka/local/config.json');
  try{
    await mkdir(path.join(project,'tinka'),{recursive:true});
    await writeFile(path.join(project,'tinka/project.json'),`${JSON.stringify({schemaVersion:1,version:'1.11.0',projectLabel:'Legacy Studio',boards:'design/boards',repo:'bladnman/tinka'},null,2)}\n`);
    // Simulate frozen 0.2.0-era stock setup.mjs (no // tinka:managed-setup comment).
    const frozenStock=`#!/usr/bin/env node\nconst DEFAULT_REPO = 'bladnman/tinka';\nfunction readSafeZip() {}\nexport async function installArchive() {}\n`;
    await writeFile(path.join(project,'tinka/setup.mjs'),frozenStock,{mode:0o644});
    const customTinka=`# Tinka in this project\n\nCustom studio header.\n\n## Studio workflow\n\nKeep all custom review conventions intact.\n\n## Restore on a new machine\n\nWith Node.js 22 or newer, run from the project root:\n\n\`\`\`sh\nnode tinka/setup.mjs\nnode tinka/app/cli.mjs start --config tinka/local/config.json\n\`\`\`\n\nSetup installs the version pinned in [tinka/project.json](tinka/project.json),\nverifies its archive checksum, and rebuilds this machine's config using relative\nproject paths. Open the URL printed by start. No global skill or registry is needed.\nSetup first uses a matching committed \`tinka/packages/tinka-vVERSION.zip\` and\nits \`.sha256\` sidecar when present. Otherwise it needs network access, or a\nlocal ZIP and checksum passed with \`--zip PATH --checksum PATH\`.\n`;
    await writeFile(path.join(project,'TINKA.md'),customTinka);

    // Online latest discovery via version.txt -> direct GitHub asset URLs with User-Agent: tinka-updater.
    const zipBytes=await readFile(release.appZip);
    const checksumText=await readFile(release.appChecksum,'utf8');
    const originalFetch=globalThis.fetch;
    const seenHeaders=[];
    globalThis.fetch=async(input,options={})=>{
      const url=String(input);
      if(url.startsWith('http://127.0.0.1:'))return originalFetch(input,options);
      seenHeaders.push({url,ua:options.headers?.['User-Agent']||options.headers?.['user-agent']});
      if(url==='https://tinka.metal-sole.com/version.txt')return new Response(`${release.version}\n`);
      if(url===`https://github.com/bladnman/tinka/releases/download/v${release.version}/tinka-v${release.version}.zip`)return new Response(zipBytes);
      if(url===`https://github.com/bladnman/tinka/releases/download/v${release.version}/tinka-v${release.version}.zip.sha256`)return new Response(checksumText);
      throw new Error(`Unexpected URL: ${url}`);
    };
    try{
      const installedMsg=await installMain(['--project',project]);
      assert.match(installedMsg,/Installed Tinka/);
      assert(seenHeaders.length>=3&&seenHeaders.every(entry=>entry.ua==='tinka-updater'));
      // Running again when already at latest (or newer than published) heals metadata without re-downloading or downgrading.
      seenHeaders.length=0;
      const alreadyMsg=await installMain(['--project',project]);
      assert.match(alreadyMsg,/already on the latest version/);
      assert.equal(seenHeaders.length,1);
    }finally{
      globalThis.fetch=originalFetch;
    }

    // TINKA_UPDATE_FEED also resolves latest offline in setup.mjs / tinka-install.mjs without hitting the network.
    const feedCheck=(await exec(process.execPath,[path.join(project,'tinka/setup.mjs')],{env:{...process.env,TINKA_UPDATE_FEED:path.dirname(release.appZip)}})).stdout;
    assert.match(feedCheck,/already on the latest version/);

    // Verify self-healed artifacts.
    assert.deepEqual(await json(path.join(project,'tinka/project.json')),{schemaVersion:1,projectLabel:'Legacy Studio',boards:'design/boards',repo:'bladnman/tinka'});
    const refreshedSetup=await readFile(path.join(project,'tinka/setup.mjs'),'utf8');
    assert(refreshedSetup.includes('// tinka:managed-setup'));
    assert((await stat(path.join(project,'tinka/setup.mjs'))).mode&0o111);
    const healedGuide=await readFile(path.join(project,'TINKA.md'),'utf8');
    assert(healedGuide.includes('## Studio workflow\n\nKeep all custom review conventions intact.'));
    assert(healedGuide.includes(TINKA_START)&&healedGuide.includes(TINKA_END));
    assert(!healedGuide.includes('pinned in'));

    // Truly custom foreign setup.mjs is never clobbered.
    const customSetup='#!/usr/bin/env node\nconsole.log("custom corporate wrapper");\n';
    await writeFile(path.join(project,'tinka/setup.mjs'),customSetup);
    await cli(['project','init','--project',project]);
    assert.equal(await readFile(path.join(project,'tinka/setup.mjs'),'utf8'),customSetup);
    await writeFile(path.join(project,'tinka/setup.mjs'),refreshedSetup,{mode:0o755});

    // Simulate a <= 1.11 parent updater re-writing version into project.json right after spawning 1.12 start:
    // serve's post-ready async refresh strips it automatically!
    await exec(process.execPath,[appCli,'start','--config',configPath],{env:{...process.env,TINKA_SKIP_UPDATE:'1'}});
    await exec(process.execPath,[appCli,'stop','--config',configPath]);
    await writeFile(path.join(project,'tinka/project.json'),JSON.stringify({schemaVersion:1,version:'1.11.0',projectLabel:'Legacy Studio',boards:'design/boards',repo:'bladnman/tinka'}));
    await exec(process.execPath,[appCli,'start','--config',configPath],{env:{...process.env,TINKA_SKIP_UPDATE:'1'}});
    await new Promise(resolve=>setTimeout(resolve,500));
    assert.equal('version' in await json(path.join(project,'tinka/project.json')),false);
    assert.equal(createHash('sha256').update(await readFile(path.join(project,'tinka/setup.mjs'))).digest('hex'),createHash('sha256').update(await readFile(release.installer)).digest('hex'));
  }finally{
    await exec(process.execPath,[appCli,'stop','--config',configPath]).catch(()=>{});
    await rm(temporary,{recursive:true,force:true});
  }
});
