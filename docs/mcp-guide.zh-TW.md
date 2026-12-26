# MCP 伺服器指南（mc-asset）

[English](mcp-guide.md) | [繁體中文](mcp-guide.zh-TW.md) | [简体中文](mcp-guide.zh-CN.md)

## 目錄

- [安裝與註冊伺服器](#安裝與註冊伺服器)
- [工具](#工具)
- [失敗時如何回傳](#失敗時如何回傳)
- [限制與缺口](#限制與缺口)

---

`mc-asset mcp` 會啟動 stdio MCP 伺服器：stdout 只輸出 MCP JSON-RPC，診斷訊息走 stderr，stdin 關閉時行程結束。已凍結的介面（32 個工具名稱、各自的輸入，以及讀寫契約）記載於 `docs/mcp-surface.zh-TW.md`，輸入欄位則凍結在 `src/mcp/schema.ts`。本指南涵蓋註冊方式、每個工具一份擷取（圖片位元組在有註明處截短顯示，不作原樣引用）、錯誤模型與限制。

伺服器直接掛在 Core 上，所以每個工具都跑與 CLI 指令相同的引擎。像素層級的創作，透過 ASCII Grid 文件、批次操作陣列，或內嵌回傳的可編輯 `.mcpx` 來源來完成；刻意不提供 `set_pixel` 工具。

## 安裝與註冊伺服器

先安裝套件，再讓 MCP 用戶端指向 `npx -y mc-asset mcp`。三種安裝路徑都可以：

- **npm（建議）**：直接從 registry 執行 `npx -y mc-asset mcp`，或全域安裝 CLI：`npm install -g mc-asset`。
- **Homebrew（macOS / Linux）**：`brew tap smile-minecraft/tap && brew install smile-minecraft/tap/mc-asset`，之後使用 `mc-asset` 指令。
- **原始碼**：`bun install --frozen-lockfile && bun run build`，然後執行 `./bin/mc-asset.js mcp`。

不論用哪一種方式安裝，伺服器指令固定是 `npx -y mc-asset mcp`。各用戶端的設定檔名不同，也可能隨版本調整；不確定時，請查該用戶端自己的文件。以下註冊範例皆為 stdio。

**Claude Code**

```sh
claude mcp add mc-asset -- npx -y mc-asset mcp
```

**Claude Desktop** — `claude_desktop_config.json`：

```json
{
  "mcpServers": {
    "mc-asset": {
      "command": "npx",
      "args": ["-y", "mc-asset", "mcp"]
    }
  }
}
```

**Cursor** — `.cursor/mcp.json`：

```json
{
  "mcpServers": {
    "mc-asset": {
      "command": "npx",
      "args": ["-y", "mc-asset", "mcp"]
    }
  }
}
```

**VS Code** — `.vscode/mcp.json`：

```json
{
  "servers": {
    "mc-asset": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "mc-asset", "mcp"]
    }
  }
}
```

**Cline** — `cline_mcp_settings.json`：

```json
{
  "mcpServers": {
    "mc-asset": {
      "command": "npx",
      "args": ["-y", "mc-asset", "mcp"]
    }
  }
}
```

**OpenCode** — `~/.config/opencode/opencode.jsonc`：

```jsonc
"mc-asset": {
  "type": "local",
  "command": ["npx", "-y", "mc-asset", "mcp"],
  "enabled": true
}
```

然後完整重新啟動用戶端。MCP 伺服器在啟動時載入，設定改了卻沒重啟，什麼都證明不了。要回復時，移除該項目（或還原設定備份）並再重啟一次。

以下結果透過 MCP 用戶端 SDK 擷取。較早的範例使用示範工作目錄；較新的範例指向專案測試資料或擷取時的暫存路徑。原有範例取自已安裝的版本，後續範例取自本機原始碼伺服器。

## 工具

| 工具索引 | | |
|---|---|---|
| [`analyze_asset`](#analyze_asset) | [`pixelize_asset`](#pixelize_asset) | [`render_pixel_asset`](#render_pixel_asset) |
| [`apply_asset_operations`](#apply_asset_operations) | [`recolor_asset`](#recolor_asset) | [`create_variants`](#create_variants) |
| [`validate_asset`](#validate_asset) | [`import_asset`](#import_asset) | [`build_asset`](#build_asset) |
| [`transform_asset`](#transform_asset) | [`quantize_asset`](#quantize_asset) | [`cleanup_asset`](#cleanup_asset) |
| [`palette_asset`](#palette_asset) | [`material_asset`](#material_asset) | [`tile_asset`](#tile_asset) |
| [`generate_asset`](#generate_asset) | [`preview_asset`](#preview_asset) | [`scale_gui_asset`](#scale_gui_asset) |
| [`animate_asset`](#animate_asset) | [`validate_pack_asset`](#validate_pack_asset) | [`inspect_asset`](#inspect_asset) |
| [`optimize_asset`](#optimize_asset) | [`model_asset`](#model_asset) | [`mcmeta_asset`](#mcmeta_asset) |
| [`compare_assets`](#compare_assets) | [`style_asset`](#style_asset) | [`pack_asset`](#pack_asset) |
| [`entity_asset`](#entity_asset) | [`equipment_asset`](#equipment_asset) | [`font_asset`](#font_asset) |
| [`particle_asset`](#particle_asset) | [`codegen_asset`](#codegen_asset) | |

### analyze_asset

針對點陣圖的唯讀報告，絕不寫入。呼叫時帶 `path`，另可選帶 `profile`、`minecraftVersion` 或 `resourcePackVersion`。

呼叫：

```json
{"path":"tests/cli/fixtures/px-8x8.png"}
```

以下是結果中 `dominantColors` 陣列的第一個物件，其餘項目已省略：

```json
{"hex":"#03ED20FF","r":3,"g":237,"b":32,"a":255,"count":1,"ratio":"0.0156"}
```

分類只依 PNG 位元組預測，從不代表遊戲內的實際渲染結果，這與 CLI 的提醒相同。

### pixelize_asset

讓參考點陣圖跑過確定性的像素化管線。輸入必須是 PNG、JPEG 或 WebP，不能是 `.mcpx`。呼叫必須帶 `size`（`16`、`32`、`64`、`128` 或 `WxH`），省略會回報 `INVALID_ARGUMENT`。`preset` 為選用。可選 `keyBackground`（`auto` 取樣不透明外圈，或 `#RRGGBB`）與 `keyTolerance`（0–64，Chebyshev，預設 16）以容差去背；可選 `colors`（1–4096）覆寫預設集色數預算；省略時沿用預設集行為。

呼叫：

```json
{"inputPath":"px-8x8.png","size":"16","preset":"item","outputPngPath":"out/pixelize16.png"}
```

結果（原樣；只給了 PNG 路徑，所以 `.mcpx` 文字內嵌回傳，調色盤區塊與結尾已截短）：

```text
{"profile":"generic","preset":"item","presetDetail":"preset=item colors=16 edge=128 cluster=8 cleanup=outlier (item: tight 16-color budget with crop, background, subject, edge 128, cluster 8, outlier cleanup)","width":16,"height":16,"colors":16,"colorCount":16,"stages":[{"stage":"decode","status":"applied","reason":"decoded by the caller"},{"stage":"crop","status":"not-needed","reason":"content fills the full frame"},{"stage":"background","status":"not-needed","reason":"outer ring has no opaque majority at 90 percent coverage"},{"stage":"subject","status":"not-needed","reason":"subject already centered"},{"stage":"resize","status":"applied","reason":"nearest resize to 16x16"},{"stage":"edge","status":"applied","reason":"hardened 4 edge pixels at threshold 128"},{"stage":"quantize","status":"applied","reason":"median-cut at 16 colors, 16 kept"},{"stage":"cluster","status":"not-needed","reason":"no colors merged"},{"stage":"cleanup","status":"applied","reason":"cleanup outlier"},{"stage":"preset","status":"applied","reason":"recorded preset item"},{"stage":"output","status":"applied","reason":"encoded by the caller"}],"warnings":[],"output":"out/pixelize16.png","mcpxText":"mcpx 1\n\n[canvas]\nwidth = 16\nheight = 16\n\n[palette]\n0 = #175754FF\n… 15 more palette entries (1–F); the last is F = #DDA5DEFF …\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[gr… (truncated) …"}
```

### render_pixel_asset

將手寫的 ASCII Grid 渲染成 PNG 位元組和／或 `.mcpx`。`gridText`（內嵌文件）與 `gridPath`（`.grid` 檔）恰好傳一個；兩個都傳是 `ARGUMENT_CONFLICT`，都不傳是 `INVALID_ARGUMENT`。選用的 `operations` JSON 字串會在 grid 解析完成後套用。

呼叫：

```json
{"gridText":"[palette]\n. = transparent\nS = #ADB7C0FF\n\n[grid]\n.SS.\nSSSS\nSSSS\n.SS.\n","outputPngPath":"out/render.png"}
```

結果（原樣；沒有給 `.mcpx` 路徑，所以內嵌 `mcpxText`）：

```text
{"profile":"generic","applied":0,"operations":[],"warnings":[],"width":4,"height":4,"output":"out/render.png","mcpxText":"mcpx 1\n\n[canvas]\nwidth = 4\nheight = 4\n\n[palette]\n. = #00000000\nS = #ADB7C0FF\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[grid]\n.SS.\nSSSS\nSSSS\n.SS.\n"}
```

### apply_asset_operations

一次呼叫，把一批 Core 像素／圖層／區域操作套用到 `.mcpx` 來源。`sourcePath` 必須以 `.mcpx` 結尾；`atomic` 預設為 true，所以第一個失敗就會回復整批。

呼叫：

```json
{"sourcePath":"sword.mcpx","operations":[{"type":"setPixel","x":0,"y":0,"color":"#FF0000FF"},{"type":"fillRect","rect":{"x":1,"y":1,"width":2,"height":2},"color":"#00FF00FF"}],"outputMcpxPath":"out/applied.mcpx","outputPngPath":"out/applied.png"}
```

結果（原樣；兩個輸出路徑都給了，所以兩種成品都不內嵌）：

```text
{"applied":2,"failed":0,"operations":[{"index":0,"status":"applied"},{"index":1,"status":"applied"}],"warnings":[],"output":"out/applied.png","source":"out/applied.mcpx"}
```

不帶 `feedback` 時，上面的形狀是凍結的：`applied`、`failed`、逐個操作的 `operations` 陣列、`warnings`，再來是 PNG 與來源成品（明確路徑，或內嵌的 `pngBase64`／`mcpxText`）。`feedback` 是選用的，只會往上加東西——沒傳 `feedback`，輸出欄位與位元組就跟以前一模一樣。

`feedback` 有四個欄位：`image`（`none`／`full`／`changed`）、`scale`（整數 1–16）、`crop`（選取表達式）、`diff`（`none`／`summary`）：

- `image: "none"`（預設）只回傳旗標，不帶圖。`"full"` 渲染整個裁切範圍；`"changed"` 無視 `crop`，只渲染合成後有變動的外框，畫面完全沒動時改回 `noVisibleChange: true`，不附圖。`crop` 配 `none` 是 `INVALID_ARGUMENT`。
- 附圖永遠不會以 `pngBase64` 內嵌：它會以第二個標準圖片內容塊送出（`type: "image"`、`mimeType: "image/png"`），文字塊裡不會留一份重複的位元組。
- 省略 `scale` 時，只看縮放前的長邊自動放大：長邊不到 128 才往 128 放，上限 16。輸出邊長超過 1024px 會以 `RESOURCE_LIMIT_EXCEEDED` 拒絕，不會偷偷縮圖。輔助像素（格線、棋盤格）永遠不會混進作品位元組。
- `diff: "summary"` 會加上 `raw`／`composited`／`structural`，以及 `outsideSelectionUnchanged`——選取範圍外的每個像素都原樣保留（含 alpha 0 之下藏起來的 RGB）時為 true。
- `atomic: false` 會跑完每個操作、留下成功的部分：結果照樣逐個回報成功／失敗（例如 `applied: 1, failed: 1`），不會整批回復，配 `changed` 圖片或 diff 摘要也一樣。

像素操作都可以帶選用的 `selection`：只有選中的像素會寫入，其餘全部原樣還原。選取可以寫原子——`all`、`rect:x,y,w,h`、`region:id`、`alpha[:layer]`、`color[:layer]:r,g,b,a`、`connected[:layer]:x,y`——或 JSON AST 物件（`{"op": "union" | "intersect" | "subtract" | "invert", "operands": [...]}`），深度上限 32、節點上限 1024。選取落空時以 `EMPTY_SELECTION` 拒絕寫入並回復整批。

像素詞彙共九個操作，新增的三個形狀是：`ellipse`（`rect` 的內切橢圓；`mode` 必填，`fill` 或 `outline`）、`polygonFill`（填滿 `points` 指定的多邊形）、`strokeMask`（沿 `layerId` 上 `source` 選取範圍的讀取輪廓描邊，不把範圍本身塗掉）。`polygonFill` 最多 4096 個點，超過是 `RESOURCE_LIMIT_EXCEEDED`；自交的環是 `SELF_INTERSECTING_POLYGON`，不支援挖洞。

`outline` 是第二十六種操作：它替單一 `layerId` 上非全透明的像素畫外框，可畫在本體邊緣（`inside`，預設）或貼著本體的空像素（`outside`），共五種模式——`tinted` 在整數 HSL 空間調暗相鄰本體色、`selective` 只畫背光面（光源在左上）、`uniform` 用必填的 `#RRGGBB` 色彩填滿、`black` 填滿不透明純黑、`strip` 把既有外框換成相鄰內部色而不改變本體大小。`color` 只屬於 `uniform`；`family` 指定十二個內建家族之一，在 `snapFamilies` 為 true 時把推導色對齊內建原版色階。它接受同樣的選用 `selection`；完整的逐型參數表在 `docs/cli-surface.zh-TW.md` 的批次操作規格節。

附圖範例：一個變動像素加摘要，圖片資料已省略。

呼叫：

```json
{"sourcePath":"tests/cli/fixtures/sword.mcpx","operations":[{"type":"setPixel","layerId":"base","x":0,"y":0,"color":"#FF0000FF"}],"feedback":{"image":"changed","diff":"summary"}}
```

結果：文字塊帶 `applied: 1, failed: 0`，raw 與合成各一個變動像素，`outsideSelectionUnchanged: true`；圖片以第二個 `type: "image"`、`mimeType: "image/png"` 塊送達。

以下是文字區塊的 `feedback` 物件；其餘文字與圖片資料已省略：

```json
{"image":"changed","imageIncluded":true,"diff":{"raw":{"changedPixels":1,"bounds":{"x":0,"y":0,"width":1,"height":1}},"composited":{"changedPixels":1,"bounds":{"x":0,"y":0,"width":1,"height":1}},"structural":{"added":[],"removed":[],"modified":[]},"outsideSelectionUnchanged":true}}
```

### recolor_asset

用一個內建材質 id 或調色盤家族 id，替 `.mcpx` 來源的每個圖層重新上色，或以同樣方式重映射扁平 PNG；選用的 `region` 可把寫入限定在單一區域。`material` 與 `family` 必須擇一（都缺為 `INVALID_ARGUMENT`，都給為 `ARGUMENT_CONFLICT`）。`style` 預設為 `vanilla`，選用的 `selection` 限定寫入範圍。材質路徑下，PNG 依整數明度分段對應目標調色盤（96 以下為暗部、96 到 159 為中間、160 以上為亮部）。家族路徑下（`family`），帶 role 來源依同名 role 直接對應，`accent` 與 `custom` 依六段整數明度分段處理；平面 PNG 依六段整數明度分段對應（<43 outline、43–85 shadow、86–127 dark、128–170 base、171–213 light、≥214 highlight）；外框像素一律強制改寫為目標家族的 `outline` 色；全透明像素保持位元組不變，包含隱藏 RGB；半透明像素強制覆寫為完全不透明色盤色。JPEG 與 WebP 仍會被拒絕（`INVALID_ARGUMENT`），缺少區域沿用既有的 `REGION_NOT_FOUND` 錯誤。

呼叫：

```json
{"sourcePath":"sword.mcpx","material":"iron","outputPngPath":"out/sword_iron.png"}
```

結果（原樣；只給了 PNG 路徑，所以重新上色後的 `.mcpx` 文字內嵌回傳）：

```text
{"profile":"generic","material":"iron","pixelsChanged":12,"warnings":[],"output":"out/sword_iron.png","mcpxText":"mcpx 1\n\n[canvas]\nwidth = 4\nheight = 4\n\n[palette]\n. = #00000000\nR = #FF0000FF\nG = #00FF00FF\n0 = #5A6068FF\n1 = #9AA1A9FF\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[grid]\n.00.\n0110\n0110\n.00.\n"}
```

### create_variants

把一份 `.mcpx` 來源或扁平 PNG 展開到明確指定的 `outputDir` 下，每種材質或家族產生一份 PNG 加一份 `.mcpx`，每份都從原始來源開始，因此順序不影響結果。`materials` 與 `families` 必須至少給一個（都缺為 `INVALID_ARGUMENT`）；兩者可並存產出聯集，產出檔名若衝突回報 `ARGUMENT_CONFLICT`。`nameTemplate` 支援 `{stem}` 與 `{name}`（預設為 `{stem}_{name}`）。`selection` 與 `region` 作用方式同 `recolor_asset`。

呼叫：

```json
{"sourcePath":"sword.mcpx","materials":["iron","copper"],"outputDir":"variants-out"}
```

結果（原樣）：

```text
{"profile":"generic","materials":["iron","copper"],"outputDir":"variants-out","files":[{"material":"iron","png":"variants-out/sword_iron.png","mcpx":"variants-out/sword_iron.mcpx","pixelsChanged":12},{"material":"copper","png":"variants-out/sword_copper.png","mcpx":"variants-out/sword_copper.mcpx","pixelsChanged":12}],"warnings":[]}
```

### validate_asset

回傳附發現項目的唯讀判定，絕不寫入。`path` 是 PNG，選用的 `mcmetaPath` 會原樣使用（不會自行推導同名的相鄰檔案）。`fail` 判定是正常結果，不是錯誤。可選 `minColors`／`maxColors`（正整數）加上不透明色數預算檢查（`COLOR_BUDGET_UNDER`／`COLOR_BUDGET_OVER`），省略任一邊沿用凍結判決。有動畫 mcmeta 時回報 `cycleTicks`、`cycleMs` 與 `loopClosed`，未閉合序列報 `ANIMATION_LOOP_NOT_CLOSED` 警告。

呼叫：

```json
{"path":"px-8x8.png"}
```

結果（原樣）：

```text
{"verdict":"pass","profile":{"id":"generic","predictedDescription":"predicted profile generic has no Minecraft-specific restrictions."},"dimensions":{"width":8,"height":8},"totalPixels":64,"colorCount":64,"alpha":{"predictedClassification":"translucent","opaquePixels":62,"transparentPixels":1,"partialAlphaPixels":1,"partialAlphaValues":[128],"opaqueRatio":"0.9688","transparentRatio":"0.0156","partialAlphaRatio":"0.0156","predictedNote":"predicted classification from PNG bytes only; not the final in-game render result."},"findings":[{"code":"PARTIAL_ALPHA_CAUSES_TRANSLUCENT_RENDERING","level":"warning","message":"predicted translucent: 1 partial-alpha pixel(s) use the translucent render pass; left as-is with no auto-fix."}],"version":{},"target":"default (engine defaults)","coverage":{"status":"complete","skipped":[]}}
```

### import_asset

把點陣圖匯入引擎：輸入 PNG、JPEG 或 WebP，另可加一批操作。沒有給輸出路徑時，PNG 位元組與 `.mcpx` 文字都會內嵌在結果中。

呼叫：

```json
{"inputPath":"px-8x8.png"}
```

結果（原樣；`pngBase64` 與 `.mcpx` 的調色盤和網格已截短，完整調色盤包含全部 64 色，`0`–`T0002`）：

```text
{"profile":"generic","applied":0,"operations":[],"warnings":[],"pngBase64":"iVBORw0KGgoAAAANSUhEUgAAAAgAAAAI… (truncated) …","mcpxText":"mcpx 1\n\n[canvas]\nwidth = 8\nheight = 8\n\n[palette]\n0 = #03ED20FF\n… 63 more palette entries (1–T0002) …\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[grid tokens]\no 7 F N V d l u\n… 7 more grid rows …"}
```

### build_asset

把可編輯的 `.mcpx` 來源重建成 PNG 位元組和／或建置後的來源。`sourcePath` 必須以 `.mcpx` 結尾，傳點陣圖會回報 `INVALID_ARGUMENT`。選用的批次會先執行。

呼叫：

```json
{"sourcePath":"sword.mcpx"}
```

結果（原樣；`pngBase64` 已截短）：

```text
{"profile":"generic","applied":0,"operations":[],"warnings":[],"pngBase64":"iVBORw0KGgoAAAANSUhEUgAAAAQAAAAE… (truncated) …","mcpxText":"mcpx 1\n\n[canvas]\nwidth = 4\nheight = 4\n\n[palette]\n. = #00000000\nR = #FF0000FF\nG = #00FF00FF\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[grid]\n.RR.\nRGGR\nRGGR\n.RR.\n"}
```

### transform_asset

對點陣圖或 `.mcpx` 套用一個幾何操作（`flip`、`rotate` 等）；選取範圍不能與幾何操作併用（`ARGUMENT_CONFLICT`）。幾何旗標恰好只能給一個：給兩個是 `ARGUMENT_CONFLICT`，都不給是 `INVALID_ARGUMENT`。

呼叫：

```json
{"inputPath":"sword.mcpx","flip":"h"}
```

結果（原樣；`pngBase64` 已截短）：

```text
{"profile":"generic","applied":0,"operations":[],"warnings":[],"geometry":"flip:h","width":4,"height":4,"pngBase64":"iVBORw0KGgoAAAANSUhEUgAAAAQAAAAE… (truncated) …","mcpxText":"mcpx 1\n\n[canvas]\nwidth = 4\nheight = 4\n\n[palette]\n. = #00000000\nR = #FF0000FF\nG = #00FF00FF\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[grid]\n.RR.\nRGGR\nRGGR\n.RR.\n"}
```

### quantize_asset

把點陣圖或 `.mcpx` 減色到指定的色彩數（`colors`），或對應到指定調色盤 `palette`（內建材質名或 `.mcpx` 路徑）；兩者恰給一個（並用是 `ARGUMENT_CONFLICT`，都沒給是 `INVALID_ARGUMENT`）。`keepColors`（RGBA 物件）維持不變；搭配 `palette` 時必須是盤中項目，搭配 `colors` 時每層只把選取範圍內實際出現的不重複保留色計入預算。選用的選取範圍會把處理限制在選取像素。盤色檔不會被任何輸出路徑覆寫。結果會回報 `colors` 或 `palette`、`colorCount`、`modifiedPixels` 與正規化後的 `keepColors`；寫出的 `.mcpx` 沿用畫布原有的盤，而非輸入宣告的盤。輸出路徑和以往一樣可用任何副檔名。所有輸出目標會在第一次寫入前一起檢查：輸入或盤色檔的別名、符號連結目標、符號連結父目錄、已存在的檔案，都會讓整個呼叫被拒絕（過去會跟隨符號連結）。寫入本身是逐檔原子寫入，不是交易；磁碟中途失敗時，先前的輸出可能已經寫好。

呼叫：

```json
{"inputPath":"px-8x8.png","colors":4}
```

結果（原樣；`pngBase64` 已截短）：

```text
{"profile":"generic","applied":0,"operations":[],"warnings":[],"colors":4,"colorCount":4,"modifiedPixels":64,"pngBase64":"iVBORw0KGgoAAAANSUhEUgAAAAgAAAAI… (truncated) …","mcpxText":"mcpx 1\n\n[canvas]\nwidth = 8\nheight = 8\n\n[palette]\n0 = #2A6353E7\n1 = #5D8787FF\n2 = #B9417FFF\n3 = #C0C0B0FF\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[grid]\n20002222\n00002222\n00011233\n00111333\n01113333\n11133330\n11333320\n11322220\n"}
```

### cleanup_asset

偵測點陣圖或 `.mcpx` 的像素缺陷，並可選擇修復。不帶 `fix` 類別時是純偵測：`modifiedPixels` 為 0，不改變任何像素。`fix` 類別若缺少渲染通道授權，會回報 `INVALID_ARGUMENT`。`reportOnly: true` 為純偵測模式：只回偵測／修復計數，不寫圖片或檔案，並與 `fix`、`outputPngPath`、`outputMcpxPath`、`force`、`mkdir` 衝突。

呼叫：

```json
{"inputPath":"sword.mcpx"}
```

結果（原樣；`pngBase64` 已截短）：

```text
{"profile":"generic","applied":0,"operations":[],"warnings":[],"detected":{"isolated":0,"noise":0,"cluster":0,"fringe":0,"outlier":0,"hole":0,"aa":0},"fixed":{"isolated":0,"noise":0,"cluster":0,"fringe":0,"outlier":0,"hole":0,"aa":0},"modifiedPixels":0,"pngBase64":"iVBORw0KGgoAAAANSUhEUgAAAAQAAAAE… (truncated) …","mcpxText":"mcpx 1\n\n[canvas]\nwidth = 4\nheight = 4\n\n[palette]\n. = #00000000\nR = #FF0000FF\nG = #00FF00FF\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[grid]\n.RR.\nRGGR\nRGGR\n.RR.\n"}
```

### palette_asset

針對圖片的唯讀色彩報告。`extract` 列出不重複色彩，`inspect` 回報分佈、角色與對比。`mode` 為必填。

呼叫：

```json
{"mode":"extract","inputPath":"sword.mcpx"}
```

結果（原樣）：

```text
{"mode":"extract","profile":"generic","colorCount":3,"entries":[{"id":"color-0","color":"#00000000"},{"id":"color-1","color":"#FF0000FF"},{"id":"color-2","color":"#00FF00FF"}]}
```

### material_asset

內建材質的唯讀報告。`list` 列出所有材質，`show` 加 `name` 回傳單一材質定義與其色彩漸層。未知名稱會回報 `INVALID_ARGUMENT`。

呼叫：

```json
{"mode":"list"}
```

結果（原樣）：

```text
{"mode":"list","profile":"generic","materials":["iron","copper","oxidized_copper","gold","diamond","netherite","wood","stone","crystal"]}
```

### tile_asset

針對點陣圖或 `.mcpx` 的接縫與邊緣報告，另可指定比對軸向。帶 `preview`（例如 `2x2`）時，磁磚預覽 PNG 會以 `pngBase64` 內嵌。

呼叫：

```json
{"inputPath":"px-8x8.png","preview":"2x2"}
```

結果（原樣；`pngBase64` 已截短）：

```text
{"profile":"generic","width":8,"height":8,"preview":"2x2","seam":{"horizontal":{"raw":422822,"pairs":8,"score":"0.203202"},"vertical":{"raw":494206,"pairs":8,"score":"0.237508"},"corner":{"raw":100918,"pairs":2,"score":"0.193998"}},"repeat":{"score":"0.930164","periodX":1,"periodY":1},"corrections":[],"warnings":[],"pngBase64":"iVBORw0KGgoAAAANSUhEUgAAABAAAAAQ… (truncated) …"}
```

### generate_asset

以 `pattern` 加尺寸加調色盤加種子，合成確定性的程序化材質；不需要輸入檔。沒有給輸出路徑時，PNG 位元組與 `.mcpx` 文字都會內嵌。

呼叫：

```json
{"pattern":"checker","size":"16","palette":"iron","seed":7}
```

結果（原樣；`pngBase64` 與網格已截短，完整的 `.mcpx` 是雙色調色盤加全部 16 列網格）：

```text
{"profile":"generic","applied":0,"operations":[],"warnings":[],"pattern":"checker","seed":7,"width":16,"height":16,"palette":"iron","pngBase64":"iVBORw0KGgoAAAANSUhEUgAAABAAAAAQ… (truncated) …","mcpxText":"mcpx 1\n\n[canvas]\nwidth = 16\nheight = 16\n\n[palette]\n0 = #1A1D21FF\n1 = #EEF2F6FF\n\n[layer base]\nvisible = true\nopacity = 1.000\n\n[grid]\n1110001110001110\n1110001110001110\n1110001110001110\n… 13 more grid rows …"}
```

### preview_asset

用一種 `mode` 做唯讀預覽：`ascii` 與 `palette-map` 回傳報告，`scale`、`nine-slice` 與 `contact-sheet` 可把 PNG 寫到明確路徑。以下呼叫是 `sword.mcpx` 的 `ascii` 報告。

呼叫：

```json
{"inputPath":"sword.mcpx","mode":"ascii"}
```

結果（原樣）：

```text
{"mode":"ascii","profile":"generic","width":4,"height":4,"ascii":["[palette]",". = #00000000","R = #FF0000FF","G = #00FF00FF","","[grid]",".RR.","RGGR","RGGR",".RR."],"palette":{".":"#00000000","R":"#FF0000FF","G":"#00FF00FF"},"warnings":[]}
```

`contact-sheet` 依序排布 `inputPaths`（不可與 `inputPath` 同時給予），每格包含以最近鄰整數放大的圖片及下方標籤帶。標籤帶高 8 像素（隨圖片放大）並使用原創 5x7 點陣字型，底色可選 `dark` 或 `light`（`pairMode: sequential` 將兩圖並排於同一格）。單頁上限 1024x1024，超額時自動分頁，多頁輸出需在路徑包含 `{page}`。`imageScale`（1–16，最近鄰）可與 `contact-sheet` 併用，放大所有格子與標籤帶；其他模式會拒絕 `imageScale`。

### scale_gui_asset

以 mcmeta 的 `stretch`／`tile`／`nine_slice` 映射，把 GUI 精靈圖縮放到明確的目標尺寸；`.mcmeta` 路徑原樣使用，省略即為 `stretch`。選用的版本目標決定 `stretch_inner` 是否生效；輸出只有 PNG——給明確的 `outputPngPath` 即寫檔，否則位元組以 `pngBase64` 內嵌。

呼叫：

```json
{"inputPath":"px-8x8.png","size":"16x16"}
```

結果（原樣；`pngBase64` 已截短）：

```text
{"size":"16x16","width":16,"height":16,"scaling":{"type":"stretch"},"version":{},"target":"default (engine defaults)","warnings":[],"pngBase64":"iVBORw0KGgoAAAANSUhEUgAAABAAAAAQ… (truncated) …"}
```

### animate_asset

用一種 `mode` 處理動畫 sprite sheet：`pack` 從影格目錄建 sheet，`unpack`／`reorder`／`resize` 把影格寫到明確的輸出目錄，`validate`／`preview` 為唯讀。沒有給輸出路徑時，打包好的 sheet 以 `pngBase64` 內嵌。`build` 為一條龍形式：恰好給 `grids`（`.grid` 依序）或 `framesDir` 其一，外加明確 `outputPngPath`、`outputMcmetaPath` 與選填 `outputApngPath`，時間軸欄位為 `frametime`、`buildTimeline`、`preset`、`holdTicks`、`buildInterpolate` 與 `buildScale`（1–16）。`preview` 給圖集 `inputPath`、明確 `mcmetaPath` 與 `format: "apng"` 時，直接以圖集加文件渲染可播放 APNG（格大小從 mcmeta 或正方形除法推斷）。`validate` 可加 `deltas: true`（逐格 `frameDeltas`、`seamDelta` 與低變化警告）或 `mcmetas`（多條 `.mcmeta` 路徑，共享 `lcmTicks`／`lcmMs` 週期與逐條 `cycles`）。

呼叫：

```json
{"mode":"pack","framesDir":"v04-anim-frames","layout":"vertical"}
```

結果（原樣；`pngBase64` 已截短）：

```text
{"mode":"pack","profile":"generic","frameCount":2,"frameWidth":4,"frameHeight":4,"layout":"vertical","width":4,"height":8,"warnings":[],"pngBase64":"iVBORw0KGgoAAAANSUhEUgAAAAQAAAAI… (truncated) …"}
```

`sweep` 把一張靜態圖變成一條掃過它的反光帶：`inputPath` 加上選用的 `angle`（45、90、135、180，預設 135）、`width`（1 到 8）、`color`（`#RRGGBB`）、`frames`（含未改動的第 0 格）、`frametime` 與 `holdTicks`，輸出可選的 `outputPngPath` 與 `outputMcmetaPath`。第 0 格是原圖，只有完全不透明的像素會被覆蓋，輪廓與透明度平面都不會移動；沒給的參數取內建預設風格的動畫預設值。`unpack` 可給 `format`（預設 `mcpx`，或 `png`）；`preview` 給了 `outputPngPath` 就寫出圖集圖片，沒給時只有報告。

呼叫：

```json
{"mode":"sweep","inputPath":"gem.png","angle":45,"width":2,"frames":8,"outputPngPath":"gem_sweep.png","outputMcmetaPath":"gem_sweep.png.mcmeta"}
```

### validate_pack_asset

針對整個資源包根目錄的唯讀判定，絕不寫入。選用的 `resourcePackVersion` 可選擇相容性目標。`fail` 判定是正常結果，不是錯誤。選用的 `vanillaPath` 提供原版資源樹，`dependencyPaths`（有序，排前者優先）加入依賴根目錄；報告帶 `coverage` 物件，提供原版樹後，原本會略過的 atlas 檢查即可完成。

呼叫：

```json
{"packPath":"clean-pack","resourcePackVersion":"75"}
```

結果（原樣）：

```text
{"command":"validate-pack","path":"clean-pack","target":"resource-pack 75.0","verdict":"pass","findings":[{"code":"PACK_COVERAGE_SKIPPED","level":"warning","message":"atlas \"items\" for sprite \"minecraft:item/sword\" in \"assets/minecraft/models/item/sword.json\" cannot be completed without the vanilla resource tree; coverage recorded as skipped.","path":"assets/minecraft/models/item/sword.json"}],"coverage":{"status":"partial","skipped":[{"kind":"atlas-source","reason":"vanilla-not-provided","target":"items","detail":"sprite \"minecraft:item/sword\" needs the vanilla atlas sources"}]},"version":{"resourcePackVersion":"75.0"}}
```

整包掃描也檢查裝備、粒子、字型、音效、後處理與路徑點樣式文件中的引用。無法完成的檢查會記入 coverage。

### inspect_asset

針對 `.mcpx` 來源或點陣圖的唯讀檢查——點陣圖會讀成單一 base 圖層——絕不寫入。呼叫帶 `inputPath` 加 `mode`（`structure`／`view`／`symmetry`）；`crop` 與 `scale` 只有 `view` 能用，`structure` 帶任一個都是 `INVALID_ARGUMENT`。`symmetry` 回報不透明遮罩對 `axis`（`anti-diagonal`／`diagonal`／`vertical`／`horizontal`／`radial`，預設 `vertical`）的對稱千分率；`firstFrame: true` 只量動畫直條的第一格正方形格，`axis` 與 `firstFrame` 在 symmetry 以外會被拒絕。

呼叫：

```json
{"inputPath":"tests/cli/fixtures/sword.mcpx","mode":"structure"}
```

結果（該 fixture 的本地 MCP 文字塊回應實況）：

```text
{"mode":"structure","width":4,"height":4,"layers":[{"id":"base","name":"base","index":0,"bounds":{"x":0,"y":0,"width":4,"height":4},"area":12,"visible":true,"opacity":1,"blendMode":"normal","colorUsage":{"uniqueColors":3,"transparentPixels":4,"topColors":[{"rgba":"#FF0000FF","count":8},{"rgba":"#00000000","count":4},{"rgba":"#00FF00FF","count":4}],"truncated":false}}],"regions":[],"overlaps":{"layerBounds":[],"regionPixels":[]}}
```

`structure` 回報圖層（範圍、面積、可見性、原始 RGBA 用色）、區域（只含識別、範圍、面積）與重疊。`view` 則把合成像素以標準圖片塊回傳，外加六鍵詮釋資料（`mode`、`sourceDimensions`、`crop`、`scale`、`outputDimensions`、`colorFormat`）——裁切／縮放／1024px 邊長規則與頂層 `inspect` 指令相同，圖片位元組不會另存一份 `pngBase64`。`view` 的 `scale` 是整數 1–16，預設 1；長邊自動放大（縮放前長邊不到 128 才往 128 放）只適用於 `apply_asset_operations` 的附圖，不適用 `view`。`crop` 是與批次 `selection` 同文法的選取表達式，落空時以 `EMPTY_SELECTION` 拒絕；輸出邊長超過 1024px 時以 `RESOURCE_LIMIT_EXCEEDED` 加裁切提示拒絕。

### optimize_asset

無損地把明確指定的 PNG 檔案或 PNG 目錄重新編碼成能精確表示像素的最小編碼；沒有更小的編碼時保留來源位元組。它接受明確的 `inputPaths`（1 至 256 個檔案）或 `inputDir`（最多 4096 個 PNG，可選 `recursive`）二擇一。它只讀輸入、絕不改寫輸入，只寫入明確指定的新 `outputPath`（單一明確輸入）或既有的 `outputDir`。在目錄模式下，依 UTF-8 位元組順序遍歷相對路徑並在 `outputDir` 下保留相對結構，嚴格檢查預算上限（256 MiB 來源大小、16,777,216 解碼像素），拒絕符號連結與互含／別名目錄，並略過非 PNG 檔案（不複製 `.mcmeta` 等）。`dryRun` 會算出完整報告但不寫任何檔案。只有一個明確輸入且沒給輸出欄位時，結果會內嵌 `pngBase64`。`mode` 預設 `auto`；指定模式會強制該編碼，無法精確表示像素時回報 `OPTIMIZE_MODE_NOT_EXACT`。`ancillary` 預設 `preserve`；`strip` 會丟棄所有中繼資料區塊並列出它們。多檔案寫入為逐檔原子提交而非跨檔交易：寫入中途失敗時已寫入的檔案保留，錯誤 details 回報 `completed`、`failedTarget` 與 `notStarted`。

呼叫：

```json
{"inputPaths":["px-8x8.png"],"dryRun":true}
```

結果（本機 MCP 文字區塊的實際回應）：

```text
{"command":"optimize","dryRun":true,"mode":"auto","ancillary":"preserve","engine":"pako@3.0.2 level=9 memLevel=9 windowBits=15 legacyHash=false","files":[{"input":"px-8x8.png","output":null,"status":"optimized","source":{"bytes":184,"width":8,"height":8,"bitDepth":8,"colorType":6,"interlaced":false},"result":{"bytes":102,"mode":"rgba","bitDepth":8,"colorType":6,"paletteSize":0},"savedBytes":82,"savedPermille":445,"candidates":[{"mode":"rgba","applicable":true,"bytes":102,"selected":true},{"mode":"rgb","applicable":false,"unavailableReason":"not-opaque","selected":false},{"mode":"grayscale-alpha","applicable":false,"unavailableReason":"not-gray","selected":false},{"mode":"grayscale","applicable":false,"unavailableReason":"not-opaque","selected":false},{"mode":"indexed","applicable":true,"bytes":296,"selected":false}],"preservedChunks":[],"strippedChunks":[],"interlaceRemoved":false,"warnings":[]}],"totals":{"files":1,"sourceBytes":184,"resultBytes":102,"savedBytes":82,"optimized":1,"unchanged":0,"converted":0}}
```

`candidates` 列出每一種嘗試過的編碼，以及其他編碼為什麼不適用。批次在計算階段是全有或全無：任何一個輸入失敗就不寫任何檔案，錯誤會列出 `processed` 與 `notProcessed`。

### entity_asset

用 `inspect` 讀取內建配置，也可以建立範本、驗證貼圖或產生診斷預覽。預覽在遊戲用戶端的外觀尚未驗證。

```json
{"mode":"inspect","layout":"player_slim"}
```

以下是 MCP 文字結果的 `layout` 物件，另一個 `parts` 陣列已省略：

```json
{"id":"player_slim","texture":{"width":64,"height":64},"partCount":12,"faceCount":72,"mappedPixels":3136,"totalPixels":4096,"unmappedPixels":960}
```

### equipment_asset

指定資源包格式與圖層來產生裝備定義。`template: false` 只回傳定義；只有 humanoid、humanoid_leggings、wings 有經確認的範本配置。

```json
{"namespace":"demo","id":"ruby","layers":[{"type":"humanoid"}],"resourcePackVersion":"75","template":false}
```

MCP 文字結果（逐字）：

```text
{"command":"equipment","id":"ruby","namespace":"demo","packFormat":"75.0","definitionDirectory":"equipment","definition":"assets/demo/equipment/ruby.json","layers":{"humanoid":[{"texture":"demo:ruby"}]},"textures":[],"files":["assets/demo/equipment/ruby.json"],"definitionText":"{\n  \"layers\": {\n    \"humanoid\": [\n      {\n        \"texture\": \"demo:ruby\"\n      }\n    ]\n  }\n}\n","version":{"resourcePackVersion":"75.0"}}
```

### font_asset

用 `spec` 或 `specPath` 指定字型規格，產生圖集和圖示字元表。這個呼叫讀取專案測試資料，並將圖集寫入指定的暫存路徑。

```json
{"specPath":"tests/pack/fixtures/demo-pack/recipes/sources/icons.font.json","atlasPath":"/tmp/mc-asset-docs/font-atlas.png"}
```

MCP 文字結果（原始回應包含 U+E000 字元，此處為了方便閱讀而轉義）：

```text
{"command":"font","font":"aurelian:icons","icons":1,"atlases":[{"texture":"aurelian:font/icons.png","height":8,"ascent":7,"columns":1,"rows":1,"icons":1,"atlasWidth":4,"atlasHeight":8,"atlas":"/tmp/mc-asset-docs/font-atlas.png"}],"warnings":[],"definitionText":"{\n  \"providers\": [\n    {\n      \"ascent\": 7,\n      \"chars\": [\n        \"\\uE000\"\n      ],\n      \"file\": \"aurelian:font/icons.png\",\n      \"height\": 8,\n      \"type\": \"bitmap\"\n    }\n  ]\n}\n","tableText":"{\n  \"font\": \"aurelian:icons\",\n  \"icons\": [\n    {\n      \"character\": \"\\uE000\",\n      \"codePoint\": 57344,\n      \"name\": \"gem\"\n    }\n  ]\n}\n"}
```

### particle_asset

指定資源包目錄後，工具會依檔名字元組順序產生影格與粒子定義。資源包只能覆寫既有粒子種類。

```json
{"inputPath":"tests/pack/fixtures/demo-pack/recipes/sources/spark","outputDir":"/tmp/mc-asset-docs/particle-pack","namespace":"demo","id":"spark","mkdir":true}
```

MCP 文字結果（逐字）：

```text
{"command":"particle","id":"spark","namespace":"demo","outputDir":"/tmp/mc-asset-docs/particle-pack","input":"tests/pack/fixtures/demo-pack/recipes/sources/spark","inputKind":"directory","frameCount":2,"frames":[{"input":"frame_10.mcpx","texture":"demo:spark_0","width":4,"height":4},{"input":"frame_2.mcpx","texture":"demo:spark_1","width":4,"height":4}],"definition":"assets/demo/particles/spark.json","textureFiles":["assets/demo/textures/particle/spark_0.png","assets/demo/textures/particle/spark_1.png"],"files":["assets/demo/textures/particle/spark_0.png","assets/demo/textures/particle/spark_1.png","assets/demo/particles/spark.json"],"warnings":[]}
```

### model_asset

檢查、驗證、建立、編輯或匯出 Java 方塊／物品模型 JSON（只支援長方體 `elements`）。`inspect` 與 `validate` 唯讀；`create`、`apply`、`export` 只寫入明確指定的新路徑，`export` 還能依 `binding` 產生物品定義與 blockstate。它回報的是結構與引用是否有效，不是渲染後的外觀。

呼叫（create，把模型寫進資源包）：

```json
{"mode":"create","spec":{"textures":{"all":"mypack:block/ruby"},"elements":[{"from":[0,0,0],"to":[16,16,16],"faces":{"north":{"texture":"#all","uv":[0,0,16,16]},"up":{"texture":"#all"}}}]},"outputPath":"pack/assets/mypack/models/block/ruby.json","resourcePackVersion":"75"}
```

結果（本機 MCP 文字區塊的實際回應）：

```text
{"command":"model","mode":"create","version":{"packFormat":"75.0","rules":"verified","rulesReason":"verified-release"},"changed":true,"warnings":[],"preservedUnknown":[],"output":"pack/assets/mypack/models/block/ruby.json"}
```

呼叫（對資源包驗證該模型）：

```json
{"mode":"validate","inputPath":"pack/assets/mypack/models/block/ruby.json","packPath":"pack","resourcePackVersion":"75"}
```

結果（本機 MCP 文字區塊的實際回應；資源包內放了被引用的材質 `pack/assets/mypack/textures/block/ruby.png`）：

```text
{"command":"model","mode":"validate","path":"assets/mypack/models/block/ruby.json","target":"mypack:block/ruby","version":{"packFormat":"75.0","rules":"verified","rulesReason":"verified-release"},"verdict":"pass","findings":[],"coverage":{"status":"complete","skipped":[]}}
```

`apply` 接收型別化的 `operations`，全部套用成功或一個都不套用。`export` 使用 `binding.item` 時需要明確的版本，且資源包格式在 46.0 以上（否則回報 `MODEL_UNSUPPORTED_VERSION`）。沒有提供原版資源樹時，`minecraft` 命名空間的引用會記為略過的 coverage，而不是被解析。

以下實際呼叫使用專案測試模型，選擇展示位置、固定光照與顏色：

```json
{"mode":"preview","inputPath":"tests/model/fixtures/stable-model.json","display":"gui","lighting":true,"tint":"#80FF80"}
```

MCP 文字結果（省略圖片區塊）：

```text
{"command":"model","mode":"preview","path":"tests/model/fixtures/stable-model.json","size":64,"version":{"rules":"undetermined","rulesReason":"version-not-determined"},"image":{"width":64,"height":64},"panels":[{"name":"display","x":0,"y":0,"width":64,"height":64}],"range":{"min":[-7.75,-8,-8],"max":[7.75,8,8],"pixelsPerUnit":2},"coverage":{"status":"partial","skipped":[{"kind":"texture","reason":"unresolved","target":"#all"}]},"warnings":[{"code":"MODEL_PREVIEW_TEXTURE_UNRESOLVED","level":"warning","message":"Texture #all could not be resolved (unresolved).","target":"#all"},{"code":"MODEL_PREVIEW_TINT_UNUSED","level":"warning","message":"Tint colours were given but no face declares tintindex.","target":"tintindex"}],"unapplied":["ambient-occlusion","world-lightmap","shadows","perspective-projection","camera-rig","left-hand-mirroring","display-slot-missing","flat-item-lighting-variation","gui-item-shader-lighting"],"display":{"slot":"gui","rotation":[0,0,0],"translation":[0,0,0],"scale":[1,1,1],"applied":false,"clamped":false},"lighting":{"mode":"flat","guiLight":"front"},"tint":{"color":"#80ff80","appliedFaces":0,"uncoloredFaces":0}}
```

改用 `tints` 可分別指定索引顏色：

```json
{"mode":"preview","inputPath":"tests/model/fixtures/stable-model.json","view":"isometric","lighting":true,"tints":{"0":"#FF0000","1":"#00FF00"}}
```

MCP 文字結果（省略圖片區塊）：

```text
{"command":"model","mode":"preview","path":"tests/model/fixtures/stable-model.json","size":64,"version":{"rules":"undetermined","rulesReason":"version-not-determined"},"image":{"width":64,"height":64},"panels":[{"name":"isometric","x":0,"y":0,"width":64,"height":64}],"range":{"min":[0.25,0,0],"max":[15.75,16,16],"pixelsPerUnit":0.875},"coverage":{"status":"partial","skipped":[{"kind":"texture","reason":"unresolved","target":"#all"}]},"warnings":[{"code":"MODEL_PREVIEW_TEXTURE_UNRESOLVED","level":"warning","message":"Texture #all could not be resolved (unresolved).","target":"#all"},{"code":"MODEL_PREVIEW_TINT_UNUSED","level":"warning","message":"Tint colours were given but no face declares tintindex.","target":"tintindex"}],"unapplied":["display","ambient-occlusion","world-lightmap","shadows","perspective-projection","flat-item-lighting-variation","gui-item-shader-lighting"],"view":{"kind":"isometric","direction":"south-east"},"lighting":{"mode":"flat","guiLight":"front"},"tint":{"tints":{"0":"#ff0000","1":"#00ff00"},"appliedFaces":0,"uncoloredFaces":0}}
```

`display` 選擇展示位置，不能與 `view` 並用；`view: "isometric"` 會畫單一面板，方向由 `viewDirection` 指定。`lighting` 依 `gui_light` 套用固定明暗；`tint` 為所有帶 `tintindex` 的面上色，`tints` 則按索引指定顏色。沒有 `outputPngPath` 時以圖片區塊回傳。本次回應指出貼圖無法解析，且沒有面宣告 tint 索引。預覽未包含世界光照、環境遮蔽、陰影與遊戲姿勢；遊戲用戶端外觀未驗證。

## 失敗時如何回傳

工具失敗時會設定 `isError: true`，內容是放在 `content[0].text` 的 JSON 字串：

```text
isError: true
{"code":"INVALID_ARGUMENT","message":"Rect must be an object with x, y, width, and height.","details":{"path":"operations[1].rect"}}
```

這份擷取來自 `apply_asset_operations`，其中第二個操作的 `fillRect` 沒有 `rect` 物件。

- `code` 是與 CLI 共用的註冊表錯誤碼（`INVALID_ARGUMENT`、`ARGUMENT_CONFLICT`、`FILESYSTEM_ERROR`、`OUTPUT_EXISTS` 等）；不是 `McAssetError` 的失敗會變成 `INTERNAL_ERROR`。
- `message` 是 CLI 訊息去掉開頭 `[CODE] ` 前綴後的內容。
- `details` 只在錯誤帶有脈絡時才出現，例如出錯的操作路徑。
- `validate_asset` 以 `fail` 加發現項目回報，而不是拋出錯誤，所以有問題的素材仍是正常結果。

可預期的檔案規則失敗：

- 明確指定的輸出路徑已存在 → `OUTPUT_EXISTS`。
- 缺少上層目錄 → `FILESYSTEM_ERROR`。
- `apply_asset_operations`、`recolor_asset`、`create_variants` 收到非 `.mcpx` 的來源 → `INVALID_ARGUMENT`。
- `create_variants` 的 `outputDir` 不存在或不是目錄 → `FILESYSTEM_ERROR`。
- `render_pixel_asset` 同時給 `gridPath` 與 `gridText` → `ARGUMENT_CONFLICT`；兩者都沒給 → `INVALID_ARGUMENT`。

## 限制與缺口

- **沒有逐像素工具。** 不存在 `set_pixel`；像素工作要透過 ASCII Grid、批次操作陣列或內嵌的 `.mcpx` 文字來做。
- **輸出路徑與覆寫規則依工具而定。** 許多工具拒絕已存在的目標與缺少上層目錄的路徑。提供 `force` 或 `mkdir` 欄位的工具（包括粒子、裝備與字型）則可依明確要求覆寫或建立目錄。
- **省略輸出路徑會內嵌成品。** 沒有輸出路徑時，PNG 會以標準 `type: "image"`、`mimeType: "image/png"` 的 image block 回傳，`.mcpx` 則以 `mcpxText` 回傳，而不寫入檔案。這是逐個成品決定的：只給 `outputPngPath` 會寫出 PNG，並仍在結果中內嵌 `.mcpx` 文字。需要精確位元組時請給輸出路徑；內嵌區塊只是顯示預覽。
- **內嵌圖片可指定縮放。** 每張內嵌 PNG 都接在 JSON 文字區塊之後，位元組不會重複出現在文字裡。原圖長邊小於 64 時，以最小整數倍（至少 2，上限 16）最近鄰放大到 64，並在文字中繼資料回報 `imageScale`（為 1 時省略），`width`／`height` 仍是原圖尺寸。明確的顯示縮放（`preview_asset` 的 `scale`、`inspect_asset view` 的 `scale`、`compare_assets` 的 `scale`）或輸出路徑會停用自動放大；輸出路徑同時不再回傳 image block。`inspect_asset view` 與 `apply_asset_operations` 的附圖各有自己的規則：view 預設縮放 1，附圖的 128px 自動放大不變。任一邊超過 1024px 一律是 `RESOURCE_LIMIT_EXCEEDED`，不會靜默縮圖。
- **與 CLI 完全對等。** 工具涵蓋素材輸入與來源建置、空間變換、調色盤與減色、確定性像素化管線、程序化生成、磁磚與預覽、動畫 sprite sheet，以及單一素材與整個資源包的驗證（含依賴／原版解析與 GUI 精靈圖縮放）；版本目標設定透過 `analyze_asset`、`validate_asset`、`validate_pack_asset` 的 `minecraftVersion`／`resourcePackVersion` 傳入。
- **檢視與附圖都是圖片塊，不另存副本。** `inspect_asset` 的 `view` 與 `apply_asset_operations` 的附圖都不會再以 `pngBase64` 重複一份 PNG；位元組走標準的 `type: "image"`、`mimeType: "image/png"` 塊。檢視縮放預設 1；長邊自動放大（縮放前不到 128 才往 128 放，上限 16）只適用於附圖。超過 1024px 邊長一律是 `RESOURCE_LIMIT_EXCEEDED`，不會默默縮圖。
- **模型只檢查結構與引用，不檢查外觀。** `model_asset` 與 `validate_pack_asset` 驗證 JSON 結構、UV 與旋轉範圍、display 變換，以及被引用的模型與材質是否存在。沒有任何 Minecraft 用戶端渲染過模型，所以模型在遊戲裡的外觀與行為都未驗證。只支援長方體 `elements`。`preview` 模式的 `model_asset` 是診斷視圖，不是遊戲渲染器。
- **`optimize_asset` 以像素比對確認無損。** 結果解碼後的像素與來源相同，位元組則不同。結果在遊戲用戶端裡的外觀未經檢查。
- **`validate_asset` 只檢查單一 PNG。** 資源包層級與圖集感知的驗證，請用 `validate_pack_asset`。
- **確定性只驗證過示範輸入。** 相同輸入加相同參數，對示範用的 `px-8x8.png`／`sword.mcpx`／`v04-anim-frames/` 與一個乾淨的資源包產生了相同結果。其他輸入與選項（WebP、`WxH` 尺寸、`region`、`atomic: false`、`animate` 的 `resize`）也演練過，但沒有重跑確認輸出是否一致。
- **執行環境。** MCP 路徑只使用 `node:` 匯入，所以打包後的 `dist` 可在純 Node 下執行；CI 的 `node` job 使用 Node 22。需要 Node.js 22 或更新，`engines` 欄位已宣告 `>=22`。
- **尚未實測**：`mcmetaPath`、JPEG 輸入、沒有擷取的 `mode` 分支（`palette` 的 `inspect`、`material` 的 `show`、`preview` 的 `palette-map`／`scale`／`nine-slice`、`animate` 的 `unpack`／`reorder`／`validate`／`preview`），以及擷取的 `INVALID_ARGUMENT` 與已演練的 `OUTPUT_EXISTS`／`FILESYSTEM_ERROR` 之外的任何錯誤路徑。

## 產生 mcmeta 設定

從 PNG 產生動畫或 GUI 縮放設定：

```sh
mc-asset mcmeta animation sheet.png --frame-size 16 --frametime 2 --frames '[0,{"index":1,"time":4},0]' --minecraft-version 1.21.2 --output sheet.png.mcmeta
mc-asset mcmeta gui panel.png --type nine_slice --border 4 --stretch-inner --resource-pack-version 42 --stdout
```

動畫影格只支援單排或單列，尺寸必須整除 PNG；不接受網格。`--frame-size <N|WxH>` 可省略：PNG 高度能被寬度整除時自動推斷正方形格大小，其餘形狀仍須明確指定。`frametime` 預設 1，`frames` 接受索引或 `{index,time}` 物件，可重複或只播放部分影格；省略時依序播放全部影格。時間必須是正整數，索引不得越界；`--interpolate` 啟用插值。GUI 必須指定 `--type <stretch|tile|nine_slice>`，tile 與 nine_slice 以 PNG 尺寸作設計尺寸。nine_slice 必須指定 `--border <N|json>`，四邊 left、top、right、bottom 為非負整數，中央必須保留正面積；只有 nine_slice 接受 `--stretch-inner`。

CLI 必須明確選擇 `--output <path.mcmeta>` 或 `--stdout` 其中之一，不猜同名路徑。已存在的目標需要 `--force`，它會整檔替換，不保留其他區段；`--mkdir` 允許建立缺少的父目錄。來源 PNG 與無關的同名設定不變，輸入別名與符號連結會被拒絕。輸出只含指定區段，以固定鍵順序的緊湊 JSON 加一個結尾換行產生。

版本選項 `--minecraft-version` 與 `--resource-pack-version` 只能選一個。GUI scaling 需要 pack format 16.0，stretch_inner 需要 42.0；不相容會在輸出前回報 `ARGUMENT_CONFLICT`。未指定版本，或版本在 12.0 到 97.1 之外，會回報 `versionChecked: false` 與 `VERSION_NOT_CHECKED`，但不會跳過 GUI 最低版本限制。動畫依文件格式及歷史在表內標示已檢查，並非逐版遊戲用戶端實測。來源見[材質動畫與歷史](https://minecraft.wiki/w/Resource_pack#Texture_animation)（interpolate 在 14w25a 加入，早於支援表）、[GUI scaling](https://www.minecraft.net/en-us/article/minecraft-snapshot-23w31a) 與 [pack format](https://minecraft.wiki/w/Pack_format)。這些檢查確認設定結構與已知版本相容性，不代表已驗證遊戲內外觀或行為。

### mcmeta_asset

指定 `mode`（`animation` 或 `gui`）與 `inputPath`（PNG）。 `animation`: `frameSize`, `frametime`, `frames`, `preset`, `holdTicks`, `interpolate`; `preset`（`hold-and-sweep`、`ping-pong` 或 `pulse`）以具名時間軸展開 `frames`，不能與 `frames` 同時指定； `gui`: `type`, `border`, `stretchInner`. 指定版本可用 `minecraftVersion` 或 `resourcePackVersion`。另一種模式的欄位（即使為 false）會回報 `INVALID_ARGUMENT`。`outputPath` 明確指定 `.mcmeta`，另可用 `force`、`mkdir`；省略路徑則回傳 `mcmetaText`，不寫檔。`force`、`mkdir` 必須搭配路徑。結果含 `mode`、`width`、`height`、`versionChecked`、`version`、`target`、`warnings`，以及 `output` 或 `mcmetaText`。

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

以 `beforePath`、`afterPath` 指定兩張同尺寸 PNG。`image` 為 `none`（預設，只回報告）、`diff`、`overlay` 或 `side-by-side`；`scale` 是 1 到 16 的整數，預設 1。只有視覺模式 `image`（`diff`／`overlay`／`side-by-side`）可使用 `outputPath`，將影像寫到明確的 `.png` 路徑，並可搭配 `force`、`mkdir`。視覺模式未給 `outputPath` 時，回傳 JSON 報告與標準 `image/png` 影像區塊，不在文字重複 Base64。`force`、`mkdir` 都需要 `outputPath`。`mode: "reference"` 允許兩張 PNG 不同尺寸：參考圖以最近取樣對齊到候選圖網格，報告另有 `silhouetteIouPermille`（含 `intersectionPixels`、`unionPixels`、`referenceOnlyPixels`、`candidateOnlyPixels`）；`backgroundKey`（`auto` 或 `#RRGGBB`）與 `backgroundKeyTolerance`（0–64，預設 16）先去參考底色，`image: "overlay"`／`"side-by-side"` 選擇 reference 視覺版面。

報告、標示色、原圖座標差異框、放大後 1024 像素限制、來源保護與錯誤，皆遵守上面的 PNG 比較規則。來源檔案不會改寫。

```json
{"beforePath":"before.png","afterPath":"after.png","image":"diff","scale":4}
```

### style_asset

風格預設與調色盤庫。`list` 回報四個內建預設（`vanilla`、`soft`、`fairy-flat`、`dark-frame`），每個預設含十二家族與六角色；加上 `paths` 會一併回報能載入的自訂 `.style.json`，其中一個載不進來就讓整個呼叫以 `STYLE_INVALID` 失敗。`show` 把內建 id 或 `.style.json` 路徑沿 `extends` 鏈（最多八層）解析，回傳整份文件與該鏈。`export-palette` 把單一家族或全部家族的調色盤寫成 `.mcpx`，未給 `outputMcpxPath` 時回傳文字。`create` 寫出新的 `.style.json` 文件。

呼叫：

```json
{"mode":"export-palette","style":"vanilla","family":"iron"}
```

調色盤是一份 `.mcpx` 文件：每列一個家族、每欄一個角色，`[palette]` 依家族再角色排序、`.` 排在最前對應 `#00000000`，並帶 `kind = palette`，可直接當成調色盤檔餵給 `quantize` 或 `generate`。

```json
{"mode":"create","outputPath":"styles/iron-tide.style.json","id":"iron-tide","name":"鐵潮","extends":"vanilla","overrides":{"limits":{"maxColors":12}}}
```

風格檔以嚴格模式讀取：未知欄位、列舉外的值，或不是 `#RRGGBB` 的顏色都是帶欄位路徑的 `STYLE_INVALID`（`palettes.stone.base: expected #RRGGBB, got "#12345"`）。其餘碼為 `STYLE_NOT_FOUND`（查不到的 id）、`STYLE_INHERITANCE_CYCLE`、`STYLE_UNSUPPORTED_VERSION` 與 `STYLE_FAMILY_NOT_FOUND`（解析後不存在的家族）。只有 `export-palette` 與 `create` 會寫入，且只寫明確指定的輸出路徑；`force` 覆寫該檔、`mkdir` 建立缺少的父目錄。

`lint` 會量測一張圖並對照一個風格，回傳凍結的報告：

```json
{"mode":"lint","inputPath":"assets/pack/textures/item/ruby_sword.png","style":"vanilla","category":"sword"}
```

結果帶 `path`、`style`、`category`、`metrics`（與 `analyze_asset` 的 `styleMetrics` 同一組欄位，含 `crossAxisLightPermille`，且 `STYLE_HIGHLIGHT_COUNT` 預算以 `maxPixels` 依畫布面積縮放）、`findings`、`skipped` 與 `verdict`（`pass`、`warnings`、`fail`）。每筆 finding 帶 `code`、`level`、`measured`、`threshold`、`message` 與 `suggestion`；除 `STYLE_COLOR_BUDGET` 外都是 warning。沒有可比較對象的指標只在 `skipped` 說明原因，`category` 會套用該類別的門檻覆寫。給 `mcmetaPath`（明確路徑，永不推導）或 `frameSize`（`N` 或 `WxH`）時逐格量測動畫直條，`firstFrame: true` 只量第一格，兩者皆無時只量第一格（`firstFrameOnly: true`）。`analyze_asset` 也會在 `styleMetrics` 回報同一組量測，其餘欄位不變。

`audit` 比對 2 到 256 張貼圖組與基準（`baselinePath`，或預設第一張）：

```json
{"mode":"audit","inputPaths":["a.png","b.png","c.png"],"baselinePath":"a.png"}
```

回報個別貼圖尺寸、每對的遮罩重疊率與色票重疊率（千分率），以及整組最小值。尺寸不符報 `STYLE_FAMILY_SIZE_DRIFT`，遮罩重疊率低於 800‰ 報 `STYLE_FAMILY_SILHOUETTE_DRIFT`，色票重疊率低於 500‰ 報 `STYLE_FAMILY_PALETTE_DRIFT`。`auditMode: "distinct"` 改為回報每對輪廓 IoU 千分率，達 `maxOverlap`（1–1000，預設 950）以上報 `STYLE_DUPLICATE_SILHOUETTE`；`firstFrame: true` 只比對動畫直條的第一格正方形格。

### pack_asset

建立一個資源包專案。`init` 需要 `projectDir`、`namespace` 與 `minecraftVersion`，另有選用的 `name`、`description`、`style` 與 `resourcePackVersion`；使用 `namespace: minecraft` 時還需要 `allowMinecraftNamespace`。

呼叫：

```json
{"mode":"init","projectDir":"packs/aurelian-forge","namespace":"aurelian","minecraftVersion":"1.21.9","style":"soft"}
```

一次預檢後整批寫出 `mc-asset.pack.json`、`pack/pack.mcmeta`、64x64 的 `pack/pack.png` 佔位圖示，以及資源包目錄（`recipes/` 加上 `pack/assets/aurelian/...`，資源包格式 46.0 起還有 `items/`）。結果會回報固定的格式號與建立的每個路徑。

`resourcePackVersion` 覆寫發布版本對應的資源包格式，但發布版本本身仍留在專案檔裡。根 metadata 依目標版本選擇寫法：資源包格式 65.0 起宣告該目標的 `min_format` 與 `max_format` 且不寫舊式 `pack_format`，更早的版本只寫單一舊式格式號。產生的文件寫入前會先在記憶體內套用與 `validate-pack` 相同的根 metadata 規則檢查。

不會覆寫任何東西。已經存在的路徑會讓整批以 `PACK_INIT_CONFLICT` 拒絕。

專案目錄本身或其下任何位置是符號連結時是 `FILESYSTEM_ERROR`，而且永遠不會寫穿；未知發布版本或非法命名空間是 `INVALID_ARGUMENT`。此工具沒有 `force` 也沒有 `mkdir`；它寫出的專案檔由後續指令以嚴格模式讀取（`PACK_PROJECT_INVALID` 帶欄位路徑、`PACK_PROJECT_NOT_FOUND`、`PACK_PROJECT_UNSUPPORTED_VERSION`）。

`build` 依配方將素材建置到資源包目錄結構中，並以 `mc-asset.lock.json` 追蹤產物。需要 `projectPath`（必填，指向 `mc-asset.pack.json`），另有選用的 `recipe`（單一配方檔；省略時依檔名字元組序讀取 `recipeDir` 下所有 `*.recipe.json`）與選用的 `dryRun`。

呼叫：

```json
{"mode":"build","projectPath":"tests/pack/fixtures/demo-pack/mc-asset.pack.json","dryRun":true}
```

建置採三段式執行：
1. *解析與計畫*：讀取專案檔、配方、風格、lock 檔（`mc-asset.lock.json`）與來源檔；在記憶體完成變數展開、調色盤映射與全部驗證，不寫入任何位元組。
2. *分類*：將每個預定產物比對 lock 檔與磁碟現況，劃入四個分類：
   - `new`：未記錄且磁碟無檔案（預定寫入）。
   - `own-clean`：已記錄且輸出雜湊相符（輸入未變則跳過，輸入變更則預定重寫）。
   - `own-modified`：已記錄但磁碟檔案遭修改（使用者修改衝突）。
   - `foreign`：未記錄但磁碟已有檔案（外部檔案衝突）。
3. *寫入*：先對全部目標進行 safe-output 預檢；全部通過才原子寫入各檔案，最後再原子更新 `mc-asset.lock.json`。

若有任何產物屬於 `own-modified` 或 `foreign`，整批以 `PACK_BUILD_CONFLICT`（code 4）拒絕，在 `details.conflicts` 完整列出衝突路徑，一個位元組都不寫且 lock 檔保持原樣。

以下是預演結果的 `outputs` 陣列第一項，其餘項目已省略：

```json
{"path":"pack/assets/aurelian/textures/item/aurelian_blade.png","judgement":"new","targetId":"aurelian_blade","recipeId":"aurelian-demo"}
```

配方也能產生方塊模型、blockstate、實體範本、裝備、字型圖集與粒子。`outputs` 陣列逐項回報預定路徑及分類。

未帶 `dryRun` 時，`completed` 會列出實際寫出的每個路徑，並在 `mc-asset.lock.json` 記錄輸出雜湊，確保後續重跑冪等且不重複寫入。

配方 `model` 步驟寫出 `assets/<namespace>/models/item/<item>.json`（父模型預設或自訂 modelSpec），`itemDefinition` 步驟寫出 `assets/<namespace>/items/<item>.json`（預設 simple 或 select／condition／range_dispatch 範本），因此一個目標可同時產出貼圖與多個 JSON 文件，並以 `kind: model`／`kind: itemDefinition` 的 lock 條目追蹤。物品定義需資源包格式 46.0 以上（`RECIPE_VERSION_UNSUPPORTED`，帶 `targetId` 與實際格式）；參照不存在模型時回 `PACK_BROKEN_REFERENCE`；`minecraft` 命名空間需 `override: true`，否則回 `RECIPE_INVALID`。

`catalog` 列出呼叫端給定原版資源樹（含 `assets/`）下的 PNG 材質：

```json
{"mode":"catalog","vanillaPath":"/abs/vanilla-1.21","includeFamilies":true}
```

每筆回報路徑、分類、解碼尺寸、動畫旗標（同名 `.mcmeta` 或高寬比為整數倍且高大於寬）與遮罩家族鍵。結果回報 `total` 與當頁筆數（`page` 從 1 起算，`pageSize` 每頁至多 1000 筆，`category` 精確比對）。缺 `assets/` 或超過掃描預算回 `PACK_CATALOG_INVALID`。

`extract` 只取出呼叫端指定 jar 內的 `assets/` 項目到 `outputDir`：

```json
{"mode":"extract","jarPath":"/abs/client.jar","outputDir":"/abs/vanilla"}
```

`jarPath` 與 `outputDir` 必填，另有選用的 `force` 與 `mkdir`。絕對路徑、`..` 片段與加密項目回 `PACK_ARCHIVE_INVALID`，中央目錄損壞亦同。結果回報取出檔數與位元組總計。

`check` 合併資源包驗證與個別貼圖風格量測：

```json
{"mode":"check","projectPath":"packs/aurelian-forge/mc-asset.pack.json"}
```

發現項目依代碼計數分組；修正清單由 error 排在最前，其次依出現次數降序、代碼位元組序排序。整包驗證失敗或有色彩預算超額時判定為 fail，其餘 warning 維持原樣。

`check` 也會檢查 lock 紀錄的產物是否存在。記錄在 lock 的產生貼圖不套用手繪風格與未引用貼圖的檢查。先在暫存目錄建置示範專案的副本，再呼叫：

```json
{"mode":"check","projectPath":"/tmp/mc-asset-docs/demo-pack/mc-asset.pack.json"}
```

實際結果：

```text
{"mode":"check","verdict":"pass","groups":[],"fixList":[],"textureCount":9}
```

`package` 將已建置的資源包目錄打包為可重現的 zip 檔：

```json
{"mode":"package","projectPath":"packs/aurelian-forge/mc-asset.pack.json","outputPath":"aurelian-forge.zip"}
```

專案檔、配方目錄、lock 檔、點開頭檔段與 `__MACOSX` 條目絕不納入；zip 根目錄為 `pack.mcmeta`；項目依 UTF-8 位元組序排序並使用固定時間戳記。相同輸出目錄重跑保證產生逐位元組相同的 zip。

## 產生資源包常數（codegen）

讀取資源包 `assets/<namespace>/` 下的定義，輸出一個編譯期常數的原始碼檔案，目標語言為 Java、Kotlin 或 Rust：

```sh
mc-asset codegen ./pack --target java --out ./gen --package com.example.pack --mkdir
mc-asset codegen ./pack --target rust --out ./gen --module pack_assets --mkdir --json
```

符號掃描會讀出 CustomModelData 數值與具名 item dispatch 標籤、item model 資源位置、bitmap 字型 id 與字符碼位，以及音效事件。同一份資源包與同一組選項一定產生相同位元組——沒有時間戳、沒有機器路徑、沒有隨機性——所以重新產生並提交結果是安全的。指定的套件、模組與類別名稱決定輸出的型別：`--package` 與 `--class-name` 用於 Java 與 Kotlin（預設 `mcasset.generated` 與 `PackAssets`），`--module` 用於 Rust（預設 `mc_assets`，同時是檔名主幹）。

資源包根目錄只會被讀取，唯一會寫入的是產生的原始碼檔。目標檔案已存在時整次執行以 `OUTPUT_EXISTS` 拒絕，除非給 `--force`；上層目錄不存在時需要 `--mkdir`（否則為 `FILESYSTEM_ERROR`）。若打包過的資源包在根目錄或同層目錄留下 `manifest.json`，報告會以 `manifestPath` 指出它。

### codegen_asset

`packDir` 只讀，`outputDir` 接收產生的檔案，`target` 為 `java`、`kotlin` 或 `rust`。`packageName` 與 `className` 用於 Java 與 Kotlin，`moduleName` 用於 Rust；`force` 取代已存在的目標，`mkdir` 建立缺少的上層目錄。報告包含解析後的命名、寫出的檔案、常數計數，以及讀取資源包時的診斷，所以格式錯誤的定義會被回報而不是默默丟掉。

呼叫：

```json
{"packDir":"pack","target":"java","outputDir":"gen","packageName":"com.example.pack","className":"PackIds","mkdir":true}
```

產出一個檔案 `gen/com/example/pack/PackIds.java`：

```json
{"command":"codegen","packDir":"pack","outDir":"gen","target":"java","packageName":"com.example.pack","moduleName":null,"className":"PackIds","files":[{"relativePath":"com/example/pack/PackIds.java","bytes":1429}],"fileCount":1,"totalBytes":1429,"constants":{"constants":8,"customModelData":1,"customModelDataLabels":0,"itemModels":1,"bitmapFonts":1,"fontCodePoints":2,"fontCodePointTexts":2,"soundEvents":1},"symbols":{"files":4,"symbols":4,"customModelData":1,"itemModels":1,"bitmapFonts":1,"fontCodePoints":2,"soundEvents":1,"collisions":0,"errors":0,"warnings":0},"diagnostics":[],"manifestPath":null}
```

