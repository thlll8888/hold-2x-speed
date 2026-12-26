'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Core = require('../src/core.js');
const Shield = require('../src/popup-shield.js');
const { createMockEnv } = require('./mock-env.js');

/**
 * Deterministic PRNG (Mulberry32) so chaos stress tests are 100% reproducible.
 */
function createRng(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('STRESS: 1,500 randomized gesture chaos cycles maintain zero stuck rates, zero leaked locks, valid currentTime', () => {
  const rng = createRng(20261226);
  const env = createMockEnv();
  const video = env.createVideo({ currentTime: 120, duration: 1800, playbackRate: 1.0 });
  env.body.appendChild(video);

  const ctrl = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  const baseTouchMoveCount = env.win.listenerCount('touchmove');
  let touchSeq = 1;

  for (let i = 0; i < 1500; i++) {
    const scenario = Math.floor(rng() * 11);
    const id = touchSeq++;

    // Occasionally mutate video state (live stream, paused, custom rate)
    if (i % 50 === 0) {
      video.duration = i % 100 === 0 ? Infinity : 1800;
    }
    if (i % 37 === 0) {
      video.paused = !video.paused;
    }
    const baseRate = video.playbackRate;

    if (scenario === 0) {
      // Right-middle 2x hold + clean release
      video.paused = false;
      const t = { identifier: id, clientX: 300 + rng() * 80, clientY: 160 + rng() * 90 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], video));
      env.advanceTime(360);
      env.win.dispatch('touchend', env.makeTouchEvent([], [t], video));
    } else if (scenario === 1) {
      // Right-middle hold interrupted by 2-finger pinch
      video.paused = false;
      const t1 = { identifier: id, clientX: 330, clientY: 210 };
      const t2 = { identifier: touchSeq++, clientX: 100, clientY: 210 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
      env.advanceTime(Math.floor(rng() * 500));
      env.win.dispatch('touchstart', env.makeTouchEvent([t1, t2], [t2], video));
      env.win.dispatch('touchend', env.makeTouchEvent([], [t1, t2], video));
    } else if (scenario === 2) {
      // Horizontal scrub left or right + release
      const startX = 120 + rng() * 150;
      const deltaX = (rng() > 0.5 ? 1 : -1) * (30 + rng() * 180);
      const t1 = { identifier: id, clientX: startX, clientY: 200 };
      const t2 = { identifier: id, clientX: startX + Math.sign(deltaX) * 20, clientY: 201 };
      const t3 = { identifier: id, clientX: startX + deltaX, clientY: 203 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
      env.win.dispatch('touchmove', env.makeTouchEvent([t2], [t2], video));
      env.win.dispatch('touchmove', env.makeTouchEvent([t3], [t3], video));
      env.win.dispatch('touchend', env.makeTouchEvent([], [t3], video));
    } else if (scenario === 3) {
      // Scrub aborted by touchcancel
      const t1 = { identifier: id, clientX: 180, clientY: 210 };
      const t2 = { identifier: id, clientX: 220, clientY: 210 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
      env.win.dispatch('touchmove', env.makeTouchEvent([t2], [t2], video));
      env.win.dispatch('touchcancel', env.makeTouchEvent([], [t2], video));
    } else if (scenario === 4) {
      // Rapid 1..5 tap burst on left / center / right
      const xChoices = [55, 195, 330];
      const x = xChoices[Math.floor(rng() * 3)];
      const taps = 1 + Math.floor(rng() * 5);
      for (let k = 0; k < taps; k++) {
        const tid = touchSeq++;
        const tk = { identifier: tid, clientX: x + (rng() - 0.5) * 10, clientY: 210 };
        env.win.dispatch('touchstart', env.makeTouchEvent([tk], [tk], video));
        env.advanceTime(40);
        env.win.dispatch('touchend', env.makeTouchEvent([], [tk], video));
        env.advanceTime(90);
      }
    } else if (scenario === 5) {
      // Vertical scroll
      const t1 = { identifier: id, clientX: 320, clientY: 200 };
      const t2 = { identifier: id, clientX: 323, clientY: 260 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
      env.win.dispatch('touchmove', env.makeTouchEvent([t2], [t2], video));
      env.win.dispatch('touchend', env.makeTouchEvent([], [t2], video));
    } else if (scenario === 6) {
      // Hold interrupted by tab hide / blur / pagehide
      video.paused = false;
      const t = { identifier: id, clientX: 340, clientY: 210 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], video));
      env.advanceTime(380);
      env.doc.hidden = true;
      env.doc.dispatch('visibilitychange', {});
      env.doc.hidden = false;
      env.win.dispatch('blur', {});
    } else if (scenario === 7) {
      // Hold interrupted by video ending mid-hold
      video.paused = false;
      const t = { identifier: id, clientX: 340, clientY: 210 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], video));
      env.advanceTime(380);
      video.ended = true;
      video.dispatch('ended', {});
      video.ended = false;
    } else if (scenario === 8) {
      // Hold while aggressive player spams ratechange 20 times
      video.paused = false;
      const t = { identifier: id, clientX: 340, clientY: 210 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], video));
      env.advanceTime(380);
      for (let r = 0; r < 20; r++) {
        video.playbackRate = 1.0;
        video.dispatch('ratechange', {});
      }
      env.win.dispatch('touchend', env.makeTouchEvent([], [t], video));
    } else if (scenario === 9) {
      // Toggle disable/enable mid-gesture
      video.paused = false;
      const t = { identifier: id, clientX: 340, clientY: 210 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], video));
      env.advanceTime(380);
      ctrl.setEnabled(false);
      ctrl.setEnabled(true);
    } else {
      // Fullscreen button sync + scroll/resize spam
      env.win.dispatch('scroll', {});
      env.win.dispatch('resize', {});
      env.advanceTime(150);
    }

    // Core invariants after every single chaos iteration!
    const st = ctrl.getState();
    assert.equal(st.phase, 'idle', `iteration ${i}: phase must return to idle`);
    assert.equal(st.scrollLocked, false, `iteration ${i}: scrollLocked must not leak`);
    assert.equal(st.selectionLocked, false, `iteration ${i}: selectionLocked must not leak`);
    assert.equal(
      env.win.listenerCount('touchmove'),
      baseTouchMoveCount,
      `iteration ${i}: touchmove listeners must not leak`
    );
    assert.equal(
      video.playbackRate,
      baseRate,
      `iteration ${i}: playbackRate must never get stuck at 2x`
    );
    assert.equal(Number.isFinite(video.currentTime), true, `iteration ${i}: currentTime must stay finite`);
    assert.ok(video.currentTime >= 0, `iteration ${i}: currentTime must be >= 0`);
    if (Number.isFinite(video.duration)) {
      assert.ok(video.currentTime <= video.duration, `iteration ${i}: currentTime must be <= duration`);
    }

    env.advanceTime(700);
  }

  ctrl.destroy();
  assert.equal(env.win.listenerCount('touchstart'), 0, 'destroy must clean up all window listeners');
  assert.equal(env.win.listenerCount('touchmove'), 0);
  assert.equal(env.win.listenerCount('touchend'), 0);
});

