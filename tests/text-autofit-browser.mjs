import assert from "node:assert/strict";
import {mkdtemp, rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {main} from "../cli.mjs";
import {loadConfig} from "../lib/config.mjs";
import {applyOperation, getBoardSnapshot} from "../lib/workspace.mjs";
import {closeAppServer, createAppServer} from "../server.mjs";

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:"playwright");
const root=await mkdtemp(path.join(os.tmpdir(),"tinka-auto-text-"));
const boardId="auto-text";
let server,browser;

try {
  const configFile=path.join(root,"local","config.json");
  await main(["init","--config",configFile,"--boards",path.join(root,"boards")]);
  const config=await loadConfig(configFile);
  const op=(type,values)=>applyOperation(config,{type,boardId,...values});
  const create=decoration=>op("createDecoration",{decoration});
  const text=(id,x,y,extra={})=>create({id,type:"text",text:id,x,y,width:235,height:62,color:"palette:neutral",...extra});
  await op("createBoard",{id:boardId,title:"Automatic height"});
  await text("legacy",500,20);
  await text("child",600,330,{textSizing:"auto"});
  await text("next",600,415);
  await create({id:"container",type:"region",x:585,y:305,width:270,height:180,text:"",color:"palette:sage",
    container:{layout:"vertical",children:["child","next"]}});
  await create({
    id:"api-small",type:"text",x:920,y:20,width:220,height:24,color:"palette:neutral",textSizing:"auto",
    text:"## Short stored height\nLine 1 wraps cleanly across multiple lines without clipping or scrollbars.\nLine 2 also wraps cleanly.",
  });
  await create({
    id:"api-tall",type:"text",x:920,y:360,width:220,height:500,color:"palette:neutral",textSizing:"auto",
    text:"Brief note",
  });
  await create({
    id:"api-arrow",type:"line",x:1030,y:44,width:1,height:316,color:"palette:sage",text:"",
    endArrow:true,route:"straight",
    from:{decorationId:"api-small",side:"bottom"},
    to:{decorationId:"api-tall",side:"top"},
  });
  await create({
    id:"api-box-auto",type:"text",x:1200,y:40,width:200,height:24,color:"palette:neutral",textSizing:"auto",
    text:"Container line one\nContainer line two\nContainer line three",
  });
  await text("api-box-next",1200,80);
  await create({
    id:"api-box",type:"region",x:1185,y:20,width:232,height:140,text:"",color:"palette:sage",
    container:{layout:"vertical",children:["api-box-auto","api-box-next"]},
  });
  await create({
    id:"pad-default",type:"text",x:20,y:20,width:200,height:24,color:"palette:neutral",textSizing:"auto",
    text:"Pad check",
  });
  await create({
    id:"pad-12",type:"text",x:20,y:110,width:200,height:24,color:"palette:neutral",textSizing:"auto",textPadding:12,
    text:"Pad check",
  });
  await create({
    id:"card-box-auto",type:"text",x:36,y:260,width:200,height:24,color:"palette:neutral",textSizing:"auto",
    text:"Card auto line 1\nCard auto line 2\nCard auto line 3",
  });
  const cardItem=(await op("createItem",{item:{title:"Container sibling card"},placement:{x:36,y:300,width:200,height:120}})).result;
  const cardPlacementId=cardItem.placementIds[0];
  await create({
    id:"card-box",type:"region",x:20,y:240,width:232,height:200,text:"",color:"palette:sage",
    container:{layout:"vertical",gap:44,children:["card-box-auto",{placementId:cardPlacementId}]},
  });

  const initialRevision=(await getBoardSnapshot(config,boardId)).revision;
  server=createAppServer(config);
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{})});
  const page=await browser.newPage({viewport:{width:1400,height:950},reducedMotion:"reduce"});
  page.setDefaultTimeout(8000);
  const errors=[],writeRequests=[];
  page.on("pageerror",error=>errors.push(error.message));
  page.on("request",request=>{if(request.method()!=="GET")writeRequests.push(`${request.method()} ${new URL(request.url()).pathname}`);});
  await page.goto(`http://127.0.0.1:${server.address().port}/boards/${boardId}/`);
  const snapshot=()=>getBoardSnapshot(config,boardId);
  const saved=async id=>(await snapshot()).decorations.find(d=>d.id===id);
  const element=id=>page.locator(`[data-decoration="${id}"]`);
  const label=id=>element(id).locator("[data-decoration-label]");
  const edit=page.getByRole("textbox",{name:"Text block",exact:true});
  const bar=page.locator(".whiteboard-toolbar");
  const sizeButton=bar.getByRole("button",{name:"Text size",exact:true});
  const sizePanel=page.getByRole("dialog",{name:"Text size",exact:true});
  const more=bar.getByRole("button",{name:"More options",exact:true});
  const waitSaved=async(id,predicate)=>{
    for(let attempt=0;attempt<100;attempt++){
      const d=await saved(id);
      if(predicate(d))return d;
      await page.waitForTimeout(40);
    }
    assert.fail(`Expected state for ${id} was not saved: ${JSON.stringify(await saved(id))}`);
  };
  const logicalBox=id=>element(id).evaluate(node=>({
    x:Number.parseFloat(node.style.left),y:Number.parseFloat(node.style.top),
    width:Number.parseFloat(node.style.width),height:Number.parseFloat(node.style.height),
  }));
  const logicalHeight=id=>element(id).evaluate(node=>Number.parseFloat(node.style.height));
  const labelMetrics=id=>label(id).evaluate(node=>{
    const style=getComputedStyle(node);
    const body=node.querySelector(".deco-body");
    const padY=(Number.parseFloat(style.paddingTop)||0)+(Number.parseFloat(style.paddingBottom)||0);
    const contentHeight=(body?.offsetHeight||0)+padY;
    return {
      clientHeight:node.clientHeight,scrollHeight:node.scrollHeight,
      clientWidth:node.clientWidth,scrollWidth:node.scrollWidth,
      contentHeight,slack:node.clientHeight-contentHeight,
    };
  });
  const idle=()=>page.waitForFunction(()=>document.getElementById("workspace-paste")?.disabled===false);
  const draft=Array.from({length:8},(_,i)=>`Line ${i+1} has enough plain text for wrapping.`).join("\n");

  await label("legacy").waitFor();
  await page.waitForFunction(()=>{
    const link=document.querySelector("link[data-whiteboard-style]");
    const small=document.querySelector('[data-decoration="api-small"]');
    const tall=document.querySelector('[data-decoration="api-tall"]');
    return !!link?.sheet&&parseFloat(small?.style.height)>80&&parseFloat(tall?.style.height)<120;
  });
  await page.evaluate(()=>document.fonts.ready);
  const smallHeight=await logicalHeight("api-small");
  const tallHeight=await logicalHeight("api-tall");
  assert.ok(smallHeight>80,`too-small auto text refits taller (${smallHeight})`);
  assert.ok(tallHeight<120,`too-large auto text shrinks to content (${tallHeight})`);
  const smallMetrics=await labelMetrics("api-small");
  const tallMetrics=await labelMetrics("api-tall");
  assert.ok(smallMetrics.scrollHeight<=smallMetrics.clientHeight&&smallMetrics.scrollWidth<=smallMetrics.clientWidth,JSON.stringify(smallMetrics));
  assert.ok(tallMetrics.scrollHeight<=tallMetrics.clientHeight&&tallMetrics.scrollWidth<=tallMetrics.clientWidth,JSON.stringify(tallMetrics));
  assert.ok(smallMetrics.slack>=-1&&smallMetrics.slack<=4,`no dead space in api-small: ${JSON.stringify(smallMetrics)}`);
  assert.ok(tallMetrics.slack>=-1&&tallMetrics.slack<=4,`no dead space in api-tall: ${JSON.stringify(tallMetrics)}`);
  const arrowPath=await element("api-arrow").locator(".whiteboard-line-stroke").getAttribute("d");
  const arrowMatch=/^M([\d.-]+) ([\d.-]+)L([\d.-]+) ([\d.-]+)$/.exec(arrowPath||"");
  assert.ok(arrowMatch,`expected straight arrow path, got ${arrowPath}`);
  assert.ok(Math.abs(Number(arrowMatch[2])-(20+smallHeight))<=1,`arrow start y (${arrowMatch[2]}) aligns with fitted bottom (${20+smallHeight})`);
  assert.ok(Math.abs(Number(arrowMatch[4])-360)<=1,`arrow end y (${arrowMatch[4]}) aligns with target top`);
  const boxAuto=await logicalBox("api-box-auto");
  const boxNext=await logicalBox("api-box-next");
  const boxParent=await logicalBox("api-box");
  assert.ok(boxAuto.height>80,`container auto child refits taller (${boxAuto.height})`);
  assert.equal(boxNext.y,boxAuto.y+boxAuto.height+12,"container sibling reflows below fitted auto child");
  assert.ok(boxParent.y+boxParent.height>=boxNext.y+boxNext.height+16,"container encloses reflowed children");

  // Defect 1 regression: omitted textPadding (10px 12px = 20px) and textPadding:12 (24px) must not share heightCache.
  const padDefaultHeight=await logicalHeight("pad-default");
  const pad12Height=await logicalHeight("pad-12");
  assert.equal(pad12Height,padDefaultHeight+4,`textPadding:12 (${pad12Height}) must exceed omitted textPadding (${padDefaultHeight}) by 4px`);

  // Defect 2 & 3 setup check: container sibling card DOM top follows fitted auto child.
  const cardLocator=page.locator(`[data-placement="${cardPlacementId}"]`);
  const cardAutoBox=await logicalBox("card-box-auto");
  const cardTopInitial=await cardLocator.evaluate(n=>Number.parseFloat(n.style.top));
  const expectedCardTop=cardAutoBox.y+cardAutoBox.height+44;
  assert.equal(cardTopInitial,expectedCardTop,"container card DOM top shifts below fitted auto child");

  assert.equal((await saved("api-small")).height,24,"render autofit does not mutate stored height");
  assert.equal((await saved("api-tall")).height,500,"render autofit does not mutate stored tall height");
  assert.equal((await snapshot()).revision,initialRevision,"board load creates no revision churn");
  assert.deepEqual(writeRequests,[],"board load triggers no write requests");

  // Defect 3 regression: dropping a comment pin near the bottom of fitted api-small (outside stale stored height 24)
  // anchors relatively against rendered bounds instead of falling back to an unattached point.
  const smallDomBox=await element("api-small").boundingBox();
  const pinClickX=smallDomBox.x+smallDomBox.width/2, pinClickY=smallDomBox.y+smallDomBox.height-12;
  await page.waitForSelector(".comment-pins",{state:"attached"});
  await page.locator("#viewport").focus();
  await page.keyboard.press("c");
  await page.mouse.click(pinClickX,pinClickY);
  const composer=page.locator(".ct-card .ct-composer").first();
  await composer.waitFor();
  await composer.click();
  await page.keyboard.type("Pinned near fitted bottom");
  await page.locator('.ct-card [data-act="post"]').click();
  const commentPin=page.locator(".comment-pins [data-comment-pin]").first();
  await commentPin.waitFor();
  const feedbackData=await (await page.request.get(`http://127.0.0.1:${server.address().port}/api/feedback?boardId=${boardId}&includeBodies=true`)).json();
  const pinnedThread=feedbackData.threads.find(t=>t.body==="Pinned near fitted bottom");
  assert.equal(pinnedThread?.anchor?.decorationId,"api-small");
  assert.ok(pinnedThread?.anchor?.relative?.y>0.7&&pinnedThread?.anchor?.relative?.y<1,`expected relative y against fitted height, got ${JSON.stringify(pinnedThread?.anchor)}`);
  const pinStyle=await commentPin.evaluate(n=>({x:Number.parseFloat(n.style.left),y:Number.parseFloat(n.style.top)}));
  assert.ok(Math.abs(pinStyle.x-(70+pinnedThread.anchor.x))<=1&&Math.abs(pinStyle.y-(70+pinnedThread.anchor.y))<=1,`comment pin stays at drop point (${JSON.stringify(pinStyle)} vs ${JSON.stringify(pinnedThread.anchor)})`);
  await page.keyboard.press("Escape");

  // Defect 3 regression: resizing a container card whose DOM position is shifted by autoOverrides.placements
  // must start from renderedPlacement rather than stale snapshot placement coordinates.
  await idle();
  const cardBeforeResize=await cardLocator.evaluate(n=>({top:parseFloat(n.style.top),left:parseFloat(n.style.left)}));
  const cardResize=await cardLocator.locator("[data-resize]").boundingBox();
  await page.mouse.move(cardResize.x+cardResize.width/2,cardResize.y+cardResize.height/2);
  await page.mouse.down();
  await page.mouse.move(cardResize.x+cardResize.width/2+24,cardResize.y+cardResize.height/2+24,{steps:4});
  assert.equal(await cardLocator.evaluate(n=>parseFloat(n.style.top)),cardBeforeResize.top,"container card stays at fitted top during resize");
  await page.mouse.up();
  await idle();
  const resizedPlacement=(await snapshot()).placements.find(p=>p.id===cardPlacementId);
  assert.ok(resizedPlacement.width>200&&resizedPlacement.height>120,JSON.stringify({resizedPlacement}));
  assert.equal(await cardLocator.evaluate(n=>parseFloat(n.style.top)),cardBeforeResize.top,"container card stays at fitted top after save");

  // Defect 2 regression: when autoOverrides.placements clears to empty (fitted height matches stored height
  // with no server refresh yet), container sibling card DOM coordinates must reset back to stored coordinates.
  await Promise.all([
    page.waitForResponse(r=>r.url().includes(`/api/boards/${boardId}`)&&r.request().method()==="GET"&&r.ok()),
    op("updateDecoration",{decorationId:"card-box-auto",patch:{height:padDefaultHeight}}),
  ]);
  await idle();
  await label("card-box-auto").dblclick();
  await edit.fill("Pad check");
  await page.route("**/api/operations",route=>route.fulfill({status:503,contentType:"application/json",body:'{"error":"Test hold"}'}),{times:1});
  await edit.press("ControlOrMeta+Enter");
  await element("card-box-auto").getByText("Text not saved",{exact:true}).waitFor();
  const cardTopCleared=await cardLocator.evaluate(n=>Number.parseFloat(n.style.top));
  const storedAuto=await saved("card-box-auto");
  assert.equal(cardTopCleared,70+storedAuto.y+padDefaultHeight+44,"clearing autoOverrides.placements resets container card DOM top");
  await page.locator("#viewport").click({position:{x:10,y:10}});
  await element("card-box-auto").getByRole("button",{name:"Retry",exact:true}).click();
  await waitSaved("card-box-auto",d=>d.text==="Pad check");
  await page.keyboard.press("m");
  await page.locator("#board-map:not([hidden])").waitFor();
  await page.keyboard.press("m");
  writeRequests.length=0;

  // Live SSE update from API/CLI refits both growth and shrinkage, updates arrows, and avoids client writes.
  await op("updateDecoration",{decorationId:"api-tall",patch:{text:draft}});
  await page.waitForFunction(()=>parseFloat(document.querySelector('[data-decoration="api-tall"]')?.style.height)>500);
  const liveGrownHeight=await logicalHeight("api-tall");
  const liveGrownMetrics=await labelMetrics("api-tall");
  assert.ok(liveGrownMetrics.scrollHeight<=liveGrownMetrics.clientHeight,JSON.stringify(liveGrownMetrics));
  assert.ok(liveGrownMetrics.slack>=-1&&liveGrownMetrics.slack<=4,`no dead space after SSE grow: ${JSON.stringify(liveGrownMetrics)}`);
  assert.ok(liveGrownHeight>500,`live SSE update grows past stored height (${liveGrownHeight})`);
  await op("updateDecoration",{decorationId:"api-tall",patch:{text:"SSE updated two lines\nFits tightly"}});
  await page.waitForFunction(()=>parseFloat(document.querySelector('[data-decoration="api-tall"]')?.style.height)<160);
  const liveTallHeight=await logicalHeight("api-tall");
  const liveTallMetrics=await labelMetrics("api-tall");
  assert.ok(liveTallMetrics.scrollHeight<=liveTallMetrics.clientHeight,JSON.stringify(liveTallMetrics));
  assert.ok(liveTallMetrics.slack>=-1&&liveTallMetrics.slack<=4,`no dead space after SSE shrink: ${JSON.stringify(liveTallMetrics)}`);
  await op("updateDecoration",{decorationId:"api-small",patch:{text:"Compact SSE source"}});
  await page.waitForFunction(prev=>parseFloat(document.querySelector('[data-decoration="api-small"]')?.style.height)<prev,smallHeight);
  const liveSmallHeight=await logicalHeight("api-small");
  const liveArrowPath=await element("api-arrow").locator(".whiteboard-line-stroke").getAttribute("d");
  const liveArrowMatch=/^M([\d.-]+) ([\d.-]+)L([\d.-]+) ([\d.-]+)$/.exec(liveArrowPath||"");
  assert.ok(liveArrowMatch&&Math.abs(Number(liveArrowMatch[2])-(20+liveSmallHeight))<=1,`SSE shrink realigns arrow start (${liveArrowPath} vs ${20+liveSmallHeight})`);
  assert.deepEqual(writeRequests,[],"live SSE updates trigger no write requests");

  // Overview (?overview) renders auto-text blocks fitted with zero writes.
  const overviewPage=await browser.newPage({viewport:{width:1400,height:950},reducedMotion:"reduce"});
  const overviewWrites=[];
  overviewPage.on("request",request=>{if(request.method()!=="GET")overviewWrites.push(`${request.method()} ${request.url()}`);});
  await overviewPage.goto(`http://127.0.0.1:${server.address().port}/boards/${boardId}/?overview`);
  await overviewPage.waitForFunction(()=>document.documentElement.dataset.overview==="ready");
  const overviewSmall=await overviewPage.locator('[data-decoration="api-small"]').evaluate(n=>parseFloat(n.style.height));
  const overviewTall=await overviewPage.locator('[data-decoration="api-tall"]').evaluate(n=>parseFloat(n.style.height));
  assert.equal(overviewSmall,liveSmallHeight);
  assert.equal(overviewTall,liveTallHeight);
  assert.deepEqual(overviewWrites,[]);
  await overviewPage.close();

  await page.reload();
  await label("legacy").waitFor();
  await idle();
  await page.mouse.move(245,215);
  await page.keyboard.press("t");
  await edit.waitFor();
  const id=await edit.evaluate(node=>node.closest("[data-decoration]").dataset.decoration);
  const created=await saved(id);
  assert.equal(created.textSizing,"auto");
  const newRevision=(await snapshot()).revision;
  await edit.fill(draft);
  await page.waitForFunction(({id,height})=>parseFloat(document.querySelector(`[data-decoration="${id}"]`).style.height)>height+100,
    {id,height:created.height});
  assert.equal((await snapshot()).revision,newRevision,"live drafting does not write");
  assert.equal((await saved(id)).text,created.text);
  await edit.press("ControlOrMeta+Enter");
  const autosized=await waitSaved(id,d=>d.text===draft);
  assert.equal(autosized.width,created.width);
  assert.ok(autosized.height>created.height+100);
  assert.equal((await snapshot()).revision,newRevision+1,"text and geometry save together");

  await idle();
  await sizeButton.click();
  assert.equal(await sizePanel.locator("[data-auto-height]").count(),0);
  const scrub=sizePanel.getByRole("slider",{name:"Adjust text size"});
  const control=await scrub.boundingBox();
  const sizeRevision=(await snapshot()).revision;
  const scrubX=control.x+control.width/2,scrubY=control.y+control.height/2;
  await page.mouse.move(scrubX,scrubY);await page.mouse.down();
  await page.mouse.move(scrubX+34,scrubY,{steps:7});
  assert.equal(await scrub.getAttribute("aria-valuenow"),"38");
  assert.ok((await logicalHeight(id))>autosized.height);
  assert.equal((await snapshot()).revision,sizeRevision);
  await page.mouse.up();
  const large=await waitSaved(id,d=>d.textSize===38);
  assert.ok(large.height>autosized.height);
  assert.equal(large.width,autosized.width);
  await page.keyboard.press("Escape");

  const edge=await element(id).locator("[data-decoration-resize=e]").boundingBox();
  const x=edge.x+edge.width/2,y=edge.y+Math.min(edge.height/4,65);
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x+140,y,{steps:6});await page.mouse.up();
  const wider=await waitSaved(id,d=>d.width>large.width);
  assert.equal(wider.textSizing,"auto","East width resize preserves auto height");
  assert.ok(wider.height<large.height,`wider auto text reflows shorter (${wider.height} < ${large.height})`);
  const widerMetrics=await labelMetrics(id);
  assert.ok(widerMetrics.scrollHeight<=widerMetrics.clientHeight,JSON.stringify(widerMetrics));
  await idle();
  await page.keyboard.press("ControlOrMeta+z");
  await waitSaved(id,d=>d.textSizing==="auto"&&d.width===large.width&&d.height===large.height);
  await idle();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await waitSaved(id,d=>d.textSizing==="auto"&&d.width===wider.width&&d.height===wider.height);

  await idle();
  const westEdge=await element(id).locator("[data-decoration-resize=w]").boundingBox();
  const wx=westEdge.x+westEdge.width/2,wy=westEdge.y+Math.min(westEdge.height/4,65);
  await page.mouse.move(wx,wy);await page.mouse.down();await page.mouse.move(wx+120,wy,{steps:6});await page.mouse.up();
  const narrower=await waitSaved(id,d=>d.width<wider.width);
  assert.equal(narrower.textSizing,"auto","West width resize preserves auto height");
  assert.ok(narrower.x>wider.x);
  assert.ok(narrower.height>wider.height,`narrower auto text reflows taller (${narrower.height} > ${wider.height})`);
  const narrowerMetrics=await labelMetrics(id);
  assert.ok(narrowerMetrics.scrollHeight<=narrowerMetrics.clientHeight,JSON.stringify(narrowerMetrics));

  await idle();
  await page.locator("#zoom-menu-toggle").click();
  await page.locator('#zoom-menu [data-zoom-to="0.5"]').click();
  await page.locator("#zoom-minus").click();
  await page.locator("#zoom-minus").click();
  await page.locator("#zoom-minus").click();
  await page.waitForFunction(({id})=>{
    const r=document.querySelector(`[data-decoration="${id}"] [data-decoration-resize="se"]`)?.getBoundingClientRect();
    const v=document.getElementById("viewport")?.getBoundingClientRect();
    return !!r&&!!v&&r.bottom<v.bottom-140&&r.right<v.right-20;
  },{id});
  const corner=await element(id).locator("[data-decoration-resize=se]").boundingBox();
  const sx=corner.x+corner.width/2,sy=corner.y+corner.height/2;
  await page.mouse.move(sx,sy);await page.mouse.down();await page.mouse.move(sx+45,sy+70,{steps:6});await page.mouse.up();
  const fixed=await waitSaved(id,d=>d.textSizing==="fixed");
  assert.ok(fixed.width>narrower.width);
  assert.ok(fixed.height>narrower.height);
  await idle();
  await page.keyboard.press("ControlOrMeta+z");
  await waitSaved(id,d=>d.textSizing==="auto"&&d.width===narrower.width&&d.height===narrower.height);
  await idle();
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await waitSaved(id,d=>d.textSizing==="fixed"&&d.width===fixed.width&&d.height===fixed.height);
  await page.locator("#zoom-menu-toggle").click();
  await page.locator('#zoom-menu [data-zoom-to="1"]').click();

  await idle();
  await label(id).dblclick({position:{x:42,y:42}});
  await edit.fill("Shorter");
  assert.equal(await logicalHeight(id),fixed.height);
  await edit.press("Escape");
  assert.equal((await waitSaved(id,d=>d.text==="Shorter")).height,fixed.height);
  await idle();await bar.getByRole("button",{name:"Text box",exact:true}).click();
  const boxPanel=page.getByRole("dialog",{name:"Text box",exact:true});
  await boxPanel.getByRole("button",{name:"Fit height once",exact:true}).click();
  const fittedOnce=await waitSaved(id,d=>d.height<fixed.height);
  assert.equal(fittedOnce.textSizing,"fixed");
  await boxPanel.getByRole("button",{name:"Enable auto height"}).click();
  const restored=await waitSaved(id,d=>d.textSizing==="auto");
  assert.ok(restored.height<fixed.height);
  assert.equal(restored.width,fixed.width);
  await page.keyboard.press("Escape");

  await idle();
  assert.equal(await more.count(),0,"a loose Text block has no empty overflow");
  await page.keyboard.press("Delete");
  await waitSaved(id,d=>!d);
  await idle();
  await page.keyboard.press("ControlOrMeta+z");
  await waitSaved(id,d=>d?.textSizing==="auto");

  await idle();
  await label("legacy").click();await sizeButton.click();
  assert.equal(await sizePanel.locator("[data-auto-height]").count(),0);
  await scrub.press("End");
  const legacy=await waitSaved("legacy",d=>d.textSize===144);
  assert.equal(legacy.height,62);
  assert.ok(!("textSizing" in legacy));
  await page.keyboard.press("Escape");

  const nextY=(await saved("next")).y;
  const parentHeight=(await saved("container")).height;
  await idle();await label("child").dblclick();
  await edit.fill(draft);await edit.press("ControlOrMeta+Enter");
  await waitSaved("child",d=>d.text===draft&&d.height>62);
  assert.ok((await saved("next")).y>nextY);
  assert.ok((await saved("container")).height>parentHeight);

  await idle();await label("api-tall").click();
  const southEdge=await element("api-tall").locator("[data-decoration-resize=s]").boundingBox();
  const ssx=southEdge.x+southEdge.width/2,ssy=southEdge.y+southEdge.height/2;
  await page.mouse.move(ssx,ssy);await page.mouse.down();await page.mouse.move(ssx,ssy+40,{steps:5});await page.mouse.up();
  const southFixed=await waitSaved("api-tall",d=>d.textSizing==="fixed");
  assert.ok(southFixed.height>liveTallHeight&&southFixed.height<250,`South resize starts from fitted height (${southFixed.height} vs stored 500)`);
  assert.equal(southFixed.width,220);

  await page.reload();
  await label("legacy").waitFor();
  assert.equal(await logicalHeight("legacy"),62);
  assert.equal(await logicalHeight(id),restored.height);
  assert.equal(await logicalHeight("api-tall"),southFixed.height);
  assert.deepEqual(errors,[]);
  console.log("Native Text auto-height drafting, sizing, manual resize, Undo/Redo, overflow keys, legacy compatibility and container reflow passed.");
} finally {
  await browser?.close();
  if(server)await closeAppServer(server);
  await rm(root,{recursive:true,force:true});
}
