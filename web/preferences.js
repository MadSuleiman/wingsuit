export const defaults = Object.freeze({
  profile: 'balanced', theme: 'system', gain: 0, input: '', limit: 0, startMuted: false, wake: true,
  echoCancellation: true, noiseSuppression: true, autoGainControl: true
})
export const profiles = {
  eco: { name: 'Eco', ms: 20, note: 'Fewer updates for longer sessions. Starts with a 60 ms buffer.' },
  balanced: { name: 'Balanced', ms: 10, note: 'Everyday voice and dictation. Starts with a 30 ms buffer.' },
  low: { name: 'Low latency', ms: 5, note: 'Fastest response on stable connections. Starts with a 20 ms buffer and may use more CPU.' }
}
export const filters = ['echoCancellation', 'noiseSuppression', 'autoGainControl']
const storageKey = 'wingsuit.preferences'

export function normalizePrefs(raw) {
  const prefs = { ...defaults }
  if (!raw || typeof raw !== 'object') return prefs
  if (typeof raw.profile === 'string' && Object.hasOwn(profiles, raw.profile)) prefs.profile = raw.profile
  if (['light', 'dark', 'system'].includes(raw.theme)) prefs.theme = raw.theme
  if ([0, 5, 15, 30, 60].includes(raw.limit)) prefs.limit = raw.limit
  if (Number.isInteger(raw.gain)) prefs.gain = Math.max(-12, Math.min(12, raw.gain))
  if (typeof raw.input === 'string' && raw.input.length < 1024) prefs.input = raw.input
  for (const name of [...filters, 'wake', 'startMuted']) {
    if (typeof raw[name] === 'boolean') prefs[name] = raw[name]
  }
  return prefs
}

export function loadPrefs() {
  try {
    localStorage.removeItem('micrelay.session')
    const prefs = normalizePrefs(JSON.parse(localStorage.getItem(storageKey) ?? localStorage.getItem('micrelay.preferences')))
    if (localStorage.getItem('micrelay.preferences')) {
      localStorage.setItem(storageKey, JSON.stringify(prefs))
      localStorage.removeItem('micrelay.preferences')
    }
    return prefs
  } catch { return { ...defaults } }
}

export function savePrefs(prefs) {
  try { localStorage.setItem(storageKey, JSON.stringify(normalizePrefs(prefs))) }
  catch { /* Private browsing can restrict storage. The controls still work. */ }
}

export const gainFactor = db => 10 ** (db / 20)
export const autoStopAt = (start, minutes) => minutes ? start + minutes * 60_000 : Infinity

export function elapsed(time) {
  const seconds = Math.max(0, Math.floor(time / 1000))
  const pad = n => String(n).padStart(2, '0')
  return pad(Math.floor(seconds / 60)) + ':' + pad(seconds % 60)
}
