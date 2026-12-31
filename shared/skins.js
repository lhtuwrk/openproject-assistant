// skins.js — the Style choice (Settings and Quick settings): one value over three
// exclusive chrome.storage.local flags, plus one on top of the iOS flag: "cards" is our own
// work-package pages (pages/worklist.*), with the iOS style on the pages we have no own version of. A missing key is "never set": Jira style
// defaults on, the other two off. "none" turns all three off.

export const SKINS = { jira: '__blm_jira_skin', ui2: '__blm_ui2', ios: '__blm_ios' };
export const SKIN_KEYS = Object.values(SKINS);
export const CARDS_KEY = '__blm_native';
export const FAST_KEY = '__blm_jira_fast';   // Jira style and OpenProject's own look: our own pages that look the same (content/fast/); on unless false
const DEFAULTS = { __blm_jira_skin: true, __blm_ui2: false, __blm_ios: false };

/** 'cards' | 'ios' | 'ui2' | 'jira' | 'none' from stored flags (missing keys use the defaults). */
export function currentSkin(stored) {
  const on = k => stored[k] ?? DEFAULTS[k];
  if (on(SKINS.ios)) return stored[CARDS_KEY] === true ? 'cards' : 'ios';
  if (on(SKINS.ui2)) return 'ui2';
  if (on(SKINS.jira)) return 'jira';
  return 'none';
}

/** The style sheet OpenProject's own pages get: the iOS one under "cards". */
export const pageSkin = stored => { const s = currentSkin(stored); return s === 'cards' ? 'ios' : s; };

/** Writes every flag so exactly the chosen style (or none) is on. */
export function setSkin(value) {
  const flag = value === 'cards' ? 'ios' : value;
  return chrome.storage.local.set({ ...Object.fromEntries(SKIN_KEYS.map(k => [k, SKINS[flag] === k])), [CARDS_KEY]: value === 'cards' });
}

/** Calls fn(skin) whenever any of the flags changes, with the merged state. */
export async function watchSkin(fn) {
  const keys = [...SKIN_KEYS, CARDS_KEY], state = await chrome.storage.local.get(keys);
  fn(currentSkin(state));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !keys.some(k => k in changes)) return;
    for (const k of keys) if (k in changes) state[k] = changes[k].newValue;
    fn(currentSkin(state));
  });
}
