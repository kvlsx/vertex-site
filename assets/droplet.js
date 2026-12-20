/* Liquid Glass droplet: one segmented control for the download system toggle,
   the Free/Pro toggle, the language switch, the header nav and the demo tab
   bar on glass.html.

   Markup:  <div class="dz" data-dz="radio|tabs|nav"><div class="dz-row">
              <button class="dz-item" role="radio" aria-checked="true">…</button> …
            </div></div>
   Without this script the selected item carries a CSS-only pill (see
   style.css, ".dz:not(.dz-live)"), so nothing depends on it.

   With it, a glass droplet sits on the selected item:
   - press: it swells, lifts and clears; a magnified copy of the row shows
     through it like a lens (a clone, counter-transformed inside the droplet);
   - travel: both edges follow their own underdamped spring, the leading
     edge stiffer, so the droplet stretches along the motion and squashes
     across it with speed, then settles with a small overshoot;
   - drag: it follows the pointer and snaps to the nearest item on release;
   - keys: arrows, Home and End.
   Frames only write transform and opacity. Width and position are written
   once when the layout is measured and once when the droplet comes to rest.
   Reduced motion: it jumps, no stretch, no wobble.

   Material (droplet-lab, 2026-12): in Chromium the glass bends its backdrop
   through a per-size SVG lens (see "Lens map" below): magnified about 1.1x
   in the middle, pulled inwards at the rim, with under 1 px of colour
   dispersion only where the displacement is largest. The CSS reads it as
   var(--dz-lens). Other browsers keep blur and saturation, and the label
   copy inside the glass keeps the selected text crisp.

   API additions: moveTo/sync take { swell: false } (scroll-spy moves glide
   without the press swell); ctl.busy() is true while a click or key move is
   in flight; ctl.whenSettled(fn, maxMs) runs fn once the droplet rests (or
   after maxMs); onChange gets the click event as a fourth argument, so a
   host can defer navigation until the droplet has arrived. */
