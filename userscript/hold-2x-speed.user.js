// ==UserScript==
// @name         長按 2× 加速 (Hold 2x Speed)
// @namespace    https://github.com/thlll8888/hold-2x-speed
// @version      1.0.1
// @description  在任何播放中的影片右中位置單指長按即可 2 倍速播放，放手即時恢復原速（支援 iframe 與 Shadow DOM）。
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
 * Hold 2x Speed — Core Engine
 *
 * Detects a single-finger long-hold in the right-middle zone of any actively
 * playing HTML5 <video> (including inside iframes and open Shadow DOM),
 * temporarily boosts playback speed to 2x, shows a frosted-glass "2× ▸▸" badge,
 * and cleanly restores the previous speed on release without triggering pause
 * or Safari's long-press menu.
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
    // Right-middle zone of the playing video's bounding box:
    // Horizontal: right third (65% -> 100%)
    // Vertical: middle half (25% -> 75%) to avoid top bars & bottom seekbars
    zoneMinX: 0.65,
    zoneMaxX: 1.0,
    zoneMinY: 0.25,
    zoneMaxY: 0.75,
    minVideoWidth: 80,
    minVideoHeight: 45,
    smallControlMaxPx: 60,
  });

  const BADGE_HOST_ID = '__hold2x_badge_host__';

  /**
   * Collect all <video> elements in `doc` and any nested open Shadow DOM trees.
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
   * Returns true if the given video element is currently visible and playing.
   */
  function isPlayingVisibleVideo(video, win, config) {
    if (!video || video.paused || video.ended) return false;
    // readyState >= 2 (HAVE_CURRENT_DATA) ensures actual playback frames exist;
    // allow currentTime > 0 as fallback for custom mocks/players.
    if (typeof video.readyState === 'number' && video.readyState < 2 && !(video.currentTime > 0)) {
      return false;
    }

    const rect = video.getBoundingClientRect();
    if (!rect || rect.width < config.minVideoWidth || rect.height < config.minVideoHeight) {
      return false;
    }

    // Must intersect the visible viewport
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
   * Returns true if (clientX, clientY) falls inside the right-middle trigger zone
   * of `rect`.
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
   * Returns true if the touched element is a small interactive UI control
   * (such as a compact icon button, link, or slider) that we should not hijack.
   * Large full-video overlay buttons (tap-to-pause layers) are NOT ignored.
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
   * Finds the best matching actively-playing <video> whose right-middle zone
   * contains (clientX, clientY).
   */
  function findMatchingVideo(clientX, clientY, doc, win, config) {
    const videos = collectAllVideos(doc);
    if (!videos.length) return null;

    const candidates = [];
    for (let i = 0; i < videos.length; i++) {
      const video = videos[i];
      if (!isPlayingVisibleVideo(video, win, config)) continue;
      const rect = video.getBoundingClientRect();
      if (isInTriggerZone(clientX, clientY, rect, config)) {
        candidates.push({ video, rect, area: rect.width * rect.height });
      }
    }

    if (!candidates.length) return null;
    if (candidates.length === 1) return candidates[0].video;

    // Prefer a video directly in the hit-test stack if available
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

    // Otherwise prefer the largest visible playing video (main player over PiP/preview)
    candidates.sort(function (a, b) {
      return b.area - a.area;
    });
    return candidates[0].video;
  }

  /**
   * Creates and manages the frosted-glass "2× ▸▸" pill badge inside Shadow DOM.
   */
  function createBadgeController(doc, win) {
    let host = null;
    let pill = null;
    let labelEl = null;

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
        host.id = BADGE_HOST_ID;
        host.setAttribute('aria-hidden', 'true');
        host.style.cssText = [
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
            background: rgba(16, 16, 20, 0.80);
            -webkit-backdrop-filter: blur(12px);
            backdrop-filter: blur(12px);
            border: 1px solid rgba(255, 255, 255, 0.18);
            box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
            color: #ffffff;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", sans-serif;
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
        `;

        pill = doc.createElement('div');
        pill.className = 'hold2x-pill';

        labelEl = doc.createElement('span');
        labelEl.className = 'hold2x-label';
        labelEl.textContent = '2×';

        const arrows = doc.createElement('span');
        arrows.className = 'hold2x-arrows';

        const arrow1 = doc.createElement('span');
        arrow1.className = 'hold2x-arrow';
        arrow1.textContent = '▸';

        const arrow2 = doc.createElement('span');
        arrow2.className = 'hold2x-arrow';
        arrow2.textContent = '▸';

        arrows.appendChild(arrow1);
        arrows.appendChild(arrow2);
        pill.appendChild(labelEl);
        pill.appendChild(arrows);

        container.appendChild(style);
        container.appendChild(pill);
      }

      if (host.parentNode !== mountRoot) {
        mountRoot.appendChild(host);
      }
      return true;
    }

    function show(video, rate) {
      if (!ensureMounted() || !pill) return;

      const formattedRate = Number.isInteger(rate) ? String(rate) : String(rate);
      if (labelEl) {
        labelEl.textContent = formattedRate + '×';
      }

      const rect = video && video.getBoundingClientRect ? video.getBoundingClientRect() : null;
      const vw = win.innerWidth || 390;
      const vh = win.innerHeight || 844;

      if (rect && rect.width > 0 && rect.height > 0) {
        const centerX = Math.max(60, Math.min(vw - 60, rect.left + rect.width / 2));
        const topY = Math.max(12, Math.min(vh - 48, rect.top + 16));
        pill.style.left = Math.round(centerX) + 'px';
        pill.style.top = Math.round(topY) + 'px';
      } else {
        pill.style.left = '50%';
        pill.style.top = '16px';
      }

      pill.classList.add('visible');
    }

    function hide() {
      if (pill) {
        pill.classList.remove('visible');
      }
    }

    function destroy() {
      if (host && host.parentNode) {
        host.parentNode.removeChild(host);
      }
      host = null;
      pill = null;
      labelEl = null;
    }

    return { show, hide, destroy };
  }

  /**
   * Main controller factory. Attaches touch + suppression listeners to `win`/`doc`.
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
    const badge = createBadgeController(doc, win);

    const state = {
      phase: 'idle', // 'idle' | 'pending' | 'active'
      touchId: null,
      startX: 0,
      startY: 0,
      timerId: null,
      video: null,
      originalRate: 1.0,
      suppressUntil: 0,
      internalRateChange: false,
      reapplyCount: 0,
      savedHtmlStyles: null,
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
      } catch (_) {
        // Ignore selection errors in restricted frames
      }
    }

    function unlockSelectionStyles() {
      const rootEl = doc.documentElement;
      if (!rootEl || !state.savedHtmlStyles) return;
      rootEl.style.userSelect = state.savedHtmlStyles.userSelect;
      rootEl.style.webkitUserSelect = state.savedHtmlStyles.webkitUserSelect;
      rootEl.style.webkitTouchCallout = state.savedHtmlStyles.webkitTouchCallout;
      state.savedHtmlStyles = null;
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
      if (state.phase !== 'idle') {
        deactivate(false);
      }
    }

    function onVideoRateChange() {
      if (state.phase !== 'active' || state.internalRateChange || !state.video) return;
      // Some players try to reset playbackRate mid-stream; re-enforce up to 5 times per hold.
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

    function onActiveTouchMove(e) {
      if (state.phase === 'active' && e.cancelable) {
        e.preventDefault();
      }
    }

    function activate() {
      state.timerId = null;
      if (state.phase !== 'pending' || !enabled) return;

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
      state.originalRate = prevRate;
      state.reapplyCount = 0;

      attachVideoGuards(video);
      lockSelectionStyles();
      win.addEventListener('touchmove', onActiveTouchMove, { capture: true, passive: false });

      state.internalRateChange = true;
      try {
        video.playbackRate = config.targetRate;
      } finally {
        state.internalRateChange = false;
      }

      badge.show(video, config.targetRate);
    }

    function deactivate(suppressFollowUpEvents) {
      clearPendingTimer();

      const wasActive = state.phase === 'active';
      const video = state.video;
      const rateToRestore = state.originalRate;

      state.phase = 'idle';
      state.touchId = null;
      state.video = null;
      state.reapplyCount = 0;

      if (wasActive) {
        win.removeEventListener('touchmove', onActiveTouchMove, { capture: true });
      }

      if (video) {
        detachVideoGuards(video);
        if (wasActive) {
          state.internalRateChange = true;
          try {
            video.playbackRate = rateToRestore;
          } finally {
            state.internalRateChange = false;
          }
        }
      }

      if (wasActive) {
        badge.hide();
        unlockSelectionStyles();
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

    function onTouchStart(e) {
      if (!enabled) return;

      const touches = e.touches;
      // Ignore or cancel on multi-touch (e.g. pinch-to-zoom)
      if (!touches || touches.length !== 1) {
        if (state.phase !== 'idle') {
          deactivate(false);
        }
        return;
      }

      if (state.phase !== 'idle') {
        deactivate(false);
      }

      if (isSmallInteractiveControl(e.target, config)) {
        return;
      }

      const touch = (e.changedTouches && e.changedTouches[0]) || touches[0];
      if (!touch) return;

      const video = findMatchingVideo(touch.clientX, touch.clientY, doc, win, config);
      if (!video) return;

      state.phase = 'pending';
      state.touchId = touch.identifier;
      state.startX = touch.clientX;
      state.startY = touch.clientY;
      state.video = video;
      state.timerId = setTimer(activate, config.holdDelayMs);
    }

    function onTouchMove(e) {
      if (state.phase !== 'pending') return;

      if (e.touches && e.touches.length > 1) {
        resetState();
        return;
      }

      const touch = findTrackedTouch(e.changedTouches) || findTrackedTouch(e.touches);
      if (!touch) return;

      const dx = touch.clientX - state.startX;
      const dy = touch.clientY - state.startY;
      if (Math.hypot(dx, dy) > config.moveTolerancePx) {
        resetState();
      }
    }

    function onTouchEnd(e) {
      if (state.phase === 'idle') return;

      const endedTracked = findTrackedTouch(e.changedTouches);
      const stillTouching = findTrackedTouch(e.touches);
      if (!endedTracked && stillTouching) return;

      if (state.phase === 'active') {
        deactivate(true);
        // Stop iOS Safari from synthesizing tap-to-pause click or toggling player UI
        if (e.cancelable) {
          e.preventDefault();
        }
        if (typeof e.stopImmediatePropagation === 'function') {
          e.stopImmediatePropagation();
        }
        e.stopPropagation();
      } else {
        resetState();
      }
    }

    function onTouchCancel() {
      if (state.phase !== 'idle') {
        deactivate(false);
      }
    }

    function shouldSuppressEvent() {
      return state.phase === 'active' || nowFn() < state.suppressUntil;
    }

    function onSuppressibleEvent(e) {
      if (!shouldSuppressEvent()) return;
      if (e.cancelable) {
        e.preventDefault();
      }
      if (typeof e.stopImmediatePropagation === 'function') {
        e.stopImmediatePropagation();
      }
      e.stopPropagation();
    }

    function onVisibilityOrBlur() {
      if (state.phase !== 'idle') {
        deactivate(false);
      }
    }

    function onVisibilityChange() {
      if (doc.hidden && state.phase !== 'idle') {
        deactivate(false);
      }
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

    win.addEventListener('blur', onVisibilityOrBlur);
    win.addEventListener('pagehide', onVisibilityOrBlur);
    doc.addEventListener('visibilitychange', onVisibilityChange);

    function setEnabled(nextEnabled) {
      enabled = Boolean(nextEnabled);
      if (!enabled && state.phase !== 'idle') {
        deactivate(false);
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
      };
    }

    function destroy() {
      deactivate(false);
      badge.destroy();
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
      win.removeEventListener('blur', onVisibilityOrBlur);
      win.removeEventListener('pagehide', onVisibilityOrBlur);
      doc.removeEventListener('visibilitychange', onVisibilityChange);
    }

    return {
      setEnabled,
      isEnabled,
      getState,
      destroy,
    };
  }

  /**
   * Normalizes hostnames so "www.YouTube.com" and "youtube.com" match cleanly,
   * while keeping distinct subdomains (like m.youtube.com vs music.youtube.com)
   * or matching exact lowercase hostnames consistently.
   */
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
    BADGE_HOST_ID,
    collectAllVideos,
    isPlayingVisibleVideo,
    isInTriggerZone,
    isSmallInteractiveControl,
    findMatchingVideo,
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

  // Sync async GM.getValue storage (used by Userscripts Safari on iOS/iPadOS)
  readDisabledSitesAsync()
    .then((list) => {
      controller.setEnabled(isEnabledForList(list));
    })
    .catch(() => {});

  // Notify embedded iframes when top page toggles site state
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

  // Register a one-click toggle inside Stay / Tampermonkey menu on the top page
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
      ? '停用此網站的長按 2×（' + frameHost + '）'
      : '重新啟用此網站的長按 2×（' + frameHost + '）';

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
