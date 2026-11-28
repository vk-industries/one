import { useCallback, useEffect, useState } from 'react';
import { store, onStoreChange } from './storage';

const FAV = 'one.favorites';
const REC = 'one.recents';

function useStored(key, initial) {
  const [value, setValue] = useState(() => store.get(key, initial));
  useEffect(() => onStoreChange((k) => { if (k === key) setValue(store.get(key, initial)); }), [key, initial]);
  return value;
}

/** Favourite + recently-used tools, persisted on this device. */
export function useToolPrefs() {
  const favorites = useStored(FAV, []);
  const recents = useStored(REC, []);

  const toggleFavorite = useCallback((id) => {
    const cur = store.get(FAV, []);
    store.set(FAV, cur.includes(id) ? cur.filter((x) => x !== id) : [id, ...cur]);
    return !cur.includes(id);
  }, []);

  const pushRecent = useCallback((id) => {
    const cur = store.get(REC, []).filter((x) => x !== id);
    store.set(REC, [id, ...cur].slice(0, 8));
  }, []);

  return { favorites, recents, toggleFavorite, pushRecent, isFavorite: (id) => favorites.includes(id) };
}
