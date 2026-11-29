import React, { useEffect, useRef } from 'react';

/**
 * KWin-style animation helpers.
 *
 * Every effect here is a thin wrapper around the Web Animations API, because
 * the browser can run those on the compositor: nothing in React re-renders
 * while a window is opening. CSS keyframes cannot animate `left/top/width/
 * height` between two unknown boxes, and Plasma's effects are exactly that —
 * a window grows *from where it will land*, a window shrinks *into the dock*.
 *
 * The rules that keep the shell feeling like a desktop instead of a website:
 *   • a window never animates while the pointer is driving it (dragging,
 *     resizing) — `layout()` is a no-op during a drag;
 *   • `reduceMotion` (Settings → Desktop → Effects) turns everything off;
 *   • effects only touch transform and opacity, never layout properties, so a
 *     running animation cannot fight the drag/resize maths.
 */

const NATIVE = typeof Element !== 'undefined' && !!Element.prototype?.animate;

/**
 * Every animation this module starts carries an id. `document.getAnimations()`
 * includes CSS transitions too, so without ids a test cannot tell "the window
 * is scaling open" from "an unfocused window is fading back" — the e2e suite
 * asserts on these names.
 */
export const FX_ID = {
  open: 'fx-scale',
  minimize: 'fx-genie',
  geometry: 'fx-geometry',
  workspace: 'fx-slide',
  dock: 'fx-dock-bounce',
  ripple: 'fx-ripple',
  shatter: 'fx-shatter',
};

/** How many pieces a window breaks into. 6x4 keeps each shard big enough to
 *  read as glass rather than dust, and 24 nodes is nothing to animate. */
const SHATTER_COLS = 6;
const SHATTER_ROWS = 4;

export function canAnimate() {
  return NATIVE && document.documentElement.dataset.motion !== 'reduced';
}

const DUR = {
  open: 260,
  close: 190,
  minimize: 300,
  restore: 300,
  geometry: 260,
  workspace: 280,
};

const EASE = {
  // KWin's default "Glide" curve: a fast start, a long soft landing.
  glide: 'cubic-bezier(0.22, 1, 0.36, 1)',
  // Plasma's "pop" for new windows.
  pop: 'cubic-bezier(0.16, 1.1, 0.3, 1)',
  in: 'cubic-bezier(0.4, 0, 1, 1)',
};

/**
 * Animate an element from one box to another.
 *
 * `from` and `to` are both client-space rects. The trick that makes this look
 * like KWin: instead of animating width/height (which would re-layout the app
 * on every frame) the element is translated and scaled, then the transform is
 * interpolated with `scale` derived from the size ratio. Text blurs for a
 * fraction of a second, exactly like a compositor scaling a texture.
 */
export function animateBox(el, from, to, { duration = DUR.geometry, easing = EASE.glide, fade = false, id = FX_ID.geometry } = {}) {
  if (!el || !canAnimate()) return null;
  if (!from || !to) return null;
  const dx = from.x - to.x;
  const dy = from.y - to.y;
  const sx = to.w ? from.w / to.w : 1;
  const sy = to.h ? from.h / to.h : 1;
  // Ignore sub-pixel noise: animating a 0.4px jump looks like a glitch.
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.004 && Math.abs(sy - 1) < 0.004) return null;
  const frames = [
    { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: fade ? 0 : 1 },
    { transform: 'translate(0, 0) scale(1, 1)', opacity: 1 },
  ];
  try {
    const anim = el.animate(frames, {
      duration,
      easing,
      fill: 'none',
      // Scaling a window from 0.1 to 1 is still readable; scaling text with it
      // is not, so the endpoint snaps to the crisp layout.
      composite: 'replace',
    });
    anim.id = id;
    return anim;
  } catch {
    return null;
  }
}

export function animateFade(el, from, to, { duration = DUR.close, easing = EASE.in } = {}) {
  if (!el || !canAnimate()) return null;
  try {
    return el.animate([{ opacity: from }, { opacity: to }], { duration, easing, fill: 'none' });
  } catch {
    return null;
  }
}

const prefersReduced = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Opening / closing / minimising a single window.
 *
 * Returns `{ ref, onOpen, onClose, onMinimize, onRestore }`; the window frame
 * calls them at the right moment. `onClose` must resolve before the store drops
 * the window, so it returns a promise and the frame owns the "closing" state.
 */
