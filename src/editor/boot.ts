// The editor frame's entry. Monaco reads its own UI strings (context menu, find box, quick input)
// when its modules are first evaluated, so the language is decided here, before any of them load.
import { language, setLocale } from '../i18n'

declare const orca: import('orca/frame').OrcaFrameApi

/** Plain-text three-way merge stand-in: take the side that changed; mine wins a real conflict. */
function mergeText(base: string, outside: string, mine: string): string {
  if (mine === base) return outside
  if (outside === base) return mine
  return mine
}

function fail(error: any): void {
  console.error(error)
  const status = document.getElementById('status-server')
  if (status) {
    status.textContent = `Java editor failed: ${error?.message ?? error}`
    status.dataset.state = 'error'
  }
}

async function boot(): Promise<void> {
  const documentApi = orca.document
  if (!documentApi) throw new Error('this page runs as an Orca custom editor')
  // The locale is in once the session is.
  const session = await documentApi.session<string>({ merge: mergeText, debounceMs: 300 })
  // “Display language” in the plugin settings wins over Orca's own language.
  const chosen = await orca.settings.get('language').catch(() => undefined)
  setLocale(chosen === 'en' || chosen === 'zh-TW' ? chosen : orca.locale)
  document.documentElement.lang = language() === 'zh' ? 'zh-Hant' : 'en'
  if (language() === 'zh') {
    try {
      // Monaco's Traditional Chinese pack, built to its own file: it sets globalThis._VSCODE_NLS_MESSAGES.
      await import(new URL('./nls.zh-tw.js', import.meta.url).href)
    } catch (error) {
      console.warn(`[orca-java] Monaco's zh-tw messages did not load; its own menus stay in English`, error)
    }
  }
  const { main } = await import('./main')
  await main(session)
}

boot().catch(fail)
