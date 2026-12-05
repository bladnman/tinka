// Fast creation on the canvas: T/S/D hotkeys, the edit tools palette, Escape keeping typed
// text, and pasting plain text as a note. Each case runs on its own fresh board and page.
// Isolated fixture, headless, port 0; ClipboardEvent exercises the paste handler without
// the OS clipboard.
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {main} from '../cli.mjs';
import {loadConfig} from '../lib/config.mjs';
import {applyOperation,getBoardSnapshot} from '../lib/workspace.mjs';
import {createAppServer,closeAppServer} from '../server.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const fixture=await mkdtemp(path.join(os.tmpdir(),'tinka-quick-create-'));
let server,browser,config,url;const results=[];
const decos=async id=>(await getBoardSnapshot(config,id)).decorations||[];
const items=async id=>{const s=await getBoardSnapshot(config,id);return s.placements.filter(p=>!p.removedAt).map(p=>s.items[p.itemId]);};
const until=async(fn,ms=5000)=>{const end=Date.now()+ms;let last;while(Date.now()<end){try{last=await fn();if(last)return last;}catch(e){last=e;}await new Promise(r=>setTimeout(r,100));}return last;};
async function run(name,body){
  const board=(await applyOperation(config,{type:'createBoard',title:name})).result;
  const context=await browser.newContext({viewport:{width:1280,height:900},reducedMotion:'reduce'}),page=await context.newPage(),errors=[];
  page.setDefaultTimeout(8000);page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.goto(`${url}/boards/${board.boardId}/`);await page.waitForSelector('#viewport');await page.waitForTimeout(600);
    await body(page,board.boardId);
    assert.deepEqual(errors,[],'page errors');
    results.push({name,pass:true});
  }catch(e){results.push({name,pass:false,error:String(e.message).split('\n').slice(0,3).join(' | ')});}
  finally{await context.close();}
}
try{
  const configFile=path.join(fixture,'local/config.json');
  await main(['init','--config',configFile,'--boards',path.join(fixture,'boards'),'--label','Quick create fixture']);
  config=await loadConfig(configFile);
  server=createAppServer(config);await new Promise(r=>server.listen(0,'127.0.0.1',r));url=`http://127.0.0.1:${server.address().port}`;
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});

  await run('T, type, Escape keeps the text',async(page,id)=>{
    await page.mouse.move(400,400);await page.keyboard.press('t');
    const d=await until(async()=>(await decos(id)).find(d=>d.type==='text'));assert.ok(d?.id,'T adds a text');
    assert.ok(await until(()=>page.evaluate(()=>!!document.activeElement?.closest('[contenteditable],textarea,[role=textbox]'))),'text opens for editing');
    await page.keyboard.press(process.platform==='darwin'?'Meta+a':'Control+a');
    await page.keyboard.type('Kept after escape');await page.keyboard.press('Escape');
    const saved=await until(async()=>(await decos(id)).find(x=>x.id===d.id&&x.text==='Kept after escape'));
    assert.ok(saved?.id,`Escape keeps typed text; saved ${JSON.stringify((await decos(id)).map(x=>x.text))}`);
    assert.equal((await decos(id)).length,1,'typing adds nothing else');
  });

  // Keys typed the instant after T, S or a double-click reach the new editor in order, with
  // no pause, including under a slowed CPU; Escape among them finishes the edit cleanly.
  await run('Keys typed at once after T, S or a double-click are kept, also under CPU load',async(page,id)=>{
    const settled=async(n,text)=>until(async()=>{const d=await decos(id);return d.length===n&&d[n-1].text===text&&!(await page.locator('.whiteboard-editor').count())&&d;});
    await page.mouse.move(400,300);await page.keyboard.press('t');await page.keyboard.type('Hello');await page.keyboard.press('Escape');
    assert.ok(await settled(1,'Hello'),'T: Hello kept and committed by Escape');
    await page.mouse.dblclick(800,600);await page.keyboard.type('Dbl');await page.keyboard.press('Escape');
    assert.ok(await settled(2,'Dbl'),'double-click: keys kept');
    const cdp=await page.context().newCDPSession(page);await cdp.send('Emulation.setCPUThrottlingRate',{rate:8});
    try{
      await page.mouse.move(700,250);await page.keyboard.press('s');await page.keyboard.type('Plan it');await page.keyboard.press('Escape');
      assert.ok(await settled(3,'Plan it'),'S under load: every key and the Escape kept, in order');
      await page.mouse.move(300,600);await page.keyboard.press('t');await page.keyboard.press('Escape');
      assert.ok(await settled(4,'Write something'),'Escape alone closes the new text cleanly');
      await page.keyboard.type('zz');await page.waitForTimeout(300);
      assert.equal((await decos(id)).length,4,'later keys are not swallowed into a box');
    }finally{await cdp.send('Emulation.setCPUThrottlingRate',{rate:1});}
  });

  await run('S creates a sticky',async(page,id)=>{
    await page.mouse.move(600,350);await page.keyboard.press('s');
    const d=await until(async()=>(await decos(id))[0]);
    assert.equal(d?.type,'region');assert.equal(d.shape,'rectangle');assert.equal(d.color,'palette:gold');
    await page.locator(`[data-decoration="${d.id}"]`).waitFor();
  });

  await run('D creates a document and edits it in place on its card; E and the pill Edit reopen it',async(page,id)=>{
    await page.mouse.move(500,400);await page.keyboard.press('d');
    const editingCard=page.locator('.workspace-card.doc-editing');await editingCard.waitFor({timeout:6000});
    const frame=page.frameLocator('.workspace-card.doc-editing iframe');
    // No modal and no toolbar: the card's own page is editable, with "Untitled" selected.
    assert.equal(await page.locator('dialog[open]').count(),0,'no dialog opens');
    await frame.locator('article.doc-editing h1').waitFor();
    assert.ok(await until(()=>frame.locator('body').evaluate(()=>getSelection().toString()==='Untitled')),'the title is selected');
    await page.keyboard.type('Hi');await page.keyboard.press('Escape');
    await page.locator('.workspace-card.doc-editing').waitFor({state:'detached'});
    const item=await until(async()=>(await items(id)).find(i=>i.content?.kind==='markdown'&&i.title==='Hi'));
    assert.ok(item?.content,'a markdown item titled from its heading is placed on the board');
    const shown=await until(async()=>{for(const f of page.frames()){const t=await f.evaluate(()=>document.querySelector('article.markdown')?.textContent||'').catch(()=>'');if(/\bHi\b/.test(t))return true;}return false;},12000);
    assert.equal(shown,true,'markdown card shows "Hi"');
    const placement=(await getBoardSnapshot(config,id)).placements.find(p=>p.itemId===item.id);
    const card=page.locator(`[data-placement="${placement.id}"]`);
    // E on the selected card edits it in place again.
    await page.mouse.click(1100,820);await card.locator('[data-placement-select]').click();assert.equal(await page.locator('.workspace-card.selected').count(),1);await page.keyboard.press('e');
    await page.locator('.workspace-card.doc-editing').waitFor({timeout:5000});await page.keyboard.press('Escape');
    await page.locator('.workspace-card.doc-editing').waitFor({state:'detached'});
    // The card's hover pill offers Edit beside Open.
    await card.hover();
    const edit=card.locator('[data-edit-document-item]');await edit.waitFor({state:'visible'});
    assert.equal(await edit.textContent(),'Edit');
    await edit.click();await page.locator('.workspace-card.doc-editing').waitFor({timeout:5000});
    await page.keyboard.press('Escape');await page.locator('.workspace-card.doc-editing').waitFor({state:'detached'});
  });

  await run('Canvas toolbar: tucked behind a handle, A pins it, grouped, pan is view-only, pinning persists',async(page,id)=>{
    assert.equal(await page.locator('[class*=quick-add],[data-quick-add]').count(),0,'no quick-add strip in the top bar');
    const palette=page.locator('#edit-tools'),toggle=page.locator('#edit-tools-toggle'),handle=page.locator('#edit-tools-handle');
    // By default only a small Tools handle shows; hovering it opens the rail, which tucks away after the pointer leaves.
    // (Playwright's hover() would retry once the opened rail covers the handle, so move the mouse there.)
    const hoverHandle=async()=>{const b=await handle.boundingBox();await page.mouse.move(b.x+b.width/2,b.y-30);await page.mouse.move(b.x+b.width/2,b.y+b.height/2);};
    await handle.waitFor({state:'visible'});
    assert.equal(await palette.isVisible(),false,'the rail starts tucked away');
    assert.equal(await toggle.getAttribute('aria-pressed'),'false');
    await hoverHandle();await palette.waitFor({state:'visible',timeout:2000});
    assert.equal(await handle.isVisible(),false,'the open rail replaces the handle');
    await page.mouse.move(200,200);await palette.waitFor({state:'hidden',timeout:3000});await handle.waitFor({state:'visible'});
    // Using a drawing tool tucks it right away.
    {const before=(await decos(id)).length;await hoverHandle();await palette.waitFor({state:'visible',timeout:2000});
     await palette.locator('[data-edit-tool=sticky]').click();
     await until(async()=>(await decos(id)).length>before);
     assert.equal(await palette.isVisible(),false,'a drawing tool tucks the rail away');
     await page.keyboard.press('Escape');await page.mouse.click(1100,820);await page.waitForTimeout(200);}
    // A pins it open.
    await page.locator('#viewport').focus();await page.keyboard.press('a');await palette.waitFor({state:'visible'});
    assert.equal(await toggle.getAttribute('aria-pressed'),'true','A pins the rail open');
    await page.mouse.move(200,200);await page.waitForTimeout(1500);
    assert.equal(await palette.isVisible(),true,'a pinned rail stays open');
    assert.deepEqual(await palette.getByRole('group').evaluateAll(groups=>groups.map(group=>group.getAttribute('aria-label'))),['Navigation','Draw','Feedback']);
    const pointer=palette.getByRole('button',{name:'Pointer'}),pan=palette.getByRole('button',{name:'Pan'});
    assert.equal(await pointer.getAttribute('aria-pressed'),'true');
    await pointer.focus();await page.keyboard.press('ArrowRight');
    assert.equal(await pan.evaluate(button=>document.activeElement===button),true);
    await pan.press('Enter');
    assert.equal(await pan.getAttribute('aria-pressed'),'true');
    const beforeView=await page.locator('#world').boundingBox();
    const beforeRevision=(await getBoardSnapshot(config,id)).revision;
    const view=await page.locator('#viewport').boundingBox(),x=view.x+80,y=view.y+150;
    await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+75,y+40,{steps:8});await page.mouse.up();
    assert.ok((await page.locator('#world').boundingBox()).x>beforeView.x+40,'the hand moves the viewport');
    assert.equal((await getBoardSnapshot(config,id)).revision,beforeRevision);
    await page.keyboard.press('Escape');
    assert.equal(await pointer.getAttribute('aria-pressed'),'true');
    assert.equal(await toggle.getAttribute('aria-pressed'),'true');
    await page.keyboard.press('a');await palette.waitFor({state:'hidden'});await handle.waitFor({state:'visible'});
    await toggle.click();await palette.waitFor({state:'visible'});
    for(const [tool,check] of [['text',d=>d.type==='text'],['sticky',d=>d.shape==='rectangle'],['rounded',d=>d.shape==='rounded'],['arrow',d=>d.type==='line']]){
      const before=(await decos(id)).length;
      await palette.locator(`[data-edit-tool=${tool}]`).click();
      const d=await until(async()=>{const all=await decos(id);return all.length>before&&all.at(-1);});
      assert.ok(d&&check(d),`${tool} button adds a ${tool}`);
      await page.keyboard.press('Escape');await page.mouse.click(1100,820);await page.waitForTimeout(200);
    }
    assert.equal(await palette.isVisible(),true,'Escape leaves the palette open');
    await page.keyboard.press('d');
    await page.locator('.workspace-card.doc-editing').waitFor({timeout:6000});
    await page.keyboard.press('Escape');await page.locator('.workspace-card.doc-editing').waitFor({state:'detached'});
    await page.keyboard.press('n');await page.locator('.quick-jot input').waitFor();await page.keyboard.press('Escape');
    assert.equal(await palette.locator('[aria-haspopup=menu]').count(),0);
    await page.setViewportSize({width:320,height:620});
    const narrow=await palette.boundingBox();
    assert.ok(narrow.x>=0&&narrow.x+narrow.width<=320,'the complete rail fits');
    await page.reload();await page.locator('#edit-tools').waitFor({state:'visible',timeout:8000});
    await page.locator('#edit-tools-toggle').click();await page.reload();await page.waitForSelector('#edit-tools-toggle');await page.waitForTimeout(500);
    assert.equal(await page.locator('#edit-tools').isVisible(),false,'unpinned state survives reload');
    assert.equal(await page.locator('#edit-tools-handle').isVisible(),true,'the handle is back after unpinning');
  });

  await run('Paste plain text creates a note',async(page,id)=>{
    const beforeItems=(await items(id)).length,beforeDecos=(await decos(id)).length,text='Pasted thought for the board';
    await page.mouse.click(640,450);
    await page.evaluate(text=>{const dt=new DataTransfer();dt.setData('text/plain',text);document.body.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));},text);
    const made=await until(async()=>{
      const d=(await decos(id)).slice(beforeDecos).find(d=>String(d.text||'').includes(text));if(d)return {via:'decoration',type:d.type,shape:d.shape};
      const i=(await items(id)).slice(beforeItems).find(i=>JSON.stringify(i.content||{}).includes(text)||String(i.title||'').includes(text));if(i)return {via:'item',kind:i.content?.kind};
      return null;
    },8000);
    assert.ok(made?.via,'pasting plain text creates something holding the text');
    const isNote=(made.via==='decoration'&&made.type==='region')||(made.via==='item'&&made.kind==='note');
    assert.ok(isNote,`paste should create a note; created ${JSON.stringify(made)}`);
  });
}finally{await browser?.close();if(server)await closeAppServer(server);await rm(fixture,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
for(const r of results)console.log(`${r.pass?'PASS':'FAIL'}  ${r.name}${r.error?'  -- '+r.error:''}`);
const failed=results.filter(r=>!r.pass).length;console.log(JSON.stringify({passed:results.length-failed,failed}));
process.exit(failed?1:0);