test('STRESS: 1,000 randomized ad-hijack attacks block 100% spam, allow 100% legit, reuse single toast, leak zero listeners', () => {
  const rng = createRng(99887766);
  const env = createMockEnv({ href: 'https://watch.drama-site.com/ep/12' });
  const video = env.createVideo();
  env.body.appendChild(video);

  const openedUrls = [];
  const origOpen = function (url) {
    openedUrls.push(url);
    return { real: true, url };
  };
  env.win.open = origOpen;

  const legitClicks = [];
  const origAnchorClick = function () {
    legitClicks.push(this.href);
  };
  const anchorProto = { click: origAnchorClick };

  const shield = Shield.createPopupShieldController({
    window: env.win,
    document: env.doc,
    anchorPrototype: anchorProto,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // Legitimate player mask that must survive all 1,000 iterations untouched
  const playerMask = env.createMockElement('div');
  playerMask.className = 'dplayer-mask';
  playerMask.style.position = 'absolute';
  playerMask.style.zIndex = '50000';
  playerMask.style.opacity = '0';
  playerMask.getBoundingClientRect = () => ({ left: 0, top: 100, width: 390, height: 220, right: 390, bottom: 320 });
  env.body.appendChild(playerMask);

  let expectedLegitOpens = 0;

  for (let i = 0; i < 1000; i++) {
    const kind = Math.floor(rng() * 6);
    env.win.dispatch('touchstart', env.makeTouchEvent([{ identifier: i + 1, clientX: 200, clientY: 200 }], null, video));

    if (kind === 0) {
      // Direct spam window.open
      const w = env.win.open(`https://spam-${i}.xyz/bet`, '_blank');
      assert.ok(w && w.closed === false);
    } else if (kind === 1) {
      // 2-step about:blank redirect
      const w = env.win.open('about:blank', '_blank');
      w.location.replace(`https://popunder-${i}.biz/ad`);
    } else if (kind === 2) {
      // Detached spam anchor.click()
      const a = Object.assign(Object.create(anchorProto), {
        href: `https://click-hijack-${i}.top/x`,
        isConnected: false,
      });
      a.click();
    } else if (kind === 3) {
      // Same-site or OAuth legit window.open -> MUST succeed
      const legitUrl =
        i % 2 === 0
          ? `https://m.drama-site.com/ep/${i}`
          : 'https://accounts.google.com/o/oauth2/auth';
      env.win.open(legitUrl, '_blank');
      expectedLegitOpens += 1;
    } else if (kind === 4) {
      // Inject transparent ad overlay over video
      const ad = env.createMockElement('a');
      ad.href = `https://overlay-${i}.click/jump`;
      ad.style.position = 'absolute';
      ad.style.opacity = '0';
      ad.getBoundingClientRect = () => ({ left: 0, top: 100, width: 390, height: 220, right: 390, bottom: 320 });
      env.body.appendChild(ad);
      shield.neutralizeOverlaysAtPoint(200, 200);
      assert.equal(ad.style.pointerEvents, 'none');
      // Clean up test node to keep mock DOM compact
      env.body.removeChild(ad);
    } else {
      // Untrusted synthetic click on cross-site anchor
      const a = env.createMockElement('a');
      a.href = `https://synth-${i}.xyz`;
      const evt = {
        target: a,
        isTrusted: false,
        cancelable: true,
        defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      env.win.dispatch('click', evt);
      assert.equal(evt.defaultPrevented, true);
    }

    if (i % 25 === 0) {
      env.advanceTime(4500);
    }
  }

  // Zero spam leaked to original window.open
  assert.equal(openedUrls.length, expectedLegitOpens);
  for (const url of openedUrls) {
    assert.ok(
      url.includes('drama-site.com') || url.includes('accounts.google.com'),
      `unexpected spam URL leaked: ${url}`
    );
  }

  // Only ONE toast host mounted across 1,000 attacks (zero DOM bloat)
  const toastHosts = env.doc.documentElement.children.filter((c) => c.id === Shield.SHIELD_UI_HOST_ID);
  assert.equal(toastHosts.length, 1);

  // Legitimate player mask completely untouched
  assert.notEqual(playerMask.style.pointerEvents, 'none');

  // Destroy restores original window.open & anchor.click cleanly
  shield.destroy();
  assert.equal(env.win.open, origOpen);
  assert.equal(anchorProto.click, origAnchorClick);
  assert.equal(env.win.listenerCount('touchstart'), 0);
  assert.equal(env.win.listenerCount('click'), 0);
});

test('STRESS: Both scripts (Video Gestures + Popup Shield) run together for 500 mixed cycles with ZERO conflict', () => {
  const rng = createRng(55443322);
  const env = createMockEnv({ href: 'https://video.example.org/watch/99' });
  const video = env.createVideo({ currentTime: 200, duration: 1500, playbackRate: 1.0 });
  env.body.appendChild(video);

  const openedUrls = [];
  env.win.open = function (url) {
    openedUrls.push(url);
    return { real: true };
  };
  const anchorProto = { click() {} };

  const gestures = Core.createHold2xController({
    window: env.win,
    document: env.doc,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  const shield = Shield.createPopupShieldController({
    window: env.win,
    document: env.doc,
    anchorPrototype: anchorProto,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // Mount fullscreen button
  env.doc.dispatch('play', { target: video });
  const fsBtn = gestures._ui._getFsButton();
  assert.ok(fsBtn);

  for (let i = 0; i < 500; i++) {
    const mode = i % 5;
    const id = i + 1;

    if (mode === 0) {
      // Hold 2x while site tries to fire a pop-under on touchstart
      const t = { identifier: id, clientX: 330, clientY: 210 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], video));
      env.win.open('https://ad-spam.xyz/pop', '_blank'); // must be blocked
      env.advanceTime(360);
      assert.equal(video.playbackRate, 2.0, '2x hold must work alongside Popup Shield');
      env.win.dispatch('touchend', env.makeTouchEvent([], [t], video));
      assert.equal(video.playbackRate, 1.0);
    } else if (mode === 1) {
      // Horizontal scrub while shield scans overlays
      const before = video.currentTime;
      const t1 = { identifier: id, clientX: 160, clientY: 210 };
      const t2 = { identifier: id, clientX: 190, clientY: 210 };
      const t3 = { identifier: id, clientX: 260, clientY: 210 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
      env.win.dispatch('touchmove', env.makeTouchEvent([t2], [t2], video));
      env.win.dispatch('touchmove', env.makeTouchEvent([t3], [t3], video));
      env.win.dispatch('touchend', env.makeTouchEvent([], [t3], video));
      assert.ok(video.currentTime >= before, 'forward scrub must commit cleanly');
    } else if (mode === 2) {
      // Double-tap left rewind
      const t1 = { identifier: id * 10, clientX: 60, clientY: 210 };
      const t2 = { identifier: id * 10 + 1, clientX: 60, clientY: 210 };
      env.win.dispatch('touchstart', env.makeTouchEvent([t1], [t1], video));
      env.advanceTime(50);
      env.win.dispatch('touchend', env.makeTouchEvent([], [t1], video));
      env.advanceTime(100);
      env.win.dispatch('touchstart', env.makeTouchEvent([t2], [t2], video));
      env.advanceTime(50);
      env.win.dispatch('touchend', env.makeTouchEvent([], [t2], video));
    } else if (mode === 3) {
      // Popup Shield scan must NEVER neutralize the gesture script's fullscreen button!
      shield.neutralizeOverlaysAtPoint(360, 115);
      assert.notEqual(fsBtn.style.pointerEvents, 'none');
      env.advanceTime(1300);
      gestures.refreshFullscreenButton(video, true);
      const prevFsCount = video._fsCalls.length;
      fsBtn.dispatch('click', env.makeTouchEvent([], [], fsBtn));
      assert.equal(video._fsCalls.length, prevFsCount + 1);
    } else {
      // Verify random jitter doesn't throw
      video.currentTime = Math.floor(rng() * 1400);
    }

    env.advanceTime(700);
  }

  assert.equal(openedUrls.length, 0, 'zero ad pop-unders should escape during coexistence');
  assert.equal(gestures.getState().phase, 'idle');
  assert.equal(video.playbackRate, 1.0);

  gestures.destroy();
  shield.destroy();
});

test('SECURITY & BUNDLE E2E: blocks URL-object & protocol-relative popups and runs built .user.js bundles cleanly in VM', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  const env = createMockEnv({ href: 'https://stream.example.com/v/42' });
  const video = env.createVideo({ currentTime: 80, duration: 600, playbackRate: 1.0 });
  env.body.appendChild(video);

  const openedUrls = [];
  env.win.open = function (url) {
    openedUrls.push(String(url));
    return { real: true };
  };
  env.win.top = env.win;
  env.win.window = env.win;
  env.win.document = env.doc;
  env.win.URL = URL;
  env.win.localStorage = {
    _map: new Map(),
    getItem(k) { return this._map.get(k) ?? null; },
    setItem(k, v) { this._map.set(k, String(v)); },
  };
  env.win.GM = {
    async getValue() { return []; },
    async setValue() {},
  };

  const ctx = vm.createContext(env.win);
  const gesturesBundle = fs.readFileSync(
    path.join(__dirname, '..', 'userscript', 'hold-2x-speed.user.js'),
    'utf8'
  );
  const shieldBundle = fs.readFileSync(
    path.join(__dirname, '..', 'userscript', 'popup-shield.user.js'),
    'utf8'
  );

  // Execute BOTH actual built Userscripts in the same simulated Safari page context!
  vm.runInContext(gesturesBundle, ctx);
  vm.runInContext(shieldBundle, ctx);

  // Verify protocol-relative & URL-object pop-unders are blocked
  const t = { identifier: 1, clientX: 330, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], video));
  env.win.open('//evil-tracker.xyz/pop', '_blank');
  env.win.open(new URL('https://casino-url-obj.biz/go'), '_blank');
  assert.equal(openedUrls.length, 0, 'protocol-relative and URL-object popups must be blocked');

  // Verify 2x hold works end-to-end inside built bundle
  env.advanceTime(360);
  assert.equal(video.playbackRate, 2.0);
  env.win.dispatch('touchend', env.makeTouchEvent([], [t], video));
  assert.equal(video.playbackRate, 1.0);

  // Verify double-tap right +10s works end-to-end inside built bundle
  env.advanceTime(700);
  const dt1 = { identifier: 2, clientX: 330, clientY: 210 };
  const dt2 = { identifier: 3, clientX: 330, clientY: 210 };
  env.win.dispatch('touchstart', env.makeTouchEvent([dt1], [dt1], video));
  env.advanceTime(40);
  env.win.dispatch('touchend', env.makeTouchEvent([], [dt1], video));
  env.advanceTime(100);
  env.win.dispatch('touchstart', env.makeTouchEvent([dt2], [dt2], video));
  env.advanceTime(40);
  env.win.dispatch('touchend', env.makeTouchEvent([], [dt2], video));
  assert.equal(video.currentTime, 90);
});