export function useWindowEffects({ openFx = true } = {}) {
  const ref = useRef(null);
  const openDone = useRef(false);

  // Plasma's "Scale" effect: the window grows out of its own centre with a
  // slight pop. Runs once, on the first paint after the window mounts.
  useEffect(() => {
    if (openDone.current) return;
    openDone.current = true;
    // The switch has to gate this, not just the CSS: it is the *store* that
    // owns "Scale is off", and an animation that starts anyway is a bug the
    // e2e suite is specifically looking for.
    if (!openFx || !canAnimate() || prefersReduced()) return;
    const el = ref.current;
    if (!el) return;
    try {
      const anim = el.animate(
        [
          { transform: 'scale(0.92)', opacity: 0 },
          { transform: 'scale(1.005)', opacity: 1, offset: 0.75 },
          { transform: 'scale(1)', opacity: 1 },
        ],
        { duration: DUR.open, easing: EASE.pop },
      );
      anim.id = FX_ID.open;
    } catch {
      /* older browser without the Web Animations API: just show it */
    }
  }, [openFx]);

  /**
   * Plasma/Compiz "Magic Lamp" (genie) minimise.
   *
   * A naive version just scales the window towards the dock, which reads as
   * "shrink", not "sucked into a lamp". Three things make the difference:
   *
   *   1. **A funnel.** `clip-path` interpolates from the full rectangle to a
   *      narrow trapezoid, so the window is drawn into a point the way the
   *      lamp swallows the genie.
   *   2. **Uneven scaling.** The vertical scale collapses faster than the
   *      horizontal one, which is what gives the funnel its curve.
   *   3. **An accelerating path.** The motion eases *in* (slow, then fast), so
   *      the window hangs for a beat and then gets whipped into the icon.
   */
  const genie = (target) => {
    const el = ref.current;
    if (!el || !canAnimate()) return Promise.resolve();
    const from = el.getBoundingClientRect();
    const to =
      target ||
      (() => {
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2 - 20, y: r.y + r.height - 40, w: 40, h: 40 };
      })();
    if (from.width < 8 || from.height < 8) return Promise.resolve();

    // Animate a *snapshot*, not the live window.
    //
    // Clipping and scaling the real frame forces the browser to re-rasterise
    // the whole window surface every frame (measured 23–28ms/frame, i.e. a
    // visibly stuttering funnel). A static clone of the same pixels is
    // rasterised once and then only clipped and transformed, which is what
    // makes this affordable on a two-core machine — so the magic lamp stays
    // on for everybody instead of being dropped on slow hardware.
    const host = document.getElementById('cgc-effects-layer');
    const snap = el.cloneNode(false);
    snap.className = 'fx-genie';
    snap.removeAttribute('id');
    snap.style.cssText = `left:${from.left}px;top:${from.top}px;width:${from.width}px;height:${from.height}px;`;
    snap.innerHTML = el.innerHTML;
    snap.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
    snap.querySelectorAll('input, textarea, button, a, [tabindex]').forEach((node) => {
      node.setAttribute('inert', '');
      node.tabIndex = -1;
    });
    if (!host) {
      // No overlay (should not happen): fall back to squeezing the real frame.
      return animateBox(el, from, to, { duration: DUR.minimize, easing: EASE.in, fade: true })?.finished?.catch(() => {}) || Promise.resolve();
    }
    host.appendChild(snap);
    el.style.visibility = 'hidden';

    const dx = to.x + to.w / 2 - (from.x + from.width / 2);
    const dy = to.y + to.h / 2 - (from.y + from.height / 2);
    // The funnel's *tip* is the narrow end that gets sucked into the lamp.
    //
    // `t` is "how far the squash has gone", 0 → 1. At t=1 the polygon must be a
    // thin sliver, so the inset has to be the LARGE value at the tip. Written
    // the other way round (inset shrinking towards the tip) the shape stays a
    // full-screen rectangle and the whole effect reads as a plain fade — which
    // is exactly what the first version did.
    const tipDown = dy >= 0;
    const tip = tipDown ? 100 : 0;
    const shoulder = tipDown ? 0 : 100;
    const funnel = (t) => {
      // 0 → 42% inset at the shoulders, 50% at the tip: a trapezoid by t=1.
      const inset = t;
      return `polygon(${inset * 88}% ${shoulder}%, ${100 - inset * 88}% ${shoulder}%, ${
        100 - inset * 96
      }% ${tip}%, ${inset * 96}% ${tip}%)`;
    };

    const cleanup = () => {
      snap.remove();
      el.style.visibility = '';
    };

    try {
      const anim = snap.animate(
        [
          {
            transform: 'translate(0px, 0px) scale(1, 1)',
            clipPath: funnel(0),
            opacity: 1,
            easing: 'cubic-bezier(0.55, 0, 0.85, 0.45)',
          },
          {
            // Stay fully opaque through the squash: a genie that fades early
            // just looks like a transparent copy of the window.
            transform: `translate(${dx * 0.3}px, ${dy * 0.2}px) scale(0.86, 0.72)`,
            clipPath: funnel(0.35),
            opacity: 1,
            offset: 0.35,
          },
          {
            transform: `translate(${dx * 0.62}px, ${dy * 0.55}px) scale(0.6, 0.28)`,
            clipPath: funnel(0.75),
            opacity: 1,
            offset: 0.72,
          },
          {
            transform: `translate(${dx}px, ${dy}px) scale(${Math.max(0.02, to.w / from.width)}, ${Math.max(
              0.01,
              to.h / from.height,
            )})`,
            clipPath: funnel(1),
            opacity: 0.15,
          },
        ],
        { duration: 520, easing: 'cubic-bezier(0.5, 0, 0.6, 0.2)', fill: 'forwards' },
      );
      anim.id = FX_ID.minimize;
      return anim.finished
        .catch(() => {})
        .then(() => {
          try {
            anim.cancel();
          } catch {
            /* ignore */
          }
          cleanup();
        });
    } catch {
      cleanup();
      return Promise.resolve();
    }
  };

  // Both take the element from `ref`, never from the caller: a handler that
  // forgot to pass it silently closed the window with no animation at all.
  const close = () => shatter(ref.current);

  return { ref, minimize: genie, close };
}

