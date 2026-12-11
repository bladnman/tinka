import {link,lstat,mkdir,readFile,realpath,stat,rename,writeFile,rm} from 'node:fs/promises';
import {createHash,randomUUID,randomInt} from 'node:crypto';
import path from 'node:path';
import {assertSlug,HttpError,isInside} from './paths.mjs';
import {fileURLToPath} from 'node:url';

const appRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const VERSION=JSON.parse(await readFile(path.join(appRoot,'package.json'),'utf8')).version;
export const PORT_MIN=45000;
export const PORT_MAX=45999;
export const PORT_ATTEMPTS=20;
export const randomPort=()=>randomInt(PORT_MIN,PORT_MAX+1);
// Keep an existing project's remembered port (including older ranges) first.
// Draw remaining candidates without replacement; the socket bind is the check.
export function portCandidates(preferred){
  const pool=Array.from({length:PORT_MAX-PORT_MIN+1},(_,i)=>PORT_MIN+i).filter(port=>port!==preferred);
  const ports=[preferred];
  while(ports.length<PORT_ATTEMPTS&&pool.length){const index=randomInt(pool.length);ports.push(pool[index]);pool[index]=pool.at(-1);pool.pop();}
  return ports;
}

async function canonicalFuturePath(input){
  const absolute=path.resolve(input);
  try{return await realpath(absolute);}catch(error){if(error.code!=='ENOENT')throw error;const parent=path.dirname(absolute);if(parent===absolute)throw error;return path.join(await canonicalFuturePath(parent),path.basename(absolute));}
}

async function statOptional(file){
  try{return await lstat(file);}
  catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return null;throw error;}
}

async function readJsonWithCreationRetry(file,attempts=25,delayMs=10){
  for(let attempt=0;;attempt++){
    const raw=await readFile(file,'utf8');
    try{return JSON.parse(raw);}
    catch(error){
      if(!(error instanceof SyntaxError)||attempt>=attempts)throw error;
      await new Promise(resolve=>setTimeout(resolve,delayMs));
    }
  }
}

