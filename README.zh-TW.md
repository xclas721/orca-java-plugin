# Brewhale — Java for Orca

發行者：xclas721。給 Orca 的 coding agent，以及檢查 agent 成果的人用的 Java 支援，底層是 Eclipse JDT LS。
平常只在背景回答 agent 的問題；人需要時，把 `.java` 分頁切到 Java 檢視，才出現完整的編輯器（Monaco：補全、hover、錯誤標記、跳轉、重構、執行／除錯與測試）。

## 平常只服務 agent，需要時才開編輯器

Orca 是 ADE：程式大多是 agent 寫的，人主要是看、跑、驗證。所以插件分成兩層：

- **平常（預設）**：不搶開 Java 檔，`.java` 用 Orca 自己的 Source 編輯器開。agent 透過 MCP 工具（`java_*`）或 `orca-java` 指令問到某個專案時，
  worker 才在背景替那個專案啟動 JDT LS（`src/worker/main.ts` 的 `agentHub`），等它就緒再回答；第一次可能要一分鐘，
  超過 90 秒還沒好就先回「還在啟動，等一下再問」。10 分鐘沒人問、也沒有 Java 分頁開著，就自動關掉（每個約佔 1 GB 記憶體），
  所以好幾個 worktree 各有 agent 也不會一直佔著。
- **人需要時**：在 `.java` 分頁的檢視切換把 **Java (JDT LS)** 打開（manifest 的 `customEditors.priority` 是 `option`），
  才出現完整的編輯器和裡面的執行、除錯、測試、涵蓋率、專案檢視。不用了切回 Source 就好，語言伺服器回到只服務 agent。
- **狀態列的「Java」**（`contributes.statusBarItems`）：顯示有幾個語言伺服器在跑、哪些只給 agent 用，有專案還沒信任時變成警告色；點它看 runtime 資訊。
  有這個項目，Orca 會讓 worker 在插件啟用期間一直執行，agent 才隨時問得到（不然 worker 閒置會被 Orca 停掉）。
- agent 啟動的伺服器沒有分頁可以問它支援什麼，所以用上次 Java 分頁的 LSP client 能力（記在 agent 資料夾的 `client-capabilities.json`），
  從沒開過分頁就用一組基本的。之後有人打開 Java 編輯器、能力不一樣時，那個伺服器會重啟一次（工作資料保留，不用重新匯入）。

## 架構

- `src/editor/`：isolated frame 裡的 Monaco（monaco-editor 0.58 內建的 LSP client）。
  frame 的 CSP 不允許連 localhost，所以 LSP 訊息走 Orca plugin bridge：
  送出用 `plugin.request('lsp')`（批次、保序），收訊息用 `plugin.request('poll')` long-poll。
- `src/worker/`：trusted worker（Node）。`runtime.ts` / `provision.ts` / `jdks.ts` / `lombok.ts` 決定怎麼啟動 JDT LS（見下面）；`hub.ts` 是多工 LSP proxy，每個專案根目錄（最外層的
  pom.xml / build.gradle）一個 JDT LS，多個分頁共用；負責 id 對應、URI 大小寫還原、
  診斷轉送與重播、只同步分頁的主檔。
- workspace edit（rename、quick fix、refactoring）：發出請求那個分頁的檔案交給 Monaco；其他開著的檔案交給它的分頁
  （變成未儲存的修改）；沒開著的檔案，以及新增、改名、刪除檔案，由 worker 直接寫硬碟。
- worker 監看專案裡的 `.java` 和建置檔（pom.xml、build.gradle…），變更時通知 JDT LS，並讓它重新檢查已開啟的檔案。
- 函式庫／JDK 原始碼（`jdt://`）：worker 向 JDT LS 取 `java/classFileContents`（附原始碼，或 Fernflower 反編譯），
  F12 時在同一個分頁裡切換成唯讀檢視（上方有返回列，Alt+← 返回）；peek 直接預覽。
- JDT LS 的 client 端指令（`src/editor/javaCommands.ts`）：Generate Getters/Setters、Constructors、hashCode/equals、
  toString、Override/Implement、Delegate Methods 會用 Monaco 的 quick input 讓人勾選；Extract 系列 refactoring 之後自動進入 rename。
  Source Action 選單：Alt+Insert 或右鍵選單。
- 導覽：Shift+Alt+T 或連按兩下 Shift 全專案符號搜尋（`src/editor/symbols.ts`，專案原始碼排前面、JDK 內部套件排最後）；
  編輯器上方的麵包屑（點一段可以跳到同層的其他符號）；右鍵「跳到測試／被測類別」在 `Greeter` 和 `GreeterTest` 之間切換
  （vscode-java-test 的伺服器依名稱和相關度找，有多個就讓人選）。
- 編輯器下方的樹狀面板（`src/editor/treePanel.ts`）：呼叫階層（Shift+Alt+H）、型別階層（右鍵選單）、
  大綱、整個專案的問題（Shift+Alt+M，或點狀態列的「專案 ⊗ ⚠」；「只看改過的行」只列和上次 git commit 不同的行上的問題，也就是這次修改帶進來的）。點項目跳到另一個檔案時，
  面板狀態會跟著帶到新開的分頁（Orca 可能用新分頁取代原本的）。
