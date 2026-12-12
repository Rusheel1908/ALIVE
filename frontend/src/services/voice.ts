import { settingsStore } from '../state/settings'

const lastSpoken = new Map<string, number>()

/**
 * Speaks a short alert. `key` prevents the same alert repeating: an alert with the
 * same key is not spoken again within `cooldownMs`.
 */
export function speak(text: string, key: string, cooldownMs = 60_000): void {
  const { voice, language } = settingsStore.get()
  if (!voice || !('speechSynthesis' in window)) return
  const now = Date.now()
  if (now - (lastSpoken.get(key) ?? 0) < cooldownMs) return
  lastSpoken.set(key, now)
  const u = new SpeechSynthesisUtterance(text)
  u.lang = language === 'kn' ? 'kn-IN' : 'en-IN'
  u.rate = 1.02
  const match = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(u.lang.toLowerCase().slice(0, 2)))
  if (match) u.voice = match
  speechSynthesis.speak(u)
}

export function testVoice(text: string): void {
  speak(text, `test-${Date.now()}`, 0)
}