// The portable manifest (<project>/<tinkaDir>/project.json) governs sibling
// <tinkaDir>/local/config.json: it self-initializes local config on ENOENT and
// refuses a copied local config whose boardsRoot belongs to another location.
async function resolveSiblingProject(resolvedInput){
  const lexicalLocal=path.dirname(resolvedInput);
  const lexicalTooling=path.dirname(lexicalLocal);
  const lexicalRoot=path.dirname(lexicalTooling);
  if(path.basename(resolvedInput)!=='config.json'||path.basename(lexicalLocal)!=='local'||lexicalRoot===lexicalTooling)return null;
  let root;
  try{root=await realpath(lexicalRoot);}
  catch(error){if(error.code==='ENOENT'||error.code==='ENOTDIR')return null;throw error;}
  const toolingCandidate=path.join(root,path.basename(lexicalTooling));
  const toolingStat=await statOptional(toolingCandidate);
  if(!toolingStat)return null;
  const manifestCandidate=path.join(toolingCandidate,'project.json');
  const manifestStat=await statOptional(manifestCandidate);
  if(!manifestStat)return null;
  if(toolingStat.isSymbolicLink()||!toolingStat.isDirectory())throw new Error('The project tinka folder must not be a symlink.');
  if(manifestStat.isSymbolicLink()||!manifestStat.isFile())throw new Error('Invalid tinka/project.json.');
  if(isInside(appRoot,toolingCandidate))throw new Error('Project data must live outside the application folder.');
  let project;
  try{project=JSON.parse(await readFile(manifestCandidate,'utf8'));}
  catch{throw new Error('Invalid tinka/project.json: malformed JSON.');}
  if(!project||typeof project!=='object'||Array.isArray(project))throw new Error('Invalid tinka/project.json.');
  if(project.schemaVersion!==undefined&&project.schemaVersion!==1)throw new Error('Invalid tinka/project.json.');
  if(typeof project.boards!=='string'||!project.boards.trim())throw new Error('Invalid tinka/project.json: boards must be a relative path inside the project.');
  const boardsRel=project.boards;
  if(boardsRel.includes('\0')||boardsRel.includes('\\')||/^[A-Za-z]:/.test(boardsRel)||path.isAbsolute(boardsRel)||boardsRel.split('/').includes('..')){
    throw new Error('Project boards must use a relative path inside the project, outside tinka/.');
  }
  const boardsLexical=path.resolve(root,boardsRel);
  if(boardsLexical===root||!isInside(root,boardsLexical)||isInside(toolingCandidate,boardsLexical)||isInside(boardsLexical,toolingCandidate)){
    throw new Error('Project boards must use a relative path inside the project, outside tinka/.');
  }
  let cursor=root;
  for(const segment of path.relative(root,boardsLexical).split(path.sep)){
    const next=path.join(cursor,segment);
    const info=await statOptional(next);
    if(!info){cursor=next;continue;}
    if(info.isSymbolicLink()){
      const target=await realpath(next).catch(()=>null);
      if(!target||target===root||!isInside(root,target)||isInside(toolingCandidate,target)||isInside(target,toolingCandidate)){
        throw new Error('Project boards must remain inside this checkout, outside tinka/.');
      }
      cursor=target;
    }else if(!info.isDirectory()){
      throw new Error('Project boards path must be a directory.');
    }else{
      const actual=await realpath(next);
      if(actual===root||!isInside(root,actual)||isInside(toolingCandidate,actual)||isInside(actual,toolingCandidate)){
        throw new Error('Project boards must remain inside this checkout, outside tinka/.');
      }
      cursor=actual;
    }
  }
  if(cursor===root||!isInside(root,cursor)||isInside(toolingCandidate,cursor)||isInside(cursor,toolingCandidate)){
    throw new Error('Project boards must remain inside this checkout, outside tinka/.');
  }
  if(project.projectLabel!==undefined&&(typeof project.projectLabel!=='string'||!project.projectLabel.trim())){
    throw new Error('Invalid tinka/project.json: projectLabel must be a nonempty string.');
  }
  if(project.name!==undefined&&(typeof project.name!=='string'||!project.name.trim())){
    throw new Error('Invalid tinka/project.json: name must be a nonempty string.');
  }
  if(project.repo!==undefined&&(typeof project.repo!=='string'||!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(project.repo)||project.repo.split('/').some(part=>part==='.'||part==='..'))){
    throw new Error('Project repository must be OWNER/REPO.');
  }
  const projectLabel=(project.projectLabel?.trim()||project.name?.trim()||path.basename(root)).trim();
  if(!projectLabel)throw new Error('Project label must be nonempty.');
  const localDir=path.join(toolingCandidate,'local');
  const localStat=await statOptional(localDir);
  if(localStat&&(localStat.isSymbolicLink()||!localStat.isDirectory()))throw new Error('The local config folder must not be a symlink.');
  const configFile=path.join(localDir,'config.json');
  const configStat=await statOptional(configFile);
  if(configStat&&(configStat.isSymbolicLink()||!configStat.isFile()))throw new Error('Local config must be a regular file.');
  return {root,tooling:toolingCandidate,local:localDir,configFile,manifestPath:manifestCandidate,expectedBoards:cursor,projectLabel};
}

