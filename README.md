<p align="center"><img src="assets/icon.png" width="128" alt="Brewhale"></p>

# Brewhale — Java for Orca

Brewhale gives [Orca](https://github.com/stablyai/orca)'s coding agents a real Java language server to ask, and gives you a full Java editor for the moments you want to look closer. It is built on Eclipse JDT LS and understands Maven, Gradle and Lombok.

[中文說明](#中文說明)

![An agent's shell in Orca asking orca-java for the references of a method, a file's outline and the compile errors of a file it just wrote](assets/screenshots/agent.png)

## The idea

In Orca, agents write most of the code and you check their work. Brewhale is built around that split.

- **Agents get answers whenever they ask.** Instead of guessing with grep, an agent asks where a method is declared, who calls it and whether the code still compiles. The project's language server starts with the first question and stops after a while without any, so several worktrees with an agent each do not keep a server running each.
- **You get the editor when you want it.** `.java` files open in Orca's own editor as usual. Switch a tab to the Java view for completion, refactoring, running, debugging, tests and coverage.
- **Nothing from a project runs until you trust it.** Importing a Maven or Gradle build runs its scripts, so Brewhale waits for you to trust the workspace. Until then it answers from the sources alone.

**Java** in Orca's status bar shows which language servers are running, which of them only serve agents, and whether a project still waits for your trust.

## For agents

### What they can ask

| Question | MCP tool | `orca-java` command |
| --- | --- | --- |
| Where is this declared? | `java_definition` | `definition` |
| Who uses it, who calls it? | `java_references`, `java_callers` | `references`, `callers` |
| What implements or extends it, what does it extend? | `java_implementations`, `java_subtypes`, `java_supertypes` | `implementations`, `subtypes`, `supertypes` |
| What is this name, with its Javadoc? | `java_hover` | `hover` |
| What is in this file, where is this type? | `java_outline`, `java_symbols` | `outline`, `symbols` |
| Does it compile? | `java_problems` | `problems` |
| What did the uncommitted changes do to the public API? | `java_api_changes` | `api-changes` |

### How they get it

- **Agents that Orca starts** receive the MCP tools on their own, with a short note on when to use them.
- **Agents in a plain terminal** use the `orca-java` command. Run **Java: Copy Agent Instructions** from Orca's command palette and paste the text into the project's `CLAUDE.md` or `AGENTS.md`.

### What the answers are like

- Plain text, with places as `path:line:column` relative to the agent's folder.
- They include unsaved changes in Java tabs, and a file the agent has just written is read before answering.
- When an answer is incomplete, it says why and what to do: the project is not trusted yet, the server is still starting, or the project needs a newer JDK than the machine has.

### After an agent edits

When Claude Code edits Java files in an Orca terminal and leaves new compile errors, its next step is stopped once and it is shown those errors, with file, line and source. Errors that were there before the edit are not counted. (See Known limitations for Windows.)

In the Java editor you can also hand things to an agent yourself: copy a location, a file's or the project's problems, failed tests or a program's output as text to paste into its prompt.

## For you: the Java editor

Open a `.java` file and switch the tab's view to **Java (JDT LS)**. Switch back to Source when you are done.

- **Read code.** Completion, errors as you type, hover with Javadoc, parameter hints. Go to definition, references, implementations; call and type hierarchy; outline, breadcrumbs and symbol search across the project. Library and JDK sources, decompiled when none are attached.
- **Change code.** Rename across files, extract, inline, change signature, move. Generate getters, setters, constructors, `equals`/`hashCode`, `toString` and overrides. Quick fixes, organize imports, formatting with your Eclipse profile, optionally on save and only for the lines you changed.
- **Run, debug and test.** Run | Debug above `main` and tests, `.vscode/launch.json`, attaching to a running JVM. Breakpoints with conditions, hit counts and logpoints; variables you can change; hot code replace. JUnit and TestNG results with expected and actual values, coverage, and repeated runs that find flaky tests. Maven and Gradle goals run in an Orca terminal.
- **Projects and JDKs.** Several Maven and Gradle projects in one workspace, each built with the JDK its Java version needs, found on your machine; if none is new enough, Brewhale offers to download one. A project view shows modules, source folders and resolved libraries. The project's `.vscode/settings.json`, `.editorconfig` and IntelliJ code style are read, so you share settings with colleagues on other editors. Lombok works with the version your build declares.

![Completion in a Lombok class, with inlay hints and Run | Debug lenses](assets/screenshots/completion.png)

![Paused at a breakpoint, with the variables of the current frame](assets/screenshots/debug.png)

![Test results: passed, failed with expected and actual values, and skipped](assets/screenshots/tests.png)

The editor's status bar shows the language server's state; click it to restart, reload projects or see what runs. **▶ Run** opens the run menu. More commands are in the context menu and its **Command Palette** (Orca keeps F1 for itself).

| | Keys |
| --- | --- |
| Symbol search | Shift+Alt+T, or double Shift |
| Call hierarchy | Shift+Alt+H |
| Project problems | Shift+Alt+M |
| Organize imports | Shift+Alt+O |
| Source actions (Generate…) | Alt+Insert |
| Debug / run without debugging / stop | F5 / Ctrl+F5 / Shift+F5 |
| Toggle breakpoint | F9 |
| Back from library source | Alt+← |

## Trust, privacy and network

**Trust.** Importing a Maven or Gradle build runs the project's build scripts, as running `mvn` or `gradle` there would. So a workspace is imported only after you trust it: run **Java: Trust Current Workspace** from Orca's command palette, or answer the Java editor's question. Before that, the project runs in lightweight mode: answers come from the sources, nothing from the project runs, and agents are told why. **Java: Stop Trusting Current Workspace** undoes it. Only you can trust a workspace; agents cannot.

**Privacy.** Brewhale sends nothing about you or your code anywhere: no telemetry, no error reports. It goes online only to download its own components, pinned and checked against their SHA-256, and a JDK when you accept the offer. **Download proxy** covers corporate networks, and **Download JDT LS automatically** can be turned off to work offline with your own JDT LS. A trusted build downloads its dependencies the way it would on the command line.

**Notifications.** Orca's command palette shows nothing a command returns, so Brewhale's palette commands, and clicking **Java** in Orca's status bar, report back with an Orca notification. Orca also forwards notifications to phones paired with Orca Mobile. These name a project by its folder only, never a full path or code.

**Agent queries** are read-only. They are served on 127.0.0.1 only, with a token kept in a folder only you can read, and can be turned off with **Let agents ask the language server**.

Report security issues privately as described in [SECURITY.md](SECURITY.md).

## Install

In a terminal where the `orca` CLI is available:

```sh
orca plugin install xclas721/orca-java-plugin
```

Orca lists what the plugin needs and prints the same command with `--approve <fingerprint>`; run that to install. The plugin runs a background worker while it is enabled, so agents can ask at any time. Update with `orca plugin update`. To pin a release, add its tag, such as `xclas721/orca-java-plugin@v1.2.3`; this repository's tags list every release.

**Requirements:** a recent Orca (the plugin tells Orca which versions it needs); Windows, macOS or Linux (glibc) on x64 or arm64; `node` on your `PATH` for the MCP tools.

### First steps

1. Open a folder with a Maven or Gradle project in Orca. Agents you start there can use the `java_*` tools right away.
2. Trust the workspace (see above) so that its build is imported.
3. The first time a language server is needed, Brewhale downloads its components (JDT LS, a Java runtime for it, Lombok, the debugger and the test runner; well over 100 MB) into `%LOCALAPPDATA%\orca-java` (Windows), `~/Library/Caches/orca-java` (macOS) or `~/.cache/orca-java` (Linux). Your project still builds with your own JDK.
4. For agents in plain terminals, add the text from **Java: Copy Agent Instructions** to `CLAUDE.md` or `AGENTS.md`.
5. When you want to look closer, switch a `.java` tab to **Java (JDT LS)**.

Settings are under the plugin in Orca's settings: JDKs, Lombok, formatter, save actions, Code Lens, download proxy, language server memory, and the display language (English or Traditional Chinese, following Orca by default).

## Known limitations

- Most testing by hand has been on Windows. macOS and Linux run the same automated checks in CI, including the ones against a real JDT LS. Reports are welcome.
- Linux with musl (such as Alpine) gets no downloaded runtime; set **Java for the language server** to your own JDK 21 or newer.
- Telling Claude Code about compile errors does not work on Windows yet, because Orca's Windows hook does not pass the plugin's answer back ([stablyai/orca#49004](https://github.com/stablyai/orca/issues/49004)). Agents in Orca's chat view do not trigger these hooks on any system.
- An empty `.java` file created from Orca's file tree cannot be matched to its path. Use **New Java Class, Interface, Enum or Record…** from the context menu, or write the class declaration first.
- Orca handles some shortcuts before the editor sees them, such as Ctrl+P, Ctrl+T and Ctrl+K chords. The run menu in the status bar and the Run | Debug lenses always work.

## Uninstall

```sh
orca plugin uninstall xclas721.brewhale
```

Then delete the cache folder named in First steps to free the downloaded components.

## License

Functional Source License 1.1, MIT future license ([FSL-1.1-MIT](LICENSE)).

- **Free** for any use except a Competing Use: personal, at work, inside your company, teaching, research. You may read, change and share the code.
- **Not allowed without a commercial license**: offering this plugin, or a product or service built from it, as a commercial product that competes with it (for example bundling it into another product or selling a renamed copy).
- **Each version becomes MIT** two years after it is released.

For a commercial license, open an issue or contact [xclas721](https://github.com/xclas721) on GitHub.

Components downloaded at run time keep their own licenses: JDT LS (EPL-2.0), JustJ JRE (GPLv2 with the Classpath Exception), Lombok (MIT), java-debug and vscode-java-test (MIT/EPL). See [NOTICE.md](NOTICE.md).

## Development

This repository is published from a private development repository. Each release is one commit with the built `dist/` included, because Orca installs a plugin from the files of a commit. Issues and bug reports are welcome. To build it yourself:

```sh
npm ci
npm run build
npm test
npm run test:upgrade   # the built plugin against a real JDT LS and test/fixtures/sample-maven
```

How it works inside, every setting and the test suites are described (in Traditional Chinese) in [README.zh-TW.md](README.zh-TW.md).

---

## 中文說明

Brewhale 讓 [Orca](https://github.com/stablyai/orca) 的 coding agent 有真正的 Java 語言伺服器可以問；你想細看程式時，也有完整的 Java 編輯器可以用。底層是 Eclipse JDT LS，支援 Maven、Gradle 和 Lombok。

### 設計想法

在 Orca 裡，程式大多是 agent 寫的，人負責檢查成果。Brewhale 就照這個分工設計：

- **agent 隨時問得到。** agent 不用再拿 grep 猜，直接問方法宣告在哪、誰呼叫它、現在還編譯得過嗎。專案的語言伺服器在第一個問題進來時才啟動，一陣子沒人問就自動關掉，所以好幾個 worktree 各有 agent，也不會各自常駐一個伺服器。
- **你要的時候才打開編輯器。** `.java` 照常用 Orca 自己的編輯器開。要補全、重構、執行、除錯、測試或看涵蓋率時，把分頁切到 Java 檢視。
- **你信任之前，專案裡的東西都不會執行。** 匯入 Maven 或 Gradle 會執行建置腳本，所以 Brewhale 等你信任工作區才匯入，在那之前只根據原始碼回答。

Orca 狀態列上的 **Java** 會顯示哪些語言伺服器在跑、哪些只給 agent 用，以及有沒有專案還在等你信任。

### 給 agent

**可以問什麼**

| 問題 | MCP 工具 | `orca-java` 指令 |
| --- | --- | --- |
| 這個宣告在哪？ | `java_definition` | `definition` |
| 誰用到它、誰呼叫它？ | `java_references`、`java_callers` | `references`、`callers` |
| 誰實作或繼承它、它繼承誰？ | `java_implementations`、`java_subtypes`、`java_supertypes` | `implementations`、`subtypes`、`supertypes` |
| 這個名稱是什麼、Javadoc 怎麼寫？ | `java_hover` | `hover` |
| 這個檔案裡有什麼、這個型別在哪？ | `java_outline`、`java_symbols` | `outline`、`symbols` |
| 編譯得過嗎？ | `java_problems` | `problems` |
| 還沒 commit 的修改改到哪些對外介面？ | `java_api_changes` | `api-changes` |

**怎麼拿到**

- **Orca 啟動的 agent** 會自動拿到這些 MCP 工具，也附有什麼時候該用的說明。
- **一般終端機裡的 agent** 用 `orca-java` 指令。從 Orca 命令面板執行 **Java: Copy Agent Instructions**，把複製的文字貼進專案的 `CLAUDE.md` 或 `AGENTS.md`。

**回答長什麼樣子**

- 純文字，位置寫成 `路徑:行:欄`，路徑相對於 agent 所在的資料夾。
- Java 分頁裡還沒存的修改也算在內；agent 剛寫好的檔案會先讀進去再回答。
- 答不完整時會說明原因和下一步，例如專案還沒信任、伺服器還在啟動，或專案需要比電腦上更新的 JDK。

**agent 改完程式之後**

Claude Code 在 Orca 終端機改了 Java 檔、留下新的編譯錯誤時，它的下一步會被攔下一次，並看到那些錯誤（檔案、行號和那一行程式）。修改前就有的錯誤不算。Windows 上的狀況見「已知限制」。

你也可以在 Java 編輯器裡把東西交給 agent：位置、單一檔案或整個專案的問題、失敗的測試、程式輸出，都能複製成文字貼進它的提示。

### 給你：Java 編輯器

打開 `.java` 檔，把分頁的檢視切成 **Java (JDT LS)**；用完切回 Source 就好。

- **看懂程式**：補全、即時錯誤、hover 與 Javadoc、參數提示；跳到定義、參考、實作；呼叫與型別階層；大綱、麵包屑、全專案符號搜尋；函式庫和 JDK 的原始碼，沒附原始碼就反編譯。
- **修改程式**：跨檔重新命名、Extract、Inline、Change Signature、Move；產生 getter、setter、建構子、`equals`／`hashCode`、`toString` 和覆寫方法；quick fix、整理 import、用你的 Eclipse 設定檔格式化，也可以存檔時自動做、只處理改過的行。
- **執行、除錯、測試**：`main` 和測試上方的 Run | Debug、`.vscode/launch.json`、attach 到執行中的 JVM；條件式、命中次數、logpoint 中斷點，可以改值的變數，Hot Code Replace；JUnit 與 TestNG 的結果有預期值和實際值，還有涵蓋率，以及重複執行找出時好時壞的測試；Maven、Gradle 目標在 Orca 終端機裡跑。
- **專案與 JDK**：一個工作區可以有好幾個 Maven、Gradle 專案，每個都用它的 Java 版本需要的 JDK，自動從電腦上找；沒有夠新的，Brewhale 會問你要不要下載。專案檢視列出模組、原始碼資料夾和解析出的函式庫。會讀專案的 `.vscode/settings.json`、`.editorconfig` 和 IntelliJ 程式碼風格，跟用其他編輯器的同事共用設定。Lombok 用的是建置宣告的版本。

編輯器的狀態列顯示語言伺服器的狀態，點下去可以重新啟動、重新載入專案設定或查看執行環境資訊；**▶ 執行**是執行選單。其他指令在右鍵選單和裡面的 **命令選擇區**（F1 會先被 Orca 攔下）。快捷鍵見上方英文段落的表格。

### 信任、隱私與網路

**信任**：匯入 Maven 或 Gradle 會執行專案的建置腳本，跟在那裡跑 `mvn` 或 `gradle` 一樣，所以工作區要你信任了才匯入。從 Orca 命令面板執行 **Java: Trust Current Workspace**，或回答 Java 編輯器的詢問。信任之前，專案用輕量模式：只根據原始碼回答，專案裡的東西都不會執行，agent 也會被告知原因。要取消就用 **Java: Stop Trusting Current Workspace**。只有你能決定信任，agent 不行。

**隱私**：Brewhale 不會把你或你的程式碼的任何資訊送出去，沒有遙測，也沒有錯誤回報。它只在下載自己的元件時連線（版本固定，並比對 SHA-256），以及你同意時下載 JDK。公司網路可以設定 **Download proxy**；要離線使用，就關掉 **Download JDT LS automatically**，改用自己的 JDT LS。信任後的建置會照平常的方式下載相依套件，跟在命令列跑一樣。

**agent 的查詢**只讀不改，只聽 127.0.0.1，要帶存在只有你讀得到的資料夾裡的 token；不想開放就關掉 **Let agents ask the language server**。

安全性問題請照 [SECURITY.md](SECURITY.md) 私下回報。

### 安裝

在可以使用 `orca` 指令的終端機執行：

```sh
orca plugin install xclas721/orca-java-plugin
```

Orca 會列出插件需要的權限，並印出加上 `--approve <fingerprint>` 的同一行指令，執行那一行就會安裝。插件啟用期間會有一個背景 worker 一直在跑，agent 才隨時問得到。更新用 `orca plugin update`。要固定版本就在後面加上 tag，例如 `xclas721/orca-java-plugin@v1.2.3`；每個發布的版本都是這個 repo 的一個 tag。

**需求**：較新版的 Orca（插件會告訴 Orca 它需要哪些版本）；Windows、macOS 或 Linux（glibc），x64 或 arm64；MCP 工具需要 PATH 上有 `node`。

**開始使用**

1. 在 Orca 打開含 Maven 或 Gradle 專案的資料夾。在那裡啟動的 agent 馬上就能用 `java_*` 工具。
2. 信任這個工作區（見上方），它的建置才會被匯入。
3. 第一次需要語言伺服器時，Brewhale 會下載它的元件（JDT LS、執行它用的 Java、Lombok、除錯器和測試執行器，超過 100 MB），放在 `%LOCALAPPDATA%\orca-java`（Windows）、`~/Library/Caches/orca-java`（macOS）或 `~/.cache/orca-java`（Linux）。專案仍然用你自己的 JDK 編譯。
4. 一般終端機裡的 agent，把 **Java: Copy Agent Instructions** 複製的文字加進 `CLAUDE.md` 或 `AGENTS.md`。
5. 想細看時，把 `.java` 分頁切成 **Java (JDT LS)**。

插件設定在 Orca 設定裡的插件底下：JDK、Lombok、formatter、存檔動作、Code Lens、下載用的 proxy、語言伺服器記憶體，以及顯示語言（英文或繁體中文，預設跟 Orca）。

### 已知限制

- 手動測試大多在 Windows 上做。macOS、Linux 在 CI 上跑同樣的自動檢查，包括對真的 JDT LS 跑的檢查，歡迎回報問題。
- musl 的 Linux（例如 Alpine）沒有可下載的執行環境，請在 **Java for the language server** 指定自己的 JDK 21 以上。
- 「告訴 Claude Code 編譯錯誤」在 Windows 上還沒有作用，因為 Orca 的 Windows hook 不會把插件的回覆傳回去（[stablyai/orca#49004](https://github.com/stablyai/orca/issues/49004)）。Orca 聊天視窗裡的 agent 在任何系統上都不會觸發這些 hook。
- 從 Orca 檔案樹新增的空白 `.java` 檔對不到路徑。請用右鍵的 **新增 Java 類別、介面、列舉或 record…**，或先寫上類別宣告。
- 有些快捷鍵會先被 Orca 攔下，例如 Ctrl+P、Ctrl+T 和 Ctrl+K 組合鍵。狀態列的執行選單和 Run | Debug 一定能用。

### 移除

```sh
orca plugin uninstall xclas721.brewhale
```

再刪掉「開始使用」裡列出的快取資料夾，釋放下載的元件。

### 授權

採用 Functional Source License 1.1（[FSL-1.1-MIT](LICENSE)）。

- **免費**：除了「競爭用途」以外都可以用，包括個人、工作、公司內部、教學、研究，也可以閱讀、修改、分享程式碼。
- **需要商業授權**：把這個插件，或用它做成的產品或服務，當成跟它競爭的商業產品提供（例如內建進其他產品、改名販售）。
- **每個版本發布滿兩年後自動改為 MIT。**

需要商業授權請在 GitHub 開 issue 或聯絡 [xclas721](https://github.com/xclas721)。

執行時下載的元件維持各自的授權，見 [NOTICE.md](NOTICE.md)。內部運作、每個設定和測試的完整說明見 [README.zh-TW.md](README.zh-TW.md)。
