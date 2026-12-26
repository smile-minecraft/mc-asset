# MCP 介面（已凍結）

[English](mcp-surface.md) | [繁體中文](mcp-surface.zh-TW.md) | [简体中文](mcp-surface.zh-CN.md)

進入點：`mc-asset mcp` 會啟動 stdio MCP 伺服器。stdout 只輸出 MCP JSON-RPC，診斷訊息走 stderr，stdin 關閉時行程正常結束。伺服器直接掛在 Core 上，不重新實作任何影像邏輯。

工具名稱已凍結。早期草稿把批次編輯工具稱為 `edit_asset`，凍結後的名稱是 `apply_asset_operations`。

Minecraft 目標版本涵蓋 `1.19.3` 到 `26.3`。工具中，有十二個（`import_asset` 到 `validate_pack_asset`）是為了與 CLI 完全對等而設。各版本的變更記錄在 [`CHANGELOG.md`](../CHANGELOG.md)。

能力基礎：與 CLI 完全對等——素材輸入與來源建置、空間變換、調色盤與減色、確定性像素化管線、程序化生成、磁磚與預覽、動畫 sprite sheet，以及單一素材與整個資源包的驗證。

像素工作不需要成百上千次逐像素的工具呼叫：像素層級的創作，透過 ASCII Grid 文件、批次操作陣列，或內嵌回傳的可編輯 `.mcpx` 來源來完成。刻意不提供 `set_pixel` 工具。

## 工具群組

`mc-asset mcp` 預設註冊全部 32 個工具。`--toolsets <list>` 可把註冊範圍縮小到選定的群組；旗標可重複，每個值也可以用逗號分隔，因此 `--toolsets core,pack` 與 `--toolsets core --toolsets pack` 等價。`all` 或未指定旗標會載入全部；重複值依首次出現順序去重。

| 群組 | 工具 |
|---|---|
| `core` | `analyze_asset`、`validate_asset`、`inspect_asset`、`compare_assets`、`optimize_asset`、`palette_asset`、`material_asset` |
| `textures` | `pixelize_asset`、`render_pixel_asset`、`apply_asset_operations`、`recolor_asset`、`create_variants`、`import_asset`、`build_asset`、`transform_asset`、`quantize_asset`、`cleanup_asset`、`tile_asset`、`generate_asset`、`preview_asset`、`animate_asset`、`scale_gui_asset`、`mcmeta_asset`、`style_asset` |
| `models` | `model_asset`、`entity_asset`、`equipment_asset`、`particle_asset`、`font_asset` |
| `pack` | `pack_asset`、`validate_pack_asset`、`codegen_asset` |

篩選只改變 `tools/list` 中出現的工具：降低用戶端一開始要付出的規格與說明上下文。工具名稱、輸入規格與處理行為在每個群組中都維持凍結。initialize 指示會列出載入的群組（或全部群組）。未知或空的群組會在 stdio 伺服器啟動前回報 `INVALID_ARGUMENT`（狀態碼 2），純文字與 `--json` 呼叫皆然。

---

## 工具

