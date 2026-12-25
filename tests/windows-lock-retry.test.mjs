import assert from 'node:assert/strict';
import {test} from 'node:test';
import {retryWindowsLock} from '../lib/runtime.mjs';

test('retryWindowsLock retries transient EPERM, EACCES, and EBUSY on win32 only',async()=>{
  let attempts=0;
  const result=await retryWindowsLock(async()=>{
    attempts+=1;
    if(attempts===1)throw Object.assign(new Error('busy'),{code:'EBUSY'});
    if(attempts===2)throw Object.assign(new Error('perm'),{code:'EPERM'});
    if(attempts===3)throw Object.assign(new Error('access'),{code:'EACCES'});
    return 'ok';
  },{platform:'win32',attempts:5,delayMs:1});
  assert.equal(result,'ok');
  assert.equal(attempts,4);

  let nonWinAttempts=0;
  await assert.rejects(
    ()=>retryWindowsLock(async()=>{nonWinAttempts+=1;throw Object.assign(new Error('perm'),{code:'EPERM'});},{platform:'linux',attempts:5,delayMs:1}),
    {code:'EPERM'}
  );
  assert.equal(nonWinAttempts,1);

  let enoentAttempts=0;
  await assert.rejects(
    ()=>retryWindowsLock(async()=>{enoentAttempts+=1;throw Object.assign(new Error('missing'),{code:'ENOENT'});},{platform:'win32',attempts:5,delayMs:1}),
    {code:'ENOENT'}
  );
  assert.equal(enoentAttempts,1);
});
