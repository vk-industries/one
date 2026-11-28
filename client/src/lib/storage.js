// localStorage that never throws (private mode, blocked storage, SSR/prerender).
const mem = new Map();

export const store = {
  get(key, fallback = null) {
    try {
      const v = window.localStorage.getItem(key);
      return v == null ? fallback : JSON.parse(v);
    } catch {
      return mem.has(key) ? mem.get(key) : fallback;
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      mem.set(key, value);
    }
    listeners.forEach((l) => l(key));
  },
  remove(key) {
    try { window.localStorage.removeItem(key); } catch { /* ignore */ }
    mem.delete(key);
    listeners.forEach((l) => l(key));
  },
};

const listeners = new Set();
export const onStoreChange = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
