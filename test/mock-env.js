'use strict';

/**
 * Shared deterministic mock DOM & Window environment for unit & stress tests.
 */
function createMockEnv(opts = {}) {
  let currentTime = 1000;
  let nextTimerId = 1;
  const timers = new Map();

  function createEventTarget() {
    const listeners = new Map();
    return {
      _listeners: listeners,
      addEventListener(type, fn, options) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push({ fn, options });
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.findIndex((item) => item.fn === fn);
        if (idx !== -1) list.splice(idx, 1);
      },
      listenerCount(type) {
        return (listeners.get(type) || []).length;
      },
      dispatch(type, eventObj) {
        const list = (listeners.get(type) || []).slice();
        for (const item of list) {
          item.fn(eventObj);
        }
      },
    };
  }

  function createMockStyle() {
    const props = {};
    return new Proxy(props, {
      get(target, prop) {
        if (prop === 'setProperty') {
          return function (name, val) {
            target[name] = val;
            const camel = name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
            target[camel] = val;
          };
        }
        return target[prop] ?? '';
      },
      set(target, prop, val) {
        target[prop] = val;
        return true;
      },
    });
  }

  let documentElement = null;

  function createMockElement(tagName) {
    const target = createEventTarget();
    const classes = new Set();
    const children = [];
    const el = Object.assign(target, {
      tagName: tagName.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      href: '',
      type: '',
      style: createMockStyle(),
      children,
      parentNode: null,
      shadowRoot: null,
      attributes: {},
      setAttribute(k, v) {
        this.attributes[k] = String(v);
      },
      getAttribute(k) {
        return this.attributes[k] ?? null;
      },
      classList: {
        add(c) { classes.add(c); },
        remove(c) { classes.delete(c); },
        contains(c) { return classes.has(c); },
      },
      appendChild(child) {
        if (child.parentNode && child.parentNode.removeChild) {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx !== -1) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      contains(other) {
        if (other === el) return true;
        for (const ch of children) {
          if (ch.contains(other)) return true;
        }
        return false;
      },
      attachShadow() {
        const root = createMockElement('#shadow-root');
        el.shadowRoot = root;
        return root;
      },
      matchesSimple(selector) {
        const parts = selector.split(',').map((s) => s.trim());
        for (const p of parts) {
          if (p === '*') return true;
          if (p.startsWith('#') && el.id === p.slice(1)) return true;
          if (p.startsWith('[') && p.endsWith(']')) {
            const inner = p.slice(1, -1);
            if (inner.includes('=')) {
              const [k, rawV] = inner.split('=');
              const v = rawV.replace(/^["']|["']$/g, '');
              if (el.getAttribute(k) === v) return true;
            } else if (el.getAttribute(inner) !== null || (inner === 'href' && el.href)) {
              return true;
            }
          }
          if (p === 'a[href]' && el.tagName === 'A' && el.href) return true;
          if (el.tagName === p.toUpperCase()) return true;
        }
        return false;
      },
      querySelectorAll(selector) {
        const results = [];
        function walk(node) {
          for (const ch of node.children || []) {
            if (ch.matchesSimple(selector)) results.push(ch);
            walk(ch);
          }
        }
        walk(el);
        return results;
      },
      querySelector(selector) {
        return el.querySelectorAll(selector)[0] || null;
      },
      closest(selector) {
        let cur = el;
        while (cur) {
          if (cur.matchesSimple && cur.matchesSimple(selector)) return cur;
          cur = cur.parentNode;
        }
        return null;
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 };
      },
    });

    Object.defineProperty(el, 'isConnected', {
      get() {
        let cur = el;
        while (cur) {
          if (cur === documentElement) return true;
          cur = cur.parentNode;
        }
        return false;
      },
    });

    return el;
  }

  documentElement = createMockElement('html');
  const body = createMockElement('body');
  documentElement.appendChild(body);

  const doc = Object.assign(createEventTarget(), {
    hidden: false,
    documentElement,
    body,
    fullscreenElement: null,
    webkitFullscreenElement: null,
    createElement: createMockElement,
    querySelectorAll(selector) {
      return documentElement.querySelectorAll(selector);
    },
    querySelector(selector) {
      return documentElement.querySelector(selector);
    },
  });

  const win = Object.assign(createEventTarget(), {
    innerWidth: opts.innerWidth || 390,
    innerHeight: opts.innerHeight || 844,
    location: { href: opts.href || 'https://anime.example.com/watch/1' },
    getComputedStyle(el) {
      return {
        display: el.style.display || 'block',
        visibility: el.style.visibility || 'visible',
        opacity: el.style.opacity || '1',
        position: el.style.position || 'static',
        zIndex: el.style.zIndex || 'auto',
        pointerEvents: el.style.pointerEvents || 'auto',
        backgroundColor: el.style.backgroundColor || 'transparent',
        backgroundImage: el.style.backgroundImage || 'none',
      };
    },
    getSelection() {
      return { removeAllRanges() {} };
    },
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.set(id, { fn, fireAt: currentTime + ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
  });

  function advanceTime(ms) {
    currentTime += ms;
    let progressed = true;
    while (progressed) {
      progressed = false;
      for (const [id, entry] of Array.from(timers.entries())) {
        if (entry.fireAt <= currentTime) {
          timers.delete(id);
          entry.fn();
          progressed = true;
        }
      }
    }
  }

  function createVideo(overrides = {}) {
    const rect = overrides.rect || {
      left: 0,
      top: 100,
      width: 390,
      height: 220,
      right: 390,
      bottom: 320,
    };
    const video = createMockElement('video');
    video.paused = overrides.paused ?? false;
    video.ended = overrides.ended ?? false;
    video.readyState = overrides.readyState ?? 4;
    video.currentTime = overrides.currentTime ?? 60;
    video.duration = overrides.duration ?? 1200;
    video.playbackRate = overrides.playbackRate ?? 1.0;
    video.webkitDisplayingFullscreen = false;
    video.webkitSupportsFullscreen = overrides.webkitSupportsFullscreen ?? true;
    video._fsCalls = [];
    if (overrides.noWebkitFs !== true) {
      video.webkitEnterFullscreen = function () {
        video._fsCalls.push('webkitEnterFullscreen');
      };
    }
    if (overrides.withStandardFs) {
      video.requestFullscreen = function () {
        video._fsCalls.push('requestFullscreen');
        return Promise.resolve();
      };
    }
    video.getBoundingClientRect = () => rect;
    return video;
  }

  function makeTouchEvent(touches, changedTouches, target) {
    return {
      touches,
      changedTouches: changedTouches || touches,
      target: target || body,
      cancelable: true,
      isTrusted: true,
      defaultPrevented: false,
      stopped: false,
      immediateStopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.immediateStopped = true; },
    };
  }

  return {
    win,
    doc,
    body,
    now: () => currentTime,
    advanceTime,
    pendingTimerCount: () => timers.size,
    createVideo,
    createMockElement,
    makeTouchEvent,
  };
}

module.exports = { createMockEnv };
