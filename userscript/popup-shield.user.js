// ==UserScript==
// @name         防亂跳廣告頁護盾 (Video Popup Shield)
// @namespace    https://github.com/thlll8888/hold-2x-speed
// @version      1.2.0
// @description  從第一下點擊就開始防！開片、睇片同閂片時攔截陌生廣告彈窗、隱藏 iframe 偷開分頁、假關閉掣與透明誤觸層，不觸發反 AdBlock 封鎖。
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
 * Popup & Click-Hijack Shield — Core Engine (v1.2.0)
 *
 * Hardened against Tap #1 pop-unders, iframe-embedded players, and video-close redirects
 * WITHOUT blocking ad network requests (avoids triggering Anti-AdBlock walls):
 *  1. Blocks surprise cross-site window.open() & about:blank 2-step redirects FROM TAP #1
 *     (even before a lazy-loaded <video> appears or when the video lives inside an <iframe>),
 *     returning a convincing dummy window proxy to fool anti-popup-blocker checks.
 *  2. Blocks the classic PopAds/PropellerAds Tap #1 bypass: dynamically appended hidden
 *     `about:blank` <iframe> grabbing a fresh `iframe.contentWindow.open()`!
 *  3. Recognizes both <video> AND large player <iframe> elements; scans proactively on
 *     DOMContentLoaded/load so transparent click-hijack overlays are neutralized BEFORE Tap #1.
 *  4. Blocks opacity:0 cross-site hijack anchors even when they contain fake hidden text ("Play").
 *  5. Keeps a 15-second Post-Video-Close High-Alert Window on webkitendfullscreen, pause,
 *     ended, and video removal; blocks form.submit(), detached a.click(), fake `×` close links,
 *     and dynamic cross-site <meta http-equiv="refresh">.
 *  6. Always allows same-site links, trusted OAuth/payment domains, and real visible external
 *     links tapped by the user — plus a 1-tap "仍要開啟" toast fallback.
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
    videoAlertWindowMs: 15000,
    videoPaddingPx: 48,
    toastDurationMs: 4000,
    minVideoWidth: 80,
    minVideoHeight: 45,
    minPlayerIframeWidth: 240,
    minPlayerIframeHeight: 140,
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

  function isCrossSiteUntrusted(targetUrl, pageHref) {
    const parsed = parseUrlSafe(targetUrl, pageHref);
    if (!isHttpUrl(parsed)) return false;
    return !isSameSiteUrl(parsed.href, pageHref) && !isTrustedExternalUrl(parsed.href, pageHref);
  }

  function isBlankOrEmptyUrl(rawUrl) {
    if (rawUrl === undefined || rawUrl === null) return true;
    const trimmed = String(rawUrl).trim().toLowerCase();
    return (
      trimmed === '' ||
      trimmed === 'about:blank' ||
      trimmed === 'javascript:void(0)' ||
      trimmed === 'javascript:;'
    );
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

  /**
   * Collects both visible <video> elements AND large player-sized <iframe> elements
   * (many streaming sites embed the actual video inside an iframe while putting ad overlays
   * on the top page).
   */
  function getVisibleMediaTargets(doc, win, config) {
    const visible = [];
    const vw = win.innerWidth || 0;
    const vh = win.innerHeight || 0;

    function isElementVisible(el, minW, minH) {
      const rect = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!rect || rect.width < minW || rect.height < minH) return null;
      if (vw > 0 && vh > 0) {
        if (rect.right <= 0 || rect.left >= vw || rect.bottom <= 0 || rect.top >= vh) {
          return null;
        }
      }
      if (typeof win.getComputedStyle === 'function') {
        const st = win.getComputedStyle(el);
        if (st && (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0')) {
          return null;
        }
      }
      return rect;
    }

    const videos = collectAllVideos(doc);
    for (let i = 0; i < videos.length; i++) {
      const rect = isElementVisible(videos[i], config.minVideoWidth, config.minVideoHeight);
      if (rect) visible.push({ element: videos[i], rect, kind: 'video' });
    }

    if (typeof doc.querySelectorAll === 'function') {
      const iframes = doc.querySelectorAll('iframe');
      for (let i = 0; i < iframes.length; i++) {
        const f = iframes[i];
        const rect = isElementVisible(f, config.minPlayerIframeWidth, config.minPlayerIframeHeight);
        if (rect) visible.push({ element: f, rect, kind: 'iframe' });
      }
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
    const baseArea = b.width * b.height;
    return baseArea > 0 ? interArea / baseArea : 0;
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
      !bg ||
      bg === 'transparent' ||
      bg === 'rgba(0, 0, 0, 0)' ||
      /rgba\([^)]*,\s*0(\.0+)?\s*\)/.test(bg);
    const noImg = !bgImg || bgImg === 'none';
    return noColor && noImg;
  }

  function isClickHijackOverlay(el, mediaEl, mediaRect, win, pageHref, config) {
    if (!el || !mediaEl || el === mediaEl) return false;
    if (isOwnOrCompanionUi(el)) return false;

    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'HTML' || tag === 'BODY' || tag === 'VIDEO' || tag === 'IFRAME') return false;
    if (typeof el.contains === 'function' && el.contains(mediaEl)) return false;

    if (typeof el.querySelector === 'function') {
      if (el.querySelector('video, iframe, button, input, select, textarea, [role="slider"]')) {
        return false;
      }
    }

    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    if (!rect || rect.width < 60 || rect.height < 50) return false;

    const overlap = rectOverlapRatio(rect, mediaRect);
    if (overlap < config.overlayMinOverlapRatio) return false;

    const style = typeof win.getComputedStyle === 'function' ? win.getComputedStyle(el) : null;
    if (style && (style.display === 'none' || style.pointerEvents === 'none')) {
      return false;
    }

    const isZeroOpacity = Boolean(style && style.opacity === '0');
    const text = (el.textContent || '').replace(/\s+/g, '').trim();

    // Case 1: Cross-site <a> covering a large portion of the video/iframe
    // Even if it hides fake text like "Play" inside opacity:0, it's a trap!
    if (tag === 'A' && el.href && isCrossSiteUntrusted(el.href, pageHref)) {
      if (isZeroOpacity || text.length <= config.maxMeaningfulTextLen || overlap >= 0.6) {
        return true;
      }
    }

    if (!isZeroOpacity && text.length > config.maxMeaningfulTextLen) {
      return false;
    }

    // Case 2: Very high-z-index invisible / empty overlay positioned on top of the video/iframe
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
        isZeroOpacity ||
        (hasTransparentBackground(style) &&
          !(typeof el.querySelector === 'function' && el.querySelector('img, svg, canvas')));

      if ((highFixed || highAbsolute) && isInvisible) {
        return true;
      }
    }

    return false;
  }

  function createDummyWindow(onRedirectUrl) {
    let closed = false;
    let currentHref = 'about:blank';

    function reportUrl(nextUrl) {
      if (nextUrl !== null && nextUrl !== undefined) {
        const str = String(nextUrl);
        if (str) {
          currentHref = str;
          if (typeof onRedirectUrl === 'function') {
            onRedirectUrl(str);
          }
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
            background: rgba(18, 20, 26, 0.90);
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
    const formProto =
      opts.formPrototype ||
      (win && win.HTMLFormElement ? win.HTMLFormElement.prototype : null);
    const nodeProto =
      opts.nodePrototype ||
      (win && win.Node ? win.Node.prototype : null);

    if (!win || !doc) {
      throw new Error('PopupShieldCore requires window and document');
    }

    let enabled = opts.enabled !== false;
    let pageHasEverHadVideo = collectAllVideos(doc).length > 0;
    let lastVideoAlertAt = 0;
    let lastNormalExternalLinkTapAt = 0;
    let lastNormalExternalLinkHref = '';
    let bypassOnce = false;
    let scanTimer = null;
    let stats = {
      blockedWindowOpen: 0,
      blockedIframeOpen: 0,
      blockedAnchorClick: 0,
      blockedFormSubmit: 0,
      blockedOverlayClick: 0,
      blockedMetaRefresh: 0,
      neutralizedOverlays: 0,
    };

    const originalWindowOpen = typeof win.open === 'function' ? win.open : null;
    const originalAnchorClick =
      anchorProto && typeof anchorProto.click === 'function' ? anchorProto.click : null;
    const originalFormSubmit =
      formProto && typeof formProto.submit === 'function' ? formProto.submit : null;
    const originalFormRequestSubmit =
      formProto && typeof formProto.requestSubmit === 'function' ? formProto.requestSubmit : null;
    const originalAppendChild =
      nodeProto && typeof nodeProto.appendChild === 'function' ? nodeProto.appendChild : null;
    const originalInsertBefore =
      nodeProto && typeof nodeProto.insertBefore === 'function' ? nodeProto.insertBefore : null;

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

    function markVideoActivity() {
      pageHasEverHadVideo = true;
      lastVideoAlertAt = nowFn();
    }

    function isInVideoAlertWindow() {
      return lastVideoAlertAt > 0 && nowFn() - lastVideoAlertAt <= config.videoAlertWindowMs;
    }

    function isRecentNormalExternalLinkTap(targetUrl) {
      if (!(lastNormalExternalLinkTapAt > 0 && nowFn() - lastNormalExternalLinkTapAt <= 900)) {
        return false;
      }
      // If we know which readable external link the user tapped, make sure the popup
      // is actually going to that same domain (prevents piggyback pop-unders on normal links!)
      if (targetUrl && lastNormalExternalLinkHref) {
        return isSameSiteUrl(targetUrl, lastNormalExternalLinkHref);
      }
      return true;
    }

    function isMediaPageContext() {
      if (pageHasEverHadVideo) return true;
      const targets = getVisibleMediaTargets(doc, win, config);
      if (targets.length > 0) {
        pageHasEverHadVideo = true;
        return true;
      }
      return false;
    }

    /**
     * Core Tap #1 protection:
     * Any surprise cross-site untrusted window.open() (or blank pop-under) is blocked
     * immediately from Tap #1 — even BEFORE a lazy-loaded <video> appears!
     * Legitimate same-site popups, OAuth/payment domains, and explicit readable external
     * link clicks always pass through cleanly.
     */
    function shouldBlockWindowOpen(rawUrl) {
      if (!enabled || bypassOnce) return false;
      const pageHref = getPageHref();

      // Always allow trusted OAuth / SSO / payment flows
      if (!isBlankOrEmptyUrl(rawUrl) && isTrustedExternalUrl(rawUrl, pageHref)) {
        return false;
      }

      // Always allow same-site http(s) URLs
      if (!isBlankOrEmptyUrl(rawUrl) && isSameSiteUrl(rawUrl, pageHref)) {
        return false;
      }

      // Blank / about:blank 2-step pop-under: block from Tap #1 unless user tapped a normal link
      if (isBlankOrEmptyUrl(rawUrl)) {
        return !isRecentNormalExternalLinkTap('');
      }

      // Cross-site untrusted URL: allow ONLY if user just tapped a readable external link to it
      if (isRecentNormalExternalLinkTap(rawUrl)) {
        return false;
      }

      return true;
    }

    function createGuardedOpen(fallbackOriginal, isFromChildIframe) {
      return function guardedWindowOpen(url, target, features) {
        if (shouldBlockWindowOpen(url)) {
          if (isFromChildIframe) {
            stats.blockedIframeOpen += 1;
          } else {
            stats.blockedWindowOpen += 1;
          }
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
        if (fallbackOriginal) {
          return fallbackOriginal.call(this || win, url, target, features);
        }
        return null;
      };
    }

    // Layer 1: Intercept main window.open
    const guardedMainOpen = createGuardedOpen(originalWindowOpen, false);
    try {
      win.open = guardedMainOpen;
    } catch (_) {}

    // Layer 1B: Intercept the classic PopAds / PropellerAds Tap #1 bypass!
    // Ad scripts append a hidden `about:blank` <iframe> and immediately call `iframe.contentWindow.open(...)`
    // to obtain an unpatched browser `window.open`. We patch its `contentWindow.open` on insertion!
    function patchChildIframeWindow(node) {
      if (!enabled || !node || (node.tagName || '').toUpperCase() !== 'IFRAME') return;
      try {
        const cw = node.contentWindow;
        if (!cw || typeof cw.open !== 'function' || cw.__popshieldOpenPatched) return;
        const origChildOpen = cw.open;
        cw.open = createGuardedOpen(origChildOpen, true);
        cw.__popshieldOpenPatched = true;
      } catch (_) {
        // Cross-origin iframe — cannot access contentWindow, which is normal and safe.
      }
    }

    let appendPatched = false;
    let insertBeforePatched = false;
    if (nodeProto && originalAppendChild) {
      try {
        nodeProto.appendChild = function (child) {
          const result = originalAppendChild.apply(this, arguments);
          patchChildIframeWindow(child);
          return result;
        };
        appendPatched = true;
      } catch (_) {}
    }
    if (nodeProto && originalInsertBefore) {
      try {
        nodeProto.insertBefore = function (newNode, refNode) {
          const result = originalInsertBefore.apply(this, arguments);
          patchChildIframeWindow(newNode);
          return result;
        };
        insertBeforePatched = true;
      } catch (_) {}
    }

    // Layer 2: Intercept programmatic / detached cross-site <a>.click() (from Tap #1!)
    function guardedAnchorClick() {
      const anchor = this;
      if (enabled && !bypassOnce && anchor && anchor.href) {
        const pageHref = getPageHref();
        if (isCrossSiteUntrusted(anchor.href, pageHref)) {
          const detached = anchor.isConnected === false;
          const rect =
            typeof anchor.getBoundingClientRect === 'function'
              ? anchor.getBoundingClientRect()
              : null;
          const hiddenOrTiny = !rect || rect.width < 4 || rect.height < 4;

          if (
            detached ||
            hiddenOrTiny ||
            !isRecentNormalExternalLinkTap(anchor.href)
          ) {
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

    // Layer 3: Intercept cross-site form.submit() / requestSubmit() pop-under bypasses
    function shouldBlockForm(form) {
      if (!enabled || bypassOnce || !form) return false;
      const action = form.action || (form.getAttribute && form.getAttribute('action')) || '';
      if (!action) return false;
      const pageHref = getPageHref();
      if (!isCrossSiteUntrusted(action, pageHref)) return false;

      const target = (form.target || (form.getAttribute && form.getAttribute('target')) || '').toLowerCase();
      const detached = form.isConnected === false;
      if (detached || target === '_blank' || isInVideoAlertWindow() || isMediaPageContext()) {
        return true;
      }
      return false;
    }

    function guardedFormSubmit() {
      if (shouldBlockForm(this)) {
        stats.blockedFormSubmit += 1;
        const action = this.action || (this.getAttribute && this.getAttribute('action')) || '';
        toast.showBlocked(action);
        return;
      }
      if (originalFormSubmit) {
        return originalFormSubmit.apply(this, arguments);
      }
    }

    function guardedFormRequestSubmit() {
      if (shouldBlockForm(this)) {
        stats.blockedFormSubmit += 1;
        const action = this.action || (this.getAttribute && this.getAttribute('action')) || '';
        toast.showBlocked(action);
        return;
      }
      if (originalFormRequestSubmit) {
        return originalFormRequestSubmit.apply(this, arguments);
      }
    }

    let formSubmitPatched = false;
    let formRequestSubmitPatched = false;
    if (formProto && originalFormSubmit) {
      try {
        formProto.submit = guardedFormSubmit;
        formSubmitPatched = true;
      } catch (_) {}
    }
    if (formProto && originalFormRequestSubmit) {
      try {
        formProto.requestSubmit = guardedFormRequestSubmit;
        formRequestSubmitPatched = true;
      } catch (_) {}
    }

    // Layer 4: Neutralize transparent overlays & dynamically injected meta-refresh redirects
    function neutralizeMetaRefresh() {
      if (!enabled || typeof doc.querySelectorAll !== 'function') return;
      const metas = doc.querySelectorAll('meta');
      const pageHref = getPageHref();
      for (let i = 0; i < metas.length; i++) {
        const m = metas[i];
        const equiv = ((m.getAttribute && m.getAttribute('http-equiv')) || '').toLowerCase();
        if (equiv !== 'refresh') continue;
        const content = (m.getAttribute && m.getAttribute('content')) || '';
        const match = /url\s*=\s*['"]?([^'";\s]+)/i.exec(content);
        if (match && isCrossSiteUntrusted(match[1], pageHref)) {
          if (m.parentNode && m.parentNode.removeChild) {
            m.parentNode.removeChild(m);
          }
          stats.blockedMetaRefresh += 1;
          toast.showBlocked(match[1]);
        }
      }
    }

    function neutralizeOverlaysAtPoint(x, y) {
      if (!enabled) return 0;
      neutralizeMetaRefresh();

      const mediaTargets = getVisibleMediaTargets(doc, win, config);
      if (mediaTargets.length > 0) {
        pageHasEverHadVideo = true;
      }
      if (!mediaTargets.length) return 0;

      const pageHref = getPageHref();
      const candidates = new Set();

      if (typeof x === 'number' && typeof y === 'number' && typeof doc.elementsFromPoint === 'function') {
        const stack = doc.elementsFromPoint(x, y) || [];
        for (let i = 0; i < stack.length; i++) candidates.add(stack[i]);
      }

      if (typeof doc.querySelectorAll === 'function') {
        const anchors = doc.querySelectorAll('a[href]');
        for (let i = 0; i < anchors.length; i++) candidates.add(anchors[i]);
        const divs = doc.querySelectorAll('div, ins, span');
        for (let i = 0; i < divs.length && i < 250; i++) candidates.add(divs[i]);
      }

      let count = 0;
      candidates.forEach(function (el) {
        if (el.getAttribute && el.getAttribute('data-popshield-neutralized') === '1') return;
        for (let i = 0; i < mediaTargets.length; i++) {
          const item = mediaTargets[i];
          if (isClickHijackOverlay(el, item.element, item.rect, win, pageHref, config)) {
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

      const mediaTargets = getVisibleMediaTargets(doc, win, config);
      if (mediaTargets.length > 0) {
        pageHasEverHadVideo = true;
      }

      let nearMedia = false;
      for (let i = 0; i < mediaTargets.length; i++) {
        if (pointNearRect(x, y, mediaTargets[i].rect, config.videoPaddingPx)) {
          nearMedia = true;
          break;
        }
      }

      if (nearMedia) {
        markVideoActivity();
        neutralizeOverlaysAtPoint(x, y);
        return;
      }

      // If user explicitly taps a readable, VISIBLE external link outside any video/iframe, allow it
      if (target && typeof target.closest === 'function') {
        const a = target.closest('a[href]');
        if (a && a.href) {
          const style = typeof win.getComputedStyle === 'function' ? win.getComputedStyle(a) : null;
          const isVisible = !style || (style.opacity !== '0' && style.visibility !== 'hidden');
          const text = (a.textContent || '').replace(/\s+/g, '').trim();
          if (isVisible && text.length > config.maxMeaningfulTextLen) {
            lastNormalExternalLinkTapAt = nowFn();
            lastNormalExternalLinkHref = a.href;
          }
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

    // Layer 5: Capture-phase click guard (blocks Tap #1 invisible/overlay links & fake close `×` links)
    function onCaptureClick(e) {
      if (!enabled || bypassOnce || isOwnOrCompanionUi(e.target)) return;
      if (!e.target || typeof e.target.closest !== 'function') return;

      const anchor = e.target.closest('a[href]');
      if (!anchor || !anchor.href) return;

      const pageHref = getPageHref();
      if (!isCrossSiteUntrusted(anchor.href, pageHref)) return;

      // Block ANY untrusted synthetic click on a cross-site anchor immediately
      if (e.isTrusted === false) {
        stats.blockedOverlayClick += 1;
        if (e.cancelable !== false) e.preventDefault();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        e.stopPropagation();
        toast.showBlocked(anchor.href);
        return;
      }

      const style = typeof win.getComputedStyle === 'function' ? win.getComputedStyle(anchor) : null;
      const isZeroOpacity = Boolean(style && style.opacity === '0');
      const text = (anchor.textContent || '').replace(/\s+/g, '').trim();
      const isShortOrIconOnly = text.length <= config.maxMeaningfulTextLen;
      const targetAttr = (anchor.target || (anchor.getAttribute && anchor.getAttribute('target')) || '').toLowerCase();

      // Invisible (opacity:0) cross-site trap link -> ALWAYS block on Tap #1!
      if (isZeroOpacity) {
        stats.blockedOverlayClick += 1;
        if (e.cancelable !== false) e.preventDefault();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        e.stopPropagation();
        toast.showBlocked(anchor.href);
        return;
      }

      const onMediaPage = isMediaPageContext();
      if (!onMediaPage && !isInVideoAlertWindow()) return;

      // Fake close buttons (`×`, `✕`, `X`, empty icon) pointing cross-site -> block!
      if (isShortOrIconOnly && (targetAttr === '_blank' || isInVideoAlertWindow())) {
        stats.blockedOverlayClick += 1;
        if (e.cancelable !== false) e.preventDefault();
        if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
        e.stopPropagation();
        toast.showBlocked(anchor.href);
        return;
      }

      // Cross-site anchor overlapping or bordering a visible video or player iframe -> block on Tap #1!
      const mediaTargets = getVisibleMediaTargets(doc, win, config);
      const anchorRect =
        typeof anchor.getBoundingClientRect === 'function'
          ? anchor.getBoundingClientRect()
          : null;

      for (let i = 0; i < mediaTargets.length; i++) {
        const mRect = mediaTargets[i].rect;
        const clickNearMedia =
          typeof e.clientX === 'number' &&
          typeof e.clientY === 'number' &&
          pointNearRect(e.clientX, e.clientY, mRect, config.videoPaddingPx);
        const heavyOverlap = anchorRect && rectOverlapRatio(anchorRect, mRect) >= 0.3;

        if (clickNearMedia && (heavyOverlap || isShortOrIconOnly)) {
          stats.blockedOverlayClick += 1;
          if (e.cancelable !== false) e.preventDefault();
          if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
          e.stopPropagation();
          toast.showBlocked(anchor.href);
          return;
        }
      }
    }

    function onVideoLifecycleEvent(e) {
      if (!enabled) return;
      const target = e && e.target;
      if (target && target.tagName === 'VIDEO') {
        markVideoActivity();
      } else if (
        e &&
        (e.type === 'fullscreenchange' ||
          e.type === 'webkitfullscreenchange' ||
          e.type === 'webkitendfullscreen')
      ) {
        if (pageHasEverHadVideo || isMediaPageContext()) {
          markVideoActivity();
        }
      }
    }

    function onDomReadyScan() {
      if (!enabled) return;
      neutralizeOverlaysAtPoint();
    }

    win.addEventListener('touchstart', onTouchStart, { capture: true, passive: true });
    win.addEventListener('pointerdown', onPointerDown, { capture: true, passive: true });
    win.addEventListener('click', onCaptureClick, { capture: true });
    doc.addEventListener('DOMContentLoaded', onDomReadyScan);
    win.addEventListener('load', onDomReadyScan);

    doc.addEventListener('play', onVideoLifecycleEvent, true);
    doc.addEventListener('pause', onVideoLifecycleEvent, true);
    doc.addEventListener('ended', onVideoLifecycleEvent, true);
    doc.addEventListener('webkitbeginfullscreen', onVideoLifecycleEvent, true);
    doc.addEventListener('webkitendfullscreen', onVideoLifecycleEvent, true);
    doc.addEventListener('fullscreenchange', onVideoLifecycleEvent);
    doc.addEventListener('webkitfullscreenchange', onVideoLifecycleEvent);

    let observer = null;
    if (typeof win.MutationObserver === 'function' && doc.documentElement) {
      try {
        observer = new win.MutationObserver(function (mutations) {
          if (!enabled) return;
          if (Array.isArray(mutations)) {
            for (let i = 0; i < mutations.length; i++) {
              const removed = mutations[i].removedNodes || [];
              for (let j = 0; j < removed.length; j++) {
                const node = removed[j];
                if (
                  node &&
                  (node.tagName === 'VIDEO' ||
                    (typeof node.querySelector === 'function' && node.querySelector('video')))
                ) {
                  markVideoActivity();
                  break;
                }
              }
            }
          }
          if (scanTimer !== null) return;
          scanTimer = setTimer(function () {
            scanTimer = null;
            neutralizeOverlaysAtPoint();
          }, 200);
        });
        observer.observe(doc.documentElement, { childList: true, subtree: true });
      } catch (_) {}
    }

    // Immediate initial scan in case DOM already has video/iframe overlays
    neutralizeOverlaysAtPoint();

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
      doc.removeEventListener('DOMContentLoaded', onDomReadyScan);
      win.removeEventListener('load', onDomReadyScan);
      doc.removeEventListener('play', onVideoLifecycleEvent, true);
      doc.removeEventListener('pause', onVideoLifecycleEvent, true);
      doc.removeEventListener('ended', onVideoLifecycleEvent, true);
      doc.removeEventListener('webkitbeginfullscreen', onVideoLifecycleEvent, true);
      doc.removeEventListener('webkitendfullscreen', onVideoLifecycleEvent, true);
      doc.removeEventListener('fullscreenchange', onVideoLifecycleEvent);
      doc.removeEventListener('webkitfullscreenchange', onVideoLifecycleEvent);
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
      if (formSubmitPatched && formProto && originalFormSubmit) {
        try {
          formProto.submit = originalFormSubmit;
        } catch (_) {}
      }
      if (formRequestSubmitPatched && formProto && originalFormRequestSubmit) {
        try {
          formProto.requestSubmit = originalFormRequestSubmit;
        } catch (_) {}
      }
      if (appendPatched && nodeProto && originalAppendChild) {
        try {
          nodeProto.appendChild = originalAppendChild;
        } catch (_) {}
      }
      if (insertBeforePatched && nodeProto && originalInsertBefore) {
        try {
          nodeProto.insertBefore = originalInsertBefore;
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
    isCrossSiteUntrusted,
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
