import './helpers/offline.mjs';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {access,cp,mkdir,mkdtemp,readdir,readFile,realpath,rm,stat,symlink,writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {test} from 'node:test';
import {loadConfig,PORT_MIN,PORT_MAX} from '../lib/config.mjs';
import {buildRelease} from '../scripts/package.mjs';
import {installArchive,main as installMain} from '../scripts/install.mjs';
import {initializeProject} from '../lib/project.mjs';

const exec=promisify(execFile);
const json=async file=>JSON.parse(await readFile(file,'utf8'));
const exists=file=>access(file).then(()=>true,()=>false);

test('loadConfig self-initializes on ENOENT from sibling project.json across uncanonicalized symlinked temp paths',async t=>{
  // Deliberately omit realpath on mkdtemp so macOS /var -> /private/var (plus an explicit alias symlink) is exercised.
  const rawTemp=await mkdtemp(path.join(os.tmpdir(),'tinka-self-init-'));
  const canonicalTemp=await realpath(rawTemp);
  t.after(()=>rm(canonicalTemp,{recursive:true,force:true}));

  const realRoot=path.join(rawTemp,'my-template-copy');
  const aliasParent=path.join(rawTemp,'alias-parent');
  await mkdir(path.join(realRoot,'tinka'),{recursive:true});
  await symlink(rawTemp,aliasParent);
  const viaAliasRoot=path.join(aliasParent,'my-template-copy');

  // Include optional name and a legacy version key to verify optional name and zero version-pin enforcement.
  await writeFile(path.join(realRoot,'tinka/project.json'),`${JSON.stringify({
    schemaVersion:1,
    name:'Template Copy',
    version:'0.9.0',
    boards:'design/boards',
    repo:'bladnman/tinka'
  },null,2)}\n`);

  const aliasConfigInput=path.join(viaAliasRoot,'tinka/local/config.json');
  assert.equal(await exists(path.join(realRoot,'design/boards')),false);
  assert.equal(await exists(path.join(realRoot,'tinka/local')),false);

  const loaded=await loadConfig(aliasConfigInput);
  const canonicalProject=path.join(canonicalTemp,'my-template-copy');
  const expectedBoards=path.join(canonicalProject,'design/boards');
  const expectedConfig=path.join(canonicalProject,'tinka/local/config.json');

  assert.equal(loaded.projectRoot,canonicalProject);
  assert.equal(loaded.boardsRoot,expectedBoards);
  assert.equal(loaded.configPath,expectedConfig);
  assert.equal(loaded.projectLabel,'Template Copy');
  assert.equal(loaded.portMode,'auto');
  assert(loaded.port>=PORT_MIN&&loaded.port<=PORT_MAX);
  assert((await stat(expectedBoards)).isDirectory());

  const persisted=await json(expectedConfig);
  assert.equal(persisted.schemaVersion,1);
  assert.equal(persisted.port,loaded.port);
  assert.equal(persisted.portMode,'auto');
  assert.equal(persisted.projectLabel,'Template Copy');
  assert.equal(persisted.boardsRoot,expectedBoards);
  assert.equal(persisted.title,'Tinka');

  // Subsequent loadConfig (including without projectLabel/name in project.json) preserves the saved config and port.
  const minimalistRoot=path.join(rawTemp,'folder-named-project');
  await mkdir(path.join(minimalistRoot,'tinka'),{recursive:true});
  await writeFile(path.join(minimalistRoot,'tinka/project.json'),JSON.stringify({boards:'boards'}));
  const minimalLoaded=await loadConfig(path.join(minimalistRoot,'tinka/local/config.json'));
  assert.equal(minimalLoaded.projectLabel,'folder-named-project');
  assert.equal(minimalLoaded.boardsRoot,path.join(canonicalTemp,'folder-named-project/boards'));
});

test('concurrent turn-1 loadConfig race converges cleanly on one wx config file and port',async t=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'tinka-wx-race-')));
  t.after(()=>rm(root,{recursive:true,force:true}));

  // (1) In-process concurrent Promise.all race.
  const inProcProject=path.join(root,'in-proc');
  await mkdir(path.join(inProcProject,'tinka'),{recursive:true});
  await writeFile(path.join(inProcProject,'tinka/project.json'),JSON.stringify({schemaVersion:1,projectLabel:'Race A',boards:'design/boards'}));
  const inProcConfigPath=path.join(inProcProject,'tinka/local/config.json');
  const results=await Promise.all(Array.from({length:20},()=>loadConfig(inProcConfigPath)));
  const savedInProc=await json(inProcConfigPath);
  for(const item of results){
    assert.equal(item.port,savedInProc.port);
    assert.equal(item.workspaceId,results[0].workspaceId);
    assert.equal(item.boardsRoot,path.join(inProcProject,'design/boards'));
  }

  // (2) Cross-process concurrent loadConfig race across independent child processes (without touching the source checkout's app lock).
  const crossProcProject=path.join(root,'cross-proc');
  await mkdir(path.join(crossProcProject,'tinka'),{recursive:true});
  await writeFile(path.join(crossProcProject,'tinka/project.json'),JSON.stringify({schemaVersion:1,projectLabel:'Race B',boards:'design/boards'}));
  const crossConfigPath=path.join(crossProcProject,'tinka/local/config.json');
  const sourceInboxCli=path.resolve('cli.mjs');
  const configModuleUrl=new URL('../lib/config.mjs',import.meta.url).href;
  const runs=await Promise.all([
    ...Array.from({length:4},()=>exec(process.execPath,[sourceInboxCli,'inbox','--config',crossConfigPath,'--json'])),
    ...Array.from({length:4},()=>exec(process.execPath,['--input-type=module','-e',`import {loadConfig} from ${JSON.stringify(configModuleUrl)}; const c = await loadConfig(${JSON.stringify(crossConfigPath)}); process.stdout.write(JSON.stringify({port:c.port,workspaceId:c.workspaceId}));`]))
  ]);
  assert.equal(runs.length,8);
  const savedCross=await json(crossConfigPath);
  assert(savedCross.port>=PORT_MIN&&savedCross.port<=PORT_MAX);
  assert.equal(savedCross.boardsRoot,path.join(crossProcProject,'design/boards'));
  for(const procOut of runs.slice(4)){
    assert.equal(JSON.parse(procOut.stdout).port,savedCross.port);
  }
});

