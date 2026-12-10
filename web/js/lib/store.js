/**
 * Client state. Two kinds, kept apart on purpose.
 *
 *   CACHE    server truth — tracks catalogue and the readiness summary.
 *            Never mutated locally except by a refresh from the server.
 *   UI       what the browser alone knows — current track, view, live study
 *            session, tutor transcript. Lost on reload by design.
 *
 * Nothing user-owned is persisted in the browser any more; that is the whole
 * point of progress-service. The only thing in sessionStorage is the token.
 */
export const CACHE = { tracks: null, byId: {}, summary: null };
export const UI = { track: null, view: "home", arg: null, session: null, chat: {}, tutor: null };

const listeners = new Set();
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const emit = () => listeners.forEach(fn => fn());

export const track = () => CACHE.byId[UI.track] || null;
export const summaryFor = id => CACHE.summary?.tracks?.[id || UI.track] || null;

export function domainList(trackId) {
  const t = CACHE.byId[trackId || UI.track];
  return t ? t.domains : [];
}
export function domainName(trackId, key) {
  return domainList(trackId).find(d => d.key === key)?.name || key;
}
export function domainHex(trackId, key) {
  return domainList(trackId).find(d => d.key === key)?.hex || "#9A93AD";
}
export const shuffle = a => {
  for (let i = a.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [a[i], a[j]] = [a[j], a[i]]; }
  return a;
};