export async function loadConfig(input){
  if(!input)throw new Error('Provide --config PATH.');
  const resolved=path.resolve(input);
  const sibling=await resolveSiblingProject(resolved);
  let configPath,config;
  if(sibling){
    let exists=true;
    try{
      const raw=await readFile(sibling.configFile,'utf8');
      try{config=JSON.parse(raw);}
      catch(parseError){
        if(!(parseError instanceof SyntaxError))throw parseError;
        config=await readJsonWithCreationRetry(sibling.configFile,50,10);
      }
    }catch(error){
      if(error.code!=='ENOENT')throw error;
      exists=false;
    }
    if(!exists){
      await mkdir(sibling.expectedBoards,{recursive:true});
      const canonicalBoards=await realpath(sibling.expectedBoards);
      if(canonicalBoards===sibling.root||!isInside(sibling.root,canonicalBoards)||isInside(sibling.tooling,canonicalBoards)||isInside(canonicalBoards,sibling.tooling)){
        throw new Error('Project boards must remain inside this checkout, outside tinka/.');
      }
      await mkdir(sibling.local,{recursive:true});
      if(await realpath(sibling.local)!==sibling.local)throw new Error('The local config folder must not be a symlink.');
      const initial={schemaVersion:1,port:randomPort(),portMode:'auto',projectLabel:sibling.projectLabel,boardsRoot:canonicalBoards,title:'Tinka'};
      const payload=`${JSON.stringify(initial,null,2)}\n`;
      const temporary=`${sibling.configFile}.${process.pid}.${randomUUID()}.tmp`;
      try{
        await writeFile(temporary,payload,{flag:'wx'});
        try{
          await link(temporary,sibling.configFile);
          config=initial;
        }catch(linkError){
          if(linkError.code==='EEXIST'){
            config=await readJsonWithCreationRetry(sibling.configFile,50,10);
          }else if(['EXDEV','EPERM','ENOSYS','EACCES'].includes(linkError.code)){
            try{
              await writeFile(sibling.configFile,payload,{flag:'wx'});
              config=initial;
            }catch(wxError){
              if(wxError.code!=='EEXIST')throw wxError;
              config=await readJsonWithCreationRetry(sibling.configFile,50,10);
            }
          }else{
            throw linkError;
          }
        }
      }finally{
        await rm(temporary,{force:true}).catch(()=>{});
      }
    }
    configPath=await realpath(sibling.configFile);
  }else{
    configPath=await realpath(resolved);
    config=JSON.parse(await readFile(configPath,'utf8'));
  }
  if(!config||config.schemaVersion!==1||!Number.isInteger(config.port)||config.port<1||config.port>65535||typeof config.boardsRoot!=='string'||!path.isAbsolute(config.boardsRoot))throw new Error('Invalid Tinka config.');
  if(sibling){
    const canonicalConfigBoards=await canonicalFuturePath(config.boardsRoot);
    if(canonicalConfigBoards!==sibling.expectedBoards){
      throw new Error(`Local config belongs to another location or project: ${configPath} points to boardsRoot "${config.boardsRoot}", which does not match "${sibling.expectedBoards}" from ${sibling.manifestPath}. Remove ${configPath} (or inspect tinka/local before running node tinka/setup.mjs) so Tinka uses this project's boards.`);
    }
    await mkdir(sibling.expectedBoards,{recursive:true});
    const verifiedBoards=await realpath(sibling.expectedBoards);
    if(verifiedBoards===sibling.root||!isInside(sibling.root,verifiedBoards)||isInside(sibling.tooling,verifiedBoards)||isInside(verifiedBoards,sibling.tooling)){
      throw new Error('Project boards must remain inside this checkout, outside tinka/.');
    }
  }
  if(config.portMode!==undefined&&!['auto','fixed'].includes(config.portMode))throw new Error('portMode must be auto or fixed.');
  if(config.projectLabel!==undefined&&(typeof config.projectLabel!=='string'||!config.projectLabel.trim()))throw new Error('projectLabel must be a nonempty string.');
  const boardsRoot=await realpath(config.boardsRoot);
  if(config.workspaceRoot!==undefined&&(typeof config.workspaceRoot!=='string'||!path.isAbsolute(config.workspaceRoot)))throw new Error('workspaceRoot must be an absolute path.');
  const workspaceRoot=await canonicalFuturePath(config.workspaceRoot||path.join(boardsRoot,'.tinka'));
  if(isInside(appRoot,workspaceRoot)||isInside(workspaceRoot,appRoot))throw new Error('Workspace metadata must live outside the application folder.');
  if(sibling){
    const replaceable=path.join(sibling.tooling,'app');
    if(isInside(replaceable,workspaceRoot)||isInside(workspaceRoot,replaceable))throw new Error('Workspace metadata must remain outside the replaceable app directory.');
  }
  if(isInside(appRoot,configPath)||isInside(appRoot,boardsRoot)||isInside(boardsRoot,appRoot))throw new Error('Config and boards must live outside the application folder.');
  const details=await stat(boardsRoot);
  if(!details.isDirectory())throw new Error('boardsRoot must be a directory.');
  if(config.legacyBoard!==undefined)assertSlug(config.legacyBoard);
  const projectLabel=config.projectLabel?.trim()||path.basename(path.dirname(configPath));
  const defaultWorkspaceRoot=await canonicalFuturePath(path.join(boardsRoot,'.tinka'));
  // Preserve default-layout browser namespaces. A genuinely custom metadata
  // location is a separate write target and must invalidate old clients.
  const identity=`${configPath}\0${boardsRoot}${workspaceRoot===defaultWorkspaceRoot?'':`\0${workspaceRoot}`}`;
  const workspaceId=createHash('sha256').update(identity).digest('hex').slice(0,24);
  const projectRoot=sibling?sibling.root:null;
  return {schemaVersion:1,port:config.port,portMode:config.portMode||'fixed',title:config.title||'Tinka',projectLabel,projectRoot,workspaceId,boardsRoot,workspaceRoot,configPath,version:VERSION,...(config.legacyBoard?{legacyBoard:config.legacyBoard}:{})};
}

