// Language server commands (restart the server, clean its workspace): in the command palette (F1) and behind the status bar's server
// status. Restarting stops the project's JDT LS; every tab of that project then reloads and attaches
// to a fresh one. Cleaning also deletes its workspace (index, build state) first.

import * as monaco from './monaco'
import { IQuickInputService } from '@monaco/platform/quickinput/common/quickInput.js'
import { StandaloneServices } from '@monaco/editor/standalone/browser/standaloneServices.js'
import { messages, t } from '../i18n'

const M = messages({
  cleanAndRestart: { en: 'Clean and restart', zh: '清除並重新啟動' },
  cleanDetail: { en: "Deletes this project's JDT LS index and build state, then imports it again", zh: '刪除這個專案的 JDT LS 索引與建置狀態，重新匯入' },
  cancel: { en: 'Cancel', zh: '取消' },
  cleanWhen: {
    en: 'Clean only when the project import or build state is broken (a confused classpath, classes that exist but are not found)',
    zh: '專案匯入或建置狀態出問題時才需要清除（例如 classpath 錯亂、找不到明明存在的類別）',
  },
  cleaning: { en: 'Cleaning Java language server workspace…', zh: '正在清除 Java 語言伺服器的工作資料…' },
  restarting: { en: 'Restarting Java language server…', zh: '正在重新啟動 Java 語言伺服器…' },
  restartFailed: { en: 'Restart failed', zh: '重新啟動失敗' },
  runtimeInfo: { en: 'Java runtime (Enter copies everything)', zh: 'Java 執行環境（Enter 複製全部）' },
  reloadProjects: { en: 'Java: Reload Projects', zh: 'Java：重新載入專案設定' },
  reloadDetail: {
    en: 'Read pom.xml / build.gradle again (dependencies, Java version, source folders). Lighter than a restart; clean the workspace only if this does not help.',
    zh: '重新讀 pom.xml／build.gradle（相依套件、Java 版本、原始碼資料夾）。比重新啟動輕；這樣沒用才需要清除工作資料。',
  },
  reloading: { en: 'Reloading {0} project(s)…', zh: '正在重新載入 {0} 個專案…' },
  restartServer: { en: 'Java: Restart Language Server', zh: 'Java：重新啟動語言伺服器' },
  cleanWorkspace: { en: 'Java: Clean Language Server Workspace', zh: 'Java：清除語言伺服器工作資料' },
  showRuntimeInfo: { en: 'Java: Show Runtime Info', zh: 'Java：顯示執行環境資訊' },
  languageServer: { en: 'Java language server', zh: 'Java 語言伺服器' },
  manageTrust: { en: 'Java: Trust or Distrust This Workspace…', zh: 'Java：信任／不信任這個工作區…' },
  manageTrustDetail: {
    en: 'A workspace not trusted runs in lightweight mode: its build is not imported, so its build scripts do not run',
    zh: '不信任的工作區用輕量模式：不匯入建置，所以不會執行它的建置腳本',
  },
})

export type ServerMenuHost = {
  trust: () => Promise<void>
  restart: (clean: boolean) => Promise<{ ok: boolean; reason?: string }>
  reload: () => Promise<{ ok: boolean; reason?: string; count?: number }>
  info: () => Promise<string[]>
  status: (text: string, error?: boolean) => void
}

export function registerServerMenu(editor: monaco.editor.IStandaloneCodeEditor, host: ServerMenuHost, statusElement: HTMLElement) {
  const quick = () => StandaloneServices.get(IQuickInputService)

  async function restart(clean: boolean): Promise<void> {
    if (clean) {
      const answer = await quick().pick(
        [
          { label: t(M.cleanAndRestart), description: t(M.cleanDetail), value: true },
          { label: t(M.cancel), value: false },
        ],
        { placeHolder: t(M.cleanWhen) },
      )
      if ((answer as { value?: boolean } | undefined)?.value !== true) return
    }
    host.status(t(clean ? M.cleaning : M.restarting))
    const result = await host.restart(clean).catch((error) => ({ ok: false, reason: String(error?.message ?? error) }))
    // On success the worker detaches this tab, which then reloads by itself.
    if (!result.ok) host.status(result.reason ?? t(M.restartFailed), true)
  }

  async function showInfo(): Promise<void> {
    const lines = await host.info().catch((error) => [String(error?.message ?? error)])
    const picker = quick().createQuickPick()
    picker.placeholder = t(M.runtimeInfo)
    picker.items = lines.map((line) => ({ label: line }))
    picker.matchOnLabel = true
    picker.onDidAccept(() => {
      void navigator.clipboard?.writeText(lines.join('\n')).catch(() => {})
      picker.hide()
    })
    picker.onDidHide(() => picker.dispose())
    picker.show()
  }

  async function reload(): Promise<void> {
    const result = await host.reload().catch((error) => ({ ok: false, reason: String(error?.message ?? error), count: 0 }))
    host.status(result.ok ? t(M.reloading, result.count ?? 0) : result.reason ?? t(M.restartFailed), !result.ok)
  }

  const actions = [
    { id: 'orca-java.reloadProjects', label: t(M.reloadProjects), detail: t(M.reloadDetail), run: () => reload() },
    { id: 'orca-java.restartServer', label: t(M.restartServer), run: () => restart(false) },
    { id: 'orca-java.cleanWorkspace', label: t(M.cleanWorkspace), run: () => restart(true) },
    { id: 'orca-java.runtimeInfo', label: t(M.showRuntimeInfo), run: () => showInfo() },
    { id: 'orca-java.manageTrust', label: t(M.manageTrust), detail: t(M.manageTrustDetail), run: () => host.trust() },
  ]
  for (const action of actions) editor.addAction({ id: action.id, label: action.label, run: () => void action.run() })

  statusElement.setAttribute('role', 'button')
  statusElement.tabIndex = 0
  statusElement.style.cursor = 'pointer'
  const openMenu = async () => {
    const chosen = (await quick().pick(
      actions.map((a) => ({ label: a.label, id: a.id, detail: (a as { detail?: string }).detail })),
      { placeHolder: t(M.languageServer) },
    )) as { id?: string } | undefined
    void actions.find((a) => a.id === chosen?.id)?.run()
  }
  statusElement.onclick = () => void openMenu()
  statusElement.onkeydown = (event) => {
    if (event.key === 'Enter' || event.key === ' ') void openMenu()
  }
}
