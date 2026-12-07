/** Below this scroll position the bar always shows. */
export const TOP_ZONE = 80;
/** Moves smaller than this change neither the state nor the baseline. */
export const THRESHOLD = 8;
/** After a toggle, scroll events only reset the baseline (layout settles). */
export const SETTLE_MS = 320;

export type ShyState = {
  hidden: boolean;
  lastY: number;
  settleUntil: number;
};

/** Pure step: the next state for a scroll to `y` at time `now`. */
export const shyStep = (s: ShyState, y: number, now: number, focused: boolean): ShyState => {
  if (now < s.settleUntil) {
    return {
      ...s,
      lastY: y,
    };
  }
  const hidden = y <= TOP_ZONE || focused ? false : s.hidden;
  if (hidden !== s.hidden) {
    return {
      hidden,
      lastY: y,
      settleUntil: now + SETTLE_MS,
    };
  }
  const dy = y - s.lastY;
  if (Math.abs(dy) <= THRESHOLD || y <= TOP_ZONE || focused) {
    return Math.abs(dy) <= THRESHOLD
      ? s
      : {
          ...s,
          lastY: y,
        };
  }
  const next = dy > 0;
  return next === s.hidden
    ? {
        ...s,
        lastY: y,
      }
    : {
        hidden: next,
        lastY: y,
        settleUntil: now + SETTLE_MS,
      };
};

/**
 * Hides the top bar while scrolling down and shows it on scrolling up, by
 * toggling `scrolled-down` on <html>. Returns a cleanup function.
 */
export const shyHeader = (topbar: HTMLElement) => {
  const root = document.documentElement;
  let state: ShyState = {
    hidden: false,
    lastY: scrollY,
    settleUntil: 0,
  };
  let frame = 0;
  const apply = (next: ShyState) => {
    state = next;
    root.classList.toggle("scrolled-down", state.hidden);
  };
  const onScroll = () => {
    if (frame) {
      return;
    }
    frame = requestAnimationFrame(() => {
      frame = 0;
      apply(shyStep(state, scrollY, performance.now(), topbar.contains(document.activeElement)));
    });
  };
  const show = () => {
    if (state.hidden) {
      apply({
        hidden: false,
        lastY: scrollY,
        settleUntil: performance.now() + SETTLE_MS,
      });
    }
  };
  addEventListener("scroll", onScroll, {
    passive: true,
  });
  addEventListener("popstate", show);
  topbar.addEventListener("focusin", show);
  return () => {
    cancelAnimationFrame(frame);
    removeEventListener("scroll", onScroll);
    removeEventListener("popstate", show);
    topbar.removeEventListener("focusin", show);
    root.classList.remove("scrolled-down");
  };
};
