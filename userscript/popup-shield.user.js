// ==UserScript==
// @name         防亂跳廣告頁護盾 (Video Popup Shield)
// @namespace    https://github.com/thlll8888/hold-2x-speed
// @version      1.0.0
// @description  睇片時攔截偷偷彈出的陌生廣告分頁與影片上方透明誤觸層，不觸發網站反 AdBlock 封鎖，並附「仍要開啟」防誤殺提示。
// @match        *://*/*
// @run-at       document-start
// @inject-into  auto
// @updateURL    https://raw.githubusercontent.com/thlll8888/hold-2x-speed/main/userscript/popup-shield.user.js
// @downloadURL  https://raw.githubusercontent.com/thlll8888/hold-2x-speed/main/userscript/popup-shield.user.js
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  if (window.__popupShieldUserscriptInitialized) return;
  window.__popupShieldUserscriptInitialized = true;

/**
 * Popup & Click-Hijack Shield — Core Engine (v1.0)
 *
 * Protects video viewing on iOS / iPadOS Safari WITHOUT blocking ad network requests
 * (so it does not trigger website Anti-AdBlock walls):
 *  1. Intercepts surprise cross-site window.open() pop-unders (including 2-step about:blank
 *     redirects) and returns a convincing dummy window proxy to fool anti-popup checks.
 *  2. Blocks programmatic / detached cross-site <a target="_blank">.click() redirects.
 *  3. Blocks cross-site click-hijack anchors overlaid on top of <video> players.
 *  4. Non-destructively neutralizes invisible transparent click-stealing overlays over videos
 *     (sets pointer-events: none instead of removing DOM nodes).
 *  5. Always shows a non-intrusive bottom toast with a 1-tap "仍要開啟" fallback so
 *     legitimate links are never permanently lost.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.PopupShieldCore = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const DEFAULT_CONFIG = Object.freeze({
    videoAlertWindowMs: 2500,
    videoPaddingPx: 24,
    toastDurationMs: 4000,
    minVideoWidth: 80,
    minVideoHeight: 45,
    overlayMinOverlapRatio: 0.4,
    overlayFixedMinZIndex: 1000,
    overlayAbsoluteMinZIndex: 9999,
    maxMeaningfulTextLen: 3,
  });

  const PLAYER_CLASS_PATTERN = /\b(vjs-|plyr|dplayer|art-|jw-|ytp-|bpx-|bilibili|html5-video|shaka-|xgplayer|video-js|player-mask|control)/i;

  const SHIELD_UI_HOST_ID = '__popshield_ui_host__';

  const MULTI_PART_TLDS = new Set([
    'co.uk', 'org.uk', 'gov.uk', 'ac.uk',
    'com.hk', 'org.hk', 'edu.hk', 'gov.hk',
    'com.tw', 'org.tw', 'edu.tw', 'gov.tw',
    'co.jp', 'ne.jp', 'or.jp', 'go.jp',
    'com.cn', 'net.cn', 'org.cn', 'gov.cn',
    'com.au', 'net.au', 'org.au',
    'co.kr', 'or.kr',
    'com.sg', 'com.my', 'com.br', 'co.nz', 'co.in',
  ]);

  const TRUSTED_EXTERNAL_DOMAINS = new Set([
    'google.com',
    'apple.com',
    'icloud.com',
    'microsoft.com',
    'live.com',
    'microsoftonline.com',
    'github.com',
    'paypal.com',
    'stripe.com',
    'auth0.com',
    'okta.com',
    'facebook.com',
    'twitter.com',
    'x.com',
    'discord.com',
  ]);

  function isIpAddress(hostname) {
    return /^(\d{1,3}\.){3}\d{1,3}$/.test(hostname) || hostname.includes(':');
  }

  function getRegistrableDomain(hostname) {
    if (!hostname || typeof hostname !== 'string') return '';
    const clean = hostname.trim().toLowerCase().replace(/\.$/, '');
    if (!clean) return '';
    if (clean === 'localhost' || isIpAddress(clean)) return clean;

    const parts = clean.split('.');
    if (parts.length <= 2) return clean;

    const lastTwo = parts.slice(-2).join('.');
    if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
      return parts.slice(-3).join('.');
    }
    return lastTwo;
  }

  function parseUrlSafe(rawUrl, baseHref) {
    if (rawUrl === null || rawUrl === undefined) return null;
    const str = typeof rawUrl === 'string' ? rawUrl : String(rawUrl);
    const trimmed = str.trim();
    if (!trimmed) return null;
    try {
      return new URL(trimmed, baseHref || 'https://example.invalid/');
    } catch (_) {
      return null;
    }
  }

  function isHttpUrl(parsed) {
    return Boolean(parsed && (parsed.protocol === 'http:' || parsed.protocol === 'https:'));
  }

  function isSameSiteUrl(targetUrl, pageHref) {
    const target = parseUrlSafe(targetUrl, pageHref);
    const current = parseUrlSafe(pageHref);
    if (!target || !current) return true;
    if (!isHttpUrl(target)) return true;
    return getRegistrableDomain(target.hostname) === getRegistrableDomain(current.hostname);
  }

  function isTrustedExternalUrl(targetUrl, pageHref) {
    const target = parseUrlSafe(targetUrl, pageHref);
    if (!target || !isHttpUrl(target)) return false;
    const domain = getRegistrableDomain(target.hostname);
    return TRUSTED_EXTERNAL_DOMAINS.has(domain);
  }

  function isBlankOrEmptyUrl(rawUrl) {
    if (rawUrl === undefined || rawUrl === null) return true;
    const trimmed = String(rawUrl).trim().toLowerCase();
    return trimmed === '' || trimmed === 'about:blank' || trimmed === 'javascript:void(0)' || trimmed === 'javascript:;';
  }

  function collectAllVideos(rootNode, visited) {
    const videos = [];
    if (!rootNode) return videos;
    const seen = visited || new WeakSet();
    if (seen.has(rootNode)) return videos;
    seen.add(rootNode);

    const direct = rootNode.querySelectorAll ? rootNode.querySelectorAll('video') : [];
    for (let i = 0; i < direct.length; i++) videos.push(direct[i]);

    const all = rootNode.querySelectorAll ? rootNode.querySelectorAll('*') : [];
    for (let i = 0; i < all.length; i++) {
      if (all[i] && all[i].shadowRoot) {
        const nested = collectAllVideos(all[i].shadowRoot, seen);
        for (let j = 0; j < nested.length; j++) videos.push(nested[j]);
      }
    }
    return videos;
  }

  function getVisibleVideos(doc, win, config) {
    const videos = collectAllVideos(doc);
    const visible = [];
    const vw = win.innerWidth || 0;
    const vh = win.innerHeight || 0;

    for (let i = 0; i < videos.length; i++) {
      const v = videos[i];
      const rect = v && v.getBoundingClientRect ? v.getBoundingClientRect() : null;
      if (!rect || rect.width < config.minVideoWidth || rect.height < config.minVideoHeight) {
        continue;
      }
      if (vw > 0 && vh > 0) {
        if (rect.right <= 0 || rect.left >= vw || rect.bottom <= 0 || rect.top >= vh) {
          continue;
        }
      }
      if (typeof win.getComputedStyle === 'function') {
        const st = win.getComputedStyle(v);
        if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) {
          continue;
        }
      }
      visible.push({ video: v, rect });
    }
    return visible;
  }

  function rectOverlapRatio(a, b) {
    if (!a || !b || b.width <= 0 || b.height <= 0) return 0;
    const left = Math.max(a.left, b.left);
    const right = Math.min(a.right, b.right);
    const top = Math.max(a.top, b.top);
    const bottom = Math.min(a.bottom, b.bottom);
    if (right <= left || bottom <= top) return 0;
    const interArea = (right - left) * (bottom - top);
    const videoArea = b.width * b.height;
    return videoArea > 0 ? interArea / videoArea : 0;
  }

  function pointNearRect(x, y, rect, pad) {
    if (!rect) return false;
    return (
      x >= rect.left - pad &&
      x <= rect.right + pad &&
      y >= rect.top - pad &&
      y <= rect.bottom + pad
    );
  }

  function isOwnOrCompanionUi(el) {
    if (!el) return false;
    if (el.id === SHIELD_UI_HOST_ID || el.id === '__hold2x_ui_host__') return true;
    if (typeof el.closest === 'function') {
      if (
        el.closest('#' + SHIELD_UI_HOST_ID) ||
        el.closest('[data-popshield-ui="1"]') ||
        el.closest('#__hold2x_ui_host__') ||
        el.closest('[data-hold2x-ui="1"]')
      ) {
        return true;
      }
    }
    return false;
  }

  function hasTransparentBackground(style) {
    if (!style) return true;
    const bg = (style.backgroundColor || '').trim().toLowerCase();
    const bgImg = (style.backgroundImage || '').trim().toLowerCase();
    const noColor =
      !bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)' || /rgba\([^)]*,\s*0(\.0+)?\s*\)/.test(bg);
    const noImg = !bgImg || bgImg === 'none';
    return noColor && noImg;
  }

  /**
   * Determines whether `el` is an invisible click-hijack overlay covering `video`.
   * Strict safety guards ensure we NEVER neutralize video wrappers, subtitles, or controls.
   */
  function isClickHijackOverlay(el, video, videoRect, win, pageHref, config) {
    if (!el || !video || el === video) return false;
    if (isOwnOrCompanionUi(el)) return false;

    // Never neutralize document roots or ancestors containing the video itself
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'HTML' || tag === 'BODY' || tag === 'VIDEO') return false;
    if (typeof el.contains === 'function' && el.contains(video)) return false;

    // Never neutralize elements containing player controls or visible media/subtitles
    if (typeof el.querySelector === 'function') {
      if (el.querySelector('video, button, input, select, textarea, [role="slider"]')) {
        return false;
      }
    }

    const text = (el.textContent || '').replace(/\s+/g, '').trim();
    if (text.length > config.maxMeaningfulTextLen) {
      return false;
    }

    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!rect || rect.width < 60 || rect.height < 50) return false;

    const overlap = rectOverlapRatio(rect, videoRect);
    if (overlap < config.overlayMinOverlapRatio) return false;

    const style = typeof win.getComputedStyle === 'function' ? win.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.pointerEvents === 'none')) {
      return false;
    }

    // Case 1: Cross-site <a> covering a large portion of the video
    if (tag === 'A' && el.href) {
      if (!isSameSiteUrl(el.href, pageHref) && !isTrustedExternalUrl(el.href, pageHref)) {
        return true;
      }
    }

    // Case 2: Very high-z-index invisible / empty overlay positioned on top of the video
    if (style) {
      const pos = style.position;
      const z = parseInt(style.zIndex, 10);
      const classAndId = String(el.className || '') + ' ' + String(el.id || '');
      if (PLAYER_CLASS_PATTERN.test(classAndId)) {
        return false;
      }

      const highFixed = pos === 'fixed' && !isNaN(z) && z >= config.overlayFixedMinZIndex;
      const highAbsolute = pos === 'absolute' && !isNaN(z) && z >= config.overlayAbsoluteMinZIndex;
      const isInvisible =
        style.opacity === '0' ||
        (hasTransparentBackground(style) &&
          !(typeof el.querySelector === 'function' && el.querySelector('img, svg, canvas')));

      if ((highFixed || highAbsolute) && isInvisible) {
        return true;
      }
    }

    return false;
  }

  /**
   * Creates a convincing fake Window object returned when window.open() is blocked.
   * Tricks anti-popup-blocker scripts that check `if (!w || w.closed)` while trapping
   * 2-step redirects (`w.location.href = 'https://spam.xyz'`).
   */
  function createDummyWindow(onRedirectUrl) {
    let closed = false;
    let currentHref = 'about:blank';

    function reportUrl(nextUrl) {
      if (nextUrl && typeof nextUrl === 'string') {
        currentHref = nextUrl;
        if (typeof onRedirectUrl === 'function') {
          onRedirectUrl(nextUrl);
        }
      }
    }

    const dummyLocation = {
      get href() {
        return currentHref;
      },
      set href(val) {
        reportUrl(val);
      },
      assign(val) {
        reportUrl(val);
      },
      replace(val) {
        reportUrl(val);
      },
      toString() {
        return currentHref;
      },
    };

    const dummyDoc = {
      open() {},
      write() {},
      writeln() {},
      close() {},
      location: dummyLocation,
    };

    return {
      get closed() {
        return closed;
      },
      get location() {
        return dummyLocation;
      },
      set location(val) {
        reportUrl(val);
      },
      document: dummyDoc,
      focus() {},
      blur() {},
      postMessage() {},
      close() {
        closed = true;
      },
    };
  }

  /**
   * Compact Shadow DOM toast showing blocked popup with a 1-tap "仍要開啟" fallback.
   */
  function createToastController(doc, win, config, timers, onAllowOpen) {
    let host = null;
    let bar = null;
    let textEl = null;
    let openBtn = null;
    let hideTimer = null;
    let lastBlockedUrl = '';
    let blockedCount = 0;

    function ensureMounted() {
      const mountRoot =
        doc.fullscreenElement ||
        doc.webkitFullscreenElement ||
        doc.documentElement ||
        doc.body;
      if (!mountRoot) return false;

      if (!host) {
        host = doc.createElement('div');
        host.id = SHIELD_UI_HOST_ID;
        host.setAttribute('data-popshield-ui', '1');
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
          .popshield-toast {
            position: fixed;
            left: 50%;
            bottom: 22px;
            transform: translateX(-50%) translateY(12px);
            display: inline-flex;
            align-items: center;
            gap: 10px;
            max-width: calc(100vw - 28px);
            padding: 8px 12px 8px 14px;
            border-radius: 999px;
            background: rgba(18, 20, 26, 0.88);
            -webkit-backdrop-filter: blur(12px);
            backdrop-filter: blur(12px);
            border: 1px solid rgba(255, 255, 255, 0.16);
            box-shadow: 0 6px 22px rgba(0, 0, 0, 0.38);
            color: #ffffff;
            font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang TC", sans-serif;
            font-size: 13px;
            font-weight: 600;
            opacity: 0;
            pointer-events: none;
            transition: opacity 160ms ease, transform 160ms ease;
            -webkit-user-select: none;
            user-select: none;
          }
          .popshield-toast.visible {
            opacity: 1;
            transform: translateX(-50%) translateY(0);
            pointer-events: auto;
          }
          .popshield-text {
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
          }
          .popshield-open-btn {
            flex-shrink: 0;
            border: none;
            border-radius: 999px;
            padding: 4px 10px;
            background: rgba(10, 132, 255, 0.28);
            color: #7cc0ff;
            font-size: 12px;
            font-weight: 700;
            cursor: pointer;
            touch-action: manipulation;
          }
        `;

        bar = doc.createElement('div');
        bar.className = 'popshield-toast';
        bar.setAttribute('data-popshield-ui', '1');

        textEl = doc.createElement('span');
        textEl.className = 'popshield-text';

        openBtn = doc.createElement('button');
        openBtn.type = 'button';
        openBtn.className = 'popshield-open-btn';
        openBtn.setAttribute('data-popshield-ui', '1');
        openBtn.textContent = '仍要開啟';
        openBtn.addEventListener('click', function (e) {
          e.preventDefault();
          e.stopPropagation();
          if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          const url = lastBlockedUrl;
          hide();
          if (url && typeof onAllowOpen === 'function') {
            onAllowOpen(url);
          }
        });

        bar.appendChild(textEl);
        bar.appendChild(openBtn);
        container.appendChild(style);
        container.appendChild(bar);
      }

      if (host.parentNode !== mountRoot) {
        mountRoot.appendChild(host);
      }
      return true;
    }

    function showBlocked(url) {
      if (!ensureMounted() || !bar) return;

      blockedCount += 1;
      const parsed = parseUrlSafe(url, win.location ? win.location.href : '');
      const hasOpenableUrl = isHttpUrl(parsed);
      if (hasOpenableUrl) {
        lastBlockedUrl = parsed.href;
      }

      const hostLabel = hasOpenableUrl ? '（' + parsed.hostname + '）' : '';
      const countSuffix = blockedCount > 1 ? ' ×' + blockedCount : '';
      textEl.textContent = '🛡️ 已攔截跳轉' + hostLabel + countSuffix;
      openBtn.style.display = lastBlockedUrl ? 'inline-block' : 'none';

      bar.classList.add('visible');
      if (hideTimer !== null) timers.clearTimeout(hideTimer);
      hideTimer = timers.setTimeout(function () {
        hide();
      }, config.toastDurationMs);
    }

    function hide() {
      if (hideTimer !== null) {
        timers.clearTimeout(hideTimer);
        hideTimer = null;
      }
      blockedCount = 0;
      if (bar) bar.classList.remove('visible');
    }

    function destroy() {
      hide();
      lastBlockedUrl = '';
      if (host && host.parentNode) {
        host.parentNode.removeChild(host);
      }
      host = null;
      bar = null;
      textEl = null;
      openBtn = null;
    }

    return {
      showBlocked,
      hide,
      destroy,
      _getState: function () {
        return {
          visible: Boolean(bar && bar.classList.contains('visible')),
          lastBlockedUrl,
          blockedCount,
        };
      },
      _clickAllowButton: function () {
        if (openBtn && lastBlockedUrl) {
          const url = lastBlockedUrl;
          hide();
          if (typeof onAllowOpen === 'function') onAllowOpen(url);
        }
      },
    };
  }

  /**
   * Main Popup Shield controller factory.
   */
  function createPopupShieldController(options) {
    const opts = options || {};
    const win = opts.window || (typeof window !== 'undefined' ? window : null);
    const doc = opts.document || (typeof document !== 'undefined' ? document : null);
    const config = Object.assign({}, DEFAULT_CONFIG, opts.config || {});
    const nowFn = opts.now || function () { return Date.now(); };
    const setTimer = opts.setTimeout || function (fn, ms) { return win.setTimeout(fn, ms); };
    const clearTimer = opts.clearTimeout || function (id) { return win.clearTimeout(id); };
    const anchorProto =
      opts.anchorPrototype ||
      (win && win.HTMLAnchorElement ? win.HTMLAnchorElement.prototype : null);

    if (!win || !doc) {
      throw new Error('PopupShieldCore requires window and document');
    }

    let enabled = opts.enabled !== false;
    let lastVideoInteractionAt = 0;
    let lastNormalExternalLinkTapAt = 0;
    let bypassOnce = false;
    let scanTimer = null;
    let stats = {
      blockedWindowOpen: 0,
      blockedAnchorClick: 0,
      blockedOverlayClick: 0,
      neutralizedOverlays: 0,
    };

    const originalWindowOpen = typeof win.open === 'function' ? win.open : null;
    const originalAnchorClick =
      anchorProto && typeof anchorProto.click === 'function' ? anchorProto.click : null;

    const toast = createToastController(
      doc,
      win,
      config,
      { setTimeout: setTimer, clearTimeout: clearTimer },
      function allowOpen(url) {
        if (!originalWindowOpen) return;
        bypassOnce = true;
        try {
          originalWindowOpen.call(win, url, '_blank', 'noopener');
        } finally {
          bypassOnce = false;
        }
      }
    );

    function getPageHref() {
      return (win.location && win.location.href) || '';
    }

    function isInVideoAlertWindow() {
      return nowFn() - lastVideoInteractionAt <= config.videoAlertWindowMs;
    }

    function isRecentNormalExternalLinkTap() {
      return nowFn() - lastNormalExternalLinkTapAt <= 800;
    }

    function shouldBlockWindowOpen(rawUrl) {
      if (!enabled || bypassOnce) return false;
      const pageHref = getPageHref();

      // Always allow trusted OAuth / SSO / payment flows
      if (!isBlankOrEmptyUrl(rawUrl) && isTrustedExternalUrl(rawUrl, pageHref)) {
        return false;
      }

      // Always allow same-site http(s) URLs (unless empty/about:blank right after video tap)
      if (!isBlankOrEmptyUrl(rawUrl) && isSameSiteUrl(rawUrl, pageHref)) {
        return false;
      }

      const inVideoWindow = isInVideoAlertWindow();
      const visibleVideos = getVisibleVideos(doc, win, config);

      // 2-step pop-under (`window.open('')` or `about:blank`) right after touching a video
      if (isBlankOrEmptyUrl(rawUrl)) {
        return inVideoWindow;
      }

      // Cross-site window.open:
      // Block if triggered near a video tap, OR if a visible video is on the page and
      // the user did NOT just click a normal visible external link.
      if (inVideoWindow) {
        return true;
      }
      if (visibleVideos.length > 0 && !isRecentNormalExternalLinkTap()) {
        return true;
      }

      return false;
    }

    // Layer 1: Intercept window.open
    function guardedWindowOpen(url, target, features) {
      if (shouldBlockWindowOpen(url)) {
        stats.blockedWindowOpen += 1;
        const pageHref = getPageHref();
        const parsed = parseUrlSafe(url, pageHref);
        toast.showBlocked(isHttpUrl(parsed) ? parsed.href : '');
        return createDummyWindow(function (lateUrl) {
          const lateParsed = parseUrlSafe(lateUrl, pageHref);
          if (isHttpUrl(lateParsed) && !isSameSiteUrl(lateParsed.href, pageHref)) {
            toast.showBlocked(lateParsed.href);
          }
        });
      }
      if (originalWindowOpen) {
        return originalWindowOpen.call(win, url, target, features);
      }
      return null;
    }

    try {
      win.open = guardedWindowOpen;
    } catch (_) {
      // Some locked environments prevent overwriting window.open; other layers still protect.
    }

    // Layer 2: Intercept programmatic / detached cross-site <a target="_blank">.click()
    function guardedAnchorClick() {
      const anchor = this;
      if (enabled && !bypassOnce && anchor && anchor.href) {
        const pageHref = getPageHref();
        const isCrossSite =
          !isSameSiteUrl(anchor.href, pageHref) && !isTrustedExternalUrl(anchor.href, pageHref);

        if (isCrossSite) {
          const detached = anchor.isConnected === false;
          const rect =
            typeof anchor.getBoundingClientRect === 'function'
              ? anchor.getBoundingClientRect()
              : null;
          const hiddenOrTiny = !rect || rect.width < 4 || rect.height < 4;
          const inVideoWindow = isInVideoAlertWindow();
          const hasVideo = getVisibleVideos(doc, win, config).length > 0;

          if (detached || hiddenOrTiny || inVideoWindow || hasVideo) {
            stats.blockedAnchorClick += 1;
            toast.showBlocked(anchor.href);
            return;
          }
        }
      }
      if (originalAnchorClick) {
        return originalAnchorClick.apply(this, arguments);
      }
    }

    let anchorPatched = false;
    if (anchorProto && originalAnchorClick) {
      try {
        anchorProto.click = guardedAnchorClick;
        anchorPatched = true;
      } catch (_) {}
    }

    // Layer 4: Non-destructively neutralize transparent overlays covering videos
    function neutralizeOverlaysAtPoint(x, y) {
      if (!enabled) return 0;
      const visibleVideos = getVisibleVideos(doc, win, config);
      if (!visibleVideos.length) return 0;

      const pageHref = getPageHref();
      const candidates = new Set();

      if (typeof x === 'number' && typeof y === 'number' && typeof doc.elementsFromPoint === 'function') {
        const stack = doc.elementsFromPoint(x, y) || [];
        for (let i = 0; i < stack.length; i++) candidates.add(stack[i]);
      }

      // Also check direct high-risk anchors and fixed/absolute overlays
      if (typeof doc.querySelectorAll === 'function') {
        const anchors = doc.querySelectorAll('a[href]');
        for (let i = 0; i < anchors.length; i++) candidates.add(anchors[i]);
        const divs = doc.querySelectorAll('div, ins, iframe, span');
        for (let i = 0; i < divs.length && i < 250; i++) candidates.add(divs[i]);
      }

      let count = 0;
      candidates.forEach(function (el) {
        if (el.getAttribute && el.getAttribute('data-popshield-neutralized') === '1') return;
        for (let i = 0; i < visibleVideos.length; i++) {
          const item = visibleVideos[i];
          if (isClickHijackOverlay(el, item.video, item.rect, win, pageHref, config)) {
            if (el.style) {
              if (typeof el.style.setProperty === 'function') {
                el.style.setProperty('pointer-events', 'none', 'important');
              } else {
                el.style.pointerEvents = 'none';
              }
            }
            if (typeof el.setAttribute === 'function') {
              el.setAttribute('data-popshield-neutralized', '1');
            }
            stats.neutralizedOverlays += 1;
            count += 1;
            break;
          }
        }
      });

      return count;
    }

    function recordPointerInteraction(x, y, target) {
      if (!enabled || isOwnOrCompanionUi(target)) return;

      const visibleVideos = getVisibleVideos(doc, win, config);
      let nearVideo = false;
      for (let i = 0; i < visibleVideos.length; i++) {
        if (pointNearRect(x, y, visibleVideos[i].rect, config.videoPaddingPx)) {
          nearVideo = true;
          break;
        }
      }

      if (nearVideo) {
        lastVideoInteractionAt = nowFn();
        neutralizeOverlaysAtPoint(x, y);
        return;
      }

      // If the user explicitly taps a normal visible link outside any video, remember it
      if (target && typeof target.closest === 'function') {
        const a = target.closest('a[href]');
        if (a && (a.textContent || '').trim().length > config.maxMeaningfulTextLen) {
          lastNormalExternalLinkTapAt = nowFn();
        }
      }
    }

    function onTouchStart(e) {
      const touch = (e.changedTouches && e.changedTouches[0]) || (e.touches && e.touches[0]);
      if (!touch) return;
      recordPointerInteraction(touch.clientX, touch.clientY, e.target);
    }

    function onPointerDown(e) {
      if (typeof e.clientX !== 'number' || typeof e.clientY !== 'number') return;
      recordPointerInteraction(e.clientX, e.clientY, e.target);
    }

    // Layer 3: Capture-phase click guard for cross-site video-overlay or synthetic anchor clicks
    function onCaptureClick(e) {
      if (!enabled || bypassOnce || isOwnOrCompanionUi(e.target)) return;
      if (!e.target || typeof e.target.closest !== 'function') return;

      const anchor = e.target.closest('a[href]');
      if (!anchor || !anchor.href) return;

      const pageHref = getPageHref();
      if (isSameSiteUrl(anchor.href, pageHref) || isTrustedExternalUrl(anchor.href, pageHref)) {
        return;
      }

      const visibleVideos = getVisibleVideos(doc, win, config);
      if (!visibleVideos.length) return;

      // Synthetic JS-dispatched click on a cross-site anchor while watching video -> block!
      if (e.isTrusted === false) {
        stats.blockedOverlayClick += 1;
        if (e.cancelable !== false) e.preventDefault();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        e.stopPropagation();
        toast.showBlocked(anchor.href);
        return;
      }

      // User tap landed on a cross-site hijack anchor sitting over a visible video -> block!
      const anchorRect =
        typeof anchor.getBoundingClientRect === 'function'
          ? anchor.getBoundingClientRect()
          : null;
      const text = (anchor.textContent || '').replace(/\s+/g, '').trim();
      const isSuspiciousAnchor = text.length <= config.maxMeaningfulTextLen;

      for (let i = 0; i < visibleVideos.length; i++) {
        const vRect = visibleVideos[i].rect;
        const clickOverVideo =
          typeof e.clientX === 'number' &&
          typeof e.clientY === 'number' &&
          pointNearRect(e.clientX, e.clientY, vRect, 4);
        const heavyOverlap = anchorRect && rectOverlapRatio(anchorRect, vRect) >= 0.3;

        if (clickOverVideo && (heavyOverlap || isSuspiciousAnchor)) {
          stats.blockedOverlayClick += 1;
          if (e.cancelable !== false) e.preventDefault();
          if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          e.stopPropagation();
          toast.showBlocked(anchor.href);
          return;
        }
      }
    }

    win.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    win.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    win.addEventListener('click', onCaptureClick, { capture: true });

    // Light debounced MutationObserver to neutralize newly injected transparent overlays over videos
    let observer = null;
    if (typeof win.MutationObserver === 'function' && doc.documentElement) {
      try {
        observer = new win.MutationObserver(function () {
          if (!enabled || scanTimer !== null) return;
          scanTimer = setTimer(function () {
            scanTimer = null;
            neutralizeOverlaysAtPoint();
          }, 300);
        });
        observer.observe(doc.documentElement, { childList: true, subtree: true });
      } catch (_) {}
    }

    function setEnabled(nextEnabled) {
      enabled = Boolean(nextEnabled);
      if (!enabled) toast.hide();
    }

    function isEnabled() {
      return enabled;
    }

    function getStats() {
      return Object.assign({}, stats);
    }

    function destroy() {
      enabled = false;
      if (scanTimer !== null) {
        clearTimer(scanTimer);
        scanTimer = null;
      }
      if (observer) {
        try {
          observer.disconnect();
        } catch (_) {}
        observer = null;
      }
      toast.destroy();
      win.removeEventListener('touchstart', onTouchStart, { capture: true });
      win.removeEventListener('pointerdown', onPointerDown, { capture: true });
      win.removeEventListener('click', onCaptureClick, { capture: true });
      if (originalWindowOpen) {
        try {
          win.open = originalWindowOpen;
        } catch (_) {}
      }
      if (anchorPatched && anchorProto && originalAnchorClick) {
        try {
          anchorProto.click = originalAnchorClick;
        } catch (_) {}
      }
    }

    return {
      setEnabled,
      isEnabled,
      getStats,
      neutralizeOverlaysAtPoint,
      destroy,
      _toast: toast,
    };
  }

  return {
    DEFAULT_CONFIG,
    SHIELD_UI_HOST_ID,
    getRegistrableDomain,
    isSameSiteUrl,
    isTrustedExternalUrl,
    isBlankOrEmptyUrl,
    isClickHijackOverlay,
    createDummyWindow,
    createPopupShieldController,
  };
});

  const Shield = window.PopupShieldCore;
  if (!Shield) return;

  Shield.createPopupShieldController({
    window,
    document,
    enabled: true,
  });
})();
