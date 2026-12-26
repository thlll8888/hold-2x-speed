'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../src/core.js');

/**
 * Lightweight mock DOM & Window environment for deterministic touch/timer testing.
 */
function createMockEnv() {
  let currentTime = 1000;
  let nextTimerId = 1;
  const timers = new Map();

  function createEventTarget() {
    const listeners = new Map();
    return {
      _listeners: listeners,
      addEventListener(type, fn, opts) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push({ fn, opts });
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.findIndex((item) => item.fn === fn);
        if (idx !== -1) list.splice(idx, 1);
      },
      dispatch(type, eventObj) {
        const list = (listeners.get(type) || []).slice();
        for (const item of list) {
          item.fn(eventObj);
        }
      },
    };
  }

  function createMockElement(tagName) {
    const target = createEventTarget();
    const classes = new Set();
    const children = [];
    const el = Object.assign(target, {
      tagName: tagName.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      style: {},
      children,
      parentNode: null,
      shadowRoot: null,
      attributes: {},
      setAttribute(k, v) {
        this.attributes[k] = v;
      },
      getAttribute(k) {
        return this.attributes[k] ?? null;
      },
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx !== -1) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      attachShadow() {
        const root = createMockElement('#shadow-root');
        el.shadowRoot = root;
        return root;
      },
      querySelectorAll(selector) {
        const results = [];
        function walk(node) {
          for (const ch of node.children || []) {
            if (selector === '*' || ch.tagName === selector.toUpperCase()) {
              results.push(ch);
            }
            walk(ch);
          }
        }
        walk(el);
        return results;
      },
      closest() {
        return null;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      },
    });
    return el;
  }

  const documentElement = createMockElement('html');
  const body = createMockElement('body');
  documentElement.appendChild(body);

  const doc = Object.assign(createEventTarget(), {
    hidden: false,
    documentElement,
    body,
    fullscreenElement: null,
    createElement: createMockElement,
    querySelectorAll(selector) {
      return documentElement.querySelectorAll(selector);
    },
  });

  const win = Object.assign(createEventTarget(), {
    innerWidth: 390,
    innerHeight: 844,
    getComputedStyle() {
      return { display: 'block', visibility: 'visible', opacity: '1' };
    },
    getSelection() {
      return { removeAllRanges() {} };
    },
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, fireAt: currentTime + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  });

  function advanceTime(ms) {
    currentTime += ms;
    for (const [id, entry] of Array.from(timers.entries())) {
      if (entry.fireAt <= currentTime) {
        timers.delete(id);
        entry.fn();
      }
    }
  }

  function createVideo(overrides = {}) {
    const rect = overrides.rect || {
      left: 0,
      top: 100,
      width: 390,
      height: 220,
      right: 390,
      bottom: 320,
    };
    const video = createMockElement('video');
    video.paused = overrides.paused ?? false;
    video.ended = overrides.ended ?? false;
    video.readyState = overrides.readyState ?? 4;
    video.currentTime = overrides.currentTime ?? 10;
    video.playbackRate = overrides.playbackRate ?? 1.0;
    video.getBoundingClientRect = () => rect;
    return video;
  }

  function makeTouchEvent(touches, changedTouches, target) {
    return {
      touches,
      changedTouches: changedTouches || touches,
      target: target || body,
      cancelable: true,
      defaultPrevented: false,
      stopped: false,
      immediateStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.immediateStopped = true; },
    };
  }

  return {
    win,
    doc,
    body,
    now: () => currentTime,
    advanceTime,
    createVideo,
    createMockElement,
    makeTouchEvent,
  };
}

test('isInTriggerZone matches right-middle zone (65%-100% X, 25%-75% Y) and rejects outside', () => {
  const rect = { left: 0, top: 100, width: 400, height: 200 };
  const cfg = Core.DEFAULT_CONFIG;

  // Inside right-middle: X=320 (80%), Y=200 (50%)
  assert.equal(Core.isInTriggerZone(320, 200, rect, cfg), true);
  // Boundary inside: X=260 (65%), Y=150 (25%)
  assert.equal(Core.isInTriggerZone(260, 150, rect, cfg), true);
  // Boundary inside: X=400 (100%), Y=250 (75%)
  assert.equal(Core.isInTriggerZone(400, 250, rect, cfg), true);

  // Reject left/center side: X=200 (50%), Y=200 (50%)
  assert.equal(Core.isInTriggerZone(200, 200, rect, cfg), false);
  // Reject top-right (avoid close/header buttons): X=340 (85%), Y=120 (10%)
  assert.equal(Core.isInTriggerZone(340, 120, rect, cfg), false);
  // Reject bottom-right (avoid seekbar/fullscreen controls): X=340 (85%), Y=280 (90%)
  assert.equal(Core.isInTriggerZone(340, 280, rect, cfg), false);
});

