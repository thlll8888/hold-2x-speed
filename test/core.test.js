'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../src/core.js');
const { createMockEnv } = require('./mock-env.js');

test('isInTriggerZone matches right-middle zone (65%-100% X, 25%-75% Y) and rejects outside', () => {
  const rect = { left: 0, top: 100, width: 400, height: 200 };
  const cfg = Core.DEFAULT_CONFIG;

  assert.equal(Core.isInTriggerZone(320, 200, rect, cfg), true);
  assert.equal(Core.isInTriggerZone(260, 150, rect, cfg), true);
  assert.equal(Core.isInTriggerZone(400, 250, rect, cfg), true);

  assert.equal(Core.isInTriggerZone(200, 200, rect, cfg), false);
  assert.equal(Core.isInTriggerZone(340, 120, rect, cfg), false);
  assert.equal(Core.isInTriggerZone(340, 280, rect, cfg), false);
});

test('right-middle long-hold boosts to 2x, defends against player ratechange reset, restores 1.25x, blocks pause', () => {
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

  const touch = { identifier: 1, clientX: 312, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([touch], [touch], video));
  assert.equal(video.playbackRate, 1.25);

  env.advanceTime(350);
  assert.equal(ctrl.getState().phase, 'active');
  assert.equal(video.playbackRate, 2.0);
  assert.equal(ctrl.getState().scrollLocked, true);
  assert.equal(ctrl.getState().selectionLocked, true);

  // Aggressive player resets playbackRate to 1.0 mid-hold -> controller re-enforces 2.0
  video.playbackRate = 1.0;
  video.dispatch('ratechange', {});
  assert.equal(video.playbackRate, 2.0);

  // Release finger -> restores 1.25x, unlocks scroll/selection, blocks tap-to-pause
  const endEvt = env.makeTouchEvent([], [touch], video);
  env.win.dispatch('touchend', endEvt);
  assert.equal(ctrl.getState().phase, 'idle');
  assert.equal(video.playbackRate, 1.25);
  assert.equal(ctrl.getState().scrollLocked, false);
  assert.equal(ctrl.getState().selectionLocked, false);
  assert.equal(endEvt.defaultPrevented, true);

  const clickEvt = env.makeTouchEvent([], [], video);
  env.win.dispatch('click', clickEvt);
  assert.equal(clickEvt.defaultPrevented, true);

  env.advanceTime(650);
  const laterClick = env.makeTouchEvent([], [], video);
  env.win.dispatch('click', laterClick);
  assert.equal(laterClick.defaultPrevented, false);

  ctrl.destroy();
});

test('horizontal swipe scrubs smoothly, previews HUD without jumping mid-drag, commits on release, discards on cancel', () => {
  const env = createMockEnv();
  // 1200s (20 min) video, currentTime = 100s, width = 390px -> fullWidthSeconds = 180s
  const video = env.createVideo({ currentTime: 100, duration: 1200 });
  env.body.appendChild(video);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // Start in middle of video (X=150, Y=210)
  const tStart = { identifier: 5, clientX: 150, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([tStart], [tStart], video));

  // Swipe right by 20px -> enters scrubbing cleanly
  const tActivate = { identifier: 5, clientX: 170, clientY: 211 };
  env.win.dispatch('touchmove', env.makeTouchEvent([tActivate], [tActivate], video));
  assert.equal(ctrl.getState().phase, 'scrubbing');
  assert.equal(video.currentTime, 100, 'must NOT hammer video.currentTime mid-drag');

  // Swipe right another 195px (half of 390px width -> +90s)
  const tDrag = { identifier: 5, clientX: 365, clientY: 212 };
  env.win.dispatch('touchmove', env.makeTouchEvent([tDrag], [tDrag], video));
  assert.ok(Math.abs(ctrl.getState().scrubTargetTime - 190) < 1, 'target preview should be ~190s');
  assert.equal(video.currentTime, 100, 'still previewing, not committed yet');

  // Release -> commits 190s cleanly!
  const endEvt = env.makeTouchEvent([], [tDrag], video);
  env.win.dispatch('touchend', endEvt);
  assert.equal(ctrl.getState().phase, 'idle');
  assert.ok(Math.abs(video.currentTime - 190) < 1, 'committed time should be ~190s');
  assert.equal(endEvt.defaultPrevented, true);

  // Now test touchcancel mid-scrub -> MUST discard without changing currentTime!
  const savedTime = video.currentTime;
  const t2Start = { identifier: 6, clientX: 250, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([t2Start], [t2Start], video));
  env.win.dispatch('touchmove', env.makeTouchEvent([{ identifier: 6, clientX: 220, clientY: 210 }], null, video));
  env.win.dispatch('touchmove', env.makeTouchEvent([{ identifier: 6, clientX: 100, clientY: 210 }], null, video));
  assert.equal(ctrl.getState().phase, 'scrubbing');
  env.win.dispatch('touchcancel', env.makeTouchEvent([], null, video));
  assert.equal(ctrl.getState().phase, 'idle');
  assert.equal(video.currentTime, savedTime, 'touchcancel must discard scrub');
  assert.equal(ctrl.getState().scrollLocked, false);

  ctrl.destroy();
});

