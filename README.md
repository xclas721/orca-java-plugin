<p align="center"><img src="assets/icon.png" width="128" alt="Brewhale"></p>

# Brewhale — Java for Orca

Java for [Orca](https://github.com/stablyai/orca)'s coding agents and for the people who check their work, powered by Eclipse JDT LS. Agents ask the language server instead of guessing with grep: where a method is defined, who calls it, what does not compile. When you want to look closer, switch a `.java` tab to the Java editor for completion, refactorings, run, debug, tests and coverage, with Maven, Gradle and Lombok.

[中文說明](#中文說明)

![An agent's shell in Orca asking orca-java for the references of a method, a file's outline and the compile errors of a file it just wrote](assets/screenshots/agent.png)

## How it works

- **By default, it serves agents.** `.java` files open in Orca's own Source editor. When an agent asks about a project (through the MCP tools or the `orca-java` command), Brewhale starts that project's language server in the background and answers once it is ready; the first question can take a minute. A server nobody has asked for 10 minutes, with no Java tab open, stops by itself, so several worktrees with an agent each do not keep one running each.
- **When you need it, you turn the editor on.** Switch a `.java` tab's view to **Java (JDT LS)** to get the full editor and its run, debug, test, coverage and project views. Switch back to Source when you are done.
- **Java in Orca's status bar** shows which language servers run and which are only for agents, and turns to a warning colour when a project is not trusted yet.

## Features

**For coding agents**
- MCP tools that Orca hands to the agents it starts: `java_definition`, `java_references`, `java_callers`, `java_implementations`, `java_hover`, `java_outline`, `java_symbols`, `java_problems`, `java_api_changes` and more.
- `orca-java`, the same queries as a command for agents in Orca's terminals. Answers come from the language server, with unsaved changes in Java editor tabs included; a file an agent just wrote is picked up before the answer.
- Copy a location, a file's problems, failed tests or program output as text for an agent; list the public API changes since the last commit.
- After Claude Code edits a `.java` file in an Orca terminal, the compile errors it introduced are shown to it (see Known limitations).

**Editing** (in the Java editor)
- Completion, diagnostics as you type, hover with Javadoc, signature help, inlay hints for parameter names.
- Go to definition, references, implementations, type definition; peek; call and type hierarchy; outline, breadcrumbs, symbol search across the project (Shift+Alt+T or double Shift).
- Library and JDK sources: attached sources, or decompiled when there are none.
- Lombok: the editor uses the Lombok version your build declares, and the outline lists the generated members.
- Quick fixes, organize imports, formatting (your Eclipse formatter profile if you have one); optional format and organize imports on save, also for changed lines only.

**Refactoring and source actions**
- Rename across files, extract method / variable / constant / field, inline, change signature, extract interface, introduce parameter, move.
- Generate getters and setters, constructors, `hashCode`/`equals`, `toString`, override and implement methods, delegate methods.

**Run, debug, test**
- Run | Debug lenses on `main` methods and tests; `.vscode/launch.json` configurations; program and VM arguments; attach to a running JVM.
- Breakpoints with conditions, hit counts and logpoints; break on exceptions; call stack, threads, variables you can change, evaluation in the console.
- Hot code replace: save while debugging and the changed methods load into the running JVM.
- JUnit 4, 5 and 6, and TestNG: a result tree with expected and actual values, coverage (JaCoCo), and repeated runs that report flaky tests.
- Maven and Gradle goals run in an Orca terminal, including the commands your CI runs.

**Projects and JDKs**
- Maven and Gradle projects, several in one workspace; each module builds with the JDK its Java version needs, found on your machine. If none is new enough, the status bar offers to download Eclipse Temurin.
- A project view with modules, source folders and the libraries your build resolved, and which dependency brings each one in.
- Reads the project's `.vscode/settings.json` (the `java.*` keys), `.editorconfig` and IntelliJ's shared code style, so you share settings with colleagues on other editors.

![Completion in a Lombok class, with inlay hints and Run | Debug lenses](assets/screenshots/completion.png)

![Paused at a breakpoint, with the variables of the current frame](assets/screenshots/debug.png)

![Test results: passed, failed with expected and actual values, and skipped](assets/screenshots/tests.png)

An agent asking who calls a method:

```console
$ orca-java callers src/main/java/demo/Greeter.java:7:greet
3 caller(s) of greet(Person) : String (demo.Greeter):
src/test/java/demo/GreeterTest.java:23:34  assertTrue(new Greeter().greet(person).contains("Ada"));    in greetingMentionsTheName() : void (demo.GreeterTest)
src/test/java/demo/GreeterTest.java:16:55  assertEquals("Hello, Orca (3)", new Greeter().greet(person));    in greetsByNameAndAge() : void (demo.GreeterTest)
src/main/java/demo/App.java:10:42  System.out.println(new Greeter().greet(person));    in main(String[]) : void (demo.App)
```

## Install

In a terminal where the `orca` CLI is available:

```sh
orca plugin install xclas721/orca-java-plugin
```

Orca lists what the plugin needs (it runs a worker that starts the language servers and stays running while the plugin is enabled, so agents can ask at any time) and prints the same command with `--approve <fingerprint>`; run that to install. Without a version Orca installs the newest release; to pin one, add it, for example `xclas721/orca-java-plugin@v0.1.7`. Update with `orca plugin update`.

Requirements: Orca 1.4.280 or newer; Windows, macOS or Linux (glibc) on x64 or arm64. The MCP tools need `node` on your `PATH`.

## Getting started

1. Open a folder with a Maven or Gradle project in Orca. Agents you start there can use the `java_*` MCP tools right away; nothing else is needed.
2. Trust the workspace so that its build is imported: run **Java: Trust Current Workspace** from Orca's command palette, or answer the question the Java editor asks the first time you open it. Importing runs the project's build scripts, as running `mvn` or `gradle` there would. Until you trust it, the project runs in lightweight mode (syntax-level answers; nothing from the project runs, and its `.vscode/settings.json` and its own Lombok are not used), and agents are told so. Undo it with **Java: Stop Trusting Current Workspace**, or **🛡** in the Java editor's status bar.
3. To read, run or debug code yourself, open a `.java` file and switch the tab's view to **Java (JDT LS)**.
4. The first time a language server is needed, the plugin downloads a pinned JDT LS, a Java runtime for it, Lombok, java-debug and the test runner (about 140 MB, each checked against its SHA-256) into `%LOCALAPPDATA%\orca-java` (Windows), `~/Library/Caches/orca-java` (macOS) or `~/.cache/orca-java` (Linux). Your project still builds with your own JDK.
5. In the Java editor, its status bar shows the language server's state; click it for Restart, Clean Workspace, Reload Projects, Show Runtime Info and trust. **▶ Run** opens the run menu, and the project's error and warning counts open the problems panel.
6. More commands are in the editor's context menu, including its **Command Palette** (F1 inside the editor is taken by Orca). To let agents in plain terminals use `orca-java`, run **Java: Copy Agent Instructions** from Orca's command palette and paste the text into your project's `CLAUDE.md` or `AGENTS.md`.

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

Settings are under the plugin in Orca's settings: JDKs, Lombok, formatter, save actions, null analysis, Code Lens, download proxy, offline use with your own JDT LS, language server memory, and **Display language** (English or Traditional Chinese, following Orca by default).

## Privacy and network

The plugin sends nothing about you or your code anywhere: no telemetry, no error reports. It connects only to download its pinned components (download.eclipse.org, repo.maven.apache.org, open-vsx.org) and, when you accept the offer, an Eclipse Temurin JDK (Adoptium's API at api.adoptium.net, which points to its downloads on github.com); set **Download proxy** for a corporate network, or turn off **Download JDT LS automatically** to work offline with your own JDT LS. A workspace you trust is imported by Maven or Gradle, which download its dependencies from the repositories the build names, as a build would. The query endpoint for agents listens on 127.0.0.1 only, needs a token stored in a folder only you can read, and can be turned off with **Let agents ask the language server**. Report security issues privately as described in [SECURITY.md](SECURITY.md).

## Known limitations

- Daily use has been on Windows. On macOS and Linux the automated checks run in CI, including the upgrade check against a real JDT LS, but the plugin has not been tried by hand there yet. Reports are welcome.
- Linux with musl (for example Alpine) gets no downloaded runtime; set **Java for the language server** to a JDK 21+ of your own.
- Telling Claude Code about compile errors does not work on Windows yet: Orca's Windows hook does not pass the plugin's answer back ([stablyai/orca#49004](https://github.com/stablyai/orca/issues/49004)). Agents in Orca's chat view do not trigger these hooks on any system.
- An empty `.java` file created through Orca's file tree cannot be matched to its path (Orca does not give the editor the file path). Use **New Java Class, Interface, Enum or Record…** from the context menu, or write the class declaration first.
- Orca handles some shortcuts before the editor sees them, such as Ctrl+P, Ctrl+T and Ctrl+K chords. F5, F9, F10 and F11 have not been confirmed with a real keyboard in Orca yet; the run menu in the status bar and the lenses always work.

## Uninstall

```sh
orca plugin uninstall xclas721.brewhale
```

Then delete the cache folder listed in Getting started to free the downloaded components.

## License

Functional Source License 1.1, MIT future license ([FSL-1.1-MIT](LICENSE)).

- **Free** for any use except a Competing Use: personal, at work, inside your company, teaching, research. You may read, change and share the code.
- **Not allowed without a commercial license**: offering this plugin, or a product or service built from it, as a commercial product that competes with it (for example bundling it into another product or selling a renamed copy).
- **Each version becomes MIT** two years after it is released.

For a commercial license, open an issue or contact [xclas721](https://github.com/xclas721) on GitHub.

Components downloaded at run time keep their own licenses: JDT LS (EPL-2.0), JustJ JRE (GPLv2 with the Classpath Exception), Lombok (MIT), java-debug and vscode-java-test (MIT/EPL). See [NOTICE.md](NOTICE.md).

## Development

This repository is published from a private development repository; each release is one commit with the built `dist/` included, because Orca installs a plugin from the files of a commit. Issues and bug reports are welcome. To build it yourself:

```sh
npm ci
npm run build
npm test
npm run test:upgrade   # the built plugin against a real JDT LS and test/fixtures/sample-maven
```

How it works, every setting and the test suites are described (in Traditional Chinese) in [README.zh-TW.md](README.zh-TW.md).

---

## 中文說明

給 Orca 的 coding agent，以及檢查 agent 成果的人用的 Java 支援，底層是 Eclipse JDT LS。agent 不用再拿 grep 猜：方法定義在哪、誰呼叫它、哪裡編譯不過，直接問語言伺服器。你要細看時，把 `.java` 分頁切到 Java 編輯器，就有補全、重構、執行、除錯、測試和涵蓋率，支援 Maven、Gradle、Lombok。

### 運作方式

- **平常只服務 agent。** `.java` 用 Orca 自己的 Source 編輯器開。agent 透過 MCP 工具或 `orca-java` 指令問到某個專案時，Brewhale 才在背景啟動那個專案的語言伺服器，就緒後回答；第一次可能要一分鐘。10 分鐘沒人問、也沒有 Java 分頁開著，就自動關掉，所以好幾個 worktree 各有 agent 也不會各佔一個。
- **需要時才打開編輯器。** 把 `.java` 分頁的檢視切成 **Java (JDT LS)**，才出現完整的編輯器，以及裡面的執行、除錯、測試、涵蓋率和專案檢視。用完切回 Source 就好。
- **Orca 狀態列的「Java」** 顯示有哪些語言伺服器在跑、哪些只給 agent 用；有專案還沒信任時會變成警告色。

### 功能

- **給 coding agent**：Orca 交給它啟動的 agent 的 MCP 工具（`java_definition`、`java_references`、`java_callers`、`java_problems`、`java_api_changes`…）；終端機裡的 agent 用 `orca-java` 指令做同樣的查詢：定義、參考、呼叫者、實作、子型別與父型別、hover、大綱、符號、編譯問題、對外介面的變更，Java 分頁裡沒存的修改也算在內，agent 剛寫好的檔案也會先讀進去再回答；把位置、問題、失敗的測試、程式輸出複製給 agent；Claude Code 在 Orca 終端機改了 `.java` 之後，告訴它新增的編譯錯誤（見已知限制）。
- **編輯**（在 Java 編輯器裡）：補全、即時錯誤、hover 與 Javadoc、參數提示、inlay hints；跳到定義、參考、實作、呼叫與型別階層、大綱、麵包屑、全專案符號搜尋；函式庫與 JDK 原始碼（沒有原始碼就反編譯）；照建置宣告的 Lombok 版本，大綱也列出 Lombok 產生的成員；quick fix、整理匯入、格式化，可在存檔時做（也可只格式化改過的行）。
- **重構與產生程式碼**：跨檔重新命名、Extract 系列、Inline、Change Signature、Extract Interface、Introduce Parameter、Move；產生 getter／setter、建構子、`hashCode`／`equals`、`toString`、覆寫與實作方法。
- **執行、除錯、測試**：main 方法與測試上的 Run | Debug；`.vscode/launch.json`、程式與 VM 參數、attach；條件式、命中次數、logpoint 中斷點，例外時停下，可改值的變數與主控台求值；Hot Code Replace；JUnit 4／5／6、TestNG，預期／實際值、涵蓋率、重複執行找出時好時壞的測試；在 Orca 終端機跑 Maven／Gradle 目標和 CI 的指令。
- **專案與 JDK**：一個工作區多個專案，每個模組用它需要的 JDK（自動找電腦上的），沒有夠新的就在狀態列問要不要下載 Eclipse Temurin；專案檢視列出模組、原始碼資料夾和建置解析出的函式庫；讀專案的 `.vscode/settings.json`（`java.*`）、`.editorconfig` 和 IntelliJ 共用的程式碼風格。

### 安裝

在可以使用 `orca` 指令的終端機執行：

```sh
orca plugin install xclas721/orca-java-plugin
```

Orca 會列出插件需要的權限（它會執行 worker 來啟動語言伺服器，插件啟用期間 worker 一直執行，agent 才隨時問得到），並印出加上 `--approve <fingerprint>` 的同一個指令，執行那行就會安裝。沒指定版本時裝最新版；要固定版本就加上去，例如 `xclas721/orca-java-plugin@v0.1.7`。更新用 `orca plugin update`。

需求：Orca 1.4.280 以上；Windows、macOS、Linux（glibc），x64 或 arm64。MCP 工具需要 PATH 上有 `node`。

### 開始使用

1. 在 Orca 打開含 Maven 或 Gradle 專案的資料夾。在那裡啟動的 agent 馬上就能用 `java_*` MCP 工具，不用其他設定。
2. 信任這個工作區，它的建置才會被匯入：從 Orca 命令面板執行 **Java: Trust Current Workspace**，或在第一次打開 Java 編輯器時回答它的詢問。匯入會執行專案的建置腳本，跟在那裡跑 `mvn` 或 `gradle` 一樣。信任之前，專案用輕量模式（語法層級的回答；不會執行專案裡的任何東西，也不用它的 `.vscode/settings.json` 和它自己的 Lombok），agent 也會被告知。要取消，用 **Java: Stop Trusting Current Workspace**，或 Java 編輯器狀態列的 **🛡**。
3. 要自己看程式、執行或除錯時，打開 `.java` 檔，把分頁的檢視切成 **Java (JDT LS)**。
4. 第一次需要語言伺服器時，會下載固定版本的 JDT LS、執行它用的 Java、Lombok、java-debug 和測試執行器（約 140 MB，每個都比對 SHA-256），放在 `%LOCALAPPDATA%\orca-java`（Windows）、`~/Library/Caches/orca-java`（macOS）或 `~/.cache/orca-java`（Linux）。專案仍然用你自己的 JDK 編譯。
5. Java 編輯器的狀態列顯示語言伺服器的狀態，點下去有重新啟動、清除工作資料、重新載入專案設定、執行環境資訊和信任設定；**▶ 執行**是執行選單；專案的錯誤與警告數量點了開問題面板。
6. 其他指令在編輯器的右鍵選單，包括裡面的 **命令選擇區**（編輯器裡的 F1 會先被 Orca 攔下）。要讓一般終端機裡的 agent 用 `orca-java`，從 Orca 命令面板執行 **Java: Copy Agent Instructions**，貼進專案的 `CLAUDE.md` 或 `AGENTS.md`。

插件設定在 Orca 設定裡的插件底下：JDK、Lombok、formatter、存檔動作、null 分析、Code Lens、下載用的 proxy、離線時用自己的 JDT LS、語言伺服器記憶體，以及 **Display language**（英文或繁體中文，預設跟 Orca）。

### 隱私與網路

插件不會把你或你的程式碼的任何資訊送出去：沒有遙測，也沒有錯誤回報。它只在下載固定版本的元件時連線（download.eclipse.org、repo.maven.apache.org、open-vsx.org），以及你同意時下載 Eclipse Temurin JDK（Adoptium 的 API api.adoptium.net，檔案放在 github.com）；公司網路請設定 **Download proxy**，離線就關掉 **Download JDT LS automatically** 改用自己的 JDT LS。你信任的工作區會由 Maven 或 Gradle 匯入，它們會從建置指定的儲存庫下載相依套件，跟建置時一樣。給 agent 的查詢端點只聽 127.0.0.1，要帶存在只有你讀得到的資料夾裡的 token，不要的話關掉 **Let agents ask the language server**。安全性問題請照 [SECURITY.md](SECURITY.md) 私下回報。

### 已知限制

- 日常使用都在 Windows。macOS、Linux 上 CI 會跑自動檢查（包括對真的 JDT LS 跑的升級檢查），但還沒有人手動用過，歡迎回報。
- musl 的 Linux（例如 Alpine）沒有可下載的執行環境，請在 **Java for the language server** 指定自己的 JDK 21 以上。
- 「告訴 Claude Code 編譯錯誤」在 Windows 上還沒有作用：Orca 的 Windows hook 不會把插件的回覆傳回去（[stablyai/orca#49004](https://github.com/stablyai/orca/issues/49004)）。Orca 聊天視窗裡的 agent 在任何系統上都不會觸發這些 hook。
- 用 Orca 檔案樹新增的空白 `.java` 檔對不到路徑（Orca 不把檔案路徑給編輯器）。請用右鍵的 **新增 Java 類別、介面、列舉或 record…**，或先寫上類別宣告。
- 有些快捷鍵會先被 Orca 攔下，例如 Ctrl+P、Ctrl+T 和 Ctrl+K 組合鍵。F5、F9、F10、F11 還沒用真的鍵盤在 Orca 裡確認過；狀態列的執行選單和 lens 一定能用。

### 移除

```sh
orca plugin uninstall xclas721.brewhale
```

再刪掉上面「開始使用」列出的快取資料夾，釋放下載的元件。

### 授權

採用 Functional Source License 1.1（[FSL-1.1-MIT](LICENSE)）。

- **免費**：除了「競爭用途」以外都可以用，包括個人、工作、公司內部、教學、研究，也可以閱讀、修改、分享程式碼。
- **需要商業授權**：把這個插件，或用它做成的產品或服務，當成跟它競爭的商業產品提供（例如內建進其他產品、改名販售）。
- **每個版本發布滿兩年後自動改為 MIT。**

需要商業授權請在 GitHub 開 issue 或聯絡 [xclas721](https://github.com/xclas721)。

執行時下載的元件維持各自的授權，見 [NOTICE.md](NOTICE.md)。運作方式、每個設定和測試的完整說明見 [README.zh-TW.md](README.zh-TW.md)。