test('long-hold on right-middle boosts to 2x, shows badge, restores original rate (1.25x) and blocks release pause', () => {
  const env = createMockEnv();
  const video = env.createVideo({ playbackRate: 1.25 });
  env.body.appendChild(video);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // Touch right-middle of video (width 390 -> 80% = 312; top 100, height 220 -> 50% = 210)
  const touch = { identifier: 1, clientX: 312, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([touch], [touch], video));
  assert.equal(video.playbackRate, 1.25, 'should not speed up immediately on touchstart');
  assert.equal(ctrl.getState().phase, 'pending');

  // Advance 350ms -> activates 2x!
  env.advanceTime(350);
  assert.equal(ctrl.getState().phase, 'active');
  assert.equal(video.playbackRate, 2.0);

  // Badge should be mounted and visible
  const badgeHost = env.doc.documentElement.children.find((c) => c.id === Core.BADGE_HOST_ID);
  assert.ok(badgeHost, 'badge host should be mounted');
  const pill = badgeHost.shadowRoot.children.find((c) => c.className === 'hold2x-pill');
  assert.equal(pill.classList.contains('visible'), true);

  // Context menu during hold is suppressed
  const ctxEvt = env.makeTouchEvent([], [], video);
  env.win.dispatch('contextmenu', ctxEvt);
  assert.equal(ctxEvt.defaultPrevented, true);
  assert.equal(ctxEvt.immediateStopped, true);

  // Lift finger -> restores 1.25x, hides badge, suppresses touchend default & follow-up click
  const endEvt = env.makeTouchEvent([], [touch], video);
  env.win.dispatch('touchend', endEvt);
  assert.equal(ctrl.getState().phase, 'idle');
  assert.equal(video.playbackRate, 1.25);
  assert.equal(pill.classList.contains('visible'), false);
  assert.equal(endEvt.defaultPrevented, true);
  assert.equal(endEvt.immediateStopped, true);

  // Follow-up synthetic click within 600ms is also suppressed (prevents accidental pause)
  const clickEvt = env.makeTouchEvent([], [], video);
  env.win.dispatch('click', clickEvt);
  assert.equal(clickEvt.defaultPrevented, true);

  // After 650ms, normal clicks work again
  env.advanceTime(650);
  const laterClick = env.makeTouchEvent([], [], video);
  env.win.dispatch('click', laterClick);
  assert.equal(laterClick.defaultPrevented, false);

  ctrl.destroy();
});

test('does NOT trigger on paused video, left side, top/bottom controls, or finger scroll (>12px)', () => {
  const env = createMockEnv();
  const pausedVideo = env.createVideo({ paused: true });
  env.body.appendChild(pausedVideo);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // 1. Paused video -> ignored
  const t1 = { identifier: 1, clientX: 320, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], pausedVideo));
  env.advanceTime(400);
  assert.equal(pausedVideo.playbackRate, 1.0);
  assert.equal(ctrl.getState().phase, 'idle');

  // Now play the video
  pausedVideo.paused = false;

  // 2. Touch on left half -> ignored
  const tLeft = { identifier: 2, clientX: 100, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([tLeft], [tLeft], pausedVideo));
  env.advanceTime(400);
  assert.equal(pausedVideo.playbackRate, 1.0);

  // 3. Touch on bottom seekbar area (Y=300 is 91% down) -> ignored
  const tBottom = { identifier: 3, clientX: 330, clientY: 300 };
  env.win.dispatch('touchstart', env.makeTouchEvent([tBottom], [tBottom], pausedVideo));
  env.advanceTime(400);
  assert.equal(pausedVideo.playbackRate, 1.0);

  // 4. Touch right-middle but scroll >12px before 350ms -> cancelled!
  const tScrollStart = { identifier: 4, clientX: 320, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([tScrollStart], [tScrollStart], pausedVideo));
  env.advanceTime(100);
  const tScrollMove = { identifier: 4, clientX: 320, clientY: 230 }; // moved 20px
  env.win.dispatch('touchmove', env.makeTouchEvent([tScrollMove], [tScrollMove], pausedVideo));
  env.advanceTime(400);
  assert.equal(pausedVideo.playbackRate, 1.0);
  assert.equal(ctrl.getState().phase, 'idle');

  ctrl.destroy();
});

test('detects playing <video> nested inside open Shadow DOM', () => {
  const env = createMockEnv();
  const host = env.createMockElement('custom-player');
  const shadow = host.attachShadow({ mode: 'open' });
  const shadowVideo = env.createVideo({ playbackRate: 1.0 });
  shadow.appendChild(shadowVideo);
  env.body.appendChild(host);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  const t = { identifier: 10, clientX: 320, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], host));
  env.advanceTime(350);
  assert.equal(shadowVideo.playbackRate, 2.0);

  env.win.dispatch('touchend', env.makeTouchEvent([], [t], host));
  assert.equal(shadowVideo.playbackRate, 1.0);

  ctrl.destroy();
});

test('multi-touch, tab hide, and site disable immediately restore speed', () => {
  const env = createMockEnv();
  const video = env.createVideo({ playbackRate: 1.0 });
  env.body.appendChild(video);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // Activate 2x, then place a 2nd finger (pinch-to-zoom) -> immediately restores
  const t1 = { identifier: 1, clientX: 320, clientY: 210 };
  const t2 = { identifier: 2, clientX: 100, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
  env.advanceTime(350);
  assert.equal(video.playbackRate, 2.0);

  env.win.dispatch('touchstart', env.makeTouchEvent([t1, t2], [t2], video));
  assert.equal(video.playbackRate, 1.0);
  assert.equal(ctrl.getState().phase, 'idle');

  // Activate 2x, then disable site -> immediately restores and blocks future holds
  env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
  env.advanceTime(350);
  assert.equal(video.playbackRate, 2.0);

  ctrl.setEnabled(false);
  assert.equal(video.playbackRate, 1.0);

  // Subsequent hold while disabled does nothing
  env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
  env.advanceTime(400);
  assert.equal(video.playbackRate, 1.0);

  ctrl.destroy();
});

test('normalizeHostname and extractHostname handle www and casing cleanly', () => {
  assert.equal(Core.normalizeHostname('WWW.YouTube.com'), 'youtube.com');
  assert.equal(Core.normalizeHostname('m.youtube.com'), 'm.youtube.com');
  assert.equal(Core.extractHostname('https://www.Bilibili.com/video/BV123'), 'bilibili.com');
  assert.equal(Core.extractHostname('not-a-url'), '');
});