test('project.json validation rejects invalid JSON, missing/non-relative boards, traversal, and symlink escapes before creating directories or config',async t=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'tinka-manifest-guards-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const outside=path.join(root,'outside');
  await mkdir(outside);

  const cases=[
    {name:'malformed JSON',raw:'{broken',pattern:/Invalid tinka\/project\.json/},
    {name:'JSON array',raw:'[]',pattern:/Invalid tinka\/project\.json/},
    {name:'JSON null',raw:'null',pattern:/Invalid tinka\/project\.json/},
    {name:'unsupported schemaVersion',data:{schemaVersion:2,boards:'design/boards'},pattern:/Invalid tinka\/project\.json/},
    {name:'missing boards',data:{schemaVersion:1,projectLabel:'Bad'},pattern:/boards must be a relative path/},
    {name:'empty boards',data:{schemaVersion:1,boards:'   '},pattern:/boards must be a relative path/},
    {name:'absolute boards',data:{schemaVersion:1,boards:outside},pattern:/relative path inside the project/},
    {name:'parent .. traversal',data:{schemaVersion:1,boards:'../outside'},pattern:/relative path inside the project/},
    {name:'nested .. traversal',data:{schemaVersion:1,boards:'design/../../outside'},pattern:/relative path inside the project/},
    {name:'inside tinka folder',data:{schemaVersion:1,boards:'tinka/boards'},pattern:/outside tinka\//},
    {name:'project root dot',data:{schemaVersion:1,boards:'.'},pattern:/outside tinka\//},
    {name:'backslash path',data:{schemaVersion:1,boards:'design\\boards'},pattern:/relative path inside the project/},
    {name:'empty projectLabel',data:{schemaVersion:1,boards:'design/boards',projectLabel:'  '},pattern:/projectLabel must be a nonempty string/},
    {name:'empty name',data:{schemaVersion:1,boards:'design/boards',name:''},pattern:/name must be a nonempty string/},
    {name:'invalid repo',data:{schemaVersion:1,boards:'design/boards',repo:'../evil'},pattern:/OWNER\/REPO/}
  ];

  for(let index=0;index<cases.length;index++){
    const entry=cases[index];
    const project=path.join(root,`case-${index}`);
    await mkdir(path.join(project,'tinka'),{recursive:true});
    const raw=entry.raw??JSON.stringify(entry.data);
    await writeFile(path.join(project,'tinka/project.json'),raw);
    await assert.rejects(loadConfig(path.join(project,'tinka/local/config.json')),entry.pattern,entry.name);
    assert.equal(await exists(path.join(project,'tinka/local')),false,`${entry.name}: local dir must not be created`);
    assert.equal(await exists(path.join(project,'design')),false,`${entry.name}: boards dir must not be created`);
  }

  // Symlink escape 1: existing symlink inside project pointing outside.
  const symExisting=path.join(root,'sym-existing');
  await mkdir(path.join(symExisting,'tinka'),{recursive:true});
  await symlink(outside,path.join(symExisting,'linked'));
  await writeFile(path.join(symExisting,'tinka/project.json'),JSON.stringify({schemaVersion:1,boards:'linked/boards'}));
  await assert.rejects(loadConfig(path.join(symExisting,'tinka/local/config.json')),/inside this checkout/);
  assert.equal(await exists(path.join(symExisting,'tinka/local')),false);
  assert.equal(await exists(path.join(outside,'boards')),false);

  // Symlink escape 2: dangling symlink inside project pointing to non-existent folder outside!
  const symDangling=path.join(root,'sym-dangling');
  await mkdir(path.join(symDangling,'tinka'),{recursive:true});
  await symlink(path.join(outside,'not-created-yet'),path.join(symDangling,'dangling'));
  await writeFile(path.join(symDangling,'tinka/project.json'),JSON.stringify({schemaVersion:1,boards:'dangling/boards'}));
  await assert.rejects(loadConfig(path.join(symDangling,'tinka/local/config.json')),/inside this checkout/);
  assert.equal(await exists(path.join(symDangling,'tinka/local')),false);
  assert.equal(await exists(path.join(outside,'not-created-yet')),false);

  // Symlink escape 3: symlinked tinka folder itself.
  const symToolingTarget=path.join(outside,'fake-tinka');
  await mkdir(symToolingTarget,{recursive:true});
  await writeFile(path.join(symToolingTarget,'project.json'),JSON.stringify({schemaVersion:1,boards:'design/boards'}));
  const symToolingProject=path.join(root,'sym-tooling');
  await mkdir(symToolingProject);
  await symlink(symToolingTarget,path.join(symToolingProject,'tinka'));
  await assert.rejects(loadConfig(path.join(symToolingProject,'tinka/local/config.json')),/tinka folder must not be a symlink/);
  assert.equal(await exists(path.join(symToolingTarget,'local')),false);

  // Symlink escape 4: symlinked tinka/local folder.
  const symLocalProject=path.join(root,'sym-local');
  await mkdir(path.join(symLocalProject,'tinka'),{recursive:true});
  await writeFile(path.join(symLocalProject,'tinka/project.json'),JSON.stringify({schemaVersion:1,boards:'design/boards'}));
  await symlink(outside,path.join(symLocalProject,'tinka/local'));
  await assert.rejects(loadConfig(path.join(symLocalProject,'tinka/local/config.json')),/local config folder must not be a symlink/);
  assert.equal(await exists(path.join(outside,'config.json')),false);
});

test('coexisting local/config.json and project.json rejects mismatched boardsRoot and accepts matching canonical boardsRoot; non-project missing config fails with ENOENT',async t=>{
  const rawTemp=await mkdtemp(path.join(os.tmpdir(),'tinka-coexist-'));
  const canonicalTemp=await realpath(rawTemp);
  t.after(()=>rm(canonicalTemp,{recursive:true,force:true}));

  // Non-project --config with no sibling project.json still rejects with native ENOENT.
  await assert.rejects(loadConfig(path.join(canonicalTemp,'standalone/config.json')),{code:'ENOENT'});
  await assert.rejects(loadConfig(path.join(canonicalTemp,'standalone/local/config.json')),{code:'ENOENT'});

  // Project A initialized normally, then copied WITH its tinka/local/config.json to Project B.
  const projectA=path.join(rawTemp,'project-a');
  await mkdir(path.join(projectA,'tinka'),{recursive:true});
  await writeFile(path.join(projectA,'tinka/project.json'),JSON.stringify({schemaVersion:1,projectLabel:'Project A',boards:'design/boards'}));
  const loadedA=await loadConfig(path.join(projectA,'tinka/local/config.json'));

  // Matching canonical boardsRoot succeeds even when config.json stores the un-realpathed symlink path (rawTemp).
  await writeFile(loadedA.configPath,JSON.stringify({
    schemaVersion:1,
    port:loadedA.port,
    portMode:'auto',
    projectLabel:'Renamed locally',
    boardsRoot:path.join(projectA,'design/boards')
  },null,2));
  const reloadedA=await loadConfig(path.join(projectA,'tinka/local/config.json'));
  assert.equal(reloadedA.boardsRoot,path.join(canonicalTemp,'project-a/design/boards'));
  assert.equal(reloadedA.projectLabel,'Renamed locally');

  // Copy Project A (including tinka/local/config.json pointing at Project A's boardsRoot) to Project B.
  const projectB=path.join(canonicalTemp,'project-b');
  await cp(path.join(canonicalTemp,'project-a'),projectB,{recursive:true});
  await assert.rejects(
    loadConfig(path.join(projectB,'tinka/local/config.json')),
    /Local config belongs to another location or project.*Remove/
  );

  // Even if the old boardsRoot path no longer exists on disk (e.g. project folder was moved/renamed),
  // loadConfig still reports the clear coexistence mismatch rather than a cryptic realpath ENOENT.
  await writeFile(path.join(projectB,'tinka/local/config.json'),JSON.stringify({
    schemaVersion:1,
    port:45123,
    portMode:'auto',
    projectLabel:'Moved Project',
    boardsRoot:path.join(canonicalTemp,'deleted-old-location/design/boards')
  }));
  await assert.rejects(
    loadConfig(path.join(projectB,'tinka/local/config.json')),
    /Local config belongs to another location or project/
  );

  // Once the stale tinka/local/config.json is removed, Project B self-initializes cleanly.
  await rm(path.join(projectB,'tinka/local/config.json'));
  const healedB=await loadConfig(path.join(projectB,'tinka/local/config.json'));
  assert.equal(healedB.boardsRoot,path.join(projectB,'design/boards'));
});

test('pre-installed template folder (tinka/project.json + tinka/app/, no tinka/local/ or boards) supports turn-1 inbox, tools call, start, and update out of the box',async t=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'tinka-preinstalled-')));
  const running=[];
  t.after(async()=>{
    for(const {cli,config} of running)await exec(process.execPath,[cli,'stop','--config',config]).catch(()=>{});
    await rm(root,{recursive:true,force:true});
  });

  // Build one local release archive + one bumped feed archive (zero GitHub API calls).
  const baseRelease=await buildRelease({outDir:path.join(root,'base-release')});
  const baseArchive={
    zipBytes:await readFile(baseRelease.appZip),
    checksumText:await readFile(baseRelease.appChecksum,'utf8'),
    zipName:path.basename(baseRelease.appZip)
  };

  // Prepare a golden pre-installed template directory: tinka/project.json + tinka/app/, NO tinka/local/, NO design/boards/.
  const template=path.join(root,'template');
  await mkdir(path.join(template,'tinka'),{recursive:true});
  await writeFile(path.join(template,'tinka/project.json'),`${JSON.stringify({
    schemaVersion:1,
    boards:'design/boards',
    repo:'bladnman/tinka'
  },null,2)}\n`);
  await installArchive({...baseArchive,installDir:path.join(template,'tinka/app')});
  assert.equal(await exists(path.join(template,'tinka/local')),false);
  assert.equal(await exists(path.join(template,'design')),false);

  async function cloneTemplate(folderName){
    const destination=path.join(root,folderName);
    await cp(template,destination,{recursive:true});
    assert.equal(await exists(path.join(destination,'tinka/local')),false);
    assert.equal(await exists(path.join(destination,'design')),false);
    return {
      project:destination,
      cli:path.join(destination,'tinka/app/cli.mjs'),
      relCli:'tinka/app/cli.mjs',
      relConfig:'tinka/local/config.json',
      absConfig:path.join(destination,'tinka/local/config.json'),
      absBoards:path.join(destination,'design/boards')
    };
  }

  // (0) Parallel turn-1 `inbox` + `tools call` subprocesses on a fresh pre-installed `tinka/app` copy.
  const copyRace=await cloneTemplate('copy-race');
  await Promise.all([
    ...Array.from({length:3},()=>exec(process.execPath,[copyRace.relCli,'inbox','--config',copyRace.relConfig],{cwd:copyRace.project})),
    exec(process.execPath,[copyRace.relCli,'tools','call','workspace.view','--config',copyRace.relConfig,'--json','{"view":"header"}'],{cwd:copyRace.project})
  ]);
  assert((await json(copyRace.absConfig)).port>=PORT_MIN&&(await json(copyRace.absConfig)).port<=PORT_MAX);

  // (1) Turn-1 `inbox` on a fresh pre-installed template copy.
  const copyInbox=await cloneTemplate('copy-inbox');
  const inboxOut=(await exec(process.execPath,[copyInbox.relCli,'inbox','--config',copyInbox.relConfig],{cwd:copyInbox.project})).stdout.trim();
  assert.equal(inboxOut,'Tinka inbox: nothing new for you.');
  assert((await stat(copyInbox.absConfig)).isFile());
  assert((await stat(copyInbox.absBoards)).isDirectory());

  // (2) Turn-1 `tools call` on a fresh pre-installed template copy.
  const copyTools=await cloneTemplate('copy-tools');
  const createOut=JSON.parse((await exec(process.execPath,[
    copyTools.relCli,'tools','call','board.create','--config',copyTools.relConfig,'--json','{"id":"first-board","title":"First board"}'
  ],{cwd:copyTools.project})).stdout);
  assert.equal(createOut.result.boardId,'first-board');
  assert.equal(createOut.linkPath,'/boards/first-board/');
  assert.match(createOut.startCommand,/start --config/);
  assert.equal((await json(copyTools.absConfig)).projectLabel,'copy-tools');

  // (3) Turn-1 `start` on a fresh pre-installed template copy -> verify /api/health -> stop cleanly.
  const copyStart=await cloneTemplate('copy-start');
  running.push({cli:copyStart.cli,config:copyStart.absConfig});
  const started=(await exec(process.execPath,[copyStart.relCli,'start','--config',copyStart.relConfig],{
    cwd:copyStart.project,
    env:{...process.env,TINKA_SKIP_UPDATE:'1'}
  })).stdout;
  assert.match(started,/Tinka \/ copy-start started on http:\/\/127\.0\.0\.1:\d+\//);
  const runtime=await json(`${copyStart.absConfig}.pid.json`);
  const health=await (await fetch(`${runtime.url}api/health`)).json();
  assert.equal(health.app,'board-room');
  assert.equal(health.version,baseRelease.version);
  assert.equal(health.projectLabel,'copy-start');
  assert.equal(health.configPath,copyStart.absConfig);
  assert.equal(health.boardsRoot,copyStart.absBoards);
  // Start also refreshed managed TINKA.md and AGENTS.md on the portable project!
  assert((await readFile(path.join(copyStart.project,'TINKA.md'),'utf8')).includes('When `tinka/app/` is already present'));
  assert((await readFile(path.join(copyStart.project,'AGENTS.md'),'utf8')).includes('## Tinka'));
  await exec(process.execPath,[copyStart.relCli,'stop','--config',copyStart.relConfig],{cwd:copyStart.project});
  assert.equal(await exists(`${copyStart.absConfig}.pid.json`),false);

  // (4) Turn-1 `update` (both offline status and local TINKA_UPDATE_FEED upgrade) on fresh pre-installed template copies!
  const copyUpdateStatus=await cloneTemplate('copy-update-status');
  const statusOut=(await exec(process.execPath,[copyUpdateStatus.relCli,'update','status','--config',copyUpdateStatus.relConfig],{cwd:copyUpdateStatus.project})).stdout;
  assert.match(statusOut,/\(current\) · policy: notify/);
  assert((await stat(copyUpdateStatus.absConfig)).isFile());

  // Build a bumped local release feed to verify turn-1 `update` installs cleanly with zero network requests.
  const bumpedSource=path.join(root,'bumped-source');
  await mkdir(bumpedSource);
  for(const item of ['README.md','LICENSE','AGENTS.md','IMPLEMENTATION_CONTRACT.md','package.json','cli.mjs','server.mjs','public','lib','docs','examples','scripts','skill']){
    await cp(path.resolve(item),path.join(bumpedSource,item),{recursive:true});
  }
  const [maj,min]=baseRelease.version.split('.').map(Number);
  const nextVersion=`${maj}.${min+1}.0`;
  const pkg=await json(path.join(bumpedSource,'package.json'));
  await writeFile(path.join(bumpedSource,'package.json'),`${JSON.stringify({...pkg,version:nextVersion},null,2)}\n`);
  const compat=await json(path.join(bumpedSource,'lib/update-compatibility.json'));
  await writeFile(path.join(bumpedSource,'lib/update-compatibility.json'),`${JSON.stringify({...compat,version:nextVersion},null,2)}\n`);
  const feedDir=path.join(root,'local-feed');
  await exec(process.execPath,[path.join(bumpedSource,'scripts/package.mjs'),'--out',feedDir]);

  const copyUpdateNow=await cloneTemplate('copy-update-now');
  const updateOut=(await exec(process.execPath,[copyUpdateNow.relCli,'update','--config',copyUpdateNow.relConfig],{
    cwd:copyUpdateNow.project,
    env:{...process.env,TINKA_UPDATE_FEED:feedDir}
  })).stdout;
  assert.match(updateOut,/Updated Tinka/);
  assert.equal((await json(path.join(copyUpdateNow.project,'tinka/app/package.json'))).version,nextVersion);
  assert((await stat(copyUpdateNow.absConfig)).isFile());
  assert((await stat(copyUpdateNow.absBoards)).isDirectory());
});

