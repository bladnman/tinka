import assert from 'node:assert/strict';
import test from 'node:test';
import {ReaderCanvas, resourceSize, shapeFit, FILL_MIN_ZOOM, FILL_MAX_ZOOM} from '../public/reader-canvas.js';

test('resource dimensions reject invalid input and bound decoded images without changing aspect', () => {
  for (const pair of [[NaN, 20], [Infinity, 20], [20, 0], [-1, 20], ['400', 200]]) assert.equal(resourceSize(...pair), null);
  assert.deepEqual(resourceSize(2360, 1822), {width:2360, height:1822});
  assert.deepEqual(resourceSize(32768, 16384), {width:16384, height:8192});
});
test('resource pan never exposes empty canvas beyond a large surface and centers a small one', () => {
  const canvas = {area:() => ({width:1000,height:800}), sheet:{offsetWidth:2360,offsetHeight:1822}};
  const clamp = view => ReaderCanvas.prototype.clamp.call(canvas, view);
  assert.deepEqual(clamp({zoom:1,x:400,y:100}), {zoom:1,x:0,y:0});
  assert.deepEqual(clamp({zoom:1,x:-9999,y:-9999}), {zoom:1,x:-1360,y:-1022});
  assert.deepEqual(clamp({zoom:.25,x:400,y:-9999}), {zoom:.25,x:205,y:172.25});
});
test('Fill takes the whole stage at 100%, less a reserved right edge, and Fit leaves it', () => {
  const calls = [];
  const canvas = Object.assign(Object.create(ReaderCanvas.prototype), {fill:true, view:{zoom:1,x:0,y:0}, area:() => ({width:1920,height:968}), reserveRight:() => 384, sheet:{offsetWidth:1536,offsetHeight:968}, onLeaveFill:() => calls.push('leave')});
  const call = (name, ...args) => canvas[name](...args);
  assert.deepEqual(call('fitSize'), {width:1536, height:968});
  assert.deepEqual(call('fittedView'), {zoom:1, x:0, y:0});
  // Pinned to the stage's top left (never centered beside the Inspector) at any zoom, within 25%–500%.
  assert.deepEqual(call('clamp', {zoom:2.5, x:300, y:-40}), {zoom:2.5, x:0, y:0});
  assert.deepEqual(call('clamp', {zoom:40, x:0, y:0}), {zoom:FILL_MAX_ZOOM, x:0, y:0});
  assert.deepEqual(call('clamp', {zoom:.02, x:0, y:0}), {zoom:FILL_MIN_ZOOM, x:0, y:0});
  assert.equal(call('canPan', 0, 400), false, 'A filled page never pans; it scrolls itself');
  canvas.reserveRight = () => 0; canvas.sheet = {offsetWidth:1920,offsetHeight:968};
  assert.deepEqual(call('fitSize'), {width:1920, height:968});
  assert.equal(call('leaveFill'), true);
  assert.deepEqual(calls, ['leave']);
  assert.equal(canvas.fill, false);
  assert.equal(call('leaveFill'), false, 'Leaving Fill twice does nothing');
  // Out of Fill, the saved surface fits as before.
  canvas.resourceSize = {width:1000, height:720};
  assert.deepEqual(call('fitSize'), {width:1000, height:720});
});
test('Zoom on a filled page is the browser\'s ⌘+ / ⌘−: it lays out at the stage over the zoom and still covers the stage', () => {
  const props = {};
  const stage = {clientWidth:1440, clientHeight:807, style:{setProperty:(k, v) => { props[k] = v; }}, dataset:{}};
  const plane = {style:{}};
  const canvas = Object.assign(Object.create(ReaderCanvas.prototype), {fill:true, fitted:true, view:{zoom:1,x:0,y:0}, stage, plane, sheet:{offsetWidth:1440,offsetHeight:807}, area:() => ({width:1440,height:807}), reserveRight:() => 0, onChange(){}, onBack(){}, onLeaveFill(){}, backView:null, glide:0, stopGlide(){}});
  canvas.zoomTo(1.5625, 10, 10);
  assert.equal(canvas.fill, true, 'Zooming keeps Fill');
  assert.deepEqual(canvas.view, {zoom:1.5625, x:0, y:0}, 'Drawn from the top left, not about the pointer');
  assert.deepEqual([props['--reader-fit-w'], props['--reader-fit-h']], ['922px', '516px'], 'The page lays out at 1440 × 807 over 156%');
  assert.match(plane.style.transform, /translate\(0px, 0px\) scale\(1.5625\)/);
  canvas.zoomTo(.5);
  assert.deepEqual([props['--reader-fit-w'], props['--reader-fit-h']], ['2880px', '1614px'], 'Zooming out gives the page a wider layout');
  // A stage change keeps the zoom; resting (Fill again, a new Tinka) returns to 100%.
  canvas.area = () => ({width:1024, height:807});
  canvas.resize();
  assert.deepEqual([canvas.view.zoom, props['--reader-fit-w']], [.5, '2048px']);
  canvas.rest();
  assert.deepEqual([canvas.view, props['--reader-fit-w'], props['--reader-fit-h']], [{zoom:1,x:0,y:0}, '1024px', '807px']);
});
test('A magnified window pans only while it overflows the stage that way', () => {
  const canvas = Object.assign(Object.create(ReaderCanvas.prototype), {fill:false, area:() => ({width:1024,height:807}), sheet:{offsetWidth:1000,offsetHeight:720}});
  canvas.view = {zoom:1.5625, x:-269, y:-159};
  assert.equal(canvas.canPan(0, 100), true, 'Its top is out of view above');
  canvas.view = {zoom:1.5625, x:0, y:0};
  assert.equal(canvas.canPan(0, 100), false, 'At its top it cannot go further up');
  assert.equal(canvas.canPan(100, 0), false, 'Nor further left');
  assert.equal(canvas.canPan(-100, -100), true, 'But can still move towards its right and bottom');
  canvas.view = {zoom:.5, x:262, y:223};
  assert.equal(canvas.canPan(0, -100), false, 'A window smaller than the stage stays centered');
});
test('Fit width fills a page to its width from the top; Fit page frames all of it; neither passes 100%', () => {
  // `fitChoice` is the fit in use (as chosen from the % menu), whatever the default.
  const fitted = (fitChoice, w, h, area = {width:1440, height:948}) => Object.assign(Object.create(ReaderCanvas.prototype), {fill:false, fitMode:'page', fitChoice, area:() => area, sheet:{offsetWidth:w, offsetHeight:h}}).fittedView();
  // A tall page saved at 1440 × 6000 reads at 100% from its top, instead of 15.8% whole.
  assert.deepEqual(fitted('width', 1440, 6000), {zoom:1, x:0, y:0});
  assert.ok(Math.abs(fitted('page', 1440, 6000).zoom - 948/6000) < 1e-9);
  // A 2360 × 1822 HTML chart fits its width (61%), top first; as a page it would be height-bound (52%).
  const chart = fitted('width', 2360, 1822);
  assert.ok(Math.abs(chart.zoom - 1440/2360) < 1e-9);
  assert.deepEqual([chart.x, chart.y], [0, 0]);
  assert.ok(Math.abs(fitted('page', 2360, 1822).zoom - 948/1822) < 1e-9);
  // Something that fits either way is centered, and small content never magnifies.
  assert.deepEqual(fitted('width', 1000, 720), {zoom:1, x:220, y:114});
  assert.deepEqual(fitted('width', 1000, 720), fitted('page', 1000, 720));
  // Wide, short content is width-bound in both modes; on a phone the fitted chart is short enough to center.
  assert.deepEqual(fitted('width', 3000, 600), fitted('page', 3000, 600));
  const phone = fitted('width', 2360, 1822, {width:390, height:700});
  assert.ok(Math.abs(phone.zoom - 390/2360) < 1e-9 && phone.y === Math.round((700 - 1822 * 390/2360) / 2));
});
test('The default fit follows the kind, and for media a page-like tall shape; a choice overrides it', () => {
  const room = {width:1440, height:948};
  const canvas = (fitMode, w, h, area = room) => Object.assign(Object.create(ReaderCanvas.prototype), {fill:false, fitMode, fitChoice:null, area:() => area, sheet:{offsetWidth:w, offsetHeight:h}});
  // A document saved as one tall image (2344 × 6441) fits its width at 61% from the top, not 15% whole.
  const tall = canvas('page', 2344, 6441);
  assert.equal(tall.defaultFit(), 'width');
  const view = tall.fittedView();
  assert.ok(Math.abs(view.zoom - 1440/2344) < 1e-9 && view.y === 0, `tall page-like image: ${view.zoom}`);
  // Photos, landscape images, slides and phone screenshots stay whole.
  for (const [w, h] of [[1600, 1260], [4032, 3024], [3024, 4032], [1920, 1080], [1179, 2556], [1080, 2400]]) assert.equal(shapeFit(room, w, h), 'page', `${w} × ${h} stays Fit page`);
  // A small tall image that nearly fits shows whole; one that does not reads from its top at 100%.
  assert.equal(shapeFit(room, 300, 900), 'page');
  assert.equal(shapeFit(room, 600, 2400), 'width');
  // On a phone the same long page is not much taller than the stage in proportion: whole.
  assert.equal(shapeFit({width:390, height:700}, 2344, 6441), 'page');
  // Documents always fit their width; a PDF or video fills the stage, so it fits whole.
  assert.equal(canvas('width', 1000, 720).defaultFit(), 'width');
  assert.equal(canvas('page', 1440, 948).defaultFit(), 'page');
  // Invalid sizes fall back to Fit page.
  for (const bad of [[0, 10], [NaN, 10], [10, Infinity]]) assert.equal(shapeFit(room, ...bad), 'page');
  // A choice overrides the default until the next Tinka or version.
  tall.fitChoice = 'page';
  assert.equal(tall.currentFit(), 'page');
  assert.ok(Math.abs(tall.fittedView().zoom - 948/6441) < 1e-9);
  tall.setFitMode('page');
  assert.deepEqual([tall.fitChoice, tall.currentFit()], [null, 'width']);
});
test('Fit with a mode keeps that choice; plain Fit returns to the default', () => {
  const backs = [];
  const tall = Object.assign(Object.create(ReaderCanvas.prototype), {fill:false, fitMode:'page', fitChoice:null, fitted:true, view:{zoom:.5,x:0,y:0}, glide:0, backView:null,
    area:() => ({width:1440, height:948}), sheet:{offsetWidth:2344, offsetHeight:6441}, stage:{style:{setProperty(){}}, dataset:{}}, plane:{style:{}},
    onChange(){}, onBack:shown => backs.push(shown), stopGlide(){}, fitSize:() => ({width:2344, height:6441})});
  assert.equal(tall.fit('page'), true);
  assert.deepEqual([tall.fitChoice, tall.currentFit()], ['page', 'page']);
  assert.ok(Math.abs(tall.view.zoom - 948/6441) < 1e-9);
  assert.equal(tall.fit(), true);
  assert.deepEqual([tall.fitChoice, tall.currentFit(), tall.view.y], [null, 'width', 0]);
  assert.ok(Math.abs(tall.view.zoom - 1440/2344) < 1e-9);
  assert.deepEqual(backs, [true, true]);
});
