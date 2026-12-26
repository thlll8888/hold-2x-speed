#!/usr/bin/env node
/**
 * Build script that packages src/core.js into:
 *   1. safari-extension/content.js  (Safari Web Extension MV3 content script)
 *   2. userscript/hold-2x-speed.user.js (Standalone iOS Safari Userscript for Stay / Userscripts)
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const CORE_PATH = path.join(ROOT, 'src', 'core.js');
const EXT_OUT = path.join(ROOT, 'safari-extension', 'content.js');
const USERSCRIPT_DIR = path.join(ROOT, 'userscript');
const USERSCRIPT_OUT = path.join(USERSCRIPT_DIR, 'hold-2x-speed.user.js');

const coreSource = fs.readFileSync(CORE_PATH, 'utf8').trim();

// 1) Build Safari Web Extension content script
const extensionContent = `/**
 * Hold 2x Speed — Safari Web Extension Content Script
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

  // Ask background script for the true top-level tab hostname (works across cross-origin iframes)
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
    } catch (_) {
      // Fallback to direct storage read below
    }
  }

  // Also check storage directly & listen for live updates from popup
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

  // Instant update when popup toggles the current tab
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

// 2) Build Standalone iOS Safari Userscript (for Stay / Userscripts app)
fs.mkdirSync(USERSCRIPT_DIR, { recursive: true });

const userscriptContent = `// ==UserScript==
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
`;

fs.writeFileSync(USERSCRIPT_OUT, userscriptContent, 'utf8');
console.log('Built:', USERSCRIPT_OUT);