export function publicConfig(config){
  return {...config,appPath:appRoot,agentGuidePath:path.join(appRoot,'docs/AGENT.md'),protocolPath:path.join(appRoot,'docs/PROTOCOL.md'),url:`http://127.0.0.1:${config.port}/`};
}

// Bound the check at the result boundary. A saved port alone is never evidence
// that the project behind a clickable address is still this one.
export async function verifiedURL(config){
  if(!Number.isInteger(config.port)||config.port<1||config.port>65535||!['configPath','boardsRoot','workspaceId','version','projectLabel'].every(key=>typeof config[key]==='string'&&config[key].length)||!path.isAbsolute(config.configPath))return null;
  const url=`http://127.0.0.1:${config.port}/`;
  try{
    const reply=await fetch(`${url}api/health`,{signal:AbortSignal.timeout(1000),redirect:'error'});
    if(!reply.ok)return null;
    const health=await reply.json();
    return health.app==='board-room'&&health.url===url&&['configPath','boardsRoot','workspaceId','version','port','projectLabel'].every(key=>health[key]===config[key])?url:null;
  }catch{return null;}
}
export function linkRecovery(config){
  if(typeof config.configPath!=='string'||!path.isAbsolute(config.configPath))return {linkWarning:'This workspace has no verified server/config identity. Start Tinka with its explicit config, then resolve linkPath against the actual URL it prints; old links may belong to another project.'};
  const shell=value=>`'${value.replace(/'/g,"'\\''")}'`;
  return {startCommand:`node ${shell(path.join(appRoot,'cli.mjs'))} start --config ${shell(config.configPath)}`,linkWarning:'This project\'s server could not be verified at its remembered port. Run startCommand, then append linkPath to the actual URL it prints. Share that verified URL; old links may belong to another project.'};
}

// Called only after the actual socket bind, while this config's runtime is claimed.
export async function savePort(config,port){
  if(config.port===port)return;
  const source=JSON.parse(await readFile(config.configPath,'utf8'));
  const temporary=`${config.configPath}.${randomUUID()}.tmp`;
  try{
    await writeFile(temporary,`${JSON.stringify({...source,port},null,2)}\n`,{flag:'wx'});
    await rename(temporary,config.configPath);
    config.port=port;
  }finally{await rm(temporary,{force:true});}
}

export function validatePort(raw){
  const port=Number(raw);
  if(!Number.isInteger(port)||port<1||port>65535)throw new HttpError(400,'Port must be between 1 and 65535.');
  return port;
}