test('vertical scrolling NEVER triggers scrub or 2x hold', () => {
  const env = createMockEnv();
  const video = env.createVideo({ currentTime: 100, duration: 600 });
  env.body.appendChild(video);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  const t1 = { identifier: 1, clientX: 320, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
  env.advanceTime(80);
  // Swipe vertically downward 25px
  const t2 = { identifier: 1, clientX: 324, clientY: 235 };
  env.win.dispatch('touchmove', env.makeTouchEvent([t2], [t2], video));
  assert.equal(ctrl.getState().phase, 'idle');
  env.advanceTime(400);
  assert.equal(video.playbackRate, 1.0);
  assert.equal(video.currentTime, 100);

  ctrl.destroy();
});

test('left/right double-tap seeks ±10s with rapid tap chaining, center stays untouched, live streams safe', () => {
  const env = createMockEnv();
  const video = env.createVideo({ currentTime: 50, duration: 300 });
  env.body.appendChild(video);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  function tapAt(x, y, id) {
    const t = { identifier: id, clientX: x, clientY: y };
    env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], video));
    env.advanceTime(60);
    const endEvt = env.makeTouchEvent([], [t], video);
    env.win.dispatch('touchend', endEvt);
    return endEvt;
  }

  // Right double-tap (X=320 is 82%) -> +10s
  const r1 = tapAt(320, 210, 1);
  assert.equal(r1.defaultPrevented, false, 'first tap passes through');
  env.advanceTime(120);
  const r2 = tapAt(325, 212, 2);
  assert.equal(r2.defaultPrevented, true, 'double-tap suppresses zoom/pause');
  assert.equal(video.currentTime, 60);

  // 3rd rapid tap on right -> chains to +20s total (currentTime 70)!
  env.advanceTime(150);
  const r3 = tapAt(322, 210, 3);
  assert.equal(r3.defaultPrevented, true);
  assert.equal(video.currentTime, 70);
  assert.equal(ctrl.getState().tapChainTotal, 20);

  // Wait for chain window to expire
  env.advanceTime(700);
  assert.equal(ctrl.getState().tapChainTotal, 0);

  // Left double-tap (X=60 is 15%) -> -10s
  tapAt(60, 210, 4);
  env.advanceTime(100);
  tapAt(62, 210, 5);
  assert.equal(video.currentTime, 60);

  // Center double-tap (X=195 is 50%) -> does NOT seek!
  tapAt(195, 210, 6);
  env.advanceTime(100);
  const c2 = tapAt(195, 210, 7);
  assert.equal(c2.defaultPrevented, false);
  assert.equal(video.currentTime, 60);

  // Clamp at 0 on rewind
  video.currentTime = 4;
  tapAt(50, 210, 8);
  env.advanceTime(100);
  tapAt(50, 210, 9);
  assert.equal(video.currentTime, 0);

  // Live stream (Infinity duration) -> safely ignored, never NaN
  video.duration = Infinity;
  video.currentTime = 123;
  tapAt(320, 210, 10);
  env.advanceTime(100);
  tapAt(320, 210, 11);
  assert.equal(video.currentTime, 123);

  ctrl.destroy();
});

test('native fullscreen button calls webkitEnterFullscreen once on click with 1200ms cooldown, refuses unready/unsupported videos', () => {
  const env = createMockEnv();
  const video = env.createVideo({ currentTime: 30, duration: 300 });
  env.body.appendChild(video);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // Trigger play event -> button mounts & displays
  env.doc.dispatch('play', { target: video });
  const fsBtn = ctrl._ui._getFsButton();
  assert.ok(fsBtn, 'fullscreen button should exist');
  assert.equal(fsBtn.style.display, 'inline-flex');

  // Rapid double click + touchend must ONLY call webkitEnterFullscreen ONCE (prevents iOS Safari crash!)
  fsBtn.dispatch('touchend', env.makeTouchEvent([], [], fsBtn));
  fsBtn.dispatch('click', env.makeTouchEvent([], [], fsBtn));
  fsBtn.dispatch('click', env.makeTouchEvent([], [], fsBtn));
  assert.deepEqual(video._fsCalls, ['webkitEnterFullscreen']);
  assert.equal(fsBtn.style.display, 'none', 'overlay must hide before entering native fullscreen');

  // After 1200ms cooldown, desktop video without webkitEnterFullscreen falls back to requestFullscreen
  env.advanceTime(1300);
  const desktopVideo = env.createVideo({ noWebkitFs: true, withStandardFs: true });
  env.body.appendChild(desktopVideo);
  ctrl.refreshFullscreenButton(desktopVideo, true);
  fsBtn.dispatch('click', env.makeTouchEvent([], [], fsBtn));
  assert.deepEqual(desktopVideo._fsCalls, ['requestFullscreen']);

  // Unsupported video (webkitSupportsFullscreen === false) hides button and refuses trigger
  env.advanceTime(1300);
  const unsupportedVideo = env.createVideo({ webkitSupportsFullscreen: false });
  env.body.appendChild(unsupportedVideo);
  ctrl.refreshFullscreenButton(unsupportedVideo, true);
  assert.equal(fsBtn.style.display, 'none');
  const directRes = Core.triggerNativeFullscreen(unsupportedVideo);
  assert.equal(directRes.ok, false);
  assert.equal(directRes.reason, 'unsupported');

  // Detached video refuses cleanly
  const unreadyVideo = env.createVideo({ readyState: 0, currentTime: 0 });
  assert.equal(Core.triggerNativeFullscreen(unreadyVideo).reason, 'detached');
  // Connected unready video refuses cleanly
  env.body.appendChild(unreadyVideo);
  assert.equal(Core.triggerNativeFullscreen(unreadyVideo).reason, 'not_ready');

  // Hide button automatically when document enters fullscreen or webkitbeginfullscreen fires
  env.doc.dispatch('webkitbeginfullscreen', { target: video });
  ctrl.refreshFullscreenButton(video, true);
  assert.equal(fsBtn.style.display, 'none');

  ctrl.destroy();
});