伺服器在預設 `all` 選擇下註冊 32 個工具（見[工具群組](#工具群組)）。

| 工具 | 讀取 | 寫入 | 結果 |
|---|---|---|---|
| `analyze_asset` | 點陣圖（PNG、JPEG、WebP） | 無 | 唯讀報告：尺寸、調色盤、預測的 alpha 分類（從不代表實際結果）、像素畫特徵、建議 |
| `pixelize_asset` | 參考點陣圖（PNG、JPEG、WebP；不接受 `.mcpx`）、選用的 `keyBackground`／`keyTolerance`／`colors` | 選用的明確 PNG／`.mcpx` 路徑 | 確定性管線輸出：PNG 位元組和／或可編輯來源 |
| `render_pixel_asset` | ASCII Grid：內嵌 `gridText` 或 `gridPath` 檔案，兩者恰好擇一，另可加批次 | 選用的明確 PNG／`.mcpx` 路徑 | PNG 位元組和／或可編輯來源 |
| `apply_asset_operations` | 可編輯的 `.mcpx` 來源加操作陣列 | 選用的明確 PNG／`.mcpx` 路徑 | 已套用的數量與各操作的狀態；預設為原子（第一個失敗就全部回復） |
| `recolor_asset` | 可編輯的 `.mcpx` 來源或扁平 PNG、內建材質 id 或家族 id、選用的區域 id、選取範圍、風格 | 選用的明確 PNG／`.mcpx` 路徑 | PNG 位元組和／或重新上色後的來源，附變更計數 |
| `create_variants` | 可編輯的 `.mcpx` 來源或扁平 PNG、內建材質 id 陣列和／或家族 id 陣列、選取範圍、區域、檔名樣板 | 必須明確指定的輸出目錄 | 各項目 `<stem>_<name>.png` 加 `.mcpx`，皆由原始來源產生 |
| `validate_asset` | 素材檔（PNG）、選用的明確 `.mcmeta` 路徑（原樣使用）、選用的 `minColors`／`maxColors` 預算 | 無 | 附發現項目的唯讀判定（有 `--mcmeta` 動畫時另含 `cycleTicks`／`cycleMs`／`loopClosed`） |
| `import_asset` | 點陣圖（PNG、JPEG、WebP）加選用的批次 | 選用的明確 PNG／`.mcpx` 路徑 | PNG 位元組和／或可編輯來源 |
| `build_asset` | 可編輯的 `.mcpx` 來源加選用的批次 | 選用的明確 PNG／`.mcpx` 路徑 | PNG 位元組和／或建置後的來源 |
| `transform_asset` | 點陣圖或 `.mcpx`、一個幾何旗標（搭配選取範圍會回報 `ARGUMENT_CONFLICT`） | 選用的明確 PNG／`.mcpx` 路徑 | PNG 位元組和／或可編輯來源 |
| `scale_gui_asset` | 點陣圖或 `.mcpx`、選用的明確 `.mcmeta` 路徑 | 選用的明確 PNG 路徑 | 縮放後的 PNG（明確路徑或內嵌位元組），附解析出的縮放摘要 |
| `quantize_asset` | 點陣圖或 `.mcpx`、色彩數 `colors` 或 `palette`（內建材質名或 `.mcpx` 路徑）恰選其一、選用的 `keepColors`（RGBA 物件）、選用的選取範圍 | 選用的明確 PNG／`.mcpx` 路徑 | PNG 位元組和／或可編輯來源 |
| `cleanup_asset` | 點陣圖或 `.mcpx`、選用的修復類別、選用的選取範圍、選用的 `reportOnly` | 選用的明確 PNG／`.mcpx` 路徑（`reportOnly` 時不寫） | PNG 位元組和／或可編輯來源，或偵測／修復計數（`reportOnly`） |
| `palette_asset` | 圖片、一種 `mode`（`extract`／`inspect`） | 無 | 唯讀報告：不重複色彩，或分佈、角色與對比 |
| `material_asset` | 無（`list`）或內建材質名稱（`show` 用 `mode` 加 `name`） | 無 | 唯讀報告：材質清單或色彩漸層 |
| `tile_asset` | 點陣圖或 `.mcpx`、選用的預覽網格與比對軸向 | 選用的明確 PNG 路徑 | 接縫與邊緣報告，或預覽 PNG |
| `generate_asset` | 無（圖樣加尺寸加調色盤加種子） | 選用的明確 PNG／`.mcpx` 路徑 | 確定性的程序化 PNG 位元組和／或可編輯來源 |
| `preview_asset` | 點陣圖或 `.mcpx`、一種 `mode`（`ascii`／`palette-map`／`scale`／`nine-slice`／`contact-sheet`） | 選用的明確 PNG 路徑（`scale`、`nine-slice`、`contact-sheet`） | 唯讀報告、預覽 PNG 或總覽圖頁面 |
| `animate_asset` | 影格目錄、sprite sheet 或一張靜態圖（`sweep`）、一種 `mode`（`pack`／`sweep`／`unpack`／`reorder`／`resize`／`validate`／`preview`／`build`）、`build` 用的 `grids` 或 `framesDir`、`mcmetaPath`、`deltas`、`mcmetas`、`outputApngPath`、`buildScale` | 明確的 PNG／APNG 路徑（`pack`、`sweep`、`build`、`preview`）或輸出目錄（`unpack`、`reorder`、`resize`） | Sheet PNG、影格、APNG 預覽或唯讀報告 |
| `validate_pack_asset` | 資源包根目錄，外加選用的原版資源樹與依賴根目錄 | 無 | 附發現項目與 coverage 物件的唯讀判定 |
| `inspect_asset` | 可編輯的 `.mcpx` 來源或點陣圖（點陣圖視為單一 base 圖層）、一種 `mode`（`structure`／`view`／`symmetry`），view 另有 `crop` 與 `scale`，symmetry 另有 `axis` 與 `firstFrame` | 無 | 唯讀報告（structure）、合成 PNG 的 image block 加 metadata（view），或對稱千分率（symmetry） |
| `optimize_asset` | PNG 檔案（1 至 256 個明確路徑）或目錄（`inputDir`，最多 4096 個 PNG，可選 `recursive`） | 選用的明確 PNG 輸出路徑（限單一明確輸入），或既有的輸出目錄 | 逐檔報告（來源與結果大小、模式、候選編碼、區塊、警告）加總計；只有一個輸入且沒有輸出時內嵌 PNG 位元組 |
| `model_asset` | Java 方塊／物品模型 JSON、一種 `mode`（`inspect`／`validate`／`create`／`apply`／`export`／`preview`／`import-bbmodel`／`export-bbmodel`），可選的資源包、原版與依賴根目錄 | 選用的明確 `.json` 路徑（模型、物品定義、blockstate），或明確的 `.png` 路徑（`preview`） | 唯讀報告（`inspect`、`validate`），模型文件與產生的 binding（`create`、`apply`、`export`），診斷預覽 PNG（`preview`），或 Blockbench 轉換產物 |
| `mcmeta_asset` | PNG 精靈圖集（`animation`）或設計精靈圖（`gui`）、各模式參數、版本欄位 | 選用的明確 `.mcmeta` 輸出路徑（`force`、`mkdir`） | 產生的 `.mcmeta` 文字與中繼資料摘要（僅在有 `outputPath` 時寫檔） |
| `compare_assets` | 兩張 PNG（同尺寸，或 `mode: "reference"` 時任意尺寸）、`image`（`none`／`diff`／`overlay`／`side-by-side`）、`scale`（1–16）、reference 專用 `backgroundKey`／`backgroundKeyTolerance` | 選用的明確 PNG 輸出路徑（`force`、`mkdir`；僅限視覺模式 `image`） | 比對報告（尺寸、原始與可見差異數、邊界框；reference 模式另有 `silhouetteIouPermille`）及選用的標準 PNG 影像區塊（僅在有 `outputPath` 時寫檔） |
| `style_asset` | 內建風格預設與 `.style.json` 來源、點陣圖（`lint` 為單張，`audit` 為多張）、一個 `mode`（`list`／`show`／`export-palette`／`create`／`lint`／`audit`）、lint 專用 `mcmetaPath`／`frameSize`／`firstFrame`、audit 專用 `auditMode`／`maxOverlap` | 選用的明確 `.mcpx` 路徑（`export-palette`）或 `.style.json` 路徑（`create`） | 預設清單、解析後的風格、調色盤 `.mcpx` 文字或檔案、已寫出的風格檔、風格報告、家族稽核報告，或相異輪廓稽核報告 |
| `pack_asset` | 資源包專案：一種 `mode`（`init`／`build`／`catalog`／`extract`／`check`／`package`），專案目錄、專案檔路徑、原版資源樹或用戶端 jar | 建立新的專案目錄（`init`）、產生的材質、物品定義與 lock 檔（`build`）、唯讀清單（`catalog`／`check`）、複製出的檔案（`extract`），或可重現的 zip 檔（`package`） | 已建立骨架的回報（`init`）、建置計畫、產物分類與寫入報告（`build`）、材質清單與家族（`catalog`）、取出統計（`extract`）、修正清單（`check`）或打包報告（`package`） |
| `entity_asset` | 實體配置與選用的貼圖 | 明確指定的範本或預覽路徑 | 配置檢查、貼圖驗證或診斷圖 |
| `equipment_asset` | 命名空間、id、圖層與目標版本 | 選用的資源包目錄 | 裝備定義與選用範本 |
| `font_asset` | 字型規格與圖示 | 選用的定義、圖集及對照表路徑 | 字型定義、圖集與字元表 |
| `particle_asset` | 影格目錄或 PNG／`.mcpx` 影格 | 必填的資源包目錄 | 粒子定義與影格貼圖 |
| `codegen_asset` | 資源包根目錄（`assets/<namespace>/`）、目標語言，以及選用的套件／模組／類別名稱 | 在 `outputDir` 產出一個原始碼檔（`force`、`mkdir`） | 寫出的檔案、常數計數、讀取資源包時的診斷，以及 `manifestPath` 的回報 |

## 輸入語意

- 每個檔案路徑都要明確指定。會產生檔案的工具不會自行決定檔名，唯讀工具則絕不寫入。
- `profile` 為 `generic`、`minecraft:item`、`minecraft:block`、`minecraft:gui`、`minecraft:particle` 其中之一；省略時視為 `generic`。
- `minecraftVersion`／`resourcePackVersion`（analyze、validate、validate-pack）用來選擇相容性行為，接受 release 版本 `1.19.3` 到 `26.3`（例如 `1.19.3`、`1.21.4`、`26.3`），以及資源包版本 `N` 或 `N.M`（例如 `84`、`97.1`），會正規化為 `major.minor`。省略時使用引擎預設值。
- 子命令工具把 CLI 模式合併為 `mode` 欄位：`palette_asset`（`extract`／`inspect`）、`material_asset`（`list`／`show`）、`style_asset`（`list`／`show`／`export-palette`／`create`／`lint`／`audit`）、`pack_asset`（`init`／`build`／`catalog`／`extract`／`check`／`package`）、`preview_asset`（`ascii`／`palette-map`／`scale`／`nine-slice`／`contact-sheet`）、`animate_asset`（`pack`／`sweep`／`unpack`／`reorder`／`resize`／`validate`／`preview`）。
- `style_asset` 內建四個預設（`vanilla`、`soft`、`fairy-flat`、`dark-frame`），每個預設含十二家族與六角色（`outline`、`shadow`、`dark`、`base`、`light`、`highlight`）。`list` 回報預設，並可給 `paths` 一併回報能載入的自訂 `.style.json`；`paths` 中無法載入的檔案會讓整個呼叫以 `STYLE_INVALID` 失敗。`show` 取 `style`（內建 id 或 `.style.json` 路徑），回傳解析後的文件與 `extendsChain`。`export-palette` 取 `style` 與 `family`（家族 id 或 `all`）：沒有 `outputMcpxPath` 時回傳調色盤 `.mcpx` 文字，給了路徑則寫檔（`force` 可覆寫）。`create` 取 `outputPath` 與 `id`，另有選用的 `name`（預設為 id）、`extends`（預設 `vanilla`）、合併進文件的 `overrides`、`force` 與 `mkdir`。風格檔以嚴格模式讀取：未知欄位、列舉外的值，或不是 `#RRGGBB` 的顏色都是帶欄位路徑的 `STYLE_INVALID`；其餘另有查不到的 id（`STYLE_NOT_FOUND`）、`extends` 循環（`STYLE_INHERITANCE_CYCLE`）、版本過高（`STYLE_UNSUPPORTED_VERSION`）與家族不存在（`STYLE_FAMILY_NOT_FOUND`）。工具不會改寫自己沒有建立的風格檔。`lint` 取 `inputPath` 與選用的 `style`（預設 `vanilla`）、`category`，回傳凍結的報告：`mode`、`path`、`style`、`category`、`metrics`（與 `analyze_asset` 的 `styleMetrics` 同一組欄位）、`findings`、`skipped` 與 `verdict`（`pass`、`warnings`、`fail`）。每筆 finding 帶 `code`、`level`、`measured`、`threshold`、`message` 與 `suggestion`；除 `STYLE_COLOR_BUDGET` 外都是 warning。沒有可比較對象的指標不產生 finding，只在 `skipped` 說明原因。`category` 會套用該類別的門檻覆寫，動畫直條只量第一格（`firstFrameOnly: true`），圖片只讀不寫。`style_asset` 的 `audit` 模式接收 `inputPaths`（2 到 256 個貼圖路徑），選用的 `style` 與 `baselinePath`（預設第一張），與基準比對：尺寸、每對的遮罩重疊率與色票重疊率（千分率）及整組最小值。尺寸不符報 `STYLE_FAMILY_SIZE_DRIFT`，遮罩重疊率低於 800‰ 報 `STYLE_FAMILY_SILHOUETTE_DRIFT`，色票重疊率低於 500‰ 報 `STYLE_FAMILY_PALETTE_DRIFT`。輸出順序與輸入一致。
- `pack_asset` 建立一個資源包專案。`init` 需要 `projectDir`、`namespace` 與 `minecraftVersion`，另有選用的 `name`（預設取自目錄名）、`description`（預設取自專案名）、`style`（預設 `vanilla`）與 `resourcePackVersion`（覆寫發布版本對應的資源包格式，發布版本本身仍留在專案檔），使用 `namespace: minecraft` 時還需要 `allowMinecraftNamespace`。一次預檢後整批寫出 `mc-asset.pack.json`、`pack/pack.mcmeta`、64x64 的 `pack/pack.png` 佔位圖示與資源包目錄，回報固定的格式號以及寫出的每個檔案與目錄。根 metadata 依目標版本選擇：資源包格式 65.0 起宣告該目標的 `min_format` 與 `max_format` 且不寫舊式 `pack_format`，更早的版本只寫單一舊式格式號，產生的文件寫入前會先在記憶體內檢查。未知發布版本，或命名空間不符合 `[a-z][a-z0-9_.-]{0,63}`，都是 `INVALID_ARGUMENT`。已有路徑會讓整批拒絕並回 `PACK_INIT_CONFLICT` 與列出所有已存在相對路徑的 `conflicts`；符號連結是 `FILESYSTEM_ERROR` 且永遠不會寫穿；此工具沒有 `force` 也沒有 `mkdir`。專案檔由後續指令以嚴格模式讀取：未知欄位或跑出專案根的路徑是帶欄位路徑的 `PACK_PROJECT_INVALID`，讀不到是 `PACK_PROJECT_NOT_FOUND`，`formatVersion` 較新是 `PACK_PROJECT_UNSUPPORTED_VERSION`。`pack_asset` 的 `build` 模式依配方為資源包專案建置素材（§10.2）。需要 `projectPath`（必填，指向 `mc-asset.pack.json`），另有選用的 `recipe`（單一配方檔；省略時依檔名字元組序讀取 `recipeDir` 下所有 `*.recipe.json`）與選用的 `dryRun`（布林值）。採三段式執行：記憶體內解析與計畫、對照 `mc-asset.lock.json` 與磁碟現況的產物分類（`new`、`own-clean`、`own-modified`、`foreign`），以及 safe-output 原子寫入後更新 `mc-asset.lock.json`。若有任何產物屬於 `own-modified` 或 `foreign`，整批以 `PACK_BUILD_CONFLICT` 拒絕並附 `details.conflicts`，一個位元組都不寫。lock 檔問題回報 `PACK_LOCK_INVALID` 或 `PACK_LOCK_UNSUPPORTED_VERSION`；配方問題回報 `RECIPE_INVALID`、`RECIPE_UNSUPPORTED_VERSION`、`RECIPE_OUTPUT_CONFLICT`、`RECIPE_VERSION_UNSUPPORTED` 或 `RECIPE_SOURCE_MISSING`。`model`／`itemDefinition` 步驟依 §5.4 的範本產出模型（`models/item/<item>.json`）與物品定義（`items/<item>.json`），以 `kind: model`／`kind: itemDefinition` 的 lock 條目追蹤；物品定義需資源包格式 46.0 以上，參照不存在模型時回 `PACK_BROKEN_REFERENCE`，`minecraft` 命名空間無 `override: true` 時回 `RECIPE_INVALID`。`dryRun: true` 時僅執行計畫與分類，不寫入檔案也不更動 lock 檔。結果回報 `mode: "build"`、`recipeId`、`outputs` 的預定路徑與分類陣列、`completed` 清單與 `dryRun`。`pack_asset` 的 `catalog` 模式列出呼叫端給定原版資源樹（含 `assets/`）下的 PNG 材質：`vanillaPath` 必填，`category` 精確比對，`page` 從 1 起算，`pageSize` 每頁至多 1000 筆，`includeFamilies` 附上遮罩家族索引。每筆回報路徑、分類、解碼尺寸、動畫旗標與家族鍵，結果回報 `total` 與當頁筆數；缺 `assets/` 或超過掃描預算回 `PACK_CATALOG_INVALID`。`pack_asset` 的 `extract` 模式只取出呼叫端指定 jar 內的 `assets/` 項目到 `outputDir`（`jarPath` 與 `outputDir` 必填，另有選用的 `force` 與 `mkdir`）；絕對路徑、`..` 片段與加密項目回 `PACK_ARCHIVE_INVALID`，中央目錄損壞亦同。結果回報取出檔數與位元組總計。`pack_asset` 的 `check` 模式合併資源包驗證與逐貼圖風格量測，需要 `projectPath`，選用 `vanillaPath` 與 `minecraftVersion`。發現項目依代碼分組計數，修正清單由 error 排在最前、次數降序、代碼位元組序排序。整包驗證失敗或有色彩預算超額時判定為 fail。`pack_asset` 的 `package` 模式將已建置目錄打包為可重現 zip，需要 `projectPath` 與 `outputPath`（`.zip`），選用 `force` 與 `mkdir`。排除專案檔、配方、lock 檔、點開頭檔段與 `__MACOSX`，zip 根目錄為 `pack.mcmeta`，依位元組序排序並使用固定時間戳記。它同時在 zip 旁寫出側車 `manifest.json`（永遠是封存的兄弟檔，不會成為其一員），記錄 `schemaVersion`、`zipPath`、`zipAbsolutePath`、zip 位元組的小寫十六進位 `sha1`、`sizeBytes`、`fileCount`、`packFormat`（`pack.mcmeta` 未宣告時為 `null`）、命名空間清單，以及從 `assets/<namespace>/` 讀到的素材計數。結果另外加上 `sha1` 與 `manifestPath`，因此交付物可以釘在確切的封存檔位元組上；重寫既有 zip 時，側車也會跟著更新成最新的封存檔。
- `codegen_asset` 讀取與 `codegen` CLI 指令相同的 `assets/<namespace>/` 定義，依指定的 `target`（`java`、`kotlin` 或 `rust`）在 `outputDir` 寫出一個確定性的編譯期常數原始碼檔，並遵循 `force` 與 `mkdir`。Java 與 Kotlin 另有選用的 `packageName` 與 `className`，Rust 另有選用的 `moduleName`。外層名稱若與內層區段型別（`CustomModelData`、`ItemModels`、`BitmapFonts`、`SoundEvents`）相同，會自動加上尾綴底線；字串常數則宣告為 `java.lang.String`／`kotlin.String`，因此名為 `String` 的類別不會遮蔽它們。結果回報寫出的檔案、`fileCount`、`totalBytes`、`constants` 與 `symbols` 計數、讀取資源包時的 `diagnostics`，以及資源包帶有 `manifest.json` 時的 `manifestPath`。
- `apply_asset_operations` 接收操作物件陣列，每個物件都有一個 `type`（Core 批次詞彙：九個像素操作 `setPixel`、`clearPixel`、`drawLine`、`drawRect`、`fillRect`、`floodFill`、`ellipse`、`polygonFill`、`strokeMask`，另有圖層與區域操作、`stampRect`、`regionFromSelection` 等），再加該類型的參數。`atomic` 預設為 true；設為 false 時會跑完每個操作，以各操作的 applied／failed 狀態回報，不再回復。像素操作可附選用的 `selection` 表示式；空匹配以 `EMPTY_SELECTION` 拒絕寫入並回復整批。
- `outline` 是第二十六種操作 `type`。它替單一 `layerId` 上非全透明的像素畫外框，可畫在本體邊緣（`inside`，預設）或貼著本體的空像素（`outside`），共五種模式：`tinted`（以整數 HSL 調暗相鄰本體色）、`selective`（光源在左上，只畫背光面）、`uniform`（必填的 `#RRGGBB` 色彩）、`black` 與 `strip`（把既有外框換成相鄰內部色）。其他模式給 `color` 是 `INVALID_ARGUMENT`；`family` 只接受十二個內建家族，`snapFamilies` 為 true 時把推導出的外框色對齊內建原版色階中較接近的 `outline` 或 `shadow`，其餘家族 id 是 `INVALID_ARGUMENT`。`luminanceDropPermille`（預設 120）、`saturationRatioPermille`（預設 1000）、`maxHueOffsetDegrees`（預設 5）都是整數，最後一項只記錄給風格檢查，不改變輸出。它同樣接受選用的 `selection`；逐型參數表在 `docs/cli-surface.zh-TW.md`。
- `apply_asset_operations` 另接受選用的 `feedback` 物件（`image`：`none`／`full`／`changed`；`scale`：整數 1–16；`crop`：選取範圍表示式；`diff`：`none`／`summary`）。不給 `feedback` 時，輸出欄位與位元組與過去完全相同。給了 `feedback` 時，結果攜帶 `feedback` 物件（`image`、`imageIncluded`、選用的 `noVisibleChange`、選用的 `diff`，含 `raw`／`composited`／`structural`／`outsideSelectionUnchanged`），且絕不內嵌 `pngBase64`：附帶的圖以標準 image content block（`type: "image"`、`mimeType: "image/png"`）傳送，文字區塊不重複攜帶位元組。`changed` 算繪合成後的變更邊界（忽略 crop），可見範圍沒有變化時以 `noVisibleChange` 代替圖片回報；參考線像素（格線、棋盤格）絕不寫入作品位元組。`crop` 配 `none` 為 `INVALID_ARGUMENT`。
- `inspect_asset` 接收 `inputPath` 加 `mode`：`structure` 回傳圖層（邊界、面積、可見性、原始 RGBA 色彩用量）、區域（識別、邊界，只報面積）與重疊；`view` 以 image block 回傳合成 PNG 加六鍵 metadata，crop／scale／1024px 邊界規則與頂層 `inspect` 指令相同。view 的 scale 預設為 1；長邊自動縮放只適用於 `apply_asset_operations` 的 feedback 圖。
- `recolor_asset` 必須提供 `material` 或 `family` 其中之一（兩者都缺為 `INVALID_ARGUMENT`，兩者都給為 `ARGUMENT_CONFLICT`）。`style` 預設為 `vanilla`。`selection` 限定作用範圍，未選取像素原樣還原。
- `create_variants` 必須至少提供 `materials` 或 `families` 其中之一（兩者都缺為 `INVALID_ARGUMENT`；兩者可並存產出聯集，產出檔名若重複則回報 `ARGUMENT_CONFLICT`）。`nameTemplate` 支援 `{stem}` 與 `{name}`（預設為 `{stem}_{name}`）。
- 材質路徑下，扁平 PNG 像素依整數明度分段對應到目標材質調色盤（96 以下為暗部、96 到 159 為中間、160 以上為亮部）。調色盤家族路徑下（`family`／`families`），帶 role 來源依同名 role 直接對應（`outline`、`shadow`、`dark`、`base`、`light`、`highlight`），`accent` 與 `custom` 依六段整數明度分段處理；平面 PNG 依六段整數明度分段對應（<43 outline、43–85 shadow、86–127 dark、128–170 base、171–213 light、≥214 highlight）；外框像素（相鄰透明或畫布邊緣）一律強制改寫為目標家族的 `outline` 色；全透明像素保持位元組不變，包含隱藏 RGB；半透明像素強制覆寫為完全不透明色盤色。缺少區域沿用既有的 `REGION_NOT_FOUND` 錯誤。每個變體都從同一個原始來源獨立產生；JPEG 與 WebP 仍會被拒絕。
- 完整的操作參數表見 [CLI Surface](cli-surface.zh-TW.md)的「批次操作規格」節；兩個介面共用同一種 JSON 形狀。`polygonFill` 最多 4096 個點，自交的環為 `SELF_INTERSECTING_POLYGON`，孔洞不支援。
- 選取範圍表示式可寫原子（`all`、`rect:x,y,w,h`、`region:id`、`alpha[:layer]`、`color[:layer]:r,g,b,a`、`connected[:layer]:x,y`）或 JSON AST 物件（`op` 為 `union`／`intersect`／`subtract`／`invert`，加 `operands [...]`），深度上限 32、節點上限 1024。
- `scale_gui_asset` 接收 `size`（`N` 或 `WxH`）、選用的 `mcmetaPath`（省略即為 `stretch`）與選用的版本欄位；輸出只有 PNG。
- `optimize_asset` 接收 `inputPaths`（1 至 256 個明確的 PNG 檔案）或 `inputDir`（包含 PNG 的目錄，最多 4096 個 PNG，可選 `recursive` 且預設為 false）二擇一。兩者都給回報 `ARGUMENT_CONFLICT`，都沒給回報 `INVALID_ARGUMENT`。在目錄模式下：
  - 相對路徑嚴格按 UTF-8 位元組順序遍歷，並在 `outputDir` 下保留相對目錄結構。
  - 絕不跟隨符號連結：掃描範圍內任何符號連結回報 `FILESYSTEM_ERROR`（`symlink-not-supported`）。
  - 來源目錄與輸出目錄必須互不相交，不得互相包含或為別名（`ARGUMENT_CONFLICT`）。
  - 寫入前檢查資源預算：最多 4096 個 PNG、總來源 ≤ 256 MiB、總解碼像素 ≤ 16,777,216，超限回報 `RESOURCE_LIMIT_EXCEEDED`。
  - 一般非 PNG 檔案（`.mcmeta` 等）自動略過，不複製；目錄內無任何 PNG 檔案回報 `INVALID_ARGUMENT`。
  - 目錄模式只接受既有的 `outputDir`（MCP 絕不建立新目錄）或 `dryRun: true`；拒絕單檔 `outputPath` 或內嵌輸出。
- `optimize_asset` 其他欄位：選用的 `mode`（預設 `auto`，或 `rgba`、`rgb`、`grayscale`、`grayscale-alpha`、`indexed`）、`ancillary`（預設 `preserve`，或 `strip`）、`dryRun`、`outputPath`（只能用於單一明確輸入）與 `outputDir`（既有目錄）。清單模式下，多個輸入需要 `outputDir` 或 `dryRun`，否則回報 `INVALID_ARGUMENT`。強制的 `mode` 無法精確表示像素時是 `OPTIMIZE_MODE_NOT_EXACT`。
- `model_asset` 接收 `mode` 加上該模式需要的欄位：`inputPath`（`inspect`、`validate`、`apply`、`export`、`preview`）、`spec`（`create`）、`operations`（`apply`，1 至 1000 個）、`binding`（`export`）、`packPath`／`vanillaPath`／`dependencyPaths`（`inspect`、`validate`、`preview`；`export` 另可用 `packPath`）、`outputPath`、`itemOutputPath`、`blockstateOutputPath`。該模式不接受的欄位會回報 `INVALID_ARGUMENT`，並點名欄位與模式。模型支援範圍只含長方體 `elements`。
- `model_asset` 的 `preview` 預設畫三個面板；`view: "isometric"` 畫單一面板，`viewDirection` 選擇方向。`display` 套用指定展示位置，不能與 `view` 並用。`lighting: true` 依 `gui_light` 套用固定面部明暗；`tint` 為所有帶 `tintindex` 的面上色，`tints` 則為各索引指定顏色，兩者不能並用。`size` 可設 64、128 或 256；省略 `outputPngPath` 時以圖片區塊回傳。缺貼圖或不支援的內容列為部分涵蓋。環境遮蔽、世界光照、陰影與遊戲姿勢不在預覽內，遊戲用戶端外觀未驗證。
- `validate_pack_asset` 接收選用的 `vanillaPath` 與有序 `dependencyPaths`（排前者優先）。引用檢查包括裝備、粒子、字型、音效、後處理與路徑點樣式，也檢查模型及 blockstate；無法檢查的項目記在 coverage。
- 配方建置也能產生方塊模型與 blockstate、實體範本、裝備、字型和粒子。`check` 檢查 lock 紀錄的產物是否存在；有紀錄的產生貼圖不套用手繪風格與未引用貼圖的檢查。
- `entity_asset` 有 `inspect`、`template`、`validate`、`preview`；預覽在遊戲用戶端的外觀未驗證。`equipment_asset` 必須指定目標版本，只有 humanoid、humanoid_leggings、wings 有經確認的範本配置；`template: false` 只產生定義。`font_asset` 的 `spec` 與 `specPath` 必須擇一。`particle_asset` 輸出定義與影格，資源包只能覆寫既有粒子種類。這些工具在各自提供的欄位中支援 `force` 與 `mkdir`。
- `transform_asset`／`animate_asset` 的 `resizeMode` 接受 `nearest`／`box`／`pixel-aware`。
- `validate_asset` 可接受 `minColors`／`maxColors`（正整數）：低於下限報 `COLOR_BUDGET_UNDER`、高於上限報 `COLOR_BUDGET_OVER`，皆讓判決失敗；省略任一邊沿用凍結判決。有 `mcmetaPath` 動畫時回報 `cycleTicks`、`cycleMs`、`loopClosed`，未閉合序列報 `ANIMATION_LOOP_NOT_CLOSED` 警告。
- `inspect_asset` 的 `symmetry` 模式回報不透明遮罩對 `axis`（`anti-diagonal`／`diagonal`／`vertical`／`horizontal`／`radial`，預設 `vertical`）的對稱千分率；`firstFrame: true` 只量動畫直條的第一格正方形格；`axis` 與 `firstFrame` 在 symmetry 以外會被拒絕。
- `animate_asset` 的 `build` 恰好接受 `grids`（`.grid` 檔案依序）或 `framesDir` 其一，外加明確 `outputPngPath`、`outputMcmetaPath` 與選填 `outputApngPath`；時間軸欄位為 `frametime`、`buildTimeline`、`preset`、`holdTicks`、`buildInterpolate` 與 `buildScale`（1–16）。`preview` 用圖集 `inputPath`、明確 `mcmetaPath` 與 `format: "apng"` 時直接從圖集渲染 APNG（格大小從 mcmeta 或正方形除法推斷）。`validate` 可加 `deltas: true` 回報 `frameDeltas`／`seamDelta` 與低變化警告，或傳 `mcmetas`（多條 `.mcmeta` 路徑）回報共享 `lcmTicks`／`lcmMs` 週期與逐條 `cycles`。
- `cleanup_asset` 的 `reportOnly: true` 為純偵測：只回偵測／修復計數，不寫圖片或檔案，並與 `fix`、`outputPngPath`、`outputMcpxPath`、`force`、`mkdir` 衝突。
- `pixelize_asset` 的 `keyBackground`（`auto` 或 `#RRGGBB`）、`keyTolerance`（0–64，預設 16）與 `colors`（1–4096）可覆寫去背與色數預算；省略時沿用預設集行為。
- `compare_assets` 的 `mode: "reference"` 把不同尺寸對齊到候選圖網格並評分 `silhouetteIouPermille`；`backgroundKey`／`backgroundKeyTolerance` 先去參考底色，`image: "overlay"`／`"side-by-side"` 選擇 reference 視覺版面。
- 省略輸出路徑時，成品會內嵌在工具結果中（PNG 位元組、`.mcpx` 文字），不寫入磁碟。

## 輸出語意

- 唯讀工具（`analyze_asset`、`validate_asset`、`palette_asset`、`material_asset`、`validate_pack_asset`、`inspect_asset`）回傳報告；`validate_asset` 以 `fail` 加發現項目表示失敗，不會拋出錯誤。
- 驗證類報告帶 `coverage: {status, skipped}`；`partial` 會逐項列出略過的檢查及其種類與原因，且不改變狀態碼。
- 混合工具（`tile_asset`、`preview_asset`、`animate_asset`、`style_asset`）在唯讀模式回傳報告，在寫入模式只寫入明確指定的輸出路徑或目錄。`style_asset` 的 `list` 與 `show` 為唯讀，`export-palette` 與 `create` 只寫入明確指定的輸出路徑，它們讀取的風格來源檔不會被改寫。`pack_asset` 只建立一次新的專案目錄（`init`），或依配方產出材質並更新 `mc-asset.lock.json`（`build`）。
- 會產生檔案的工具回傳已套用的數量、各操作的狀態、警告，以及實際寫出的明確路徑或內嵌的成品。
- `optimize_asset` 與 `model_asset` 不接受 `force`、`mkdir` 或原地覆寫：輸出已存在是 `OUTPUT_EXISTS`，缺少父目錄是 `FILESYSTEM_ERROR`。第一個位元組寫出之前，所有目標都已檢查完畢；與輸入互為別名、符號連結目標，以及父目錄是符號連結的情況都會被拒絕。多檔案寫入為逐檔原子提交，非跨檔交易：寫入中途失敗時已寫入的檔案保留，錯誤 details 回報 `completed`、`failedTarget` 與 `notStarted`。沒有輸出路徑時，結果內嵌成品（`pngBase64`、`modelText`、`itemText`、`blockstateText`）。
- `optimize_asset` 與 `model_asset` 只回報像素是否相同、結構與引用是否有效。沒有遊戲用戶端渲染過結果，所以外觀與遊戲內行為都未驗證。`preview` 模式的 `model_asset` 是診斷視圖，不是遊戲渲染器。

## 錯誤模型

工具呼叫失敗時，會回傳一個 `isError: true` 的 JSON 文字區塊。它的 `code` 與 `message` 維持 CLI 回報的凍結配對：移除 `[CODE] ` 前綴，並省略只有 CLI 才有的 `--force`／`--mkdir` 說明。MCP 把這些選項當成 `force` 與 `mkdir` 輸入欄位，而不是旗標，所以提供與否都不會改變訊息文字。`details` 只有底層失敗攜帶它時才會出現。用戶端應依 `code` 分支，不要依訊息文字分支。

部分錯誤可在上述欄位之後多帶一個不含路徑的選用 `hint`：當補救方式明確時，給出簡短的下一步。所有工具介面（影像、模型與實體）都使用同一個選用 `hint` 欄位與下列相同條件，因此這個欄位在整個 MCP 介面上只有一種意義。它是建議性的：不出現是正常情況，絕不可當成契約違反。

| 代碼 | 條件 | `hint` |
|---|---|---|
| `OUTPUT_EXISTS` | 明確輸出路徑已被佔用 | `Use a different outputPath or remove the existing file.` |
| `EMPTY_SELECTION` | 選取範圍或裁切表示式沒有匹配任何像素 | `Widen the selection expression or omit it.` |
| `FILESYSTEM_ERROR` | 父目錄或輸出目錄不存在 | `Create the parent directory first.` |
| `RESOURCE_LIMIT_EXCEEDED` | 超過影像邊長上限（crop、view 或 preview） | `Use crop/scale, or a smaller preview size.` |
| `PACK_BUILD_CONFLICT` | 預定產物與 lock 檔或磁碟衝突 | `Run pack check and resolve the conflicting paths.` |

其他代碼一律不帶 `hint`；上述代碼在訊息指向不同原因時也不帶，例如多邊形點數預算、資源包預算或無法讀取的輸入。`hint` 絕不攜帶呼叫端提供或內部的路徑；`message` 與 `details` 仍是唯一會出現路徑的欄位，而且 `hint` 絕不建議 CLI 旗標。

## 產生 mcmeta 設定

從 PNG 產生動畫或 GUI 縮放設定：

```sh
mc-asset mcmeta animation sheet.png --frame-size 16 --frametime 2 --frames '[0,{"index":1,"time":4},0]' --minecraft-version 1.21.2 --output sheet.png.mcmeta
mc-asset mcmeta gui panel.png --type nine_slice --border 4 --stretch-inner --resource-pack-version 42 --stdout
```

動畫必須指定 `--frame-size <N|WxH>`，影格只支援單排或單列，尺寸必須整除 PNG；不接受網格。`frametime` 預設 1，`frames` 接受索引或 `{index,time}` 物件，可重複或只播放部分影格；省略時依序播放全部影格。時間必須是正整數，索引不得越界；`--interpolate` 啟用插值。GUI 必須指定 `--type <stretch|tile|nine_slice>`，tile 與 nine_slice 以 PNG 尺寸作設計尺寸。nine_slice 必須指定 `--border <N|json>`，四邊 left、top、right、bottom 為非負整數，中央必須保留正面積；只有 nine_slice 接受 `--stretch-inner`。

CLI 必須明確選擇 `--output <path.mcmeta>` 或 `--stdout` 其中之一，不猜同名路徑。已存在的目標需要 `--force`，它會整檔替換，不保留其他區段；`--mkdir` 允許建立缺少的父目錄。來源 PNG 與無關的同名設定不變，輸入別名與符號連結會被拒絕。輸出只含指定區段，以固定鍵順序的緊湊 JSON 加一個結尾換行產生。

版本選項 `--minecraft-version` 與 `--resource-pack-version` 只能選一個。GUI scaling 需要 pack format 16.0，stretch_inner 需要 42.0；不相容會在輸出前回報 `ARGUMENT_CONFLICT`。未指定版本，或版本在 12.0 到 97.1 之外，會回報 `versionChecked: false` 與 `VERSION_NOT_CHECKED`，但不會跳過 GUI 最低版本限制。動畫依文件格式及歷史在表內標示已檢查，並非逐版遊戲用戶端實測。來源見[材質動畫與歷史](https://minecraft.wiki/w/Resource_pack#Texture_animation)（interpolate 在 14w25a 加入，早於支援表）、[GUI scaling](https://www.minecraft.net/en-us/article/minecraft-snapshot-23w31a) 與 [pack format](https://minecraft.wiki/w/Pack_format)。這些檢查確認設定結構與已知版本相容性，不代表已驗證遊戲內外觀或行為。

### mcmeta_asset

指定 `mode`（`animation` 或 `gui`）與 `inputPath`（PNG）。 `animation`: `frameSize`（可省略，高度能被寬度整除時推斷正方形格）, `frametime`, `frames`, `preset`, `holdTicks`, `interpolate`; `gui`: `type`, `border`, `stretchInner`。`preset`（`hold-and-sweep`、`ping-pong` 或 `pulse`）以具名時間軸展開 `frames`，讓首格或兩端停留 `holdTicks`（預設 100）拍，取代手寫清單；`preset` 與 `frames` 同時指定回報 `ARGUMENT_CONFLICT`。 指定版本可用 `minecraftVersion` 或 `resourcePackVersion`。另一種模式的欄位（即使為 false）會回報 `INVALID_ARGUMENT`。`outputPath` 明確指定 `.mcmeta`，另可用 `force`、`mkdir`；省略路徑則回傳 `mcmetaText`，不寫檔。`force`、`mkdir` 必須搭配路徑。結果含 `mode`、`width`、`height`、`versionChecked`、`version`、`target`、`warnings`，以及 `output` 或 `mcmetaText`。

```json
{"mode":"gui","inputPath":"panel.png","type":"nine_slice","border":4,"stretchInner":true,"resourcePackVersion":"42"}
```

## 比較 PNG 的變動

```sh
mc-asset compare before.png after.png --json
mc-asset compare before.png after.png --output diff.png --scale 4
mc-asset compare before.png after.png --stdout --json > diff.png
```

只接受尺寸相同的 PNG；尺寸不同會回報 `INVALID_ARGUMENT`。沒有 `--output` 或 `--stdout` 時只回報告，不寫檔。使用 `--stdout` 時，PNG 位元組送到 stdout，報告送到 stderr。`--output` 與 `--stdout` 不能並用。

報告包含 `width`、`height`、`totalPixels`、`rawChangedPixels`、`visibleChangedPixels`、`rawBounds`、`visibleBounds`。原始差異逐一比較解碼後的 RGBA 通道，包含 alpha 為零時隱藏的 RGB。可見差異沿用既有 flatten 合成規則，但雙方 alpha 都是零時忽略 RGB。差異框以原圖座標表示為從零起算的 `{x,y,width,height}`，包含最後一個變動像素；沒有差異時為 `null`。

診斷 PNG 用洋紅色（`255,0,255,255`）標示可見差異，用青色（`0,255,255,255`）標示只有原始差異的像素，未變像素為透明（`0,0,0,0`）。這張圖是診斷標記，不是修改後的素材。`--scale` 接受 1 到 16 的整數，預設 1，只以 nearest 放大標記圖，不改報告統計。影像含放大後的長邊不得超過 1024 像素，超限回報 `RESOURCE_LIMIT_EXCEEDED`，不會自動縮圖。只回報告時沿用既有 PNG 解碼器限制。

兩個來源都不會改寫。明確輸出路徑必須以 `.png` 結尾；來源別名、符號連結目標或父目錄都會被拒絕。覆寫既有目標需要 `--force`，建立缺少的父目錄需要 `--mkdir`；這兩個旗標都需要檔案輸出路徑。所有輸出都會先通過預檢，才寫入檔案或送出 stdout 影像位元組。

### compare_assets

以 `beforePath`、`afterPath` 指定兩張同尺寸 PNG。`image` 為 `none`（預設，只回報告）或 `diff`；`scale` 是 1 到 16 的整數，預設 1。只有 `image: "diff"` 可使用 `outputPath`，將影像寫到明確的 `.png` 路徑，並可搭配 `force`、`mkdir`。diff 模式未給 `outputPath` 時，回傳 JSON 報告與標準 `image/png` 影像區塊，不在文字重複 Base64。`force`、`mkdir` 都需要 `outputPath`。

報告、標示色、原圖座標差異框、放大後 1024 像素限制、來源保護與錯誤，皆遵守上面的 PNG 比較規則。來源檔案不會改寫。

```json
{"beforePath":"before.png","afterPath":"after.png","image":"diff","scale":4}
```
