'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Shield = require('../src/popup-shield.js');
const { createMockEnv } = require('./mock-env.js');

function createShieldEnv(pageHref = 'https://anime.example.com/episode/1') {
  const env = createMockEnv({ href: pageHref });
  const openedUrls = [];
  env.win.open = function (url, target) {
    openedUrls.push({ url, target });
    return { realWindow: true, url };
  };

  const nativeAnchorClicks = [];
  const anchorProto = {
    click() {
      nativeAnchorClicks.push(this.href);
    },
  };

  return Object.assign(env, { openedUrls, nativeAnchorClicks, anchorProto });
}

test('getRegistrableDomain handles standard TLDs, multi-part ccTLDs, IPs, and localhost', () => {
  assert.equal(Shield.getRegistrableDomain('m.anime.example.com'), 'example.com');
  assert.equal(Shield.getRegistrableDomain('www.tvb.com.hk'), 'tvb.com.hk');
  assert.equal(Shield.getRegistrableDomain('news.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(Shield.getRegistrableDomain('sub.site.com.tw'), 'site.com.tw');
  assert.equal(Shield.getRegistrableDomain('localhost'), 'localhost');
  assert.equal(Shield.getRegistrableDomain('192.168.1.1'), '192.168.1.1');

  assert.equal(Shield.isSameSiteUrl('https://cdn.example.com/v', 'https://www.example.com/p'), true);
  assert.equal(Shield.isSameSiteUrl('https://a.com.hk/x', 'https://b.com.hk/y'), false);
  assert.equal(Shield.isSameSiteUrl('https://spam-casino.xyz', 'https://anime.example.com'), false);
});

test('blocks cross-site window.open & 2-step about:blank pop-under after video tap, returns dummy window, allows toast override', () => {
  const env = createShieldEnv();
  const video = env.createVideo();
  env.body.appendChild(video);

  const shield = Shield.createPopupShieldController({
    window: env.win,
    document: env.doc,
    anchorPrototype: env.anchorProto,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // User taps video
  const t = { identifier: 1, clientX: 200, clientY: 200 };
  env.win.dispatch('touchstart', env.makeTouchEvent([t], [t], video));

  // Ad script attempts direct cross-site window.open
  const fakeWin1 = env.win.open('https://spam-casino.xyz/offer', '_blank');
  assert.equal(env.openedUrls.length, 0, 'spam popup must be blocked');
  assert.ok(fakeWin1, 'must return dummy window so anti-popup check passes');
  assert.equal(fakeWin1.closed, false);

  // Ad script attempts 2-step about:blank pop-under
  const fakeWin2 = env.win.open('about:blank', '_blank');
  assert.equal(env.openedUrls.length, 0, 'about:blank pop-under during video tap must be blocked');
  fakeWin2.location.href = 'https://betting-redirect.biz/go';
  assert.equal(env.openedUrls.length, 0, 'late location.href assignment must be trapped');
  assert.equal(shield._toast._getState().visible, true);
  assert.equal(shield._toast._getState().lastBlockedUrl, 'https://betting-redirect.biz/go');

  // User clicks "仍要開啟" on toast -> opens via original window.open!
  shield._toast._clickAllowButton();
  assert.equal(env.openedUrls.length, 1);
  assert.equal(env.openedUrls[0].url, 'https://betting-redirect.biz/go');

  shield.destroy();
});

test('allows same-site window.open, trusted OAuth/payment popups, and normal external links outside video', () => {
  const env = createShieldEnv();
  const video = env.createVideo();
  env.body.appendChild(video);

  const shield = Shield.createPopupShieldController({
    window: env.win,
    document: env.doc,
    anchorPrototype: env.anchorProto,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // Same-site window.open allowed even right after touching video
  env.win.dispatch('touchstart', env.makeTouchEvent([{ identifier: 1, clientX: 200, clientY: 200 }], null, video));
  env.win.open('https://sub.example.com/comments', '_blank');
  assert.equal(env.openedUrls.length, 1);

  // Trusted Google OAuth & Stripe checkout allowed
  env.win.open('https://accounts.google.com/o/oauth2/v2/auth', '_blank');
  env.win.open('https://checkout.stripe.com/c/pay/123', '_blank');
  assert.equal(env.openedUrls.length, 3);

  // Wait past video alert window, user taps a real visible external link below the video (Y=600)
  env.advanceTime(3000);
  const extLink = env.createMockElement('a');
  extLink.href = 'https://wikipedia.org/wiki/Anime';
  extLink.textContent = '閱讀維基百科介紹';
  extLink.getBoundingClientRect = () => ({ left: 20, top: 600, width: 160, height: 30, right: 180, bottom: 630 });
  env.body.appendChild(extLink);

  env.win.dispatch('touchstart', env.makeTouchEvent([{ identifier: 2, clientX: 50, clientY: 610 }], null, extLink));
  const clickEvt = {
    target: extLink,
    clientX: 50,
    clientY: 610,
    isTrusted: true,
    cancelable: true,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
  env.win.dispatch('click', clickEvt);
  assert.equal(clickEvt.defaultPrevented, false, 'legitimate external link outside video must work');

  // window.open right after tapping that normal link also allowed
  env.win.open('https://wikipedia.org/wiki/Anime', '_blank');
  assert.equal(env.openedUrls.length, 4);

  shield.destroy();
});

test('blocks detached/programmatic anchor.click() spam redirects', () => {
  const env = createShieldEnv();
  const video = env.createVideo();
  env.body.appendChild(video);

  const shield = Shield.createPopupShieldController({
    window: env.win,
    document: env.doc,
    anchorPrototype: env.anchorProto,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // Detached anchor (never appended to DOM) calling .click()
  const detachedAd = Object.assign(Object.create(env.anchorProto), {
    href: 'https://popunder-network.top/ad',
    isConnected: false,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }),
  });
  detachedAd.click();
  assert.equal(env.nativeAnchorClicks.length, 0, 'detached spam anchor click must be blocked');
  assert.equal(shield.getStats().blockedAnchorClick, 1);

  // Same-site programmatic anchor click still allowed
  const sameSiteLink = Object.assign(Object.create(env.anchorProto), {
    href: 'https://anime.example.com/episode/2',
    isConnected: false,
  });
  sameSiteLink.click();
  assert.equal(env.nativeAnchorClicks.length, 1);

  shield.destroy();
});

test('neutralizes transparent hijack overlays over video WITHOUT removing DOM nodes, and spares real player masks/subtitles', () => {
  const env = createShieldEnv();
  const playerWrapper = env.createMockElement('div');
  playerWrapper.className = 'player-container';
  playerWrapper.getBoundingClientRect = () => ({ left: 0, top: 100, width: 390, height: 220, right: 390, bottom: 320 });

  const video = env.createVideo();
  playerWrapper.appendChild(video);

  // Legitimate Video.js tap mask (must NEVER be neutralized!)
  const vjsMask = env.createMockElement('div');
  vjsMask.className = 'vjs-poster';
  vjsMask.style.position = 'absolute';
  vjsMask.style.zIndex = '10000';
  vjsMask.style.opacity = '0';
  vjsMask.getBoundingClientRect = () => ({ left: 0, top: 100, width: 390, height: 220, right: 390, bottom: 320 });
  playerWrapper.appendChild(vjsMask);

  // Legitimate subtitle overlay (must NEVER be neutralized!)
  const subLayer = env.createMockElement('div');
  subLayer.style.position = 'fixed';
  subLayer.style.zIndex = '99999';
  subLayer.textContent = '這是中文字幕測試內容';
  subLayer.getBoundingClientRect = () => ({ left: 0, top: 100, width: 390, height: 220, right: 390, bottom: 320 });
  env.body.appendChild(subLayer);

  // Malicious cross-site transparent <a> covering video
  const adAnchor = env.createMockElement('a');
  adAnchor.href = 'https://evil-ad.click/jump';
  adAnchor.style.position = 'absolute';
  adAnchor.style.opacity = '0';
  adAnchor.getBoundingClientRect = () => ({ left: 0, top: 100, width: 390, height: 220, right: 390, bottom: 320 });
  env.body.appendChild(adAnchor);

  // Malicious high-z fixed invisible div covering video
  const adDiv = env.createMockElement('div');
  adDiv.style.position = 'fixed';
  adDiv.style.zIndex = '2147483640';
  adDiv.style.opacity = '0';
  adDiv.getBoundingClientRect = () => ({ left: 0, top: 100, width: 390, height: 220, right: 390, bottom: 320 });
  env.body.appendChild(adDiv);

  env.body.appendChild(playerWrapper);

  const shield = Shield.createPopupShieldController({
    window: env.win,
    document: env.doc,
    anchorPrototype: env.anchorProto,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // Trigger scan via touch on video
  env.win.dispatch('touchstart', env.makeTouchEvent([{ identifier: 1, clientX: 200, clientY: 200 }], null, video));

  // Malicious overlays neutralized in-place (still in DOM!)
  assert.equal(adAnchor.style.pointerEvents, 'none');
  assert.equal(adAnchor.parentNode, env.body, 'must NOT delete from DOM (avoids Anti-AdBlock)');
  assert.equal(adDiv.style.pointerEvents, 'none');
  assert.equal(adDiv.parentNode, env.body);

  // Legitimate elements untouched!
  assert.notEqual(playerWrapper.style.pointerEvents, 'none');
  assert.notEqual(vjsMask.style.pointerEvents, 'none');
  assert.notEqual(subLayer.style.pointerEvents, 'none');

  // If a click still reaches the hijack <a> over the video, capture-phase blocker stops it
  const adClick = {
    target: adAnchor,
    clientX: 200,
    clientY: 200,
    isTrusted: true,
    cancelable: true,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
  env.win.dispatch('click', adClick);
  assert.equal(adClick.defaultPrevented, true);

  shield.destroy();
});

test('blocks ads when CLOSING video or exiting fullscreen (after watching 10 min), fake × close button, form.submit(), and meta-refresh', () => {
  const env = createShieldEnv('https://anime.example.com/watch/99');
  const video = env.createVideo();
  env.body.appendChild(video);

  const submittedForms = [];
  const formProto = {
    submit() { submittedForms.push(this.action); },
    requestSubmit() { submittedForms.push(this.action); },
  };

  const shield = Shield.createPopupShieldController({
    window: env.win,
    document: env.doc,
    anchorPrototype: env.anchorProto,
    formPrototype: formProto,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // User watches video for 10 minutes (600,000ms) -> initial touch window expired long ago!
  env.doc.dispatch('play', { target: video });
  env.advanceTime(600000);

  // User exits native fullscreen and closes/removes the video modal!
  env.doc.dispatch('webkitendfullscreen', { target: video });
  env.body.removeChild(video);

  // 1. Site tries window.open pop-under right when user closes the video -> MUST BE BLOCKED!
  const fakeW = env.win.open('https://close-video-ad.xyz/jump', '_blank');
  assert.equal(env.openedUrls.length, 0, 'close-video window.open must be blocked');
  assert.ok(fakeW && fakeW.closed === false);

  // 2. Site tries hidden form.submit() pop-under -> MUST BE BLOCKED!
  const spamForm = Object.assign(Object.create(formProto), {
    action: 'https://form-popunder.biz/go',
    target: '_blank',
    isConnected: false,
  });
  spamForm.submit();
  spamForm.requestSubmit();
  assert.equal(submittedForms.length, 0, 'cross-site form.submit pop-under must be blocked');
  assert.equal(shield.getStats().blockedFormSubmit, 2);

  // Same-site form.submit still works!
  const searchForm = Object.assign(Object.create(formProto), {
    action: 'https://anime.example.com/search',
    target: '_self',
    isConnected: true,
  });
  searchForm.submit();
  assert.equal(submittedForms.length, 1);

  // 3. Fake close button `<a href="https://evil-close.xyz" target="_blank">×</a>` -> MUST BE BLOCKED!
  const fakeCloseLink = env.createMockElement('a');
  fakeCloseLink.href = 'https://evil-close.xyz/ad';
  fakeCloseLink.target = '_blank';
  fakeCloseLink.textContent = '×';
  env.body.appendChild(fakeCloseLink);
  const closeClick = {
    target: fakeCloseLink,
    clientX: 370,
    clientY: 20,
    isTrusted: true,
    cancelable: true,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
  env.win.dispatch('click', closeClick);
  assert.equal(closeClick.defaultPrevented, true, 'fake × close button ad redirect must be blocked');

  // 4. Dynamically injected cross-site <meta http-equiv="refresh"> -> neutralized!
  const meta = env.createMockElement('meta');
  meta.setAttribute('http-equiv', 'refresh');
  meta.setAttribute('content', '0;url=https://meta-hijack.xyz/ad');
  env.body.appendChild(meta);
  shield.neutralizeOverlaysAtPoint();
  assert.equal(meta.parentNode, null, 'cross-site meta-refresh redirect must be removed');
  assert.equal(shield.getStats().blockedMetaRefresh, 1);

  shield.destroy();
});

test('TAP #1 PROTECTION: blocks surprise popup BEFORE any <video> exists, hidden iframe.contentWindow.open() bypass, opacity:0 Play link, and player iframe overlays', () => {
  const env = createShieldEnv('https://stream-hub.example.com/movie/7');
  // Notice: ZERO <video> elements in DOM yet! (Simulates lazy-loaded video or iframe player on Tap #1)

  const iframeOpenedUrls = [];
  const nodeProto = {
    appendChild(child) {
      return child;
    },
    insertBefore(child) {
      return child;
    },
  };

  const shield = Shield.createPopupShieldController({
    window: env.win,
    document: env.doc,
    anchorPrototype: env.anchorProto,
    nodePrototype: nodeProto,
    now: env.now,
    setTimeout: env.win.setTimeout,
    clearTimeout: env.win.clearTimeout,
  });

  // 1. VERY FIRST TAP before <video> exists fires window.open('https://first-tap-ad.xyz') -> BLOCKED!
  const w1 = env.win.open('https://first-tap-ad.xyz/pop', '_blank');
  assert.equal(env.openedUrls.length, 0, 'Tap #1 cross-site window.open before video load must be blocked');
  assert.ok(w1 && w1.closed === false);

  // 2. Classic PopAds / PropellerAds Tap #1 bypass: append hidden about:blank iframe and call iframe.contentWindow.open()
  const hiddenIframe = {
    tagName: 'IFRAME',
    contentWindow: {
      open(url) {
        iframeOpenedUrls.push(url);
        return { leaked: true };
      },
    },
  };
  nodeProto.appendChild(hiddenIframe);
  const w2 = hiddenIframe.contentWindow.open('https://popads-bypass.xyz/tap1', '_blank');
  assert.equal(iframeOpenedUrls.length, 0, 'hidden iframe.contentWindow.open() bypass must be blocked on Tap #1');
  assert.ok(w2 && w2.closed === false);
  assert.equal(shield.getStats().blockedIframeOpen, 1);

  // 3. Opacity:0 invisible anchor with fake text ("Play Video") -> BLOCKED on Tap #1!
  const invisibleTrap = env.createMockElement('a');
  invisibleTrap.href = 'https://invisible-play-trap.xyz/go';
  invisibleTrap.textContent = 'Play Video';
  invisibleTrap.style.opacity = '0';
  env.body.appendChild(invisibleTrap);
  const trapClick = {
    target: invisibleTrap,
    clientX: 180,
    clientY: 200,
    isTrusted: true,
    cancelable: true,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {},
    stopImmediatePropagation() {},
  };
  env.win.dispatch('click', trapClick);
  assert.equal(trapClick.defaultPrevented, true, 'opacity:0 trap anchor with fake text must be blocked on Tap #1');

  // 4. Player embedded inside a large <iframe> with an ad overlay over it -> neutralized on DOMContentLoaded!
  const playerIframe = env.createMockElement('iframe');
  playerIframe.getBoundingClientRect = () => ({ left: 0, top: 80, width: 380, height: 220, right: 380, bottom: 300 });
  const adOverIframe = env.createMockElement('a');
  adOverIframe.href = 'https://iframe-overlay-ad.xyz/jump';
  adOverIframe.textContent = 'Click to Play';
  adOverIframe.style.opacity = '0';
  adOverIframe.getBoundingClientRect = () => ({ left: 0, top: 80, width: 380, height: 220, right: 380, bottom: 300 });
  env.body.appendChild(playerIframe);
  env.body.appendChild(adOverIframe);

  env.doc.dispatch('DOMContentLoaded', {});
  assert.equal(adOverIframe.style.pointerEvents, 'none', 'overlay over player iframe must be neutralized before Tap #1');

  // 5. Piggyback check: tapping a real visible external link to wikipedia.org must NOT let an ad open casino.xyz!
  const wikiLink = env.createMockElement('a');
  wikiLink.href = 'https://wikipedia.org/wiki/Film';
  wikiLink.textContent = '維基百科資料';
  wikiLink.getBoundingClientRect = () => ({ left: 20, top: 600, width: 120, height: 30, right: 140, bottom: 630 });
  env.body.appendChild(wikiLink);
  env.win.dispatch('touchstart', env.makeTouchEvent([{ identifier: 9, clientX: 50, clientY: 615 }], null, wikiLink));
  env.win.open('https://piggyback-casino.xyz/ad', '_blank');
  assert.equal(env.openedUrls.length, 0, 'piggyback ad on normal link tap must still be blocked');
  env.win.open('https://wikipedia.org/wiki/Film', '_blank');
  assert.equal(env.openedUrls.length, 1, 'the actual tapped external link destination must be allowed');

  shield.destroy();
});
