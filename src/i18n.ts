// The plugin's own text in English and Traditional Chinese, for the editor frame and the worker.
// A message carries both languages where it is defined, so one cannot be added without the other:
//
//   const M = messages({ paused: { en: 'Paused ({0})', zh: '已暫停（{0}）' } })
//   t(M.paused, reason)
//
// Text that comes from JDT LS (diagnostics, quick fixes, progress) stays as the server sends it.

export type Message = { readonly en: string; readonly zh: string }
export type Language = 'en' | 'zh'

let current: Language = 'en'

/** Chinese locales (zh, zh-TW, zh-Hant, zh-HK, zh-CN…) read Traditional Chinese; the rest English. */
export function languageOf(tag: string | null | undefined): Language {
  return /^zh(?:[-_]|$)/i.test((tag ?? '').trim()) ? 'zh' : 'en'
}

/** Sets the language from a BCP-47 tag such as Orca's UI locale. */
export function setLocale(tag: string | null | undefined): void {
  current = languageOf(tag)
}

export const language = (): Language => current

/** Declares a group of messages; the result is the same object, typed. */
export function messages<T extends Record<string, Message>>(group: T): T {
  return group
}

/** The message in the current language, with {0}, {1}… replaced by `args`. */
export function t(message: Message, ...args: unknown[]): string {
  return message[current].replace(/\{(\d+)\}/g, (placeholder, index) => {
    const value = args[Number(index)]
    return value === undefined ? placeholder : String(value)
  })
}