(function () {
  'use strict';

  var mqMotion = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  var EDGE_LEAD = { k: 600, c: 32 };   // the edge in front
  var EDGE_TRAIL = { k: 400, c: 27 };  // the edge behind
  var DRAG_LEAD = { k: 1100, c: 46 };  // while dragged: tighter on the pointer
  var DRAG_TRAIL = { k: 760, c: 40 };
  var PRESS = { k: 520, c: 26 };
  var SWELL = 0.09;                    // press scale: 1.09 (lift while pressed)
  var MAGNIFY = 0.16;                  // lens magnification while pressed
  var SQUASH = 0.00011;                // per px/s of speed
  var SQUASH_MAX = 0.2;
  var DRAG_SLOP = 6;                   // px before a press becomes a drag
  var RUBBER = 14;                     // max px of overshoot past the ends
  var STRETCH = 0.014;                 // px of stretch per px/s of drag speed
  var STRETCH_MAX = 0.35;              // of the droplet width

  var LENS_MAG = 1.1;                  // backdrop magnification in the middle
  var LENS_DISPERSION = 0.8;           // max px between the red and blue images

  var ctls = [];
  var api = { timeScale: 1, manual: false, attach: attach, advance: advance, all: ctls };
  var raf = 0, lastTs = 0;

  function sp(x) { return { x: x, v: 0, t: x }; }
  function integrate(s, k, c, dt) {
    var a = -k * (s.x - s.t) - c * s.v;
    s.v += a * dt;
    s.x += s.v * dt;
  }
  function still(s, eps) { return Math.abs(s.x - s.t) < eps && Math.abs(s.v) < eps * 20; }

  /* ---------- One controller per control ---------- */
  function attach(root, opts) {
    opts = opts || {};
    var mode = root.getAttribute('data-dz') || 'radio';
    var row = root.querySelector('.dz-row');
    var items = Array.prototype.slice.call(row.querySelectorAll('.dz-item'));
    var ctl = {
      root: root, row: row, items: items, mode: mode, onChange: opts.onChange || null,
      idx: -1, home: -1, geo: [], top: 0, h: 0, baseW: 0, rootW: 0, rootH: 0,
      L: sp(0), R: sp(0), P: sp(0), leadRight: true, active: false, shown: false, hasPos: false,
      drag: null, suppressClick: false, flight: false, settleFns: [], pointerMode: false
    };

    // Droplet: shadow layer, then the clipped glass with fill, lens and rim.
    var drop = document.createElement('span');
    drop.className = 'dz-drop';
    drop.setAttribute('aria-hidden', 'true');
    drop.innerHTML = '<span class="dz-shadow"></span><span class="dz-glass"><span class="dz-fill"></span><span class="dz-sheen"></span><span class="dz-lens"></span></span>';
    root.insertBefore(drop, root.firstChild);
    ctl.drop = drop;
    ctl.shadow = drop.querySelector('.dz-shadow');
    ctl.fill = drop.querySelector('.dz-fill');
    ctl.sheen = drop.querySelector('.dz-sheen');
    ctl.lens = drop.querySelector('.dz-lens');
    ctl.lens.setAttribute('inert', '');
    ctl.lensId = 'dz-lens-' + (ctls.length + 1) + '-' + Math.floor(Math.random() * 1e6).toString(36);

    ctl.selectedIndex = function () {
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        if (it.getAttribute('aria-checked') === 'true' || it.getAttribute('aria-selected') === 'true' || it.getAttribute('aria-current') === 'true') { return i; }
      }
      return -1;
    };

    // The lens shows a copy of the row: same classes, so the same layout.
    function reclone() {
      var copy = row.cloneNode(true);
      copy.removeAttribute('id');
      copy.querySelectorAll('*').forEach(function (el) {
        ['id', 'role', 'aria-checked', 'aria-selected', 'aria-current', 'aria-label', 'aria-controls', 'aria-labelledby', 'data-t', 'data-lang', 'data-os', 'data-ed', 'href', 'title'].forEach(function (a) {
          if (el.hasAttribute(a)) {
            if (a === 'aria-checked' || a === 'aria-selected' || a === 'aria-current') {
              if (el.getAttribute(a) === 'true') { el.setAttribute('data-on', ''); }
            }
            el.removeAttribute(a);
          }
        });
        if (el.tabIndex >= 0 || /^(A|BUTTON|INPUT)$/.test(el.tagName)) { el.setAttribute('tabindex', '-1'); }
      });
      ctl.lens.textContent = '';
      ctl.lens.appendChild(copy);
      ctl.copy = copy;
    }

    // Read the geometry (reads first, then writes), relative to the root.
    ctl.layout = function () {
      var rb = root.getBoundingClientRect();
      var ox = rb.left + root.clientLeft, oy = rb.top + root.clientTop;
      var rr = row.getBoundingClientRect();
      ctl.geo = items.map(function (it) {
        var b = it.getBoundingClientRect();
        return { x: b.left - ox, w: b.width, y: b.top - oy, h: b.height };
      });
      ctl.rootW = root.clientWidth; ctl.rootH = root.clientHeight;
      var g0 = ctl.geo[0] || { y: 0, h: 0 };
      ctl.top = g0.y; ctl.h = g0.h;
      var rowBox = { x: rr.left - ox, y: rr.top - oy, w: rr.width, h: rr.height };
      // Writes.
      drop.style.top = ctl.top + 'px';
      drop.style.height = ctl.h + 'px';
      ctl.lens.style.width = ctl.rootW + 'px';
      ctl.lens.style.height = ctl.rootH + 'px';
      if (ctl.copy) {
        ctl.copy.style.position = 'absolute';
        ctl.copy.style.left = rowBox.x + 'px';
        ctl.copy.style.top = rowBox.y + 'px';
        ctl.copy.style.width = rowBox.w + 'px';
        ctl.copy.style.height = rowBox.h + 'px';
      }
      if (ctl.drag) { return; }
      var i = ctl.home >= 0 ? ctl.home : ctl.selectedIndex();
      if (i < 0 || !ctl.geo[i]) { ctl.hide(); return; }
      if (ctl.active && ctl.shown) {
        // Mid-flight: keep the motion, only retarget.
        if (i === ctl.idx) { ctl.L.t = ctl.geo[i].x; ctl.R.t = ctl.geo[i].x + ctl.geo[i].w; } else { ctl.moveTo(i); }
      } else {
        ctl.jump(i);
      }
    };

    ctl.setBase = function (w) {
      if (Math.abs(w - ctl.baseW) > 0.01) { ctl.baseW = w; drop.style.width = w + 'px'; }
      lensFor(ctl, ctl.baseW, ctl.h);
    };

    ctl.hide = function () { ctl.shown = false; ctl.idx = -1; drop.classList.add('dz-off'); };

    // Place without motion.
    ctl.jump = function (i) {
      var g = ctl.geo[i];
      if (!g) { return; }
      ctl.idx = i;
      ctl.L = sp(g.x); ctl.R = sp(g.x + g.w); ctl.P.x = ctl.P.t = 0; ctl.P.v = 0;
      ctl.setBase(g.w);
      ctl.render();
      ctl.shown = true;
      ctl.hasPos = true;
      drop.classList.remove('dz-off');
    };

    // Glide to item i with the springs.
    ctl.moveTo = function (i, opt) {
      var g = ctl.geo[i];
      if (!g) { ctl.hide(); return; }
      var user = !(opt && opt.swell === false);
      if (mqMotion.matches || (opt && opt.instant)) { ctl.jump(i); settled(ctl); return; }
      if (!ctl.shown) {
        if (ctl.hasPos) {
          // Hidden (e.g. the nav over the hero, nothing current): fade in
          // where it was last and travel from there, like any other move.
          ctl.shown = true;
          drop.classList.remove('dz-off');
        } else {
          // Never shown yet: appear on the item with a small pop (user moves only).
          ctl.jump(i);
          if (user) { ctl.P.v += 9; ctl.flight = true; wake(ctl); } else { settled(ctl); }
          return;
        }
      }
      var from = (ctl.L.x + ctl.R.x) / 2, to = g.x + g.w / 2;
      ctl.leadRight = to >= from;
      ctl.idx = i;
      ctl.L.t = g.x; ctl.R.t = g.x + g.w;
      // A short swell on the way, only for the user's own moves.
      if (Math.abs(to - from) > 1 && user) { ctl.P.v += 7; }
      if (user) { ctl.flight = true; }
      wake(ctl);
    };

    // True while a move the user started (click, key, drag) is still in flight.
    ctl.busy = function () { return ctl.flight || !!ctl.drag; };

    // Run fn once the droplet rests, or after maxMs at the latest.
    ctl.whenSettled = function (fn, maxMs) {
      if (!ctl.active) { fn(); return; }
      var done = false;
      var once = function () { if (!done) { done = true; fn(); } };
      ctl.settleFns.push(once);
      if (maxMs) { setTimeout(once, maxMs); }
    };

    // Sync with the selected state in the markup (after outside changes).
    ctl.sync = function (opt) {
      var i = ctl.home >= 0 ? ctl.home : ctl.selectedIndex();
      if (i < 0) { ctl.hide(); } else if (i !== ctl.idx || !ctl.shown) { ctl.moveTo(i, opt); }
    };

    // Frame output: transforms and opacity only.
    ctl.render = function () {
      var p = Math.max(0, Math.min(1.4, ctl.P.x));
      var L = ctl.L.x, R = Math.max(ctl.L.x + 8, ctl.R.x);
      var cx = (L + R) / 2;
      var speed = Math.abs((ctl.L.v + ctl.R.v) / 2);
      var squash = mqMotion.matches ? 1 : 1 - Math.min(SQUASH_MAX, speed * SQUASH);
      var swell = 1 + SWELL * p;
      var w = (R - L) * swell;
      var left = cx - w / 2;
      var sx = w / (ctl.baseW || 1);
      var sy = swell * squash;
      var y = ctl.h / 2 * (1 - sy);
      drop.style.transform = 'translate3d(' + left.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0) scale(' + sx.toFixed(4) + ',' + sy.toFixed(4) + ')';
      // Lens: undo the droplet transform, then magnify around its centre.
      var m = 1 + MAGNIFY * p;
      var cy = ctl.top + ctl.h / 2;
      var ty = ctl.top + y;
      ctl.lens.style.transform = 'scale(' + (1 / sx).toFixed(5) + ',' + (1 / sy).toFixed(5) + ') translate3d(' + (cx - left).toFixed(2) + 'px,' + (cy - ty).toFixed(2) + 'px,0) scale(' + m.toFixed(4) + ') translate3d(' + (-cx).toFixed(2) + 'px,' + (-cy).toFixed(2) + 'px,0)';
      ctl.fill.style.opacity = (1 - 0.6 * Math.min(1, p)).toFixed(3);
      ctl.shadow.style.opacity = Math.min(1, p).toFixed(3);
      ctl.sheen.style.opacity = Math.min(1, p).toFixed(3);
    };

    // One integration step; returns true while still moving.
    ctl.step = function (dt) {
      if (ctl.drag && ctl.drag.moved) { ctl.dragAim(dt); }
      var lead = ctl.leadRight ? ctl.R : ctl.L, trail = ctl.leadRight ? ctl.L : ctl.R;
      var dragging = !!(ctl.drag && ctl.drag.moved);
      var kl = dragging ? DRAG_LEAD : EDGE_LEAD, kt = dragging ? DRAG_TRAIL : EDGE_TRAIL;
      integrate(lead, kl.k, kl.c, dt);
      integrate(trail, kt.k, kt.c, dt);
      integrate(ctl.P, PRESS.k, PRESS.c, dt);
      var moving = !(still(ctl.L, 0.25) && still(ctl.R, 0.25) && still(ctl.P, 0.004));
      if (!moving && !ctl.drag) {
        ctl.L.x = ctl.L.t; ctl.R.x = ctl.R.t; ctl.P.x = ctl.P.t;
        ctl.L.v = ctl.R.v = ctl.P.v = 0;
        // At rest the droplet gets its true width again (one write).
        ctl.setBase(ctl.R.x - ctl.L.x);
        settled(ctl);
      }
      return moving || !!ctl.drag;
    };

    /* ---------- Activation ---------- */
    function choose(i, source, ev) {
      var it = items[i];
      if (!it) { return; }
      if (mode === 'radio' || mode === 'tabs') {
        var attr = mode === 'radio' ? 'aria-checked' : 'aria-selected';
        items.forEach(function (x, j) {
          x.setAttribute(attr, String(j === i));
          x.setAttribute('tabindex', j === i ? '0' : '-1');
        });
        ctl.moveTo(i);
        if (ctl.onChange) { ctl.onChange(i, it, source, ev); }
      } else {
        // Nav: the host sets aria-current and decides when to follow the
        // link (it may call ev.preventDefault() and scroll once the droplet
        // has arrived, see whenSettled).
        ctl.home = -1;
        ctl.moveTo(i);
        if (ctl.onChange) { ctl.onChange(i, it, source, ev); }
      }
    }
    ctl.choose = choose;

    items.forEach(function (it, i) {
      it.addEventListener('click', function (e) {
        if (ctl.suppressClick) { e.preventDefault(); e.stopImmediatePropagation(); return; }
        choose(i, 'click', e);
      });
    });

    // Roving tabindex for radios and tabs.
    if (mode !== 'nav') {
      var sel = ctl.selectedIndex();
      items.forEach(function (x, j) { x.setAttribute('tabindex', j === (sel < 0 ? 0 : sel) ? '0' : '-1'); });
    }

    /* ---------- Keyboard ---------- */
    root.addEventListener('keydown', function (e) {
      var cur = items.indexOf(document.activeElement);
      if (cur < 0) { return; }
      var n = items.length, next = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { next = (cur + 1) % n; }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { next = (cur - 1 + n) % n; }
      else if (e.key === 'Home') { next = 0; }
      else if (e.key === 'End') { next = n - 1; }
      if (next < 0) { return; }
      e.preventDefault();
      items[next].focus();
      if (mode === 'nav') { ctl.home = next; ctl.moveTo(next); } else { choose(next, 'key'); }
      focusRing();
      // The droplet arrives after the focus moved: show the ring once it does.
      ctl.whenSettled(focusRing, 600);
    });
    // The ring sits on the droplet (CSS: .dz-focus-sel .dz-drop::before) and
    // shows for keyboard focus only, never after a pointer press.
    function focusRing() {
      var f = document.activeElement;
      var k = items.indexOf(f);
      var vis = false;
      try { vis = f.matches(':focus-visible'); } catch (err) { vis = true; }
      var on = k >= 0 && k === ctl.idx && vis && !ctl.pointerMode;
      root.classList.toggle('dz-focus-sel', on);
    }
    // Input modality is tracked for the whole document (see watchModality):
    // a Tab pressed outside the control must count as keyboard focus too.
    root.addEventListener('pointerdown', function () { ctl.pointerMode = true; focusRing(); }, true);
    ctl.focusRing = focusRing;
    watchModality();
    root.addEventListener('focusin', focusRing);
    root.addEventListener('focusout', function () {
      setTimeout(function () {
        focusRing();
        if (mode === 'nav' && !root.contains(document.activeElement) && ctl.home >= 0) { ctl.home = -1; ctl.sync(); }
      }, 0);
    });

    /* ---------- Pointer: press, hold and drag (iOS 26 tab bar) ----------
       Press anywhere on the control: the droplet lifts (swell, lift shadow,
       clearer glass with a brighter rim). Move more than DRAG_SLOP px
       sideways: it follows the pointer on the edge springs (so it stretches
       along the motion and squashes across it with speed), takes the width
       of the item it passes over, and rubber-bands a little past the ends.
       The label under it is marked (data-dz-hot). Release: it snaps to the
       nearest item and activates it. A press without movement is a plain
       click (travel first, as before). On touch the track keeps pan-y, so a
       vertical swipe still scrolls the page; the drag only starts after a
       horizontal intent. Move/up listeners sit on the window while a press
       lasts, so a pointer that leaves the control is not lost. */
    function nearest(c) {
      var best = 0, bd = Infinity;
      ctl.geo.forEach(function (g, j) { var dd = Math.abs(g.x + g.w / 2 - c); if (dd < bd) { bd = dd; best = j; } });
      return best;
    }
    // Width at centre position c: interpolated between neighbouring items.
    function widthAt(c) {
      var g = ctl.geo, n = g.length;
      for (var j = 0; j < n - 1; j++) {
        var c0 = g[j].x + g[j].w / 2, c1 = g[j + 1].x + g[j + 1].w / 2;
        if (c <= c1) { var t = Math.max(0, Math.min(1, (c - c0) / ((c1 - c0) || 1))); return g[j].w + (g[j + 1].w - g[j].w) * t; }
      }
      return g[n - 1].w;
    }
    function rubber(x) { return RUBBER * (1 - 1 / (x * 0.55 / RUBBER + 1)); }
    function setHot(i) {
      var d = ctl.drag;
      if (!d || d.hot === i) { return; }
      if (d.hot >= 0 && items[d.hot]) { items[d.hot].removeAttribute('data-dz-hot'); }
      d.hot = i;
      if (i >= 0 && items[i]) { items[i].setAttribute('data-dz-hot', ''); }
    }
    // Drag targets for the edge springs, from the pointer and its velocity
    // (called every frame, so the stretch decays when the pointer rests).
    ctl.dragAim = function (dt) {
      var d = ctl.drag;
      if (!d || !d.moved || !ctl.geo.length) { return; }
      d.vx *= Math.exp(-dt * 10);
      var g = ctl.geo, last = g[g.length - 1];
      var cMin = g[0].x + g[0].w / 2, cMax = last.x + last.w / 2;
      var c = d.px - d.ox - d.grab;
      var cc = Math.max(cMin, Math.min(cMax, c));
      if (c < cMin) { c = cMin - rubber(cMin - c); } else if (c > cMax) { c = cMax + rubber(c - cMax); } else { c = cc; }
      var w = widthAt(cc);
      var l = c - w / 2, r = c + w / 2;
      if (!mqMotion.matches && c === cc) {
        // Stretch towards the motion (not while rubber-banding past an end), proportional to the pointer speed.
        var s = Math.min(w * STRETCH_MAX, Math.abs(d.vx) * STRETCH);
        if (d.vx > 0) { r += s; l += s * 0.25; } else { l -= s; r -= s * 0.25; }
        if (Math.abs(d.vx) > 30) { ctl.leadRight = d.vx > 0; }
      }
      ctl.L.t = l; ctl.R.t = r;
      d.c = cc;
    };
    function onDown(e) {
      if (!e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0) || ctl.drag || !ctl.geo.length) { return; }
      var rb = root.getBoundingClientRect();
      var ox = rb.left + root.clientLeft;
      var x = e.clientX - ox;
      var onDrop = ctl.shown && x >= Math.min(ctl.L.x, ctl.L.t) - 2 && x <= Math.max(ctl.R.x, ctl.R.t) + 2;
      ctl.drag = {
        id: e.pointerId, touch: e.pointerType !== 'mouse', x0: e.clientX, y0: e.clientY, ox: ox,
        px: e.clientX, lastT: e.timeStamp, vx: 0, moved: false, hot: -1, c: 0,
        // Grabbed on the droplet: keep the offset, so it does not jump to the pointer.
        grab: onDrop ? x - (ctl.L.t + ctl.R.t) / 2 : 0
      };
      if (ctl.shown && !mqMotion.matches) { ctl.P.t = 1; root.classList.add('dz-held'); wake(ctl); }
      addEventListener('pointermove', onMove, { passive: false });
      addEventListener('pointerup', onUp);
      addEventListener('pointercancel', onCancel);
    }
    function unlisten() {
      removeEventListener('pointermove', onMove, { passive: false });
      removeEventListener('pointerup', onUp);
      removeEventListener('pointercancel', onCancel);
    }
    function onMove(e) {
      var d = ctl.drag;
      if (!d || e.pointerId !== d.id) { return; }
      var dx = e.clientX - d.x0, dy = e.clientY - d.y0;
      if (!d.moved) {
        // Touch: a vertical swipe belongs to the page.
        if (d.touch && Math.abs(dy) > DRAG_SLOP && Math.abs(dy) > Math.abs(dx)) { end(false); return; }
        if (Math.abs(dx) < DRAG_SLOP || Math.abs(dx) < Math.abs(dy) * 0.8) { return; }
        d.moved = true;
        try { root.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
        root.classList.add('dz-dragging');
        if (!ctl.shown) {
          // Hidden droplet (nav over the hero): appear where it was last, or
          // under the pointer if it was never shown, and follow from there.
          if (!ctl.hasPos) { ctl.jump(nearest(e.clientX - d.ox)); } else { ctl.shown = true; drop.classList.remove('dz-off'); }
          if (!mqMotion.matches) { ctl.P.t = 1; root.classList.add('dz-held'); }
        }
        d.lastT = e.timeStamp; d.px = e.clientX;
      }
      var dtm = Math.max(1, e.timeStamp - d.lastT);
      var inst = (e.clientX - d.px) / dtm * 1000;
      d.vx = d.vx * 0.55 + inst * 0.45;
      d.px = e.clientX; d.lastT = e.timeStamp;
      ctl.dragAim(0);
      setHot(nearest(d.c));
      if (mqMotion.matches) { ctl.L.x = ctl.L.t; ctl.R.x = ctl.R.t; ctl.render(); } else { wake(ctl); }
      if (e.cancelable) { e.preventDefault(); }
    }
    function onUp(e) { if (ctl.drag && e.pointerId === ctl.drag.id) { end(true); } }
    function onCancel(e) { if (ctl.drag && e.pointerId === ctl.drag.id) { end(false); } }
    function end(commit) {
      var d = ctl.drag;
      unlisten();
      setHot(-1);
      ctl.drag = null;
      ctl.P.t = 0;
      root.classList.remove('dz-dragging', 'dz-held');
      if (d && d.moved) {
        var best = nearest(d.c);
        if (!commit) {
          // Cancelled mid-drag: back to where it was.
          var back = ctl.home >= 0 ? ctl.home : ctl.selectedIndex();
          if (back >= 0) { ctl.moveTo(back); } else { ctl.hide(); }
          wake(ctl);
          return;
        }
        // The browser's own click after a drag (if any) must not activate a
        // second item; the snap below is the activation.
        ctl.suppressClick = true;
        setTimeout(function () { ctl.suppressClick = false; }, 0);
        if (mode === 'nav') {
          // A real click on the link: the host defers and scrolls, or the
          // browser follows it (sub-pages).
          ctl.suppressClick = false;
          items[best].click();
          ctl.suppressClick = true;
        } else {
          choose(best, 'drag');
        }
        try { items[best].focus({ preventScroll: true }); } catch (err) { /* ignore */ }
      }
      wake(ctl);
    }
    root.addEventListener('pointerdown', onDown);
    // Links and images must not start a native drag (it would cancel the pointer).
    root.addEventListener('dragstart', function (e) { e.preventDefault(); });
    items.forEach(function (it) { it.setAttribute('draggable', 'false'); });

    /* ---------- Keep the geometry fresh ---------- */
    var queued = false;
    function relayout(clone) {
      if (queued) { return; }
      queued = true;
      requestAnimationFrame(function () { queued = false; if (clone) { reclone(); } ctl.layout(); });
    }
    if ('ResizeObserver' in window) { new ResizeObserver(function () { relayout(false); }).observe(root); }
    if (document.fonts && document.fonts.ready) { document.fonts.ready.then(function () { relayout(false); }); }
    new MutationObserver(function () { relayout(true); }).observe(row, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-checked', 'aria-selected', 'aria-current', 'class', 'hidden'] });

    reclone();
    root.classList.add('dz-live');
    ctl.layout();
    ctls.push(ctl);
    watchRefract();
    return ctl;
  }

  // The host switches refraction on (html.lg-refract) after the controls
  // are attached; build the lens maps once it does.
  var refractWatched = false;
  function watchRefract() {
    if (refractWatched || !('MutationObserver' in window)) { return; }
    refractWatched = true;
    new MutationObserver(function () {
      ctls.forEach(function (c) { lensFor(c, c.baseW, c.h); });
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  }

  // Pointer or keyboard, per document: a key press anywhere (Tab from the
  // previous control included) switches every control to keyboard mode.
  var modalityWatched = false;
  function watchModality() {
    if (modalityWatched) { return; }
    modalityWatched = true;
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Shift' || e.key === 'Meta' || e.key === 'Control' || e.key === 'Alt') { return; }
      ctls.forEach(function (c) { c.pointerMode = false; });
    }, true);
    document.addEventListener('pointerdown', function () {
      ctls.forEach(function (c) { c.pointerMode = true; });
    }, true);
  }

  function settled(ctl) {
    ctl.flight = false;
    var fns = ctl.settleFns; ctl.settleFns = [];
    fns.forEach(function (fn) { fn(); });
  }

  /* ---------- Lens map (Chromium refraction) ----------
     One SVG filter per control, rebuilt only when the droplet's resting size
     changes (cached per size). The displacement map is computed from the
     capsule's signed distance field:
       - magnify: every point samples towards the centre by (1 - 1/LENS_MAG),
         so the offset is zero in the middle and grows outwards;
       - rim: within a band at the edge the sample is pulled further inwards
         along the normal (quadratic falloff), which bends and compresses the
         content right at the rim, like a thick glass edge;
       - dispersion: only the rim field is applied per colour, red and blue
         with a slightly larger and smaller scale than green, so the middle
         has none and the rim splits by at most LENS_DISPERSION px.
     Every sample stays inside the droplet, so nothing outside leaks in. */
  var SVGNS = 'http://www.w3.org/2000/svg';
  var lensDefs = null, lensCache = {};
  function lensSupported() {
    var de = document.documentElement;
    return de.classList.contains('lg-refract') && !!window.CSS && CSS.supports('backdrop-filter', 'url(#x)');
  }
  function lensMap(w, h) {
    var key = Math.round(w) + 'x' + Math.round(h);
    if (lensCache[key]) { return lensCache[key]; }
    var S = 2;                                   // map pixels per CSS px
    var W = Math.max(8, Math.round(w)), H = Math.max(8, Math.round(h));
    var cw = W * S, ch = H * S, n = cw * ch;
    var r = H / 2, cx = W / 2, cy = H / 2;
    var band = Math.min(9, r * 0.62), bend = band * 0.55;
    var k = 1 - 1 / LENS_MAG;
    // Two fields: the magnification (all colours alike) and the rim bend
    // (the only part that disperses), so the middle stays free of colour.
    var mx = new Float32Array(n), my = new Float32Array(n), rx = new Float32Array(n), ry = new Float32Array(n);
    var mMax = 0.001, rMax = 0.001;
    for (var py = 0; py < ch; py++) {
      for (var px = 0; px < cw; px++) {
        var x = (px + 0.5) / S, y = (py + 0.5) / S;
        // Capsule SDF: distance to the spine segment from (r, r) to (W - r, r).
        var qx = Math.max(r, Math.min(W - r, x));
        var vx = x - qx, vy = y - cy, len = Math.sqrt(vx * vx + vy * vy);
        var depth = r - len;                     // > 0 inside
        if (depth <= 0) { continue; }
        var o = py * cw + px;
        var nx = len > 1e-4 ? vx / len : 0, ny = len > 1e-4 ? vy / len : 0;
        mx[o] = (cx - x) * k; my[o] = (cy - y) * k;           // magnify
        var t = Math.min(1, depth / band), f = (1 - t) * (1 - t);
        rx[o] = -nx * bend * f; ry[o] = -ny * bend * f;        // rim: pull inwards
        mMax = Math.max(mMax, Math.abs(mx[o]), Math.abs(my[o]));
        rMax = Math.max(rMax, Math.abs(rx[o]), Math.abs(ry[o]));
      }
    }
    var png = function (ax, ay, max) {
      var cv = document.createElement('canvas');
      cv.width = cw; cv.height = ch;
      var g = cv.getContext('2d'), img = g.createImageData(cw, ch), d = img.data, sc = 2 * max;
      for (var i = 0; i < n; i++) {
        d[i * 4] = Math.round(255 * (0.5 + ax[i] / sc));
        d[i * 4 + 1] = Math.round(255 * (0.5 + ay[i] / sc));
        d[i * 4 + 2] = 128; d[i * 4 + 3] = 255;
      }
      g.putImageData(img, 0, 0);
      return cv.toDataURL('image/png');
    };
    lensCache[key] = {
      mag: png(mx, my, mMax), magScale: 2 * mMax,
      rim: png(rx, ry, rMax), rimScale: 2 * rMax,
      spread: Math.min(0.5, LENS_DISPERSION / 2 / rMax)   // per side, relative
    };
    return lensCache[key];
  }
  function lensFor(ctl, w, h) {
    if (!w || !h || !lensSupported()) { return; }
    var key = Math.round(w) + 'x' + Math.round(h);
    if (ctl.lensKey === key) { return; }
    ctl.lensKey = key;
    var m = lensMap(w, h);
    if (!lensDefs) {
      lensDefs = document.createElementNS(SVGNS, 'svg');
      lensDefs.setAttribute('width', '0'); lensDefs.setAttribute('height', '0');
      lensDefs.setAttribute('aria-hidden', 'true'); lensDefs.setAttribute('focusable', 'false');
      lensDefs.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
      document.body.appendChild(lensDefs);
    }
    // A fresh id per size: Chromium caches a referenced filter per id.
    var old = ctl.lensEl;
    if (old && old.parentNode) { old.parentNode.removeChild(old); }
    var id = ctl.lensId + '-' + key;
    var rs = function (f) { return (m.rimScale * f).toFixed(3); };
    var f = document.createElementNS(SVGNS, 'filter');
    f.setAttribute('id', id);
    f.setAttribute('x', '0'); f.setAttribute('y', '0'); f.setAttribute('width', '100%'); f.setAttribute('height', '100%');
    f.setAttribute('color-interpolation-filters', 'sRGB');
    // feImage without x/y/width/height fills the filter region (the
    // droplet's box). Percent sizes there resolve against another box in
    // Chromium's backdrop-filter and shift the whole map (the bug in
    // #lg-lens-thin, see INTEGRATE.md).
    f.innerHTML =
      '<feImage href="' + m.mag + '" preserveAspectRatio="none" result="magmap"/>' +
      '<feDisplacementMap in="SourceGraphic" in2="magmap" scale="' + m.magScale.toFixed(3) + '" xChannelSelector="R" yChannelSelector="G" result="mag"/>' +
      '<feImage href="' + m.rim + '" preserveAspectRatio="none" result="rimmap"/>' +
      '<feDisplacementMap in="mag" in2="rimmap" scale="' + rs(1 + m.spread) + '" xChannelSelector="R" yChannelSelector="G" result="dr"/>' +
      '<feColorMatrix in="dr" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r"/>' +
      '<feDisplacementMap in="mag" in2="rimmap" scale="' + rs(1) + '" xChannelSelector="R" yChannelSelector="G" result="dg"/>' +
      '<feColorMatrix in="dg" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 0 0 0  0 0 0 1 0" result="g"/>' +
      '<feDisplacementMap in="mag" in2="rimmap" scale="' + rs(1 - m.spread) + '" xChannelSelector="R" yChannelSelector="G" result="db"/>' +
      '<feColorMatrix in="db" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 1 0 0  0 0 0 1 0" result="b"/>' +
      '<feBlend in="r" in2="g" mode="screen" result="rg"/>' +
      '<feBlend in="rg" in2="b" mode="screen"/>';
    lensDefs.appendChild(f);
    ctl.drop.style.setProperty('--dz-lens', 'url(#' + id + ')');
  }

  /* ---------- Shared clock ---------- */
  function wake(ctl) {
    ctl.active = true;
    if (!raf && !api.manual) { lastTs = 0; raf = requestAnimationFrame(frame); }
  }
  function advance(ms) {
    var dt = (ms / 1000) * api.timeScale;
    var any = false;
    ctls.forEach(function (c) {
      if (!c.active) { return; }
      var left = dt, moving = true;
      while (left > 0) { var h = Math.min(left, 1 / 240); moving = c.step(h); left -= h; }
      c.render();
      if (!moving) { c.active = false; } else { any = true; }
    });
    return any;
  }
  function frame(ts) {
    raf = 0;
    var dt = lastTs ? Math.min(ts - lastTs, 50) : 16.7;
    lastTs = ts;
    if (api.manual) { return; }
    if (advance(dt)) { raf = requestAnimationFrame(frame); }
  }

  window.VXDroplet = api;
})();