test('regressions B1-B3 and N1: setup.mjs/project init optional manifest fields & renamed local labels, mixed-case parent dirs, absent boards dir after git clean, and atomic creation',async t=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'tinka-regressions-')));
  t.after(()=>rm(root,{recursive:true,force:true}));

  // --- B2: Existing mixed-case parent directory (e.g. Design/ on case-insensitive APFS vs "design/boards" in project.json) ---
  const mixedCase=path.join(root,'mixed-case');
  await mkdir(path.join(mixedCase,'tinka'),{recursive:true});
  await mkdir(path.join(mixedCase,'Design'),{recursive:true});
  await writeFile(path.join(mixedCase,'tinka/project.json'),JSON.stringify({schemaVersion:1,boards:'design/boards'}));
  const mixedFirst=await loadConfig(path.join(mixedCase,'tinka/local/config.json'));
  const mixedSecond=await loadConfig(path.join(mixedCase,'tinka/local/config.json'));
  assert.equal(mixedFirst.boardsRoot,mixedSecond.boardsRoot);
  assert.equal(mixedFirst.port,mixedSecond.port);
  assert((await stat(mixedFirst.boardsRoot)).isDirectory());

  // --- B3 & N1: Coexisting local/config.json + project.json recreates absent <boards> (e.g. after git clean -fd), leaves no .tmp files, and tolerates transient partial flush ---
  const cleanRepo=path.join(root,'git-cleaned');
  await mkdir(path.join(cleanRepo,'tinka'),{recursive:true});
  await writeFile(path.join(cleanRepo,'tinka/project.json'),JSON.stringify({schemaVersion:1,projectLabel:'Cleaned',boards:'design/boards'}));
  const cleanInitial=await loadConfig(path.join(cleanRepo,'tinka/local/config.json'));
  const localEntries=await readdir(path.join(cleanRepo,'tinka/local'));
  assert.deepEqual(localEntries,['config.json'],'atomic wx+link creation leaves zero .tmp files');

  // Simulate `git clean -fd` removing the empty untracked design/boards directory while ignored tinka/local/config.json remains.
  await rm(path.join(cleanRepo,'design'),{recursive:true,force:true});
  assert.equal(await exists(path.join(cleanRepo,'design/boards')),false);
  const cleanReloaded=await loadConfig(path.join(cleanRepo,'tinka/local/config.json'));
  assert.equal(cleanReloaded.boardsRoot,cleanInitial.boardsRoot);
  assert.equal(cleanReloaded.port,cleanInitial.port);
  assert((await stat(cleanReloaded.boardsRoot)).isDirectory());

  // Non-project manual config whose boardsRoot is missing still rejects with ENOENT.
  const manualMissingBoards=path.join(root,'manual-missing.json');
  await writeFile(manualMissingBoards,JSON.stringify({schemaVersion:1,port:45050,boardsRoot:path.join(root,'no-such-boards')}));
  await assert.rejects(loadConfig(manualMissingBoards),{code:'ENOENT'});

  // Transient partial write in local/config.json that completes within 30ms succeeds cleanly via retry.
  const fullConfigBytes=await readFile(cleanInitial.configPath,'utf8');
  await writeFile(cleanInitial.configPath,fullConfigBytes.slice(0,12));
  setTimeout(()=>{void writeFile(cleanInitial.configPath,fullConfigBytes);},25);
  const afterPartialFlush=await loadConfig(cleanInitial.configPath);
  assert.equal(afterPartialFlush.port,cleanInitial.port);

  // --- B1: setup.mjs (installMain) and `project init` accept optional schemaVersion / name / omitted projectLabel, allow locally renamed config.projectLabel, and handle absent <boards> ---
  const release=await buildRelease({outDir:path.join(root,'b1-release')});
  const zipArgs=['--zip',release.appZip,'--checksum',release.appChecksum];

  // (a) Omitted schemaVersion & projectLabel in project.json + setup.mjs.
  const minimalProj=path.join(root,'minimal-setup');
  await mkdir(path.join(minimalProj,'tinka'),{recursive:true});
  await writeFile(path.join(minimalProj,'tinka/project.json'),`${JSON.stringify({boards:'design/boards'},null,2)}\n`);
  const installOut1=await installMain(['--project',minimalProj,...zipArgs]);
  assert.match(installOut1,/Installed Tinka/);
  assert.equal((await json(path.join(minimalProj,'tinka/local/config.json'))).projectLabel,'minimal-setup');

  // (b) Optional `name` in project.json + locally renamed `config.projectLabel` + deleted `design/boards` before re-running setup.mjs and `project init`.
  const namedProj=path.join(root,'named-setup');
  await mkdir(path.join(namedProj,'tinka'),{recursive:true});
  await writeFile(path.join(namedProj,'tinka/project.json'),`${JSON.stringify({name:'Studio Name',boards:'design/boards'},null,2)}\n`);
  const selfInitNamed=await loadConfig(path.join(namedProj,'tinka/local/config.json'));
  assert.equal(selfInitNamed.projectLabel,'Studio Name');
  // Locally rename projectLabel in tinka/local/config.json and delete design/boards (simulating git clean -fd).
  await writeFile(selfInitNamed.configPath,`${JSON.stringify({...await json(selfInitNamed.configPath),projectLabel:'Custom Local Label'},null,2)}\n`);
  await rm(path.join(namedProj,'design'),{recursive:true,force:true});

  const installOut2=await installMain(['--project',namedProj,...zipArgs]);
  assert.match(installOut2,/Installed Tinka/);
  assert.equal((await json(selfInitNamed.configPath)).projectLabel,'Custom Local Label');
  assert((await stat(path.join(namedProj,'design/boards'))).isDirectory());
  assert.equal((await json(path.join(namedProj,'tinka/project.json'))).name,'Studio Name');

  // Direct `project init` (both via installed app CLI and initializeProject) also succeeds when local config has a renamed projectLabel and matching boardsRoot.
  await exec(process.execPath,[path.join(namedProj,'tinka/app/cli.mjs'),'project','init','--project',namedProj]);
  assert.equal((await json(selfInitNamed.configPath)).projectLabel,'Custom Local Label');

  // Invalid `..` repo segment in project.json is rejected by both setup.mjs and project init.
  const badRepoProj=path.join(root,'bad-repo');
  await mkdir(path.join(badRepoProj,'tinka'),{recursive:true});
  await writeFile(path.join(badRepoProj,'tinka/project.json'),JSON.stringify({boards:'design/boards',repo:'owner/..'}));
  await assert.rejects(installMain(['--project',badRepoProj,...zipArgs]),/Invalid tinka\/project\.json|OWNER\/REPO/);
  await assert.rejects(initializeProject({project:badRepoProj},async()=>{throw new Error('must not init config when repo is invalid');}),/OWNER\/REPO/);
});
