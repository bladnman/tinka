// The opened Tinka's canvas: the content window is a sheet on a plane that pans and
// zooms like a board. ⌘/Ctrl-scroll and pinch zoom the sheet about the pointer; the
// page and Tinka's own chrome never zoom. Fit returns to the fitted view, never past 100%:
// Fit width (the window's width in sight, from its top; pan or scroll for the rest) or Fit
// page (the whole window in sight). Pages and documents default to Fit width; images, PDFs
// and video to Fit page unless they are page-like and tall (`shapeFit`). Either can be
// chosen (`fit(mode)`); plain Fit returns to the default. Back returns to the view before
// that fit.
// Canvas zoom magnifies a fixed-size window; it never reflows it (Window and Type size do).
// Fill (HTML's default) is the other view: the window is the whole stage, so the page lays
// out at the real available size as it does standalone, and zoom there is the browser's own
// ⌘+ / ⌘−: the page lays out at the stage's size divided by the zoom and is drawn at that
// zoom from the top left, so it still covers exactly the stage, reflows (its media queries
// see the smaller width), and scrolls natively to every edge. Fit leaves Fill for the
// saved-size surface; Fill returns at 100%.
import {clampZoom, sameView, wheelZoomFactor} from './canvas-zoom.js';

// A fitted Tinka shows its window at its true size or smaller.
export const READER_FIT_MAX_ZOOM = 1;
// The default fit for images, PDFs, video and other media, by shape. Fit page, unless the
// surface is page-like and tall: at least TALL_ASPECT times as tall as it is wide (taller
// than any phone screen, so screenshots and portrait photos still show whole) and Fit page
// would show it at under TALL_SCALE of the scale Fit width would (so a small tall image that
// nearly fits still shows whole). A rendered document saved as one long image, say
// 2344 × 6441, then opens at its width from the top (61% in a 1440-wide stage), not 13% whole.
export const TALL_ASPECT = 2.5, TALL_SCALE = .5;
export function shapeFit(room, width, height) {
  if (![room?.width, room?.height, width, height].every(n => Number.isFinite(n) && n > 0)) return 'page';
  const byWidth = Math.min(READER_FIT_MAX_ZOOM, room.width / width), byPage = Math.min(byWidth, room.height / height);
  return height >= TALL_ASPECT * width && byPage < TALL_SCALE * byWidth ? 'width' : 'page';
}
// A filled page zooms over the browser's own page-zoom range (25%–500%): its layout size is the
// stage divided by the zoom, so the range also bounds how large a page Tinka asks it to lay out.
export const FILL_MIN_ZOOM = .25, FILL_MAX_ZOOM = 5;
export const clampFillZoom = value => Math.max(FILL_MIN_ZOOM, Math.min(FILL_MAX_ZOOM, value));
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Whether wheel movement (dx, dy) over `target` would scroll something in Tinka's content:
// an overflowing scroll box or a scrolling page, in `target`'s frame or any frame around it up
// to `top`. Being at the end of a scroll does not count, so a document never pans the canvas.
// With `further`, a scroller counts only while it can still move that way, so a magnified window
// whose page is already at its top (or end) lets the canvas carry on, as nested scrollers chain.
const SCROLLS = /^(auto|scroll|overlay)$/;
// Whether a scroller with these extents can move along (dx, dy): at all, or (further) from where it is.
function canMove(dx, dy, {left, top, width, height, scrollWidth, scrollHeight}, further) {
  const y = dy && scrollHeight > height + 1 && (!further || (dy > 0 ? top + height < scrollHeight - 1 : top > 0));
  const x = dx && scrollWidth > width + 1 && (!further || (dx > 0 ? left + width < scrollWidth - 1 : left > 0));
  return !!(x || y);
}
function viewportScrolls(doc, dx, dy, further) {
  const win = doc.defaultView, root = doc.documentElement, body = doc.body;
  if (!win || !root) return false;
  const rs = win.getComputedStyle(root), bs = body ? win.getComputedStyle(body) : null;
  // The page's own overflow comes from the root, or from the body when the root leaves it visible.
  const ox = rs.overflowX !== 'visible' ? rs.overflowX : bs?.overflowX || 'visible';
  const oy = rs.overflowY !== 'visible' ? rs.overflowY : bs?.overflowY || 'visible';
  const el = doc.scrollingElement || root, open = value => value !== 'hidden' && value !== 'clip';
  const extent = { left: el.scrollLeft, top: el.scrollTop, width: win.innerWidth, height: win.innerHeight, scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight };
  return canMove(open(ox) ? dx : 0, open(oy) ? dy : 0, extent, further);
}
export function contentScrolls(target, dx, dy, top = window, { further = false } = {}) {
  let node = target?.nodeType === 1 ? target : target?.parentElement;
  try {
    while (node) {
      const doc = node.ownerDocument, win = doc.defaultView;
      if (!win || win === top) return false;
      const rs = win.getComputedStyle(doc.documentElement), rootVisible = rs.overflowX === 'visible' && rs.overflowY === 'visible';
      for (let el = node; el && el !== doc.documentElement; el = el.parentElement) {
        if (el === doc.body && rootVisible) continue; // the body's overflow is the page's (below)
        const style = win.getComputedStyle(el);
        const extent = { left: el.scrollLeft, top: el.scrollTop, width: el.clientWidth, height: el.clientHeight, scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight };
        if (canMove(SCROLLS.test(style.overflowX) ? dx : 0, SCROLLS.test(style.overflowY) ? dy : 0, extent, further)) return true;
      }
      if (viewportScrolls(doc, dx, dy, further)) return true;
      node = win.frameElement;
    }
  } catch { return true; } // a frame we cannot read keeps its own wheel
  return false;
}

