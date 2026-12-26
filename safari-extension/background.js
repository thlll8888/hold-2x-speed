/**
 * Background script for Hold 2x Speed Safari Web Extension.
 * Resolves each frame's top-level tab hostname (so disabling a site also disables
 * cross-origin embedded video iframes on that page) and manages disabledSites storage.
 */
(function () {
  'use strict';

  const api = typeof browser !== 'undefined' ? browser : chrome;
  const STORAGE_KEY = 'disabledSites';

  function normalizeHostname(hostname) {
    if (!hostname || typeof hostname !== 'string') return '';
    return hostname.trim().toLowerCase().replace(/^www\./, '');
  }

  function extractHostname(url) {
    if (!url || typeof url !== 'string') return '';
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      return normalizeHostname(parsed.hostname);
    } catch (_) {
      return '';
    }
  }

  async function getDisabledSites() {
    const result = await api.storage.local.get({ [STORAGE_KEY]: [] });
    return Array.isArray(result[STORAGE_KEY]) ? result[STORAGE_KEY] : [];
  }

  async function setSiteDisabled(hostname, disabled) {
    const normalized = normalizeHostname(hostname);
    if (!normalized) return [];

    const current = new Set(await getDisabledSites());
    if (disabled) {
      current.add(normalized);
    } else {
      current.delete(normalized);
    }
    const nextList = Array.from(current).sort();
    await api.storage.local.set({ [STORAGE_KEY]: nextList });
    return nextList;
  }

  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object') return false;

    if (message.type === 'GET_FRAME_STATE') {
      const topUrl = sender && sender.tab && sender.tab.url ? sender.tab.url : '';
      const topHostname = extractHostname(topUrl);
      const frameHostname = extractHostname(sender && sender.url ? sender.url : '');

      getDisabledSites()
        .then((disabledSites) => {
          const disabledSet = new Set(disabledSites);
          const isDisabled =
            (topHostname && disabledSet.has(topHostname)) ||
            (frameHostname && disabledSet.has(frameHostname));

          sendResponse({
            topHostname,
            frameHostname,
            enabled: !isDisabled,
            disabledSites,
          });
        })
        .catch(() => {
          sendResponse({
            topHostname,
            frameHostname,
            enabled: true,
            disabledSites: [],
          });
        });
      return true;
    }

    if (message.type === 'SET_SITE_DISABLED') {
      setSiteDisabled(message.hostname, Boolean(message.disabled))
        .then((disabledSites) => {
          sendResponse({ ok: true, disabledSites });
        })
        .catch((err) => {
          sendResponse({ ok: false, error: String(err) });
        });
      return true;
    }

    return false;
  });
})();