- 專案檢視（樹狀面板的「專案」，`src/worker/projectTree.ts`）：每個模組的 Java 版本和用的 JDK、原始碼資料夾（測試的收合）、
  套件與檔案，以及 classpath 上的函式庫，版本是建置工具實際解析出來的，只在測試用的會標「測試」。
  點函式庫可以複製座標，或在終端機跑 `mvn dependency:tree -Dverbose -Dincludes=…`／`gradle dependencyInsight`，
  看是哪個相依套件帶進來的、哪些版本在衝突中被淘汰。
- `EditorDocument` 沒有檔案路徑，所以 attach 時用「套件路徑 + 類別名稱 + 內容」在工作區裡找出是哪個檔案。

## 語言與主題

**語言**：插件自己的文字有英文和繁體中文（`src/i18n.ts`）。每則訊息在定義的地方同時寫兩種語言
（各檔案開頭的 `const M = messages({ … })`，用 `t(M.xxx, 參數)` 取用），少一種就過不了型別檢查。
預設跟 Orca 的介面語言（中文系一律繁中，其他英文），插件設定 **Display language** 可以強制指定。
Monaco 自己的選單、尋找框等用它內建的 zh-tw 語言包（`dist/nls.zh-tw.js`，要在 Monaco 載入前就位，所以進入點是 `src/editor/boot.ts`）。
worker 的語言由分頁 attach 時帶過去，並記在 `state/locale`；**Display language** 設成英文或繁中時 worker 直接用（狀態列在還沒開過分頁時也要說話）；worker 的文字一律在產生當下才翻譯，不放在模組層級的常數。
診斷、quick fix、重構名稱、進度是 JDT LS 送來的，維持英文；manifest 的設定標題與說明也只有英文（Orca 的 manifest 沒有在地化欄位）。

**主題**：跟著 Orca 目前的主題，不管是哪個主題插件（`src/editor/theme.ts`）。Orca 給插件 frame 的是 `--orca-*` 變數
（background、foreground、popover、accent、primary、muted、input、ring、destructive…）和 `<html>` 上的 `light`／`dark`，
換主題時會收到 `theme` 事件。這些顏色會對應到編輯器本身和 Monaco 畫的所有元件（右鍵選單、hover、補全、quick input、peek、尋找框），
插件自己的面板和狀態列直接用同一組變數。Orca 沒有把語法配色交給插件，所以程式碼的語法顏色用 Monaco 的淺色／深色預設。

## 快捷鍵

| 功能 | 按鍵 |
| --- | --- |
| 全專案符號搜尋 | Shift+Alt+T，或連按兩下 Shift |
| 呼叫階層 | Shift+Alt+H |
| 專案問題 | Shift+Alt+M（或點狀態列「專案 ⊗ ⚠」） |
| 大綱 | 狀態列「☰ 大綱」；快速大綱 Ctrl+Shift+O |
| Organize Imports | Shift+Alt+O |
| 偵錯（開始／繼續） | F5 |
| 執行但不偵錯 | Ctrl+F5 |
| 停止 | Shift+F5 |
| 切換中斷點 | F9，或點行號左邊 |
| 不進入／逐步執行／跳離 | F10／F11／Shift+F11 |
| Source Action（Generate…） | Alt+Insert |
| 從函式庫原始碼返回 | Alt+← |

Orca 會在插件編輯器收到按鍵之前，先攔下自己的分頁與全域快捷鍵（主程序的 `before-input-event`），
所以這些鍵在編輯器裡執行的是 Orca 的功能，不會傳給 Monaco：Ctrl+T、Ctrl+Shift+M、Ctrl+Shift+T、Ctrl+W、Ctrl+Shift+B、Ctrl+K（Monaco 的
Ctrl+K 組合鍵也因此不能用）、Ctrl+L、Ctrl+P、Ctrl+N、Ctrl+B、Ctrl+E、Alt+1~9、Ctrl+Shift+[ / ]。
綁新快捷鍵前先對照 Orca 的快捷鍵設定。

## JDT LS、Java 與 Lombok

插件綁定一組固定版本（`src/worker/components.ts`），第一次需要語言伺服器時（agent 問到專案，或打開 Java 編輯器）自動下載：

| 元件 | 版本 | 用途 |
| --- | --- | --- |
| Eclipse JDT LS | 1.63.0 | 語言伺服器本身 |
| Eclipse JustJ JRE（full） | 25.0.5.1 | 只用來執行 JDT LS（需要 Java 21+），跟專案編譯用的 JDK 無關；含 `jdk.jdi`，除錯器需要它 |
| Lombok | 1.18.48 | 專案沒有宣告 Lombok 版本時用的內建版本 |
| java-debug | 0.53.2 | 執行與除錯（取自 vscode-java-debug 0.60.0 的 VSIX，當成 JDT LS 的 bundle 載入） |
| vscode-java-test server | 0.43.1 | 找測試、跑 JUnit 4／5／6 與 TestNG（取自 vscode-java-test 0.47.0 的 VSIX） |

- 每個下載都比對釘死的大小與 SHA-256，不符就拒用；先解壓到暫存資料夾，完整檢查後才改名就位。
- 放在 `%LOCALAPPDATA%\orca-java\runtime`（macOS `~/Library/Caches/orca-java`，Linux `~/.cache/orca-java`）。
  多個 Orca 視窗同時啟動時用鎖資料夾協調，只下載一次；兩週沒用到的舊版本自動清掉。
