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
};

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
   * Shrink the window towards `target` (a client rect — normally the dock icon
   * it belongs to, or the window's own titlebar for a plain close).
   */
  const collapseTowards = (target) => {
    const el = ref.current;
    if (!el || !canAnimate()) return Promise.resolve();
    const to = target || (() => {
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2 - 40, y: r.y + 10, w: 80, h: 60 };
    })();
    const from = el.getBoundingClientRect();
    try {
      const anim = el.animate(
        [
          { transform: 'translate(0,0) scale(1,1)', opacity: 1, filter: 'blur(0px)' },
          {
            transform: `translate(${to.x + to.w / 2 - (from.x + from.width / 2)}px, ${
              to.y + to.h / 2 - (from.y + from.height / 2)
            }px) scale(${Math.max(0.04, to.w / from.width)}, ${Math.max(0.03, to.h / from.height)})`,
            opacity: 0.15,
            filter: 'blur(1.5px)',
          },
        ],
        { duration: DUR.minimize, easing: 'cubic-bezier(0.5, 0, 0.75, 0)', fill: 'forwards' },
      );
      anim.id = FX_ID.minimize;
      return anim.finished.catch(() => {}).then(() => {
        try {
          anim.cancel();
        } catch {
          /* ignore */
        }
      });
    } catch {
      return Promise.resolve();
    }
  };

  return { ref, collapseTowards };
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
