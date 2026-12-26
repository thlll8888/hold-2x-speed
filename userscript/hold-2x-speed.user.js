// ==UserScript==
// @name         睇片手勢神器：長按 2×＋滑動進度條＋雙擊 10 秒＋原生全螢幕
// @namespace    https://github.com/thlll8888/hold-2x-speed
// @version      2.0.2
// @description  在任何播放中影片：右中長按 2× 加速、左右滑動拉進度條、左右雙擊倒退/快轉 10 秒、右上角一鍵切換蘋果原生全螢幕（支援 iframe 與 Shadow DOM）。
// @match        *://*/*
// @run-at       document-start
// @inject-into  content
// @updateURL    https://raw.githubusercontent.com/thlll8888/hold-2x-speed/main/userscript/hold-2x-speed.user.js
// @downloadURL  https://raw.githubusercontent.com/thlll8888/hold-2x-speed/main/userscript/hold-2x-speed.user.js
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_unregisterMenuCommand
// ==/UserScript==

(function () {
  'use strict';

  if (window.__hold2xUserscriptInitialized) return;
  window.__hold2xUserscriptInitialized = true;

/**
 * Hold 2x Speed & Video Gestures — Core Engine (v2.0)
 *
 * Features for any HTML5 <video> (including iframes & open Shadow DOM):
 *  1. Right-middle single-finger long-hold (350ms) -> 2x speed, restore on release
 *  2. Middle-band horizontal swipe -> smooth time scrub with HUD preview (commits on release)
 *  3. Left / Right double-tap (with rapid tap chaining) -> -10s / +10s seek
 *  4. Compact top-right native fullscreen button -> triggers iOS/iPadOS webkitEnterFullscreen()
 *
 * Designed for zero gesture conflicts, zero stuck playback rates, and zero scroll lag.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.Hold2xCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_CONFIG = Object.freeze({
    targetRate: 2.0,
    holdDelayMs: 350,
    moveTolerancePx: 12,
    suppressAfterReleaseMs: 600,
    suppressAfterDoubleTapMs: 380,
    // Right-middle hold zone (65%..100% X, 25%..75% Y)
    zoneMinX: 0.65,
    zoneMaxX: 1.0,
    zoneMinY: 0.25,
    zoneMaxY: 0.75,
    // Middle vertical band for horizontal scrub & double-tap (avoids top bars & bottom seekbars)
    middleBandMinY: 0.15,
    middleBandMaxY: 0.85,
    // Double-tap left/right zones (center 35%..65% stays untouched for native play/pause)
    doubleTapLeftMaxX: 0.35,
    doubleTapRightMinX: 0.65,
    doubleTapMaxDelayMs: 300,
    doubleTapMaxTapDurationMs: 260,
    doubleTapMaxDistancePx: 44,
    doubleTapChainWindowMs: 650,
    doubleTapStepSeconds: 10,
    // Horizontal scrub thresholds & sensitivity
    scrubActivationDxPx: 16,
    scrubHorizontalRatio: 1.4,
    verticalScrollCancelDyPx: 14,
    scrubMinFullWidthSeconds: 30,
    scrubMaxFullWidthSeconds: 180,
    scrubDurationRatio: 0.25,
    // Video size & interactive control filters
    minVideoWidth: 80,
    minVideoHeight: 45,
    minFullscreenBtnVideoWidth: 180,
    minFullscreenBtnVideoHeight: 100,
    smallControlMaxPx: 60,
    enableNativeFullscreenButton: true,
  });

  const UI_HOST_ID = '__hold2x_ui_host__';
  // Keep legacy export alias for backwards compatibility with existing tests
  const BADGE_HOST_ID = UI_HOST_ID;

  function clamp(value, min, max) {
    if (!isFinite(value)) return min;
    return Math.max(min, Math.min(max, value));
  }

  function formatTime(seconds) {
    const safe = Math.max(0, Math.floor(isFinite(seconds) ? seconds : 0));
    const hrs = Math.floor(safe / 3600);
    const mins = Math.floor((safe % 3600) / 60);
    const secs = safe % 60;
    const mm = hrs > 0 ? String(mins).padStart(2, '0') : String(mins);
    const ss = String(secs).padStart(2, '0');
    return hrs > 0 ? hrs + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  /**
   * Collect all <video> elements in `rootNode` and any nested open Shadow DOM trees.
   */
  function collectAllVideos(rootNode, visited) {
    const videos = [];
    if (!rootNode) return videos;
    const seen = visited || new WeakSet();
    if (seen.has(rootNode)) return videos;
    seen.add(rootNode);

    const directVideos = rootNode.querySelectorAll ? rootNode.querySelectorAll('video') : [];
    for (let i = 0; i < directVideos.length; i++) {
      videos.push(directVideos[i]);
    }

    const allNodes = rootNode.querySelectorAll ? rootNode.querySelectorAll('*') : [];
    for (let i = 0; i < allNodes.length; i++) {
      const el = allNodes[i];
      if (el && el.shadowRoot) {
        const nested = collectAllVideos(el.shadowRoot, seen);
        for (let j = 0; j < nested.length; j++) {
          videos.push(nested[j]);
        }
      }
    }

    return videos;
  }

  /**
   * Returns true if the video is visible in the viewport and loaded enough to interact with.
   */
  function isVisibleVideo(video, win, config) {
    if (!video) return false;
    if (
      typeof video.readyState === 'number' &&
      video.readyState < 1 &&
      !(video.currentTime > 0)
    ) {
      return false;
    }

    const rect = video.getBoundingClientRect ? video.getBoundingClientRect() : null;
    if (!rect || rect.width < config.minVideoWidth || rect.height < config.minVideoHeight) {
      return false;
    }

    const vw = win.innerWidth || 0;
    const vh = win.innerHeight || 0;
    if (vw > 0 && vh > 0) {
      if (rect.right <= 0 || rect.left >= vw || rect.bottom <= 0 || rect.top >= vh) {
        return false;
      }
    }

    if (typeof win.getComputedStyle === 'function') {
      const style = win.getComputedStyle(video);
      if (style) {
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return false;
        }
      }
    }

    return true;
  }

  /**
   * Returns true if the given video element is currently visible and actively playing.
   */
  function isPlayingVisibleVideo(video, win, config) {
    if (!video || video.paused || video.ended) return false;
    if (
      typeof video.readyState === 'number' &&
      video.readyState < 2 &&
      !(video.currentTime > 0)
    ) {
      return false;
    }
    return isVisibleVideo(video, win, config);
  }

  /**
   * Returns true if the video has a finite, positive duration (excludes live streams).
   */
  function isSeekableVideo(video) {
    if (!video) return false;
    return typeof video.duration === 'number' && isFinite(video.duration) && video.duration > 0;
  }

  /**
   * Returns true if (clientX, clientY) falls inside the right-middle 2x hold trigger zone.
   */
  function isInTriggerZone(clientX, clientY, rect, config) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const relX = (clientX - rect.left) / rect.width;
    const relY = (clientY - rect.top) / rect.height;
    return (
      relX >= config.zoneMinX &&
      relX <= config.zoneMaxX &&
      relY >= config.zoneMinY &&
      relY <= config.zoneMaxY
    );
  }

  /**
   * Returns true if (clientX, clientY) is inside the video's middle vertical band.
   */
  function isInMiddleBand(clientX, clientY, rect, config) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    const relX = (clientX - rect.left) / rect.width;
    const relY = (clientY - rect.top) / rect.height;
    return (
      relX >= 0 &&
      relX <= 1 &&
      relY >= config.middleBandMinY &&
      relY <= config.middleBandMaxY
    );
  }

  /**
   * Returns 'left', 'right', or null for double-tap ±10s zones.
   */
  function getDoubleTapSide(clientX, clientY, rect, config) {
    if (!isInMiddleBand(clientX, clientY, rect, config)) return null;
    const relX = (clientX - rect.left) / rect.width;
    if (relX <= config.doubleTapLeftMaxX) return 'left';
    if (relX >= config.doubleTapRightMinX) return 'right';
    return null;
  }

  /**
   * Returns true if the touched element belongs to our own floating UI.
   */
  function isOwnUiTarget(target) {
    if (!target) return false;
    if (target.id === UI_HOST_ID) return true;
    if (typeof target.closest === 'function') {
      if (target.closest('#' + UI_HOST_ID) || target.closest('[data-hold2x-ui="1"]')) {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns true if the touched element is a small interactive UI control
   * (such as a compact icon button, link, or slider) that we should not hijack.
   */
  function isSmallInteractiveControl(target, config) {
    if (!target || typeof target.closest !== 'function') return false;
    const interactive = target.closest('button, a, input, select, textarea, [role="slider"]');
    if (!interactive) return false;
    if (interactive.tagName === 'VIDEO') return false;

    const tag = interactive.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      return true;
    }
    if (interactive.getAttribute && interactive.getAttribute('role') === 'slider') {
      return true;
    }

    const rect = interactive.getBoundingClientRect ? interactive.getBoundingClientRect() : null;
    if (!rect) return false;
    return rect.width <= config.smallControlMaxPx && rect.height <= config.smallControlMaxPx;
  }

  /**
   * Finds the best visible <video> whose bounding box contains (clientX, clientY).
   */
  function findVideoAtPoint(clientX, clientY, doc, win, config) {
    const videos = collectAllVideos(doc);
    if (!videos.length) return null;

    const candidates = [];
    for (let i = 0; i < videos.length; i++) {
      const video = videos[i];
      if (!isVisibleVideo(video, win, config)) continue;
      const rect = video.getBoundingClientRect();
      if (
        clientX >= rect.left &&
        clientX <= rect.right &&
        clientY >= rect.top &&
        clientY <= rect.bottom
      ) {
        const playingBonus = !video.paused && !video.ended ? 1 : 0;
        candidates.push({ video, rect, area: rect.width * rect.height, playingBonus });
      }
    }

    if (!candidates.length) return null;
    if (candidates.length === 1) return candidates[0].video;

    if (typeof doc.elementsFromPoint === 'function') {
      const stack = doc.elementsFromPoint(clientX, clientY) || [];
      for (let i = 0; i < stack.length; i++) {
        const hit = stack[i];
        for (let j = 0; j < candidates.length; j++) {
          if (candidates[j].video === hit) {
            return candidates[j].video;
          }
        }
      }
    }

    candidates.sort(function (a, b) {
      if (b.playingBonus !== a.playingBonus) return b.playingBonus - a.playingBonus;
      return b.area - a.area;
    });
    return candidates[0].video;
  }

  /**
   * Backwards-compatible helper: finds an actively playing <video> whose right-middle
   * zone contains (clientX, clientY).
   */
  function findMatchingVideo(clientX, clientY, doc, win, config) {
    const video = findVideoAtPoint(clientX, clientY, doc, win, config);
    if (!video || !isPlayingVisibleVideo(video, win, config)) return null;
    const rect = video.getBoundingClientRect();
    return isInTriggerZone(clientX, clientY, rect, config) ? video : null;
  }

  /**
   * Triggers native iOS/iPadOS fullscreen safely, preventing WebKit crashes and reloads:
   * - Never invokes webkitEnterFullscreen() on unready, empty, or unsupported videos.
   * - Never re-enters if already displaying fullscreen.
   */
  function triggerNativeFullscreen(video) {
    if (!video) return { ok: false, reason: 'no_video' };
    if (video.isConnected === false) return { ok: false, reason: 'detached' };
    if (video.webkitDisplayingFullscreen) return { ok: true, method: 'already_fullscreen' };

    try {
      if (typeof video.webkitEnterFullscreen === 'function') {
        // On iOS Safari, calling webkitEnterFullscreen() when webkitSupportsFullscreen is false
        // or before a video frame is decoded (readyState < 2 / videoWidth === 0) can crash WebKit
        // and cause Safari to reload the page.
        if (video.webkitSupportsFullscreen === false) {
          return { ok: false, reason: 'unsupported' };
        }
        if (typeof video.readyState === 'number' && video.readyState < 2 && !(video.currentTime > 0)) {
          return { ok: false, reason: 'not_ready' };
        }
        if (typeof video.videoWidth === 'number' && video.videoWidth === 0 && typeof video.videoHeight === 'number' && video.videoHeight === 0) {
          return { ok: false, reason: 'no_video_track' };
        }
        video.webkitEnterFullscreen();
        return { ok: true, method: 'webkitEnterFullscreen' };
      }
      if (typeof video.webkitRequestFullscreen === 'function') {
        video.webkitRequestFullscreen();
        return { ok: true, method: 'webkitRequestFullscreen' };
      }
      if (typeof video.requestFullscreen === 'function') {
        const res = video.requestFullscreen();
        if (res && typeof res.catch === 'function') {
          res.catch(function () {});
        }
        return { ok: true, method: 'requestFullscreen' };
      }
      return { ok: false, reason: 'unsupported' };
    } catch (err) {
      return { ok: false, reason: 'error', error: err };
    }
  }

  /**
   * Creates and manages all floating Shadow DOM HUD elements:
   *  - "2× ▸▸" speed pill
   *  - Center horizontal scrub preview HUD (+15 秒 / 05:24 / 24:10 + bar)
   *  - Left / Right double-tap ±10s seek badge
   *  - Compact top-right native fullscreen button (⤢)
   *  - Temporary toast message
   */
  function createUiController(doc, win, config, timers) {
    let host = null;
    let speedPill = null;
    let speedLabel = null;
    let scrubHud = null;
    let scrubDeltaEl = null;
    let scrubTimeEl = null;
    let scrubFillEl = null;
    let seekBadge = null;
    let seekBadgeText = null;
    let fsBtn = null;
    let toastEl = null;

    let seekBadgeTimer = null;
    let toastTimer = null;
    let fsIdleTimer = null;
    let fsTargetVideo = null;

    function getMountRoot() {
      return (
        doc.fullscreenElement ||
        doc.webkitFullscreenElement ||
        doc.documentElement ||
        doc.body
      );
    }

    function ensureMounted() {
      const mountRoot = getMountRoot();
      if (!mountRoot) return false;

      if (!host) {
        host = doc.createElement('div');
        host.id = UI_HOST_ID;
        host.setAttribute('data-hold2x-ui', '1');
        host.setAttribute('aria-hidden', 'true');
        host.style.cssText =
          [
            'position: fixed',
            'inset: 0',
            'pointer-events: none',
            'z-index: 2147483647',
            'margin: 0',
            'padding: 0',
            'border: 0',
            'background: transparent',
          ].join(' !important; ') + ' !important;';

        const container =
          typeof host.attachShadow === 'function'
            ? host.attachShadow({ mode: 'open' })
            : host;

        const style = doc.createElement('style');
        style.textContent = `
          * { box-sizing: border-box; }
          .hold2x-pill {
            position: fixed;
            left: 50%;
            top: 16px;
            transform: translateX(-50%) scale(0.92);
            display: inline-flex;
            align-items: center;
            gap: 5px;
            padding: 6px 14px;
            border-radius: 999px;
            background: rgba(16, 16, 20, 0.82);
            -webkit-backdrop-filter: blur(12px);
            backdrop-filter: blur(12px);
            border: 1px solid rgba(255, 255, 255, 0.18);
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
            color: #ffffff;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", sans-serif;
            font-size: 14px;
            font-weight: 700;
            letter-spacing: 0.02em;
            line-height: 1.2;
            white-space: nowrap;
            opacity: 0;
            transition: opacity 140ms ease, transform 140ms ease;
            pointer-events: none;
            -webkit-user-select: none;
            user-select: none;
          }
          .hold2x-pill.visible {
            opacity: 1;
            transform: translateX(-50%) scale(1);
          }
          .hold2x-arrows {
            display: inline-flex;
            align-items: center;
            gap: 1px;
            font-size: 13px;
          }
          .hold2x-arrow {
            display: inline-block;
            opacity: 0.35;
            animation: hold2xPulse 0.7s infinite ease-in-out;
          }
          .hold2x-arrow:nth-child(2) {
            animation-delay: 0.2s;
          }
          @keyframes hold2xPulse {
            0%, 100% { opacity: 0.3; transform: translateX(0); }
            50% { opacity: 1; transform: translateX(1.5px); }
          }

          .hold2x-scrub {
            position: fixed;
            left: 50%;
            top: 50%;
            transform: translate(-50%, -50%) scale(0.94);
            min-width: 158px;
            padding: 10px 16px 12px;
            border-radius: 14px;
            background: rgba(16, 16, 20, 0.84);
            -webkit-backdrop-filter: blur(14px);
            backdrop-filter: blur(14px);
            border: 1px solid rgba(255, 255, 255, 0.18);
            box-shadow: 0 8px 26px rgba(0, 0, 0, 0.42);
            color: #ffffff;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", sans-serif;
            text-align: center;
            opacity: 0;
            transition: opacity 120ms ease, transform 120ms ease;
            pointer-events: none;
            -webkit-user-select: none;
            user-select: none;
          }
          .hold2x-scrub.visible {
            opacity: 1;
            transform: translate(-50%, -50%) scale(1);
          }
          .hold2x-scrub-delta {
            font-size: 16px;
            font-weight: 700;
            line-height: 1.25;
            color: #7cc0ff;
          }
          .hold2x-scrub-time {
            margin-top: 3px;
            font-size: 13px;
            font-weight: 600;
            font-variant-numeric: tabular-nums;
            color: rgba(255, 255, 255, 0.92);
          }
          .hold2x-scrub-track {
            margin-top: 8px;
            width: 100%;
            height: 4px;
            border-radius: 999px;
            background: rgba(255, 255, 255, 0.22);
            overflow: hidden;
          }
          .hold2x-scrub-fill {
            height: 100%;
            width: 0%;
            border-radius: 999px;
            background: #0a84ff;
          }

          .hold2x-seek-badge {
            position: fixed;
            transform: translate(-50%, -50%) scale(0.9);
            padding: 8px 14px;
            border-radius: 999px;
            background: rgba(16, 16, 20, 0.80);
            -webkit-backdrop-filter: blur(10px);
            backdrop-filter: blur(10px);
            border: 1px solid rgba(255, 255, 255, 0.16);
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
            color: #ffffff;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", sans-serif;
            font-size: 14px;
            font-weight: 700;
            white-space: nowrap;
            opacity: 0;
            transition: opacity 140ms ease, transform 140ms ease;
            pointer-events: none;
            -webkit-user-select: none;
            user-select: none;
          }
          .hold2x-seek-badge.visible {
            opacity: 1;
            transform: translate(-50%, -50%) scale(1);
          }

          .hold2x-fs-btn {
            position: fixed;
            display: none;
            align-items: center;
            justify-content: center;
            width: 34px;
            height: 34px;
            border-radius: 10px;
            border: 1px solid rgba(255, 255, 255, 0.24);
            background: rgba(18, 18, 24, 0.82);
            color: #ffffff;
            font-size: 16px;
            font-weight: 700;
            line-height: 1;
            padding: 0;
            cursor: pointer;
            pointer-events: auto;
            touch-action: manipulation;
            opacity: 0.42;
            transition: opacity 180ms ease, transform 120ms ease;
            -webkit-tap-highlight-color: transparent;
            -webkit-user-select: none;
            user-select: none;
            box-shadow: 0 2px 10px rgba(0, 0, 0, 0.28);
          }
          .hold2x-fs-btn.active {
            opacity: 0.94;
          }
          .hold2x-fs-btn:active {
            transform: scale(0.92);
          }

          .hold2x-toast {
            position: fixed;
            left: 50%;
            bottom: 24px;
            transform: translateX(-50%) translateY(8px);
            padding: 8px 14px;
            border-radius: 999px;
            background: rgba(16, 16, 20, 0.88);
            border: 1px solid rgba(255, 255, 255, 0.16);
            color: #ffffff;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", sans-serif;
            font-size: 13px;
            font-weight: 600;
            white-space: nowrap;
            opacity: 0;
            transition: opacity 160ms ease, transform 160ms ease;
            pointer-events: none;
          }
          .hold2x-toast.visible {
            opacity: 1;
            transform: translateX(-50%) translateY(0);
          }
        `;

        // 1. Speed pill ("2× ▸▸")
        speedPill = doc.createElement('div');
        speedPill.className = 'hold2x-pill';
        speedLabel = doc.createElement('span');
        speedLabel.className = 'hold2x-label';
        speedLabel.textContent = '2×';
        const arrows = doc.createElement('span');
        arrows.className = 'hold2x-arrows';
        const a1 = doc.createElement('span');
        a1.className = 'hold2x-arrow';
        a1.textContent = '▸';
        const a2 = doc.createElement('span');
        a2.className = 'hold2x-arrow';
        a2.textContent = '▸';
        arrows.appendChild(a1);
        arrows.appendChild(a2);
        speedPill.appendChild(speedLabel);
        speedPill.appendChild(arrows);

        // 2. Scrub preview HUD
        scrubHud = doc.createElement('div');
        scrubHud.className = 'hold2x-scrub';
        scrubDeltaEl = doc.createElement('div');
        scrubDeltaEl.className = 'hold2x-scrub-delta';
        scrubTimeEl = doc.createElement('div');
        scrubTimeEl.className = 'hold2x-scrub-time';
        const scrubTrack = doc.createElement('div');
        scrubTrack.className = 'hold2x-scrub-track';
        scrubFillEl = doc.createElement('div');
        scrubFillEl.className = 'hold2x-scrub-fill';
        scrubTrack.appendChild(scrubFillEl);
        scrubHud.appendChild(scrubDeltaEl);
        scrubHud.appendChild(scrubTimeEl);
        scrubHud.appendChild(scrubTrack);

        // 3. Double-tap seek badge
        seekBadge = doc.createElement('div');
        seekBadge.className = 'hold2x-seek-badge';
        seekBadgeText = doc.createElement('span');
        seekBadge.appendChild(seekBadgeText);

        // 4. Native fullscreen button
        fsBtn = doc.createElement('button');
        fsBtn.type = 'button';
        fsBtn.className = 'hold2x-fs-btn';
        fsBtn.setAttribute('data-hold2x-ui', '1');
        fsBtn.setAttribute('title', '切換系統原生全螢幕');
        fsBtn.setAttribute('aria-label', '切換系統原生全螢幕');
        fsBtn.textContent = '⤢';

        let lastFsTriggerAt = -Infinity;

        function handleFsClick(e) {
          if (e) {
            if (e.cancelable) e.preventDefault();
            e.stopPropagation();
            if (typeof e.stopImmediatePropagation === 'function') {
              e.stopImmediatePropagation();
            }
          }
          const now = timers.now ? timers.now() : Date.now();
          // Strict 1200ms cooldown prevents double-firing webkitEnterFullscreen() (which crashes iOS Safari)
          if (now - lastFsTriggerAt < 1200) return;
          lastFsTriggerAt = now;

          const target = fsTargetVideo;
          if (!target) return;

          // Hide all floating overlays BEFORE invoking AVPlayer fullscreen transition
          hideSpeed();
          hideScrub();
          hideFullscreenButton();

          const res = triggerNativeFullscreen(target);
          if (!res.ok) {
            if (res.reason === 'not_ready') {
              showToast('影片載入中，請先播放再切換全螢幕');
            } else {
              showToast('此影片唔支援系統全螢幕，可用左右滑動拉進度條');
            }
          }
        }

        // Prevent touchstart from triggering video gestures; ONLY trigger fullscreen on single `click`
        // (Apple officially requires click/user-gesture and avoids double-firing touchend + click!)
        fsBtn.addEventListener('touchstart', function (e) {
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === 'function') {
            e.stopImmediatePropagation();
          }
        });
        fsBtn.addEventListener('click', handleFsClick);

        // 5. Toast
        toastEl = doc.createElement('div');
        toastEl.className = 'hold2x-toast';

        container.appendChild(style);
        container.appendChild(speedPill);
        container.appendChild(scrubHud);
        container.appendChild(seekBadge);
        container.appendChild(fsBtn);
        container.appendChild(toastEl);
      }

      if (host.parentNode !== mountRoot) {
        mountRoot.appendChild(host);
      }
      return true;
    }

    function showSpeed(video, rate) {
      if (!ensureMounted() || !speedPill) return;
      if (speedLabel) {
        speedLabel.textContent = String(rate) + '×';
      }
      const rect = video && video.getBoundingClientRect ? video.getBoundingClientRect() : null;
      const vw = win.innerWidth || 390;
      const vh = win.innerHeight || 844;

      if (rect && rect.width > 0 && rect.height > 0) {
        const centerX = clamp(rect.left + rect.width / 2, 60, Math.max(60, vw - 60));
        const topY = clamp(rect.top + 16, 12, Math.max(12, vh - 48));
        speedPill.style.left = Math.round(centerX) + 'px';
        speedPill.style.top = Math.round(topY) + 'px';
      } else {
        speedPill.style.left = '50%';
        speedPill.style.top = '16px';
      }
      speedPill.classList.add('visible');
    }

    function hideSpeed() {
      if (speedPill) speedPill.classList.remove('visible');
    }

    function showScrub(video, deltaSeconds, targetTime, duration) {
      if (!ensureMounted() || !scrubHud) return;
      const roundedDelta = Math.round(deltaSeconds);
      const sign = roundedDelta >= 0 ? '+' : '-';
      scrubDeltaEl.textContent = sign + Math.abs(roundedDelta) + ' 秒';
      scrubTimeEl.textContent = formatTime(targetTime) + ' / ' + formatTime(duration);
      const pct = duration > 0 ? clamp((targetTime / duration) * 100, 0, 100) : 0;
      scrubFillEl.style.width = pct.toFixed(1) + '%';

      const rect = video && video.getBoundingClientRect ? video.getBoundingClientRect() : null;
      const vw = win.innerWidth || 390;
      const vh = win.innerHeight || 844;
      if (rect && rect.width > 0 && rect.height > 0) {
        const cx = clamp(rect.left + rect.width / 2, 90, Math.max(90, vw - 90));
        const cy = clamp(rect.top + rect.height / 2, 60, Math.max(60, vh - 60));
        scrubHud.style.left = Math.round(cx) + 'px';
        scrubHud.style.top = Math.round(cy) + 'px';
      } else {
        scrubHud.style.left = '50%';
        scrubHud.style.top = '50%';
      }

      scrubHud.classList.add('visible');
    }

    function hideScrub() {
      if (scrubHud) scrubHud.classList.remove('visible');
    }

    function showDoubleTapSeek(video, side, totalSeconds) {
      if (!ensureMounted() || !seekBadge) return;
      const absSec = Math.abs(Math.round(totalSeconds));
      seekBadgeText.textContent =
        side === 'left' ? '◂◂ ' + absSec + ' 秒' : absSec + ' 秒 ▸▸';

      const rect = video && video.getBoundingClientRect ? video.getBoundingClientRect() : null;
      const vw = win.innerWidth || 390;
      const vh = win.innerHeight || 844;
      if (rect && rect.width > 0 && rect.height > 0) {
        const xRatio = side === 'left' ? 0.22 : 0.78;
        const cx = clamp(rect.left + rect.width * xRatio, 56, Math.max(56, vw - 56));
        const cy = clamp(rect.top + rect.height * 0.5, 40, Math.max(40, vh - 40));
        seekBadge.style.left = Math.round(cx) + 'px';
        seekBadge.style.top = Math.round(cy) + 'px';
      } else {
        seekBadge.style.left = side === 'left' ? '25%' : '75%';
        seekBadge.style.top = '50%';
      }

      seekBadge.classList.add('visible');
      if (seekBadgeTimer !== null) {
        timers.clearTimeout(seekBadgeTimer);
      }
      seekBadgeTimer = timers.setTimeout(function () {
        seekBadgeTimer = null;
        if (seekBadge) seekBadge.classList.remove('visible');
      }, 650);
    }

    function updateFullscreenButton(video, brighten) {
      if (!config.enableNativeFullscreenButton) {
        hideFullscreenButton();
        return;
      }
      if (
        !video ||
        doc.fullscreenElement ||
        doc.webkitFullscreenElement ||
        video.webkitDisplayingFullscreen ||
        video.webkitSupportsFullscreen === false ||
        !isVisibleVideo(video, win, config)
      ) {
        hideFullscreenButton();
        return;
      }

      // Only show the native fullscreen button once the video actually has playable media
      if (typeof video.readyState === 'number' && video.readyState < 2 && !(video.currentTime > 0)) {
        hideFullscreenButton();
        return;
      }

      const rect = video.getBoundingClientRect();
      if (
        rect.width < config.minFullscreenBtnVideoWidth ||
        rect.height < config.minFullscreenBtnVideoHeight
      ) {
        hideFullscreenButton();
        return;
      }

      const vw = win.innerWidth || 390;
      const vh = win.innerHeight || 844;
      const btnLeft = rect.right - 42;
      const btnTop = rect.top + 8;

      // If the video's top-right corner has scrolled out of the visible viewport,
      // hide the button cleanly instead of pinning/clamping it to the screen edge!
      if (
        btnTop < 2 ||
        btnTop + 34 > vh - 2 ||
        btnLeft < 2 ||
        btnLeft + 34 > vw - 2
      ) {
        hideFullscreenButton();
        return;
      }

      if (!ensureMounted() || !fsBtn) return;

      fsTargetVideo = video;
      fsBtn.style.left = Math.round(btnLeft) + 'px';
      fsBtn.style.top = Math.round(btnTop) + 'px';
      fsBtn.style.display = 'inline-flex';

      if (brighten) {
        fsBtn.classList.add('active');
        if (fsIdleTimer !== null) timers.clearTimeout(fsIdleTimer);
        fsIdleTimer = timers.setTimeout(function () {
          fsIdleTimer = null;
          if (fsBtn) fsBtn.classList.remove('active');
        }, 2500);
      }
    }

    function hideFullscreenButton() {
      fsTargetVideo = null;
      if (fsIdleTimer !== null) {
        timers.clearTimeout(fsIdleTimer);
        fsIdleTimer = null;
      }
      if (fsBtn) {
        fsBtn.style.display = 'none';
        fsBtn.classList.remove('active');
      }
    }

    function showToast(message) {
      if (!ensureMounted() || !toastEl) return;
      toastEl.textContent = message;
      toastEl.classList.add('visible');
      if (toastTimer !== null) timers.clearTimeout(toastTimer);
      toastTimer = timers.setTimeout(function () {
        toastTimer = null;
        if (toastEl) toastEl.classList.remove('visible');
      }, 2000);
    }

    function destroy() {
      if (seekBadgeTimer !== null) timers.clearTimeout(seekBadgeTimer);
      if (toastTimer !== null) timers.clearTimeout(toastTimer);
      if (fsIdleTimer !== null) timers.clearTimeout(fsIdleTimer);
      seekBadgeTimer = null;
      toastTimer = null;
      fsIdleTimer = null;
      fsTargetVideo = null;
      if (host && host.parentNode) {
        host.parentNode.removeChild(host);
      }
      host = null;
      speedPill = null;
      speedLabel = null;
      scrubHud = null;
      scrubDeltaEl = null;
      scrubTimeEl = null;
      scrubFillEl = null;
      seekBadge = null;
      seekBadgeText = null;
      fsBtn = null;
      toastEl = null;
    }

    return {
      showSpeed,
      hideSpeed,
      showScrub,
      hideScrub,
      showDoubleTapSeek,
      updateFullscreenButton,
      hideFullscreenButton,
      showToast,
      destroy,
      _getFsButton: function () { return fsBtn; },
    };
  }

  /**
   * Main controller factory.
   */
  function createHold2xController(options) {
    const opts = options || {};
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const config = Object.assign({}, DEFAULT_CONFIG, opts.config || {});
    const nowFn = opts.now || function () { return Date.now(); };
    const setTimer = opts.setTimeout || function (fn, ms) { return win.setTimeout(fn, ms); };
    const clearTimer = opts.clearTimeout || function (id) { return win.clearTimeout(id); };

    if (!win || !doc) {
      throw new Error('Hold2xCore requires window and document');
    }

    let enabled = opts.enabled !== false;
    let nativeFullscreenActive = false;
    const ui = createUiController(doc, win, config, {
      setTimeout: setTimer,
      clearTimeout: clearTimer,
      now: nowFn,
    });

    const state = {
      phase: 'idle', // 'idle' | 'pending' | 'active' (2x hold) | 'scrubbing'
      touchId: null,
      startX: 0,
      startY: 0,
      startTime: 0,
      movedBeyondTap: false,
      timerId: null,
      video: null,
      videoRect: null,
      canHold2x: false,
      canScrub: false,
      doubleTapSide: null,
      // 2x hold state
      originalRate: 1.0,
      internalRateChange: false,
      reapplyCount: 0,
      // Scrub state
      scrubStartX: 0,
      scrubStartTime: 0,
      scrubDuration: 0,
      scrubTargetTime: 0,
      scrubDeltaSeconds: 0,
      // Double-tap state
      lastTap: null, // { time, x, y, side, video }
      tapChain: {
        active: false,
        video: null,
        side: null,
        totalSeconds: 0,
        lastTime: 0,
        resetTimer: null,
      },
      // Event suppression & DOM lock state
      suppressUntil: 0,
      scrollLocked: false,
      savedHtmlStyles: null,
      // Tracked video for native fullscreen button
      lastActiveVideo: null,
      fsSyncTimer: null,
    };

    function lockSelectionStyles() {
      const rootEl = doc.documentElement;
      if (!rootEl || state.savedHtmlStyles) return;
      state.savedHtmlStyles = {
        userSelect: rootEl.style.userSelect,
        webkitUserSelect: rootEl.style.webkitUserSelect,
        webkitTouchCallout: rootEl.style.webkitTouchCallout,
      };
      rootEl.style.userSelect = 'none';
      rootEl.style.webkitUserSelect = 'none';
      rootEl.style.webkitTouchCallout = 'none';

      try {
        if (typeof win.getSelection === 'function') {
          const sel = win.getSelection();
          if (sel && typeof sel.removeAllRanges === 'function') {
            sel.removeAllRanges();
          }
        }
      } catch (_) {}
    }

    function unlockSelectionStyles() {
      const rootEl = doc.documentElement;
      if (!rootEl || !state.savedHtmlStyles) return;
      rootEl.style.userSelect = state.savedHtmlStyles.userSelect;
      rootEl.style.webkitUserSelect = state.savedHtmlStyles.webkitUserSelect;
      rootEl.style.webkitTouchCallout = state.savedHtmlStyles.webkitTouchCallout;
      state.savedHtmlStyles = null;
    }

    function lockScroll() {
      if (state.scrollLocked) return;
      state.scrollLocked = true;
      win.addEventListener('touchmove', onActiveTouchMove, { capture: true, passive: false });
    }

    function unlockScroll() {
      if (!state.scrollLocked) return;
      state.scrollLocked = false;
      win.removeEventListener('touchmove', onActiveTouchMove, { capture: true });
    }

    function onActiveTouchMove(e) {
      if ((state.phase === 'active' || state.phase === 'scrubbing') && e.cancelable) {
        e.preventDefault();
      }
    }

    function detachVideoGuards(video) {
      if (!video || typeof video.removeEventListener !== 'function') return;
      video.removeEventListener('pause', onVideoEndedOrPaused);
      video.removeEventListener('ended', onVideoEndedOrPaused);
      video.removeEventListener('ratechange', onVideoRateChange);
    }

    function attachVideoGuards(video) {
      if (!video || typeof video.addEventListener !== 'function') return;
      video.addEventListener('pause', onVideoEndedOrPaused);
      video.addEventListener('ended', onVideoEndedOrPaused);
      video.addEventListener('ratechange', onVideoRateChange);
    }

    function onVideoEndedOrPaused() {
      if (state.phase === 'active' || state.phase === 'pending') {
        deactivate(false);
      }
    }

    function onVideoRateChange() {
      if (state.phase !== 'active' || state.internalRateChange || !state.video) return;
      if (state.video.playbackRate !== config.targetRate && state.reapplyCount < 5) {
        state.reapplyCount += 1;
        state.internalRateChange = true;
        try {
          state.video.playbackRate = config.targetRate;
        } finally {
          state.internalRateChange = false;
        }
      }
    }

    function clearPendingTimer() {
      if (state.timerId !== null) {
        clearTimer(state.timerId);
        state.timerId = null;
      }
    }

    function resetTapChain() {
      if (state.tapChain.resetTimer !== null) {
        clearTimer(state.tapChain.resetTimer);
        state.tapChain.resetTimer = null;
      }
      state.tapChain.active = false;
      state.tapChain.video = null;
      state.tapChain.side = null;
      state.tapChain.totalSeconds = 0;
      state.tapChain.lastTime = 0;
    }

    function activateHold2x() {
      state.timerId = null;
      if (state.phase !== 'pending' || !enabled || !state.canHold2x) return;

      const video = state.video;
      if (!video || !isPlayingVisibleVideo(video, win, config)) {
        resetState();
        return;
      }

      const prevRate =
        typeof video.playbackRate === 'number' &&
        isFinite(video.playbackRate) &&
        video.playbackRate > 0
          ? video.playbackRate
          : 1.0;

      state.phase = 'active';
      state.lastTap = null;
      state.originalRate = prevRate;
      state.reapplyCount = 0;

      attachVideoGuards(video);
      lockSelectionStyles();
      lockScroll();

      state.internalRateChange = true;
      try {
        video.playbackRate = config.targetRate;
      } finally {
        state.internalRateChange = false;
      }

      ui.showSpeed(video, config.targetRate);
    }

    function startScrubbing(touch) {
      clearPendingTimer();
      const video = state.video;
      if (!video || !isSeekableVideo(video)) {
        resetState();
        return;
      }

      state.phase = 'scrubbing';
      state.lastTap = null;
      state.scrubStartX = touch.clientX;
      state.scrubStartTime = clamp(video.currentTime || 0, 0, video.duration);
      state.scrubDuration = video.duration;
      state.scrubTargetTime = state.scrubStartTime;
      state.scrubDeltaSeconds = 0;

      lockSelectionStyles();
      lockScroll();
      ui.showScrub(video, 0, state.scrubTargetTime, state.scrubDuration);
    }

    function updateScrubbing(touch) {
      const video = state.video;
      if (!video || !isSeekableVideo(video)) {
        deactivate(false);
        return;
      }

      const duration = video.duration;
      const rectWidth =
        state.videoRect && state.videoRect.width > 0 ? state.videoRect.width : win.innerWidth || 390;
      const fullWidthSeconds = clamp(
        duration * config.scrubDurationRatio,
        config.scrubMinFullWidthSeconds,
        config.scrubMaxFullWidthSeconds
      );
      const dx = touch.clientX - state.scrubStartX;
      const rawDelta = (dx / Math.max(200, rectWidth)) * fullWidthSeconds;
      const targetTime = clamp(state.scrubStartTime + rawDelta, 0, duration);

      state.scrubDuration = duration;
      state.scrubTargetTime = targetTime;
      state.scrubDeltaSeconds = targetTime - state.scrubStartTime;

      ui.showScrub(video, state.scrubDeltaSeconds, targetTime, duration);
    }

    function deactivate(suppressFollowUpEvents, commitScrub) {
      clearPendingTimer();

      const prevPhase = state.phase;
      const video = state.video;
      const rateToRestore = state.originalRate;
      const scrubTarget = state.scrubTargetTime;

      state.phase = 'idle';
      state.touchId = null;
      state.video = null;
      state.videoRect = null;
      state.canHold2x = false;
      state.canScrub = false;
      state.doubleTapSide = null;
      state.movedBeyondTap = false;
      state.reapplyCount = 0;

      if (prevPhase === 'active') {
        unlockScroll();
        if (video) {
          detachVideoGuards(video);
          state.internalRateChange = true;
          try {
            video.playbackRate = rateToRestore;
          } finally {
            state.internalRateChange = false;
          }
        }
        ui.hideSpeed();
        unlockSelectionStyles();
        if (suppressFollowUpEvents) {
          state.suppressUntil = nowFn() + config.suppressAfterReleaseMs;
        }
      } else if (prevPhase === 'scrubbing') {
        unlockScroll();
        ui.hideScrub();
        unlockSelectionStyles();
        if (commitScrub && video && isSeekableVideo(video)) {
          try {
            video.currentTime = clamp(scrubTarget, 0, video.duration);
          } catch (_) {}
        }
        if (suppressFollowUpEvents) {
          state.suppressUntil = nowFn() + config.suppressAfterReleaseMs;
        }
      }
    }

    function resetState() {
      clearPendingTimer();
      state.phase = 'idle';
      state.touchId = null;
      state.video = null;
      state.videoRect = null;
      state.canHold2x = false;
      state.canScrub = false;
      state.doubleTapSide = null;
      state.movedBeyondTap = false;
      state.reapplyCount = 0;
    }

    function findTrackedTouch(touchList) {
      if (!touchList || state.touchId === null) return null;
      for (let i = 0; i < touchList.length; i++) {
        if (touchList[i].identifier === state.touchId) {
          return touchList[i];
        }
      }
      return null;
    }

    function executeDoubleTapSeek(video, side) {
      if (!video || !isSeekableVideo(video)) return false;
      const step = side === 'right' ? config.doubleTapStepSeconds : -config.doubleTapStepSeconds;
      const nextTime = clamp((video.currentTime || 0) + step, 0, video.duration);
      try {
        video.currentTime = nextTime;
      } catch (_) {
        return false;
      }

      const now = nowFn();
      if (
        state.tapChain.active &&
        state.tapChain.video === video &&
        state.tapChain.side === side &&
        now - state.tapChain.lastTime <= config.doubleTapChainWindowMs
      ) {
        state.tapChain.totalSeconds += step;
      } else {
        state.tapChain.active = true;
        state.tapChain.video = video;
        state.tapChain.side = side;
        state.tapChain.totalSeconds = step;
      }
      state.tapChain.lastTime = now;

      if (state.tapChain.resetTimer !== null) {
        clearTimer(state.tapChain.resetTimer);
      }
      state.tapChain.resetTimer = setTimer(resetTapChain, config.doubleTapChainWindowMs);

      ui.showDoubleTapSeek(video, side, state.tapChain.totalSeconds);
      return true;
    }

    function refreshFullscreenButton(preferredVideo, brighten) {
      if (!enabled || !config.enableNativeFullscreenButton || nativeFullscreenActive) {
        ui.hideFullscreenButton();
        return;
      }

      let target = preferredVideo || state.lastActiveVideo;
      if (target && !isVisibleVideo(target, win, config)) {
        target = null;
      }
      if (!target) {
        const videos = collectAllVideos(doc);
        for (let i = 0; i < videos.length; i++) {
          if (isPlayingVisibleVideo(videos[i], win, config)) {
            target = videos[i];
            break;
          }
        }
      }

      if (target) {
        state.lastActiveVideo = target;
        ui.updateFullscreenButton(target, Boolean(brighten));
      } else {
        ui.hideFullscreenButton();
      }
    }

    function scheduleFullscreenSync(hideImmediately) {
      if (hideImmediately) {
        ui.hideFullscreenButton();
      }
      if (state.fsSyncTimer !== null) {
        clearTimer(state.fsSyncTimer);
      }
      state.fsSyncTimer = setTimer(function () {
        state.fsSyncTimer = null;
        refreshFullscreenButton(null, false);
      }, 180);
    }

    function onScrollOrResize() {
      scheduleFullscreenSync(true);
    }

    function onTouchStart(e) {
      if (!enabled) return;
      if (isOwnUiTarget(e.target)) return;

      const touches = e.touches;
      // Ignore or cancel on multi-touch (e.g. pinch-to-zoom)
      if (!touches || touches.length !== 1) {
        if (state.phase !== 'idle') {
          deactivate(false, false);
        }
        return;
      }

      if (state.phase !== 'idle') {
        deactivate(false, false);
      }

      if (isSmallInteractiveControl(e.target, config)) {
        return;
      }

      const touch = (e.changedTouches && e.changedTouches[0]) || touches[0];
      if (!touch) return;

      const video = findVideoAtPoint(touch.clientX, touch.clientY, doc, win, config);
      if (!video) return;

      const rect = video.getBoundingClientRect();
      const playing = isPlayingVisibleVideo(video, win, config);
      const seekable = isSeekableVideo(video);

      const canHold2x = playing && isInTriggerZone(touch.clientX, touch.clientY, rect, config);
      const canScrub = seekable && isInMiddleBand(touch.clientX, touch.clientY, rect, config);
      const doubleTapSide = seekable
        ? getDoubleTapSide(touch.clientX, touch.clientY, rect, config)
        : null;

      // Update native fullscreen button when user touches a video
      refreshFullscreenButton(video, true);

      if (!canHold2x && !canScrub && !doubleTapSide) {
        return;
      }

      state.phase = 'pending';
      state.touchId = touch.identifier;
      state.startX = touch.clientX;
      state.startY = touch.clientY;
      state.startTime = nowFn();
      state.movedBeyondTap = false;
      state.video = video;
      state.videoRect = rect;
      state.canHold2x = canHold2x;
      state.canScrub = canScrub;
      state.doubleTapSide = doubleTapSide;

      if (canHold2x) {
        state.timerId = setTimer(activateHold2x, config.holdDelayMs);
      }
    }

    function onTouchMove(e) {
      if (state.phase === 'idle') return;

      if (e.touches && e.touches.length > 1) {
        deactivate(false, false);
        return;
      }

      const touch = findTrackedTouch(e.changedTouches) || findTrackedTouch(e.touches);
      if (!touch) return;

      if (state.phase === 'scrubbing') {
        updateScrubbing(touch);
        return;
      }

      if (state.phase !== 'pending') return;

      const dx = touch.clientX - state.startX;
      const dy = touch.clientY - state.startY;
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);
      const dist = Math.hypot(dx, dy);

      if (dist > config.moveTolerancePx) {
        state.movedBeyondTap = true;
        clearPendingTimer();
      }

      // Preserve native vertical page scrolling
      if (absDy >= config.verticalScrollCancelDyPx && absDy >= absDx * 0.9) {
        resetState();
        return;
      }

      // Enter horizontal time scrubbing when swipe is clearly horizontal
      if (
        state.canScrub &&
        absDx >= config.scrubActivationDxPx &&
        absDx > absDy * config.scrubHorizontalRatio
      ) {
        startScrubbing(touch);
      }
    }

    function onTouchEnd(e) {
      if (state.phase === 'idle') return;

      const endedTracked = findTrackedTouch(e.changedTouches);
      const stillTouching = findTrackedTouch(e.touches);
      if (!endedTracked && stillTouching) return;

      if (state.phase === 'active') {
        deactivate(true, false);
        if (e.cancelable) e.preventDefault();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        e.stopPropagation();
        return;
      }

      if (state.phase === 'scrubbing') {
        deactivate(true, true);
        if (e.cancelable) e.preventDefault();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        e.stopPropagation();
        return;
      }

      // Phase === 'pending': check for double-tap (or rapid tap chain) ±10s seek
      const now = nowFn();
      const tapDuration = now - state.startTime;
      const isQuickTap = !state.movedBeyondTap && tapDuration <= config.doubleTapMaxTapDurationMs;
      const video = state.video;
      const side = state.doubleTapSide;
      const tapX = state.startX;
      const tapY = state.startY;

      resetState();

      if (!isQuickTap || !video || !side) {
        return;
      }

      const inChain =
        state.tapChain.active &&
        state.tapChain.video === video &&
        state.tapChain.side === side &&
        now - state.tapChain.lastTime <= config.doubleTapChainWindowMs;

      const matchesLastTap =
        state.lastTap &&
        state.lastTap.video === video &&
        state.lastTap.side === side &&
        now - state.lastTap.time <= config.doubleTapMaxDelayMs &&
        Math.hypot(tapX - state.lastTap.x, tapY - state.lastTap.y) <=
          config.doubleTapMaxDistancePx;

      if (inChain || matchesLastTap) {
        state.lastTap = null;
        if (executeDoubleTapSeek(video, side)) {
          state.suppressUntil = now + config.suppressAfterDoubleTapMs;
          if (e.cancelable) e.preventDefault();
          if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          e.stopPropagation();
        }
      } else {
        state.lastTap = { time: now, x: tapX, y: tapY, side: side, video: video };
      }
    }

    function onTouchCancel() {
      if (state.phase !== 'idle') {
        deactivate(false, false);
      }
    }

    function shouldSuppressEvent() {
      return (
        state.phase === 'active' ||
        state.phase === 'scrubbing' ||
        nowFn() < state.suppressUntil
      );
    }

    function onSuppressibleEvent(e) {
      if (isOwnUiTarget(e.target)) return;
      if (!shouldSuppressEvent()) return;
      if (e.cancelable) e.preventDefault();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      e.stopPropagation();
    }

    function onVisibilityOrBlur() {
      if (state.phase !== 'idle') {
        deactivate(false, false);
      }
    }

    function onVisibilityChange() {
      if (doc.hidden && state.phase !== 'idle') {
        deactivate(false, false);
      }
    }

    function onDocumentPlay(e) {
      if (!enabled) return;
      const target = e && e.target;
      if (target && target.tagName === 'VIDEO') {
        refreshFullscreenButton(target, true);
      }
    }

    function onFullscreenChange() {
      refreshFullscreenButton(null, false);
    }

    function onWebkitBeginFullscreen() {
      nativeFullscreenActive = true;
      if (state.phase !== 'idle') deactivate(false, false);
      ui.hideFullscreenButton();
    }

    function onWebkitEndFullscreen() {
      nativeFullscreenActive = false;
      scheduleFullscreenSync(false);
    }

    // Attach listeners in capture phase so we run before player overlays
    win.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    win.addEventListener('touchmove', onTouchMove, { capture: true, passive: true });
    win.addEventListener('touchend', onTouchEnd, { capture: true, passive: false });
    win.addEventListener('touchcancel', onTouchCancel, { capture: true, passive: true });

    win.addEventListener('contextmenu', onSuppressibleEvent, { capture: true });
    win.addEventListener('click', onSuppressibleEvent, { capture: true });
    win.addEventListener('dblclick', onSuppressibleEvent, { capture: true });
    win.addEventListener('mouseup', onSuppressibleEvent, { capture: true });
    win.addEventListener('pointerup', onSuppressibleEvent, { capture: true });
    doc.addEventListener('selectstart', onSuppressibleEvent, { capture: true });

    doc.addEventListener('play', onDocumentPlay, true);
    doc.addEventListener('fullscreenchange', onFullscreenChange);
    doc.addEventListener('webkitfullscreenchange', onFullscreenChange);
    doc.addEventListener('webkitbeginfullscreen', onWebkitBeginFullscreen, true);
    doc.addEventListener('webkitendfullscreen', onWebkitEndFullscreen, true);
    // Capture-phase scroll catches BOTH window scrolling and inner scrollable containers
    win.addEventListener('scroll', onScrollOrResize, { capture: true, passive: true });
    win.addEventListener('resize', onScrollOrResize, { passive: true });
    if (win.visualViewport && typeof win.visualViewport.addEventListener === 'function') {
      win.visualViewport.addEventListener('scroll', onScrollOrResize, { passive: true });
      win.visualViewport.addEventListener('resize', onScrollOrResize, { passive: true });
    }

    win.addEventListener('blur', onVisibilityOrBlur);
    win.addEventListener('pagehide', onVisibilityOrBlur);
    doc.addEventListener('visibilitychange', onVisibilityChange);

    function setEnabled(nextEnabled) {
      enabled = Boolean(nextEnabled);
      if (!enabled) {
        if (state.phase !== 'idle') deactivate(false, false);
        resetTapChain();
        state.lastTap = null;
        ui.hideFullscreenButton();
      } else {
        refreshFullscreenButton(null, false);
      }
    }

    function isEnabled() {
      return enabled;
    }

    function getState() {
      return {
        phase: state.phase,
        enabled: enabled,
        activeVideo: state.video,
        originalRate: state.originalRate,
        scrubTargetTime: state.scrubTargetTime,
        scrollLocked: state.scrollLocked,
        selectionLocked: Boolean(state.savedHtmlStyles),
        tapChainTotal: state.tapChain.totalSeconds,
      };
    }

    function destroy() {
      deactivate(false, false);
      resetTapChain();
      if (state.fsSyncTimer !== null) {
        clearTimer(state.fsSyncTimer);
        state.fsSyncTimer = null;
      }
      ui.destroy();
      win.removeEventListener('touchstart', onTouchStart, { capture: true });
      win.removeEventListener('touchmove', onTouchMove, { capture: true });
      win.removeEventListener('touchend', onTouchEnd, { capture: true });
      win.removeEventListener('touchcancel', onTouchCancel, { capture: true });
      win.removeEventListener('contextmenu', onSuppressibleEvent, { capture: true });
      win.removeEventListener('click', onSuppressibleEvent, { capture: true });
      win.removeEventListener('dblclick', onSuppressibleEvent, { capture: true });
      win.removeEventListener('mouseup', onSuppressibleEvent, { capture: true });
      win.removeEventListener('pointerup', onSuppressibleEvent, { capture: true });
      doc.removeEventListener('selectstart', onSuppressibleEvent, { capture: true });
      doc.removeEventListener('play', onDocumentPlay, true);
      doc.removeEventListener('fullscreenchange', onFullscreenChange);
      doc.removeEventListener('webkitfullscreenchange', onFullscreenChange);
      doc.removeEventListener('webkitbeginfullscreen', onWebkitBeginFullscreen, true);
      doc.removeEventListener('webkitendfullscreen', onWebkitEndFullscreen, true);
      win.removeEventListener('scroll', onScrollOrResize, { capture: true });
      win.removeEventListener('resize', onScrollOrResize);
      if (win.visualViewport && typeof win.visualViewport.removeEventListener === 'function') {
        win.visualViewport.removeEventListener('scroll', onScrollOrResize);
        win.visualViewport.removeEventListener('resize', onScrollOrResize);
      }
      win.removeEventListener('blur', onVisibilityOrBlur);
      win.removeEventListener('pagehide', onVisibilityOrBlur);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
    }

    return {
      setEnabled,
      isEnabled,
      getState,
      refreshFullscreenButton,
      destroy,
      _ui: ui,
    };
  }

  function normalizeHostname(hostname) {
    if (!hostname || typeof hostname !== 'string') return '';
    return hostname.trim().toLowerCase().replace(/^www\./, '');
  }

  function extractHostname(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      return normalizeHostname(new URL(url).hostname);
    } catch (_) {
      return '';
    }
  }

  return {
    DEFAULT_CONFIG,
    UI_HOST_ID,
    BADGE_HOST_ID,
    clamp,
    formatTime,
    collectAllVideos,
    isVisibleVideo,
    isPlayingVisibleVideo,
    isSeekableVideo,
    isInTriggerZone,
    isInMiddleBand,
    getDoubleTapSide,
    isSmallInteractiveControl,
    findVideoAtPoint,
    findMatchingVideo,
    triggerNativeFullscreen,
    createHold2xController,
    normalizeHostname,
    extractHostname,
  };
});

  const Core = window.Hold2xCore;
  if (!Core) return;

  const STORAGE_KEY = 'hold2x_disabled_sites_v1';
  const isTopFrame = window.top === window;
  const frameHost = Core.normalizeHostname(window.location.hostname || '');
  const topHost = isTopFrame
    ? frameHost
    : Core.extractHostname(document.referrer || '');

  function parseSiteList(raw) {
    if (Array.isArray(raw)) return raw;
    if (typeof raw === 'string' && raw.trim()) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      } catch (_) {}
    }
    return [];
  }

  function readDisabledSitesSync() {
    try {
      if (typeof GM_getValue === 'function') {
        return parseSiteList(GM_getValue(STORAGE_KEY, []));
      }
    } catch (_) {}
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) return parseSiteList(raw);
    } catch (_) {}
    return [];
  }

  async function readDisabledSitesAsync() {
    try {
      if (typeof GM !== 'undefined' && GM && typeof GM.getValue === 'function') {
        const stored = await GM.getValue(STORAGE_KEY, []);
        return parseSiteList(stored);
      }
    } catch (_) {}
    return readDisabledSitesSync();
  }

  async function writeDisabledSites(list) {
    const clean = Array.from(new Set(list)).sort();
    try {
      if (typeof GM !== 'undefined' && GM && typeof GM.setValue === 'function') {
        await GM.setValue(STORAGE_KEY, clean);
      }
    } catch (_) {}
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(STORAGE_KEY, clean);
      }
    } catch (_) {}
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch (_) {}
    return clean;
  }

  function isEnabledForList(list) {
    const disabledSet = new Set(list);
    if (topHost && disabledSet.has(topHost)) return false;
    if (frameHost && disabledSet.has(frameHost)) return false;
    return true;
  }

  const controller = Core.createHold2xController({
    window,
    document,
    enabled: isEnabledForList(readDisabledSitesSync()),
  });

  readDisabledSitesAsync()
    .then((list) => {
      controller.setEnabled(isEnabledForList(list));
    })
    .catch(() => {});

  window.addEventListener('message', (event) => {
    const data = event && event.data;
    if (!data || data.__hold2x !== true || data.type !== 'SITE_TOGGLED') return;
    controller.setEnabled(Boolean(data.enabled));
  });

  function broadcastToIframes(enabled) {
    try {
      const frames = document.querySelectorAll('iframe');
      for (let i = 0; i < frames.length; i++) {
        try {
          frames[i].contentWindow.postMessage(
            { __hold2x: true, type: 'SITE_TOGGLED', enabled },
            '*'
          );
        } catch (_) {}
      }
    } catch (_) {}
  }

  let menuCommandId = null;

  async function refreshMenu() {
    if (!isTopFrame || !frameHost || typeof GM_registerMenuCommand !== 'function') return;

    if (menuCommandId !== null && typeof GM_unregisterMenuCommand === 'function') {
      try {
        GM_unregisterMenuCommand(menuCommandId);
      } catch (_) {}
    }

    const currentList = await readDisabledSitesAsync();
    const currentlyEnabled = isEnabledForList(currentList);
    const label = currentlyEnabled
      ? '停用此網站的睇片手勢（' + frameHost + '）'
      : '重新啟用此網站的睇片手勢（' + frameHost + '）';

    menuCommandId = GM_registerMenuCommand(label, async () => {
      const list = new Set(await readDisabledSitesAsync());
      const nextEnabled = !currentlyEnabled;
      if (nextEnabled) {
        list.delete(frameHost);
      } else {
        list.add(frameHost);
      }
      await writeDisabledSites(Array.from(list));
      controller.setEnabled(nextEnabled);
      broadcastToIframes(nextEnabled);
      refreshMenu();
    });
  }

  refreshMenu();
})();
