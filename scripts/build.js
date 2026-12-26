#!/usr/bin/env node
/**
 * Build script that packages:
 *   1. safari-extension/content.js        (Safari Web Extension MV3 content script)
 *   2. userscript/hold-2x-speed.user.js   (Script 1: Video Gestures + Native Fullscreen)
 *   3. userscript/popup-shield.user.js    (Script 2: Anti-Popunder & Click-Hijack Shield)
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CORE_PATH = path.join(ROOT, 'src', 'core.js');
const SHIELD_PATH = path.join(ROOT, 'src', 'popup-shield.js');
const EXT_OUT = path.join(ROOT, 'safari-extension', 'content.js');
const USERSCRIPT_DIR = path.join(ROOT, 'userscript');
const GESTURES_USERSCRIPT_OUT = path.join(USERSCRIPT_DIR, 'hold-2x-speed.user.js');
const SHIELD_USERSCRIPT_OUT = path.join(USERSCRIPT_DIR, 'popup-shield.user.js');

const coreSource = fs.readFileSync(CORE_PATH, 'utf8').trim();
const shieldSource = fs.readFileSync(SHIELD_PATH, 'utf8').trim();

fs.mkdirSync(USERSCRIPT_DIR, { recursive: true });

// 1) Safari Web Extension content script (Video Gestures v2.0.0)
const extensionContent = `/**
 * Hold 2x Speed & Video Gestures — Safari Web Extension Content Script (v2.0.0)
 * Auto-generated from src/core.js via scripts/build.js
 */
(function () {
  'use strict';

  if (window.__hold2xExtensionInitialized) return;
  window.__hold2xExtensionInitialized = true;

${coreSource}

  const Core = window.Hold2xCore;
  if (!Core) return;

  const api = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);
  const STORAGE_KEY = 'disabledSites';

  const frameHost = Core.normalizeHostname(window.location.hostname || '');
  let topHost = window.top === window
    ? frameHost
    : Core.extractHostname(document.referrer || '');

  const controller = Core.createHold2xController({
    window,
    document,
    enabled: true,
  });

  function applyDisabledSites(list) {
    const disabledSet = new Set(Array.isArray(list) ? list : []);
    const isDisabled =
      (topHost && disabledSet.has(topHost)) ||
      (frameHost && disabledSet.has(frameHost));
    controller.setEnabled(!isDisabled);
  }

  function handleFrameStateResponse(resp) {
    if (!resp || typeof resp !== 'object') return;
    if (resp.topHostname) topHost = resp.topHostname;
    if (typeof resp.enabled === 'boolean') {
      controller.setEnabled(resp.enabled);
    } else if (resp.disabledSites) {
      applyDisabledSites(resp.disabledSites);
    }
  }

  if (api && api.runtime && typeof api.runtime.sendMessage === 'function') {
    try {
      if (typeof browser !== 'undefined' && api === browser) {
        api.runtime
          .sendMessage({ type: 'GET_FRAME_STATE' })
          .then(handleFrameStateResponse)
          .catch(() => {});
      } else {
        api.runtime.sendMessage({ type: 'GET_FRAME_STATE' }, handleFrameStateResponse);
      }
    } catch (_) {}
  }

  if (api && api.storage && api.storage.local) {
    try {
      const res = api.storage.local.get({ [STORAGE_KEY]: [] });
      if (res && typeof res.then === 'function') {
        res.then((data) => applyDisabledSites(data[STORAGE_KEY])).catch(() => {});
      }
    } catch (_) {}

    if (api.storage.onChanged) {
      api.storage.onChanged.addListener((changes, areaName) => {
        if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
        applyDisabledSites(changes[STORAGE_KEY].newValue || []);
      });
    }
  }

  if (api && api.runtime && api.runtime.onMessage) {
    api.runtime.onMessage.addListener((message) => {
      if (!message || message.type !== 'SITE_TOGGLED') return;
      const toggledHost = Core.normalizeHostname(message.hostname || '');
      if (toggledHost && (toggledHost === topHost || toggledHost === frameHost || !topHost)) {
        if (!topHost) topHost = toggledHost;
        controller.setEnabled(Boolean(message.enabled));
      }
    });
  }
})();
`;

fs.writeFileSync(EXT_OUT, extensionContent, 'utf8');
console.log('Built:', EXT_OUT);

// 2) Script 1: Standalone iOS/iPadOS Safari Userscript — Video Gestures (v2.0.1)
const gesturesUserscript = `// ==UserScript==
// @name         睇片手勢神器：長按 2×＋滑動進度條＋雙擊 10 秒＋原生全螢幕
// @namespace    https://github.com/thlll8888/hold-2x-speed
// @version      2.0.1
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

${coreSource}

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
`;

fs.writeFileSync(GESTURES_USERSCRIPT_OUT, gesturesUserscript, 'utf8');
console.log('Built:', GESTURES_USERSCRIPT_OUT);

// 3) Script 2: Standalone iOS/iPadOS Safari Userscript — Popup & Click-Hijack Shield (v1.1.0)
// Uses `@inject-into auto` + `@grant none` so window.open, anchor.click, & form.submit interception
// runs directly in the webpage's JavaScript world (and falls back cleanly on strict-CSP sites).
const shieldUserscript = `// ==UserScript==
// @name         防亂跳廣告頁護盾 (Video Popup Shield)
// @namespace    https://github.com/thlll8888/hold-2x-speed
// @version      1.1.0
// @description  開片、睇片同閂片時攔截偷偷彈出的陌生廣告分頁、假關閉掣跳轉與透明誤觸層，不觸發網站反 AdBlock 封鎖，並附「仍要開啟」防誤殺提示。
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

${shieldSource}

  const Shield = window.PopupShieldCore;
  if (!Shield) return;

  Shield.createPopupShieldController({
    window,
    document,
    enabled: true,
  });
})();
`;

fs.writeFileSync(SHIELD_USERSCRIPT_OUT, shieldUserscript, 'utf8');
console.log('Built:', SHIELD_USERSCRIPT_OUT);
