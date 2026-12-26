(function () {
  'use strict';

  const api = typeof browser !== 'undefined' ? browser : chrome;
  const STORAGE_KEY = 'disabledSites';

  const hostEl = document.getElementById('current-host');
  const toggleEl = document.getElementById('site-toggle');
  const statusEl = document.getElementById('status-text');
  const disabledSectionEl = document.getElementById('disabled-section');
  const disabledListEl = document.getElementById('disabled-list');

  let currentHost = '';
  let currentTabId = null;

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
    const res = await api.storage.local.get({ [STORAGE_KEY]: [] });
    return Array.isArray(res[STORAGE_KEY]) ? res[STORAGE_KEY] : [];
  }

  async function saveDisabledSites(list) {
    await api.storage.local.set({ [STORAGE_KEY]: list });
  }

  function updateStatusUI(enabled) {
    toggleEl.checked = enabled;
    if (!currentHost) {
      statusEl.textContent = '此頁面不支援開關設定（例如系統頁或空白頁）';
      statusEl.classList.remove('is-off');
      return;
    }
    if (enabled) {
      statusEl.textContent = '已在此網站啟用（長按影片右中位置即可 2× 加速）';
      statusEl.classList.remove('is-off');
    } else {
      statusEl.textContent = '已在此網站停用（可隨時重新開啟）';
      statusEl.classList.add('is-off');
    }
  }

  function renderDisabledList(sites) {
    disabledListEl.innerHTML = '';
    if (!sites.length) {
      disabledSectionEl.hidden = true;
      return;
    }

    disabledSectionEl.hidden = false;
    sites.forEach((site) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.textContent = site;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '重新啟用';
      btn.addEventListener('click', async () => {
        const current = await getDisabledSites();
        const next = current.filter((item) => item !== site);
        await saveDisabledSites(next);
        if (site === currentHost) {
          updateStatusUI(true);
          notifyCurrentTab(true);
        }
        renderDisabledList(next);
      });

      li.appendChild(name);
      li.appendChild(btn);
      disabledListEl.appendChild(li);
    });
  }

  function notifyCurrentTab(enabled) {
    if (currentTabId === null || !currentHost) return;
    try {
      api.tabs.sendMessage(currentTabId, {
        type: 'SITE_TOGGLED',
        hostname: currentHost,
        enabled,
      }).catch(() => {});
    } catch (_) {
      // Tab may not have a content script running
    }
  }

  async function init() {
    try {
      const tabs = await api.tabs.query({ active: true, currentWindow: true });
      const activeTab = tabs && tabs[0];
      if (activeTab) {
        currentTabId = activeTab.id;
        currentHost = extractHostname(activeTab.url || '');
      }
    } catch (_) {
      currentHost = '';
    }

    const disabledSites = await getDisabledSites();
    renderDisabledList(disabledSites);

    if (!currentHost) {
      hostEl.textContent = '非一般網頁';
      toggleEl.disabled = true;
      updateStatusUI(false);
      return;
    }

    hostEl.textContent = currentHost;
    toggleEl.disabled = false;
    const isEnabled = !disabledSites.includes(currentHost);
    updateStatusUI(isEnabled);
  }

  toggleEl.addEventListener('change', async () => {
    if (!currentHost) return;
    const nextEnabled = toggleEl.checked;
    const current = new Set(await getDisabledSites());
    if (nextEnabled) {
      current.delete(currentHost);
    } else {
      current.add(currentHost);
    }
    const nextList = Array.from(current).sort();
    await saveDisabledSites(nextList);
    updateStatusUI(nextEnabled);
    renderDisabledList(nextList);
    notifyCurrentTab(nextEnabled);
  });

  init();
})();