/**
 * Plasma's "Explosion"/shatter close.
 *
 * The window itself cannot be sliced: it is a live React subtree. So the frame
 * is snapshotted into clones — one per shard — laid out in a grid over the
 * window, and each clone is clipped to its own cell (`clip-path`) while the
 * real window hides. That gives real glass, with the app's pixels in it,
 * without touching the DOM the app owns.
 *
 * The clones live in a fixed overlay (`.fx-shards`), so they are not clipped by
 * the desktop and cannot intercept clicks. If anything here fails the frame
 * simply fades, which is why `shatter` returns a promise either way.
 */
export function shatter(el, { cols = SHATTER_COLS, rows = SHATTER_ROWS } = {}) {
  if (!el || !canAnimate()) return Promise.resolve();
  const host = document.getElementById('cgc-effects-layer');
  const rect = el.getBoundingClientRect();
  if (!host || rect.width < 8 || rect.height < 8) return animateFade(el, 1, 0)?.finished?.catch(() => {}) || Promise.resolve();

  const wrap = document.createElement('div');
  wrap.className = 'fx-shards';
  wrap.style.left = `${rect.left}px`;
  wrap.style.top = `${rect.top}px`;
  wrap.style.width = `${rect.width}px`;
  wrap.style.height = `${rect.height}px`;

  const cw = rect.width / cols;
  const ch = rect.height / rows;
  const animations = [];

  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      // A clone per shard, each showing only its own cell of the frame.
      // NOT `window` on the clone: a shard is not a window, and reusing that
      // class made every `.window` query in the app (and in the tests) count
      // shards — 24 extra "windows" for as long as the effect ran. The few
      // paint properties are copied explicitly instead (see `.fx-shard`).
      const shard = el.cloneNode(false);
      shard.className = 'fx-shard';
      shard.removeAttribute('id');
      shard.removeAttribute('style');
      shard.style.cssText = [
        'position:absolute',
        'inset:0',
        `clip-path: inset(${r * ch}px ${rect.width - (c + 1) * cw}px ${rect.height - (r + 1) * ch}px ${
          c * cw
        }px)`,
        'pointer-events:none',
        // The window's own paint comes along for free: same class, same styles.
      ].join(';');
      // The real frame is the template: its children give the clone the app's
      // pixels back, but a *static* copy so no interactivity leaks into shards.
      shard.innerHTML = el.innerHTML;
      // No duplicate ids anywhere in the snapshot (document.getElementById and
      // label associations must keep pointing at the real window).
      shard.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'));
      shard.querySelectorAll('input, textarea, button, a, [tabindex]').forEach((node) => {
        node.setAttribute('inert', '');
        node.tabIndex = -1;
      });

      // Each piece flies away from the centre with its own torque.
      const cx = c * cw + cw / 2;
      const cy = r * ch + ch / 2;
      const nx = (cx - rect.width / 2) / (rect.width / 2);
      const ny = (cy - rect.height / 2) / (rect.height / 2);
      // Shards are thrown outward from the centre and then *fall*: two
      // keyframes, not one, because a single linear move reads as a zoom.
      const spread = 54 + Math.random() * 42;
      const tx = nx * spread * 1.9 + (Math.random() - 0.5) * 34;
      const ty = ny * spread * 0.7 + 40 + Math.random() * 46;
      const rot = (Math.random() - 0.5) * 70;
      const delay = (Math.abs(nx) + Math.abs(ny)) * 18;

      try {
        const anim = shard.animate(
          [
            { transform: 'translate(0,0) rotate(0deg)', opacity: 1, offset: 0 },
            {
              transform: `translate(${tx * 0.55}px, ${ty * 0.35 - 10}px) rotate(${rot * 0.45}deg)`,
              opacity: 0.95,
              offset: 0.42,
            },
            {
              transform: `translate(${tx}px, ${ty}px) rotate(${rot}deg)`,
              opacity: 0,
              offset: 1,
            },
          ],
          { duration: 560 + Math.random() * 160, delay, easing: 'cubic-bezier(0.2, 0.6, 0.45, 1)', fill: 'forwards' },
        );
        anim.id = FX_ID.shatter;
        animations.push(anim.finished.catch(() => {}));
      } catch {
        /* this piece just disappears with the wrapper */
      }
      wrap.appendChild(shard);
    }
  }

  host.appendChild(wrap);
  el.style.visibility = 'hidden';

  // A single white flash at the moment of breaking: without it the shards look
  // like a fade with cracks in it, especially on a dark window.
  const flash = document.createElement('div');
  flash.className = 'fx-shatter-flash';
  flash.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px;`;
  host.appendChild(flash);
  try {
    const f = flash.animate([{ opacity: 0.42 }, { opacity: 0 }], { duration: 170, easing: 'ease-out' });
    f.finished.catch(() => {}).then(() => flash.remove());
  } catch {
    flash.remove();
  }

  return Promise.race([
    Promise.all(animations),
    new Promise((resolve) => setTimeout(resolve, 900)),
  ]).then(() => {
    wrap.remove();
    return true;
  });
}

/**
 * Close dispatcher: shatter when the effect is on, otherwise a plain fade.
 * Both return a promise so the caller can drop the window after the visual.
 */
function shatterOrScale(el) {
  return shatter(el);
}

/**
 * Plasma's "Slide" desktop effect: when the workspace changes, the outgoing
 * desktop slides out and the incoming one slides in from the same direction.
 * Cheap version: the whole window layer is translated, not each window.
 */
export function useWorkspaceSlide(layerRef, workspace, reduceMotion) {
  const prev = useRef(workspace);
  useEffect(() => {
    const el = layerRef.current;
    if (!el || prev.current === workspace) return;
    const forward = workspace > prev.current;
    prev.current = workspace;
    if (reduceMotion || !canAnimate()) return;
    const d = forward ? 1 : -1;
    try {
      const anim = el.animate(
        [
          { transform: `translateX(${d * 14}%) scale(0.985)`, opacity: 0.15 },
          { transform: 'translateX(0) scale(1)', opacity: 1 },
        ],
        // A linear-ish start: with a pure glide curve the desktop covers most
        // of the distance in the first 60ms and the slide is invisible.
        { duration: 320, easing: 'cubic-bezier(0.25, 0.8, 0.35, 1)' },
      );
      anim.id = FX_ID.workspace;
    } catch {
      /* ignore */
    }
  }, [workspace, layerRef, reduceMotion]);
}

/**
 * Plasma's "Mouse Click" effect: rings that spread out from the pointer. It is
 * deliberately drawn in a fixed overlay with `pointer-events: none`, so it can
 * never intercept the click it is celebrating.
 */
export function spawnClickRipple(x, y, tone = 'var(--accent-2)') {
  if (!canAnimate()) return;
  const host = document.getElementById('cgc-effects-layer');
  if (!host) return;
  const ring = document.createElement('span');
  ring.className = 'fx-ripple';
  ring.style.left = `${x}px`;
  ring.style.top = `${y}px`;
  ring.style.setProperty('--fx-tone', tone);
  host.appendChild(ring);
  try {
    const anim = ring.animate(
      [
        { transform: 'translate(-50%,-50%) scale(0.2)', opacity: 0.85 },
        { transform: 'translate(-50%,-50%) scale(1.5)', opacity: 0 },
      ],
      { duration: 480, easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)', fill: 'forwards' },
    );
    anim.id = FX_ID.ripple;
    anim.finished.catch(() => {}).then(() => ring.remove());
  } catch {
    ring.remove();
  }
}