test('Shadow DOM video detection & multi-touch/disable cleanup work across all gestures', () => {
  const env = createMockEnv();
  const host = env.createMockElement('custom-player');
  const shadow = host.attachShadow({ mode: 'open' });
  const shadowVideo = env.createVideo({ playbackRate: 1.0, currentTime: 40, duration: 500 });
  shadow.appendChild(shadowVideo);
  env.body.appendChild(host);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // 2x hold inside Shadow DOM
  const t1 = { identifier: 1, clientX: 320, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], host));
  env.advanceTime(350);
  assert.equal(shadowVideo.playbackRate, 2.0);

  // 2nd finger down -> immediate cancel & restore
  const t2 = { identifier: 2, clientX: 100, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([t1, t2], [t2], host));
  assert.equal(shadowVideo.playbackRate, 1.0);
  assert.equal(ctrl.getState().phase, 'idle');

  // Disable mid-hold -> immediate restore
  env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], host));
  env.advanceTime(350);
  assert.equal(shadowVideo.playbackRate, 2.0);
  ctrl.setEnabled(false);
  assert.equal(shadowVideo.playbackRate, 1.0);

  ctrl.destroy();
});

test('fullscreen button hides immediately during scroll, reappears cleanly after settle, and never clings when video top scrolls off-screen', () => {
  const env = createMockEnv();
  let rect = { left: 0, top: 120, width: 390, height: 220, right: 390, bottom: 340 };
  const video = env.createVideo({ currentTime: 20, duration: 300 });
  video.getBoundingClientRect = () => rect;
  env.body.appendChild(video);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  env.doc.dispatch('play', { target: video });
  const fsBtn = ctrl._ui._getFsButton();
  assert.equal(fsBtn.style.display, 'inline-flex');
  assert.equal(fsBtn.style.top, '128px');

  // Simulate rapid continuous scrolling -> button MUST hide immediately and stay hidden mid-scroll!
  for (let s = 0; s < 5; s++) {
    rect = { left: 0, top: 120 + (s + 1) * 20, width: 390, height: 220, right: 390, bottom: 340 + (s + 1) * 20 };
    env.win.dispatch('scroll', {});
    assert.equal(fsBtn.style.display, 'none', 'must stay hidden while actively scrolling');
    env.advanceTime(80);
  }

  // Still hidden 160ms after last scroll (80ms from loop + 80ms)
  env.advanceTime(80);
  assert.equal(fsBtn.style.display, 'none');

  // Once scroll settles (200ms >= 180ms after last scroll), reappears cleanly at exact new video top!
  env.advanceTime(40);
  assert.equal(fsBtn.style.display, 'inline-flex');
  assert.equal(fsBtn.style.top, '228px');

  // Scroll video top edge above viewport (rect.top = -80) -> MUST stay hidden instead of clinging to top!
  rect = { left: 0, top: -80, width: 390, height: 220, right: 390, bottom: 140 };
  env.win.dispatch('scroll', {});
  env.advanceTime(250);
  assert.equal(fsBtn.style.display, 'none', 'must NOT cling to top of viewport when video top is scrolled off-screen');

  ctrl.destroy();
});

test('formatTime and hostname normalization edge cases', () => {
  assert.equal(Core.formatTime(0), '0:00');
  assert.equal(Core.formatTime(65), '1:05');
  assert.equal(Core.formatTime(3661), '1:01:01');
  assert.equal(Core.formatTime(NaN), '0:00');
  assert.equal(Core.normalizeHostname('WWW.YouTube.com'), 'youtube.com');
  assert.equal(Core.extractHostname('https://www.Bilibili.com/video/BV123'), 'bilibili.com');
  assert.equal(Core.extractHostname('invalid'), '');
});

module.exports = { createMockEnv };