// Saved viewports use 40–10000; decoded images may be larger. Bound layout work
// without changing their aspect ratio, and reject nonfinite/untrusted dimensions.
export function resourceSize(width, height) {
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) return null;
  const scale = Math.min(1, 16384 / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

export class ReaderCanvas {
  constructor(stage, plane, sheet, { onChange = () => {}, onBack = () => {}, reserveBottom = () => 0, reserveRight = () => 0, onLeaveFill = () => {}, onReturnFill = () => {} } = {}) {
    Object.assign(this, { stage, plane, sheet, onChange, onBack, reserveBottom, reserveRight, onLeaveFill, onReturnFill });
    this.view = { zoom: 1, x: 0, y: 0 };
    this.fitted = true;
    this.fill = false;
    // The kind's rule: 'width' always fits the window's width (pages, documents); 'page'
    // fits all of it unless its shape is page-like and tall (images, PDFs, video; shapeFit).
    this.fitMode = 'page';
    // A fit the person chose from the % menu (or ⇧2) for this Tinka, else null: the default.
    this.fitChoice = null;
    this.backView = null;
    this.glide = 0;
    this.pointers = new Map();
    this.pan = null;
    this.pinch = null;
    this.shield = document.createElement('div');
    this.shield.className = 'reader-pan-shield';
    this.shield.hidden = true;
    this.shield.setAttribute('aria-hidden', 'true');
    stage.append(this.shield);
    this.bind();
  }
  // Native controls float over the resource; the surface owns the complete stage.
  insets() { return { top: 0, right: 0, left: 0, bottom: 0 }; }
  setResourceSize(width, height) {
    const size = resourceSize(width, height);
    if (this.resourceSize?.width === size?.width && this.resourceSize?.height === size?.height) return;
    this.resourceSize = size;
    this.dropBack();
    // A late image load must not reset a view the person has already zoomed or panned.
    this.resize();
  }
  area() { return { width: this.stage.clientWidth, height: this.stage.clientHeight }; }
  // Fill: the window takes the whole stage (less a side panel floating over its right edge).
  setFill(on) { this.fill = !!on; this.dropBack(); }
  // The stage room a filled window covers on screen, whatever its zoom.
  fillArea() {
    const { width, height } = this.area(), right = Math.max(0, Math.round(this.reserveRight() || 0));
    return { width: Math.max(240, Math.floor(width - right)), height: Math.max(200, Math.floor(height)) };
  }
  // Its layout size: that room divided by the zoom, as ⌘+ / ⌘− give a page a smaller or larger viewport.
  fillSize() {
    const { width, height } = this.fillArea(), zoom = clampFillZoom(this.view?.zoom || 1);
    return { width: Math.max(1, Math.round(width / zoom)), height: Math.max(1, Math.round(height / zoom)) };
  }
  // Fit acts on the saved-size surface, so it leaves Fill first.
  leaveFill() { if (!this.fill) return false; this.onLeaveFill(); this.fill = false; return true; }
  // Fit uses authored resource dimensions, or the responsive stage for documents.
  fitSize() {
    if (this.fill) return this.fillSize();
    if (this.resourceSize) return this.resourceSize;
    const { width, height } = this.area(), i = this.insets();
    return { width: Math.max(240, Math.floor(width - i.left - i.right)), height: Math.max(200, Math.floor(height - i.top - i.bottom)) };
  }
  syncFitSize() {
    const { width, height } = this.fitSize();
    this.stage.style.setProperty('--reader-fit-w', `${width}px`);
    this.stage.style.setProperty('--reader-fit-h', `${height}px`);
  }
  // The stage room a fitted window has.
  fitRoom() {
    const { width, height } = this.area(), i = this.insets();
    return { width: width - i.left - i.right, height: height - i.top - i.bottom };
  }
  // The fit Fit (F, ⇧1) returns to: the kind's rule, and for media its shape.
  defaultFit() {
    return this.fitMode === 'width' ? 'width' : shapeFit(this.fitRoom(), this.sheet.offsetWidth, this.sheet.offsetHeight);
  }
  // The fit in use: the person's choice, else the default.
  currentFit() { return this.fitChoice || this.defaultFit(); }
  // A new Tinka or version starts from its kind's default fit.
  setFitMode(mode) { this.fitMode = mode === 'width' ? 'width' : 'page'; this.fitChoice = null; }
  fittedView() {
    if (this.fill) return { zoom: 1, x: 0, y: 0 };
    const i = this.insets(), room = this.fitRoom();
    const w = Math.max(1, this.sheet.offsetWidth), h = Math.max(1, this.sheet.offsetHeight);
    const byWidth = this.currentFit() === 'width';
    const zoom = clampZoom(Math.min(READER_FIT_MAX_ZOOM, room.width / w, byWidth ? Infinity : room.height / h));
    // A page taller than the view starts at its top; anything that fits is centered.
    const y = byWidth && h * zoom > room.height ? i.top : Math.round(i.top + (room.height - h * zoom) / 2);
    return { zoom, x: Math.round(i.left + (room.width - w * zoom) / 2), y };
  }
  clamp({ zoom, x, y }) {
    const { width, height } = this.area();
    const w = this.sheet.offsetWidth * zoom, h = this.sheet.offsetHeight * zoom;
    // A filled window is pinned to the stage's top left at any zoom; the page scrolls itself.
    if (this.fill) return { zoom: clampFillZoom(zoom), x: 0, y: 0 };
    return { zoom, x: w <= width ? (width - w) / 2 : Math.min(0, Math.max(width - w, x)), y: h <= height ? (height - h) / 2 : Math.min(0, Math.max(height - h, y)) };
  }
  apply() {
    this.view = this.clamp(this.view);
    const { zoom, x, y } = this.view;
    this.plane.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) scale(${zoom})`;
    // The board's background values: a 22-unit step (110 major) that fades out towards 25%.
    let step = 22 * zoom;
    while (step < 9) step *= 2;
    this.stage.style.setProperty('--reader-pattern-step', `${step}px`);
    this.stage.style.setProperty('--reader-pattern-fade', String(Math.max(0, Math.min(1, (zoom - .25) / .75)) ** 1.5));
    this.stage.style.setProperty('--reader-pattern-x', `${Math.round(x)}px`);
    this.stage.style.setProperty('--reader-pattern-y', `${Math.round(y)}px`);
    this.stage.dataset.fitted = String(this.fitted);
    this.onChange(this.view);
  }
  stopGlide() { cancelAnimationFrame(this.glide); this.glide = 0; }
  // Any view change of your own ends Back.
  dropBack() { if (this.backView) { this.backView = null; this.onBack(false); } }
  // The fitted view, without remembering where you were (opening, resizing, a new window size).
  // A filled page rests at 100% (its layout size follows the zoom, so set that first).
  rest() {
    this.stopGlide(); this.fitted = true;
    if (this.fill) this.view = { zoom: 1, x: 0, y: 0 };
    this.syncFitSize(); this.view = this.fittedView(); this.apply();
  }
  isFitted() { return sameView(this.view, this.fittedView()); }
  // Fit to `mode` ('width' or 'page'), kept while this Tinka stays open; with none, the default.
  fit(mode = null) {
    this.stopGlide();
    this.fitChoice = mode === 'width' || mode === 'page' ? mode : null;
    // From Fill, Back returns to the filled page at the zoom it had.
    const filled = this.fill && { fill: true, zoom: this.view.zoom };
    if (this.leaveFill()) { this.backView = filled; this.onBack(true); return true; }
    const before = { ...this.view };
    this.syncFitSize();
    const target = this.fittedView();
    if (sameView(before, target)) { this.fitted = true; this.apply(); return false; }
    this.backView = before;
    this.fitted = true;
    this.view = target;
    this.apply();
    this.onBack(true);
    return true;
  }
  back() {
    if (!this.backView) return false;
    const to = this.backView;
    this.backView = null;
    this.onBack(false);
    if (to.fill) { this.onReturnFill(); this.zoomTo(to.zoom); return true; }
    this.fitted = false;
    this.glideTo(to);
    return true;
  }
  glideTo(to) {
    this.stopGlide();
    if (reduced()) { this.view = { ...to }; this.apply(); return; }
    const from = { ...this.view }, start = performance.now();
    const frame = now => {
      const t = Math.min(1, (now - start) / 320), e = 1 - (1 - t) ** 3;
      this.view = { zoom: from.zoom + (to.zoom - from.zoom) * e, x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e };
      this.apply();
      this.glide = t < 1 ? requestAnimationFrame(frame) : 0;
    };
    this.glide = requestAnimationFrame(frame);
  }
  // Zoom to `zoom` keeping the stage point (sx, sy) still. A filled page instead lays out
  // again at the new zoom (⌘+ / ⌘−) and keeps its own scroll position.
  zoomTo(zoom, sx = this.stage.clientWidth / 2, sy = this.stage.clientHeight / 2) {
    this.stopGlide(); this.dropBack();
    if (this.fill) {
      const z = clampFillZoom(zoom);
      if (Math.abs(z - this.view.zoom) < 1e-4) return;
      this.fitted = Math.abs(z - 1) < 1e-4;
      this.view = { zoom: z, x: 0, y: 0 };
      this.syncFitSize();
      this.apply();
      return;
    }
    const { zoom: z0, x, y } = this.view, z = clampZoom(zoom);
    this.fitted = false;
    this.view = { zoom: z, x: sx - (sx - x) * z / z0, y: sy - (sy - y) * z / z0 };
    this.apply();
  }
  // A zoom step about a point given in this document's client coordinates.
  zoomAtClient(factor, clientX, clientY) {
    const r = this.stage.getBoundingClientRect();
    const sx = Math.max(0, Math.min(r.width, clientX - r.left)), sy = Math.max(0, Math.min(r.height, clientY - r.top));
    this.zoomTo(this.view.zoom * factor, sx, sy);
  }
  panBy(dx, dy) {
    if (!dx && !dy) return;
    this.stopGlide(); this.dropBack();
    this.fitted = false;
    this.view = { ...this.view, x: this.view.x + dx, y: this.view.y + dy };
    this.apply();
  }
  // Whether panning by (dx, dy) would move the view (the window overflows the stage that way).
  canPan(dx, dy) {
    if (this.fill) return false;
    const to = this.clamp({ ...this.view, x: this.view.x + dx, y: this.view.y + dy }), now = this.clamp(this.view);
    return Math.abs(to.x - now.x) >= .5 || Math.abs(to.y - now.y) >= .5;
  }
  // A filled page keeps its zoom while the stage changes; a fitted view fits again.
  resize() { this.syncFitSize(); if (this.fill) this.apply(); else if (this.fitted) this.rest(); else this.apply(); }
  // Holding Space over the stage lets a drag anywhere pan, even when the sheet fills it.
  setSpacePan(on) { this.shield.hidden = !on; this.stage.classList.toggle('space-pan', !!on); }
  background(target) { return target === this.stage || target === this.plane || target === this.shield; }
  // A wheel event's movement in pixels; Shift-scroll moves sideways.
  wheelDelta(event) {
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.stage.clientHeight : 1;
    let dx = event.deltaX * unit, dy = event.deltaY * unit;
    if (event.shiftKey && !dx) [dx, dy] = [dy, 0];
    return { dx, dy };
  }
  bind() {
    const stage = this.stage;
    stage.addEventListener('wheel', event => {
      if (event.ctrlKey || event.metaKey) { event.preventDefault(); this.zoomAtClient(wheelZoomFactor(event), event.clientX, event.clientY); return; }
      // The window's own edge and padding pan too; wheel over content is handled where it lands.
      if (!this.background(event.target) && event.target !== this.sheet) return;
      event.preventDefault();
      const { dx, dy } = this.wheelDelta(event);
      this.panBy(-dx, -dy);
    }, { passive: false });
    stage.addEventListener('pointerdown', event => {
      if (!this.background(event.target) || (event.pointerType === 'mouse' && event.button !== 0)) return;
      this.stopGlide();
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.pointers.size === 1) this.pan = { id: event.pointerId, x: event.clientX, y: event.clientY, active: false };
      else if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        this.pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: this.view.zoom };
        this.pan = null;
      }
    });
    stage.addEventListener('pointermove', event => {
      const point = this.pointers.get(event.pointerId);
      if (!point) return;
      const last = { ...point };
      point.x = event.clientX; point.y = event.clientY;
      if (this.pinch && this.pointers.size >= 2) {
        const [a, b] = [...this.pointers.values()];
        const ratio = this.pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) || 1) / this.pinch.distance / this.view.zoom;
        this.zoomAtClient(ratio, (a.x + b.x) / 2, (a.y + b.y) / 2);
        return;
      }
      if (!this.pan || this.pan.id !== event.pointerId) return;
      if (!this.pan.active && Math.hypot(event.clientX - this.pan.x, event.clientY - this.pan.y) > 4) {
        this.pan.active = true; stage.classList.add('panning');
        try { stage.setPointerCapture(event.pointerId); } catch {}
      }
      if (this.pan.active) this.panBy(event.clientX - last.x, event.clientY - last.y);
    });
    const end = event => {
      if (!this.pointers.delete(event.pointerId)) return;
      if (this.pointers.size < 2) this.pinch = null;
      if (!this.pointers.size) { this.pan = null; stage.classList.remove('panning'); }
    };
    stage.addEventListener('pointerup', end);
    stage.addEventListener('pointercancel', end);
    let gestureScale = 1;
    stage.addEventListener('gesturestart', event => { event.preventDefault(); gestureScale = 1; });
    stage.addEventListener('gesturechange', event => {
      event.preventDefault();
      const scale = event.scale > 0 ? event.scale : 1;
      this.zoomAtClient(scale / gestureScale, event.clientX, event.clientY);
      gestureScale = scale;
    });
  }
}