- 每個專案資料夾（每個 worktree 各算一個）的 JDT LS 工作區（索引、建置狀態）放在同一層的 `data\`，裡面的 `orca-java.json` 記著它屬於哪個資料夾、上次什麼時候啟動
  （`src/worker/dataDirs.ts`）。worker 啟動 30 秒後和之後每天清一次：專案資料夾已經不在（例如刪掉的 worktree）或 30 天沒啟動的就刪掉，正在跑的不動；
  舊版留下、沒有記錄的，看它最後寫日誌的時間。這些都是快取，專案回來時重新匯入就好。
- 平台：Windows x64/arm64、macOS x64/arm64、Linux x64/arm64（glibc）。
  其他平台（例如 Alpine）會改用電腦上找到的 JDK 21+，或插件設定指定的 Java。
- 公司網路：插件設定 **Download proxy**（沒填就用 `HTTPS_PROXY`，Windows 再看系統 Proxy）。
  離線：關掉 **Download JDT LS automatically**，自己設定 **JDT LS folder** 和 **Java for the language server**；
  裝在 `%USERPROFILE%\.local\share\jdtls\` 的版本也會被當成備援。

**專案 JDK**：同一個工作區裡 Java 8、17、21 的模組會各自對到對的 JDK（`java.configuration.runtimes`）。
來源依序是 **More project JDKs**（一行一個）、**Default project JDK**（沒設就用 `JAVA_HOME`），
再加上自動偵測（**Find installed JDKs**）：Program Files 各家廠商、Windows 登錄檔的安裝紀錄、PATH、
`~/.jdks`（IntelliJ）、SDKMAN、asdf、mise、jabba、Gradle toolchains、scoop、`/Library/Java/JavaVirtualMachines`、Homebrew、`/usr/lib/jvm`。
同一個版本有多個時，JDK 優先於 JRE、有 `src.zip` 的優先，再來是較新的更新版。

**缺 JDK 時**：專案的 Java 版本比找到的每個 JDK 都新（例如專案是 21，電腦上只有 17），狀態列會出現「⚠ 需要 JDK 21」。
點下去才會問要不要從 adoptium.net 下載 Eclipse Temurin（`src/worker/jdkDownload.ts`），不會自己下載。
版本、網址、大小和 SHA-256 取自 Adoptium 的 API，下載後跟其他元件一樣先比對才解壓，
放在 `%LOCALAPPDATA%\orca-java\runtime\jdk-temurin-<版本>`。偵測一定會列入，**Find installed JDKs** 關掉也一樣；
裝好後語言伺服器不用重啟，專案會直接改用它重新建置。這類 JDK 不會被兩週未用的自動清理刪掉。
也可以選「我自己裝」，裝好後重新啟動語言伺服器。專案檢視在模組那一行也會標出這個問題。
Orca 給插件的環境變數是精簡過的（沒有 `JAVA_HOME`、`ProgramFiles`、`HTTPS_PROXY`），
所以 `src/worker/hostEnv.ts` 會去讀使用者真正的設定：Windows 讀登錄檔，macOS / Linux 讀登入 shell。

**Lombok**：用專案在 `pom.xml` / `build.gradle` / `libs.versions.toml` / `gradle.properties` 宣告的版本
（從本機 Maven / Gradle 快取找 jar），讓編輯器跟建置產生的程式碼一致；版本比 `MIN_PROJECT_LOMBOK`
（目前 1.18.24，用 `--lombok-matrix` 實測過）舊、或還沒下載到快取時，改用內建版本。**Lombok jar** 設定可以強制指定或填 `off`。
大綱、麵包屑和快速大綱也列出 Lombok 產生的成員（getter／setter、建構子、`toString`、`builder()`、`log`…，後面標著來源的 annotation）：
Lombok 改的是編譯器的 AST，JDT LS 的大綱看不到，所以由 `src/worker/lombokOutline.ts` 照 annotation 推算。
agent 問的 outline 也一樣，檔案沒開在分頁裡時就讀磁碟上的內容。不讀 `lombok.config`（例如整個專案的 accessor prefix）。

改設定會立刻生效：影響啟動方式的（Java、JDT LS、Lombok、記憶體）會自動重啟語言伺服器，
其他的（例如專案 JDK）直接送 `workspace/didChangeConfiguration`。

## 專案信任

匯入 Maven／Gradle 專案會執行專案的建置腳本（`build.gradle`、pom 指定的 plugin），所以第一次在某個工作區打開 Java 編輯器時，
編輯器會問信不信任（`src/worker/trust.ts`，以 Orca 工作區資料夾為單位，涵蓋底下所有專案，記在狀態資料夾的 `state/trust.json`）。
信任之前（包括不回答），專案只開輕量模式的語法伺服器：不匯入建置、不讀專案的 `.vscode/settings.json`、Lombok 只用內附的版本
（專案宣告的版本是從 Maven／Gradle 快取拿的，不信任的建置可能把任何 jar 放在 Lombok 的名字底下，而它會以 `-javaagent` 跑在 JDT LS 裡）。
狀態列的 **🛡 未信任** 和語言伺服器選單的 **Java：信任／不信任這個工作區…** 可以改；
沒開 Java 編輯器時，用 Orca 命令面板的 **Java: Trust Current Workspace**／**Java: Stop Trusting Current Workspace**（對目前選取的工作區）。
改了之後那個工作區的語言伺服器會重啟。agent 查到不信任的專案時，回答最後會附一行說明它是輕量模式、要怎麼信任；Orca 狀態列的「Java」也會變成警告色。
輕量模式給 agent 的只有 definition、hover、outline 和 api-changes；references、callers、implementations、subtypes、supertypes、symbols 和 problems
需要匯入建置，會直接回答原因（problems 請 agent 改跑專案的建置），不會回 LSP 錯誤或一個假的「沒有問題」。
語法伺服器只認得問過的檔案，所以啟動時 worker 先把專案的 `.java` 檔都告訴它（最多 2 萬個），跨檔案的 definition 才找得到；它的工作區每次啟動前清掉重建，
避免上次被強制結束（Orca 關閉、插件重新載入）留下的狀態讓跨檔案的查詢失效。

## Java 設定

常用的 `java.*` 設定在插件設定裡有對應欄位：formatter 設定檔（**Formatter settings URL / profile**）、
**Null analysis**、**References / Implementations Code Lens**、**Inlay parameter names**、**Download sources**、
**Import exclusions**、**Maven user settings**；其他任何 `java.*` 設定用 **Advanced settings**（JSON）填。

專案自己的 `.vscode/settings.json`（JSONC，只讀 `java.*`）會蓋過插件設定，存檔就生效，所以跟用 VS Code 的同事共用同一份設定。
會讓專案執行本機程式或改變啟動方式的鍵不從專案檔讀（`java.home`、`java.jdt.ls.*`、`java.configuration.runtimes`、
Maven／Gradle 的 home、JVM 參數、wrapper 等，清單在 `src/worker/javaConfig.ts`），指向網路上的設定檔或 formatter
檔的網址也不讀（`java.format.settings.url` 等，避免開 repo 就連到它指定的伺服器），被略過的鍵列在 **Java: Show Runtime Info**。
不想讀專案設定就關掉 **Use project settings**。

專案的 `.editorconfig`（`src/worker/editorConfig.ts`）決定縮排：`indent_style`、`indent_size`、`tab_width`，
從檔案所在資料夾往上讀到 `root = true` 或工作區根目錄為止，近的優先。分頁打開時套用到編輯器，格式化、貼上、重構也照這個縮排。
`.editorconfig` 沒寫縮排的話，改用 IntelliJ 共用的專案格式（`.idea/codeStyles/Project.xml` 的 Java 縮排，且 `codeStyleConfig.xml` 設成用專案設定）；都沒有才由 Monaco 從檔案內容判斷。存檔時照 `trim_trailing_whitespace = true` 去掉行尾空白、照 `insert_final_newline = true` 補上結尾換行
（在整理匯入與格式化之後）；其他鍵（例如行尾符號）不處理。

**Language server mode**：`Standard` 匯入專案、功能完整；`LightWeight` 只啟動 syntax server，幾秒就緒、記憶體用量小，
有大綱、語法錯誤、原始碼與 JDK 內的跳轉，沒有型別錯誤、重構、執行／除錯／測試（狀態列顯示「Java（輕量）」）。

## 存檔、新檔、貼上

`src/editor/editorAssist.ts`、`src/newFile.ts`、`src/worker/viewStates.ts`。

- **存檔時格式化／整理匯入**（設定 **Format on save**、**Organize imports on save**，預設關）：用 Orca 的 `editor.save.before` hook，
  存檔前由那個檔案的分頁跑 `textDocument/willSaveWaitUntil`（整理匯入、`java.cleanup.actionsOnSave` 的清理）和格式化，
  改好的文字直接存下去。專案 `.vscode/settings.json` 的 `editor.formatOnSave`（`[java]` 底下的優先）、
  `java.saveActions.organizeImports`、`java.cleanup.actionsOnSave` 會蓋過插件設定。Orca 只給 hook 2 秒，分頁 1.7 秒內沒做完就照原樣存。
  有多種可能的匯入（例如兩個 `List`）會略過，不會跳出來問。
  **Format on save: what to format**（或專案的 `editor.formatOnSaveMode`）設成 `modifications` 時只格式化和 git HEAD 不同的行
  （`src/worker/changedLines.ts`，用 `git diff --no-index -U0` 比對要存的文字，逐段送 `textDocument/rangeFormatting`）；
  不在 git 裡的檔案不格式化，`modificationsIfAvailable` 則改成整個檔案。
- **整理專案所有檔案的匯入**：右鍵或 F1，確認之後對整個專案跑 Organize Imports；沒開的檔案直接改在硬碟上。
- **新增 Java 類別、介面、列舉或 record…**：右鍵或 F1，輸入名稱（預填目前的 package，可以打完整名稱放到別的 package），
  在同一個原始碼資料夾建檔、寫好 package 和宣告，然後打開。檔案已經存在就不覆蓋。
  在 Orca 裡用一般方式新增的空白 `.java` 檔沒辦法接上語言伺服器：Orca 不把檔案路徑給插件編輯器
  （[#46738](https://github.com/stablyai/orca/issues/46738) 刻意如此），插件靠內容裡的 package 和類別名稱找檔案，空檔案找不到；
  分頁會顯示原因，請用這個指令建檔或先寫上類別宣告。
- **貼上補匯入**：從一個 Java 分頁複製、貼到另一個 Java 分頁時，照來源檔的匯入補上需要的（JDT LS 的 `java.edit.handlePasteEvent`）。
  只認得一小時內、在 Java 分頁裡複製的文字。
- **回到上次的位置**：關掉再打開檔案（或 worker 重啟）會回到上次的游標、捲動位置和摺疊狀態；
  記在 `%LOCALAPPDATA%\orca-java\state\views.json`，最多 300 個檔案。從跳轉、搜尋打開時以跳轉的位置為準。

## 重構

除了 Extract 系列和 Source Action，需要額外輸入的重構也有介面（`src/editor/javaCommands.ts`）：
Change Signature（直接編輯簽章文字）、Extract Interface、Introduce Parameter、Move（檔案到另一個套件、
instance method 到參數或欄位的型別、static member 與內部型別到另一個類別）。JDT LS 要求確認時會先問。
References／Implementations Code Lens 點了會開 peek。

## 執行、除錯、測試

`src/worker/runner.ts`（DAP client 是 `dap.ts`，JUnit 結果解析是 `junit.ts`）、`src/editor/runPanel.ts`。

- main 方法和測試上方有 **Run | Debug** lens；狀態列「▶ 執行」是選單（也可以選專案裡的其他 main class、跑全部測試）。
- 中斷點：點行號左邊或 F9；可加條件、logpoint；未捕捉／已捕捉的例外也能停。中斷點記在
  `%LOCALAPPDATA%\orca-java\state`，重開還在。
- 停住時：呼叫堆疊（點了會開那個檔案）、執行緒、變數（可展開、可改值）、hover 看值、主控台輸入運算式求值。
  單步進到別的檔案會自動開那個分頁。
- 主控台：stdout／stderr，可以輸入 stdin；stack trace 的每一行可以點。
- 測試：JUnit 4／5／6、TestNG；結果樹、失敗訊息、預期／實際值、stack trace，編輯器左邊有通過／失敗記號。
- **涵蓋率**：選單的「執行這個檔案的測試並計算涵蓋率」／「執行全部測試並計算涵蓋率」用 JaCoCo agent（vscode-java-test 的下載裡附的）跑測試，
  再由 vscode-java-test 的伺服器端把結果對回原始碼：行號旁綠色是跑到、黃色是有分支沒走過、紅色是沒跑到（捲軸也會標紅），
  主控台和狀態列報主要程式碼（不含測試）的行涵蓋率。換檔、換分頁都會跟著顯示；選單的「隱藏涵蓋率」關掉。
- **重複執行測試**：選單的「重複執行測試…」把這個檔案的測試（或其中一個）連跑 N 次（2–200，只建置一次），
  最後列出時好時壞的測試和各自失敗幾次、第一次失敗的訊息，以及每次都失敗的。中途停止會報告已跑的次數。
- 啟動前會先建置；有編譯錯誤時問要不要照樣執行。執行用的 JDK 是專案自己的（`vscode.java.resolveJavaExecutable`）。
- **參數、VM 參數、環境變數**：
  - 專案的 `.vscode/launch.json`（VS Code Java 偵錯器的同一個檔案，從專案資料夾往上找到 repository 根目錄）裡
    `"type": "java"` 的設定會列在選單最上面，用偵錯模式啟動。支援 `args`、`vmArgs`、`env`、`envFile`、`cwd`、
    `stopOnEntry`、`shortenCommandLine`、`encoding`，變數 `${workspaceFolder}`、`${file}`、`${env:X}`、`${userHome}`，
    以及執行時才詢問的 `${command:SpecifyProgramArgs}`。不用的鍵（`javaExec`、`preLaunchTask`、`console` 等）啟動時會說出來，不會默默略過。
  - 「帶參數執行…」：替一個 main class 輸入程式參數與 VM 參數，之後一般的執行／偵錯（含 lens、F5）都會帶上，
    記在 `%LOCALAPPDATA%\orca-java\state`，清空就取消。每次啟動都會先在主控台印出這次用的參數、VM 參數、環境變數名稱（不印值）和工作目錄。
  - 「加到 launch.json…」：替目前的 main class 建立或補上一筆設定並打開檔案。
- **Attach**：「連線到執行中的 JVM…」輸入 `主機:連接埠`（JVM 以 `-agentlib:jdwp=transport=dt_socket,server=y,address=5005` 啟動），
  或用 launch.json 裡 `"request": "attach"` 的設定。停止時只中斷連線，程式繼續跑。
- **同時執行多個程式**：例如 server 跑著時再啟動 client。重新啟動同一個程式只會取代它自己的舊工作階段，其他的照跑。
  面板顯示「目前的」工作階段（停在中斷點的會自動切過去），工具列的「⇅」或選單可以切換；選單也有「全部停止」。
  狀態列在同時跑多個時顯示數量（例如「▶ 執行中 ×2」）。F5 在別的程式執行中時，會啟動這個檔案的程式，不會打斷別的。
- **Hot Code Replace**：用「偵錯」啟動的程式在跑時，存檔（或 agent 改檔）後會先建置，再把改過的類別載入執行中的 JVM，
  不用重新啟動；狀態列和主控台會說套用了哪些類別。只能改方法內容，新增或刪除方法、欄位要重新啟動（失敗時會這樣提示）。
  設定 **Hot code replace**：`auto`（預設，每次建置後套用）、`manual`（選單的「套用程式碼變更」才套用）、`never`。
  JDT LS 不會自己編譯開在分頁裡的檔案，所以偵錯中看到 Java 檔存檔，插件會主動要求一次增量建置。
- **中斷點命中次數**：右鍵中斷點選「命中次數…」，第 N 次經過時才停；可以和條件一起用。
- **Maven／Gradle 目標**：選單裡的「Maven／Gradle：執行目標…」在 Orca 的終端機分頁執行（有 `mvnw`／`gradlew` 就用它），
  所以需要 `terminal:send` 權限。命令列怎麼組在 `src/worker/buildTool.ts`。
  多模組的專案會先問要對全部還是哪一個模組：Maven 用 `-pl <模組> -am`（連同它需要的模組），Gradle 用 `:模組:task`。
- **和 CI 一樣**（`src/worker/ciConfig.ts`）：讀 `.github/workflows/*.yml` 與 `.gitlab-ci.yml` 裡的 JDK 版本（setup-java 的
  `java-version`、matrix、`java-version-file`，GitLab 的 image tag）和跑 Maven／Gradle 的指令。目標選單最上面列出 CI 跑的指令，
  在這裡照跑一次；**Java: Show Runtime Info** 列出 CI 的設定，這台建置用的 JDK 不在 CI 的版本裡時加一行警告。
  含 `${{ }}` 這類 CI 變數的指令不列（這裡沒辦法照跑）。

## 交給 agent

`src/agentText.ts`（文字格式）、`src/editor/agentCopy.ts`、`src/worker/agentWatch.ts`。

- **複製給 agent**：編輯器右鍵「複製位置給 agent」（`路徑:行號 (demo.Greeter#greet(Person))`，有選取時附上程式碼）、
  「複製這個檔案的問題給 agent」；專案問題面板、測試面板（失敗的測試）、主控台（程式輸出）的「⧉」按鈕。
- **對外介面改了什麼**：F1「Java：和上次 commit 比，對外介面改了什麼」（`src/worker/apiDiff.ts`）列出每個改過的 .java 檔
  新增、移除的 public／protected 成員與型別（介面的成員全算；參數名稱、annotation、方法內容不比），選一項開檔，
  或整份複製給 agent／寫進 commit 說明。舊版本來自 git 的 HEAD，新版本是分頁裡還沒存的文字，只看原始碼、不需要編譯。
- **讓 agent 自己查語言伺服器**（`src/worker/agentQuery.ts`）：worker 在本機 `127.0.0.1` 的隨機埠上回答查詢，並在狀態資料夾
  （Windows 是 `%LOCALAPPDATA%\orca-java\agent\`）放一個指令 `orca-java`（`orca-java.mjs`，另有 `.cmd` 和 sh 包裝）。
  終端機裡的 agent 跑 `orca-java callers src/main/java/demo/Greeter.java:7:greet` 之類的指令，就拿到和編輯器一樣的答案：
  `definition`、`references`、`callers`、`implementations`、`subtypes`、`supertypes`、`hover`、`outline`、`symbols`、`problems`（`--errors` 只列錯誤）、`api-changes`。
  位置寫成 `檔案:行[:欄|:名稱]`，路徑相對於 agent 所在的資料夾，回答也是；分頁裡還沒存的修改算在內。
  agent 剛在硬碟上改完檔案就問，會先把變更交給語言伺服器；`problems` 還會等增量建置和開著的檔案重新檢查完，所以列的是改完之後的問題。
  Orca 命令面板的 **Java: Copy Agent Instructions**（Java 編輯器裡的 F1 也有）複製一段含完整路徑的用法，貼進專案的 `CLAUDE.md`／`AGENTS.md`，agent 就知道有這個指令。
  同樣的查詢也是 MCP 工具（`java_definition`、`java_references`、`java_callers`、`java_problems`…，`src/worker/agentMcp.ts`）：
  manifest 的 `contributes.mcpServers` 讓 Orca 把它交給它啟動的 agent（設定 → MCP servers 的 From plugins）。manifest 沒有插件資料夾變數，
  所以宣告的是 `node -e <一小段啟動程式>`，由它到狀態資料夾找 worker 寫好的 `mcp.mjs`；需要 PATH 上有 `node`。
  從一個放了好幾個專案的資料夾（例如 repo 根目錄）問 `problems`、`symbols`、`api-changes`，會把底下每個專案都算進去。
  只讀不改；只聽 `127.0.0.1`，要帶 token（`endpoint.json`，在只有你讀得到的資料夾），Host 不對或不是 JSON 的請求一律 404，
  所以網頁打不進來。不要的話關掉設定 **Let agents ask the language server**。不用開分頁：問到的專案沒有語言伺服器就先替它啟動（見最上面「平常只服務 agent」）。
  路徑以 Orca workspace 為基準，也就是 agent 工作的資料夾；內容一律英文。專案需要的 Java 版本比電腦上找得到的 JDK 都新時，
  回答最後會加一行說明，agent 才知道版本錯誤的原因（人可以從 Java 編輯器的狀態列下載）。
  分頁寫不進剪貼簿時，改由 worker 用系統指令寫（Windows 的 `Set-Clipboard`、macOS 的 `pbcopy`、Linux 的 `wl-copy`／`xclip`／`xsel`）。
- **告訴 agent 編譯錯誤**（設定 `agentDiagnostics`，預設開）：Orca 終端機裡的 Claude Code 改了 `.java` 之後，
  如果專案多了新的編譯錯誤，就攔下它的下一個工具呼叫一次，把錯誤當成理由給它看；再呼叫一次就照常執行。
  只算這次修改新增的錯誤（包括其他檔案因此壞掉的），修改前就有的不算。專案的語言伺服器還沒在跑時，第一次修改會先在背景替它啟動，從之後的修改開始檢查。

  **已知問題：Windows 上目前沒有效果。** Orca 1.4.286／1.4.287 的 Windows hook 程式 `orca-agent-hook.exe`
  不等插件的決定，一律回 `{}` 給 Claude Code：插件收得到事件、也算出錯誤並回了拒絕，但 agent 照樣執行。
  已在本機用假的 hook 伺服器確認它沒送 `x-orca-hook-decision` 標頭、也不讀回覆。Orca 那邊已有
  [stablyai/orca#49004](https://github.com/stablyai/orca/issues/49004)。macOS／Linux 用的 shell 腳本有送這個標頭，理論上可以，但還沒實測。
  Orca 的聊天視窗（非終端機）裡的 agent 不會觸發這些 hook。

## 語言伺服器指令

點狀態列的伺服器狀態，或在編輯器按 F1：

- **Java: Restart Language Server**：重啟這個專案的 JDT LS，所有這個專案的分頁自動重新連上。
- **Java: Clean Language Server Workspace**：刪除這個專案的 JDT LS 索引與建置狀態再重新匯入（classpath 錯亂時用）。
- **Java: Reload Projects**（重新載入專案設定）：請 JDT LS 重新讀 pom.xml／build.gradle（相依套件、Java 版本、原始碼資料夾），
  不用重啟。改了建置檔它本來就會自己重讀；這是在它沒跟上時用的，再不行才清除工作資料。
- **Java: Show Runtime Info**：JDT LS、執行它的 Java、Lombok（以及為什麼選這個版本）、專案 JDK、工作資料位置，以及每個專案用的框架和版本（Spring Boot、JUnit、Lombok… 從建置解析出的 classpath 認出來）。Enter 複製全部。

Orca 的指令面板另外有 **Java: Restart Language Servers**（全部專案）、**Java: Show Runtime Info**（也是點狀態列「Java」的動作），
**Java: Copy Agent Instructions**（給一般終端機的 agent 的用法），以及 **Java: Trust Current Workspace**／**Java: Stop Trusting Current Workspace**。
Orca 不顯示命令的回傳值，所以這些命令的結果也用通知顯示（`notifications:show` 權限；Orca 會在標題前加上 plugin id，
也會轉送到配對的手機）。Show Runtime Info 的通知每個專案一行，只寫資料夾名稱和狀態；完整資訊在 Java 分頁的狀態列選單。

## 建置與開發

```sh
npm ci
npm run build              # 產生 dist/（不進版控）
npm run typecheck
orca plugin dev load . --approve <fingerprint>   # 第一次會印出 fingerprint
orca plugin logs xclas721.brewhale
```

`npm run watch` 會持續重建，Orca 會自動重新載入開發中的插件。

型別檢查用的是放在版控裡的 `orca-types/`（`orca plugin types` 產生的 Orca 插件型別），所以沒有裝 Orca 的 CI 也能檢查。
升級 Orca 後要用新的 API，就跑 `npm run types` 重新產生並複製進去。

`.java` 檔預設就用 **Java (JDT LS)** 開（manifest 的 `priority` 是 `default`，Orca 安裝時會告知使用者）。
要用 Orca 原本的編輯器，在該分頁切回 Source。之所以設成預設：跳到定義、Peek 等跨檔案導覽走 `editor.open`，
它不能指定編輯器，設成 `option` 的話會開到 Orca 內建編輯器。

## 測試

- `npm test`：WorkspaceEdit / 文字修改、Lombok 版本解析、JDK 選擇、設定合併與專案設定的過濾、方法簽章解析、Maven／Gradle 命令列、
  交給 agent 的文字格式與「告訴 agent 編譯錯誤」的整個來回（用假的語言伺服器）、新檔的 package 與內容、
  專案的 format on save 設定、記住的檢視位置、Lombok 大綱、launch.json、專案檢視、Adoptium 回應的解析、框架辨識、git 變更行、對外介面比較、`.editorconfig`、agent 查詢指令（含經過本機伺服器的整趟，以及照 manifest 啟動的 MCP 伺服器）、CI 設定的單元測試（變更行那項需要 git）。
- `npm run test:perf -- <專案資料夾> [<.java 檔>]`：在真的專案上量就緒時間、建置完成時間、幾個常用查詢的回應時間與 JDT LS 記憶體（不寫入專案）。
- `npm run test:provision`：把釘死的五個元件下載到暫存資料夾，檢查校驗、解壓、並行共用、拒絕不安全的壓縮檔路徑、舊版本清理（約 140 MB）。
- `npm run test:upgrade`：**升級檢查**。用假的 Orca host 和假的編輯器分頁跑 build 出來的 worker，對 `test/fixtures/sample-maven` 的副本
  測 initialize、診斷（含 Lombok）、補全、定義、hover、參考、函式庫原始碼、workspace/symbol、呼叫／型別階層、大綱、
  Source Action 與 client 端指令、Change Signature／Extract Interface／Move、Code Lens、`.vscode/settings.json`、
  執行、除錯（中斷點、變數、求值、單步）、JUnit（通過、略過、失敗的預期／實際值）、跨檔 rename、重啟、清除、
  改設定自動重啟、輕量模式、專案信任、條件式與例外狀況中斷點、多執行緒、類別改名、多個 worktree 同時開、agent 在硬碟上改檔之後的反應、Lombok 大綱、launch.json、帶參數執行、命中次數、同時執行多個程式、attach、專案檢視、Hot Code Replace、重複執行測試、涵蓋率、跳到測試、重新載入專案設定、框架辨識、只看改過的行的問題、對外介面的變更、`.editorconfig` 縮排與存檔、agent 的查詢指令與 MCP 伺服器、沒開分頁時替 agent 啟動語言伺服器（含信任命令與狀態列）、CI 的 JDK 與指令（Windows 上共 180 項，其他平台略有不同）。
  `node test/upgrade.mjs --jdtls <新版資料夾>` 可以在改 `components.ts` 之前先測候選版本；
  `--lombok-matrix` 另外用 `~/.m2` 裡每個 Lombok 版本重啟一次，回報哪些還能用。
- `node test/worker-smoke.mjs <workspaceRoot> <javaFile> <line0:char0,...>`：快速看單一檔案的定義、hover、參考、補全。
- `test/fixtures/sample-maven`：Maven + Lombok 的小專案，手動測試用。
- 開發用指令：`orca plugin dev request . debug --data '{"only":"app.java","line":6,"column":26,"command":"editor.action.revealDefinition"}'`
  操作開著的編輯器（欄位見 `src/protocol.ts` 的 `DebugParams`：`setText`、`renameTo`、`pickAction`、`click`、`quickType`…），
  再把游標、補全、hover、參數提示、peek、選單、錯誤標記等寫進 log。
  `debugExecute` 可以直接對 JDT LS 下指令，例如 `{"command":"java.edit.organizeImports","arguments":["file:///…"]}`；
  `debugJdks` 回報 worker 看到的環境變數和偵測到的 JDK。

## 升級 JDT LS、JRE、Lombok

1. 在 `src/worker/components.ts` 填新版本的網址、大小和 SHA-256（Eclipse 的 `.sha256` 檔、JustJ 下載頁 <https://download.eclipse.org/justj/jres/> 的 `.sha256`、
   Maven Central 的 `.sha1` 對照自己算的 SHA-256、open-vsx 的 VSIX 自己算）。java-debug 和 vscode-java-test 要跟 JDT LS 一起升，挑支援這版 JDT LS 的版本。
2. `npm run test:provision`，再 `npm run test:upgrade -- --lombok-matrix`；Lombok 舊版壞掉就提高 `src/worker/lombok.ts` 的 `MIN_PROJECT_LOMBOK`。
3. JDT LS 要求的 Java 版本變了就改 `SERVER_JAVA_MIN`；新的 JVM 參數對照 JDT LS 的 `bin/jdtls.py`（`src/worker/runtime.ts` 的 `serverArgs`）。
4. 舊版本不用手動清：使用者兩週沒用到就會自動刪掉。

## 授權

插件本身採用 Functional Source License 1.1（FSL-1.1-MIT，`LICENSE`）：個人、公司內部、教學、研究都可以免費使用、修改、分享；不可以拿去做成與本插件競爭的商業產品或服務（例如內建進其他產品、改名販售），這類用途需要另外取得商業授權（透過 GitHub 聯絡 xclas721）。每個版本發布滿兩年後自動改為 MIT 授權。
打包進 `dist/` 的 Monaco 等套件的授權由 `npm run build` 產生在 `dist/THIRD_PARTY_NOTICES.txt`；
執行時下載的 JDT LS（EPL-2.0）、JustJ JRE（GPLv2 + Classpath Exception）、Lombok（MIT）、java-debug 與 vscode-java-test（MIT／EPL）見 `NOTICE.md`。

## 還沒做

- Maven／Gradle 的 lifecycle、plugin 目標樹：專案檢視有模組、套件、函式庫，目標仍只有選單
- 多模組的模組選單只用單元測試和單模組 fixture 驗證過
- 下載 JDK 只在暫存資料夾驗證過真的下載、校驗、解壓和偵測；狀態列按鈕的流程還沒在缺 JDK 的機器上走過
- 測試：產生測試骨架；涵蓋率只有行與分支的標記，沒有報表或和上一次比較
- F5／F9／F10／F11 在 Orca 裡會不會先被攔下，還沒用真的鍵盤確認過（狀態列選單和 lens 不受影響）
- macOS、Linux 上的實機驗證
- 存檔時的格式化與整理匯入只用 `orca plugin dev hook` 觸發驗證過，還沒按真的 Ctrl+S 確認
- 只格式化改過的行：worker 端有單元測試，分頁端的逐段格式化還沒在 Orca 裡按真的 Ctrl+S 確認
- agent 自己跑測試：agent 能查詢語言伺服器（`orca-java` 指令、MCP 工具），但還不能請插件跑測試或執行程式
