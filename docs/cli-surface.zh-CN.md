# CLI 接口规范

[English](cli-surface.md) | [繁體中文](cli-surface.zh-TW.md) | [简体中文](cli-surface.zh-CN.md)

## 目录

- [全局标志](#全局标志)
- [通用文件标志（会产生文件的命令）](#通用文件标志会产生文件的命令)
  - [安全与文件系统保证](#安全与文件系统保证)
- [监视模式（`--watch`）](#监视模式--watch)
- [命令参考](#命令参考)
  - [1. 导入、编写与源码构建](#1-导入编写与源码构建)
  - [2. 空间与几何变换](#2-空间与几何变换)
  - [3. 调色板、量化与清理](#3-调色板量化与清理)
  - [4. 像素画管线](#4-像素画管线)
  - [5. 程序化生成、平铺与预览](#5-程序化生成平铺与预览)
  - [6. 动画与精灵图集](#6-动画与精灵图集)
  - [7. 检查、验证与资源包核对](#7-检查验证与资源包核对)
  - [8. Model Context Protocol（MCP）服务器](#8-model-context-protocolmcp服务器)
    - [8.1. 客户端配置片段](#81-客户端配置片段)
  - [9. PNG 优化与 Java 模型](#9-png-优化与-java-模型)
  - [10. 实体贴图、装备、字体和粒子](#10-实体贴图装备字体和粒子)
  - [11. Shell 自动补全](#11-shell-自动补全)
  - [12. 本地预览工作台（`studio`）](#12-本地预览工作台studio)
  - [13. Agent skills（`skills install`）](#13-agent-skillsskills-install)
  - [配方步骤和验证范围](#配方步骤和验证范围)
- [批处理操作规范（`--operations`）](#批处理操作规范--operations)
- [退出状态码注册表](#退出状态码注册表)
- [常见错误排查指南（Troubleshooting）](#常见错误排查指南troubleshooting)

---

入口：`mc-asset`（本地开发时可用 `bun src/cli/index.ts`）。

全局行为遵循确定性标准：通道分工、`OUTPUT_EXISTS`／`--force`／`--mkdir`、原子写入，以及 `--force` 与 `--in-place` 互斥。退出状态码由 `src/core/errors.ts` 的错误码注册表统一定义。

各版本的变更（包括每个命令与操作何时加入）记录在 [`CHANGELOG.md`](../CHANGELOG.md)。

---

## 全局标志

```text
--json       将结构化 JSON 信封输出到 stdout（若产物要走 stdout，则改为输出到 stderr）
--help       显示帮助并退出（状态码 0）
--version    显示工具链版本（状态码 0）
```

---

## 通用文件标志（会产生文件的命令）

所有会产生或修改文件的命令，都遵守下列路径与安全规则：

```text
--output <path>   显式指定输出文件路径（不会自动生成文件名）
--stdout          将产物字节写入 stdout（信封与日志改走 stderr）
--force           允许覆盖已有目标（否则为 OUTPUT_EXISTS，状态码 4）
--mkdir           创建缺失的上级目录（否则为 FILESYSTEM_ERROR，状态码 4）
--in-place        直接以输入路径为目标（与 --force 互斥）
--input <path>    未以位置参数提供输入时，作为 --in-place 的输入路径
--profile <name>  资产配置：generic | minecraft:item | minecraft:block | minecraft:gui | minecraft:particle
```

### 安全与文件系统保证

- **必须显式指定目标**：会产生文件的命令若没有 `--output`、`--stdout`、`--source` 或 `--in-place`，会报告 `OUTPUT_REQUIRED`（状态码 2），且不创建任何文件。
- **规范化路径比对**：目标路径会先解析为绝对路径，并做 Unicode NFC 与大小写折叠。输出路径与输入别名冲突而未加 `--in-place`，或存在重复的输出目标，会在写入任何字节前报告 `ARGUMENT_CONFLICT`（状态码 2）。
- **逐文件原子提交**：每个输出文件先写入目标目录中以 `O_EXCL` 创建的临时文件，再通过原子重命名提交。写入失败不会留下不完整的产物。
- **Minecraft 配置限制**：Minecraft 贴图配置（`minecraft:item`、`minecraft:block`、`minecraft:gui`、`minecraft:particle`）只接受 `.png` 输出。扩展名不是 PNG 时，会以 `UNSUPPORTED_MINECRAFT_TEXTURE_FORMAT`（状态码 5）失败。

---

## 监视模式（`--watch`）

`render`、`build` 和 `model preview` 接受 `--watch`。加上该标志后，命令会先立即执行一次，之后每当被监视的输入变化就重跑同一动作；未加标志时，行为和退出码完全按下方说明。`pack dev` 是同一套循环的资源包项目版本：它始终监视，并可选择安全镜像到 Minecraft 资源包目录（见资源包章节）。

- **防抖与串行化**：文件系统事件在 100 ms 窗口内合并；执行期间到达的变更只排队一次后续执行，因此执行不会重叠。
- **失败策略**：失败的执行会记录并继续监视，失败执行不会改变最终退出码。`SIGINT` 会关闭所有监视器、取消待处理工作并以退出码 0 结束。
- **显式输出**：输出路径绝不隐式生成。监视模式允许每次重跑覆盖同一组显式目标；`--in-place` 保持原有规则，仍拒绝 `--force`。
- **确切监视范围**：`render` 监视网格文件（位置参数或 `--input`）和 `--operations <path>` 文件；`--source` 是输出，不监视。`build` 监视 `.mcpx` 源文件（位置参数或 `--input`）和 `--operations <path>` 文件；使用 `--stdin` 时没有源文件可监视。`model preview` 监视模型 JSON，以及 `--pack`、`--vanilla` 和每个 `--dependency` 根目录；目录根会递归监视，嵌套贴图编辑也会触发。`--texture` 属于 `model export-bbmodel`，preview 不接受，也不监视。
- **单次降级**：没有可监视的文件输入时（例如不带 `--operations` 的 `build --stdin`），或所有监视器都无法打开时（例如输入路径不存在），命令只执行一次、说明为何不监视，并以该次执行的退出码结束，不会一直等待。

---

## 命令参考

### 1. 导入、编写与源码构建

| 命令 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `import <image>` | 位图文件（PNG、JPEG、WebP） | PNG 和／或 `.mcpx` | 将位图格式解码为像素画布。 |
| `render <grid>` | ASCII Grid 文件（`.grid`） | PNG 和／或 `.mcpx` | 编译由人或 Agent 编写的 ASCII Grid。 |
| `build [source]` | `.mcpx` 源文件或 stdin（`--stdin`） | PNG 和／或 `.mcpx` | 将可编辑的源文件构建为贴图，或重新序列化源码。 |
| `pack init <dir>` | 无 | 项目骨架 | 生成项目文件、资源包根 metadata、占位图标与资源包目录。 |
| `pack build` | 项目文件（`mc-asset.pack.json`）、配方 | 资源包贴图、物品定义与 lock 文件 | 按配方构建资源包项目，并以 lock 文件追踪产物。 |
| `pack dev [dir]` | 资源包项目来源 | 增量重建与可选的镜像资源包 | 监视项目、合并来源变动，并可将构建结果镜像到资源包目录。 |
| `pack catalog` | 含 `assets/` 的原版资源树 | 只读贴图列表 | 列出贴图的分类、尺寸、动画标记与遮罩家族。 |
| `pack extract` | 调用方指定的客户端 jar | 复制出的 `assets/` 文件 | 只取出 `assets/` 之下条目到输出目录。 |
| `pack check` | 项目文件（`mc-asset.pack.json`） | 附修复列表的只读判定 | 合并资源包验证与风格检查，并生成有序修复列表。 |
| `pack package` | 已构建的资源包目录 | 可重现的 `.zip` 与侧车 `manifest.json` | 将资源包目录打包为逐字节相同的 zip 文件，并在其旁写出附带 SHA-1 与素材摘要的侧车 `manifest.json`。 |
| `pack migrate <dir>` | 资源包根目录 | 迁移后的资源包文件与手动处理列表 | 将旧式 overrides 转成 `items/` 定义、重设 `pack.mcmeta` 目标格式，并搬迁装备定义。 |
| `pack fix <dir>` | 资源包根目录 | 修复后的文件与手动处理列表 | 应用可证明安全的确定性修复：缺失 metadata、大小写引用修正、可选的无损 PNG 重新编码。 |
| `codegen <packDir>` | 资源包目录（`assets/<namespace>/`） | Java、Kotlin 或 Rust 常量源码文件 | 将 CustomModelData、物品模型、点阵字体码位与声音事件抽取为确定性的编译期常量。 |

```text
import <image> [--output <png>] [--source <mcpx>] [--stdout] [--operations <path|->] <file flags>
render <grid>  [--output <png>] [--source <mcpx>] [--stdout] [--operations <path|->] [--watch] <file flags>
build  [source] [--stdin] [--output <png>] [--source <mcpx>] [--stdout] [--operations <path|->] [--watch] <file flags>
pack init <dir> --namespace <ns> --minecraft-version <version> [--name <name>] [--description <text>]
       [--style <id|path>] [--resource-pack-version <N>] [--allow-minecraft-namespace]
pack build [--project <file>] [--recipe <file>] [--dry-run] [--json]
pack dev [dir] [--project <file>] [--recipe <file>] [--sync-to <dir>]
pack catalog --vanilla <path> [--category <c>] [--page <n>] [--page-size <n>] [--include-families] [--json]
pack extract --jar <path> --output-dir <dir> [--force] [--mkdir]
pack check [--project <file>] [--vanilla <path>] [--minecraft-version <v>] [--json]
pack package [--project <file>] --output <file.zip> [--force] [--mkdir]
pack migrate <dir> --to-version <version> [--from-version <version>] [--dry-run] [--json]
pack fix <dir> [--metadata] [--naming] [--optimize] [--minecraft-version <v>] [--dry-run] [--json]
codegen <packDir> --target <java|kotlin|rust> --out <dir> [--package <name>] [--module <name>] [--class-name <name>] [--force] [--mkdir] [--json]
```

- `pack init <dir>` 一次预检后整批写出骨架：项目根目录的项目文件 `mc-asset.pack.json`、按目标版本生成的 `pack/pack.mcmeta`、64x64 的 `pack/pack.png` 占位图标，以及目录 `recipes/`、`pack/assets/<ns>/textures/item`、`pack/assets/<ns>/textures/block`、`pack/assets/<ns>/models/item`，资源包格式 46.0 起再加上 `pack/assets/<ns>/items/`。`--namespace` 与 `--minecraft-version` 必填，其余设置都有默认值（项目名取自目录名、说明取自项目名、风格为 `vanilla`、输出目录为 `pack`、配方目录为 `recipes`）。
- 项目文件记录 `formatVersion`、`name`、`description`、`namespace`、`allowMinecraftNamespace`、`minecraftVersion`、`resourcePackVersion`、`style`、`outputDir`、`recipeDir` 与 `vanillaSource`，并以严格模式读取：未知字段、不符类型的数据，或指向项目根之外的路径都是 `PACK_PROJECT_INVALID` 并带字段路径；读不到文件是 `PACK_PROJECT_NOT_FOUND`；`formatVersion` 更新是 `PACK_PROJECT_UNSUPPORTED_VERSION`。`--resource-pack-version` 会覆盖版本对应的资源包格式，但发布版本号仍会留在项目文件里；创建之后没有任何指令会改写这个文件。
- 根 metadata 按目标版本选择写法：资源包格式 65.0 起只声明该目标的 `min_format` 与 `max_format`，不写旧式的 `pack_format`；更早的版本只写单一旧式格式号。生成的文件会先在内存内跑一遍与 `validate-pack` 相同的根 metadata 规则，有问题就不写盘。版本不在 `1.19.3` 到 `26.3` 之间是 `INVALID_ARGUMENT` 并带上版本号，而且不会写任何文件。
- 每个预定路径都会在写入第一个字节前先读一遍。已经存在的路径会让整批拒绝，返回 `PACK_INIT_CONFLICT` 并附上 `conflicts` 清单（列出所有已存在的相对路径），所以重跑不会只覆盖一半；项目目录本身或其下任何位置是符号链接时是 `FILESYSTEM_ERROR`，而且永远不穿过链接写入。`init` 没有 `--force` 也没有 `--mkdir`：项目只创建一次。
- `namespace: minecraft` 会覆盖游戏本身的素材，因此需要 `--allow-minecraft-namespace`；没给时是 `PACK_PROJECT_INVALID`，字段指向 `namespace`。
- 占位图标是原创的 64x64 图案，用整数几何画出（棋盘底、带边框的方板、菱形标记），因此同一次请求永远写出相同的字节。
- `pack build [--project <file>] [--recipe <file>] [--dry-run]` 按配方构建资源包项目。`--project` 指定项目文件，省略时默认为当前目录的 `./mc-asset.pack.json`（这是工具链中唯一允许的隐式路径，其余仍要求显式路径）。`--recipe` 指定单个配方文件；省略时按文件名字节序读取 `recipeDir` 下的所有 `*.recipe.json`。
- `pack dev [dir]` 先执行一次 `pack build`，之后项目内来源变动就重跑。`--project` 与 `--recipe` 选择与 `pack build` 相同的输入；可选的目录参数等同于 `--project <dir>/mc-asset.pack.json`。它递归监视项目目录，因此项目文件、配方、`.mcpx`／`.grid` 来源、贴图与模型都会触发。lock 文件、配置的输出目录与同步目标都会排除，重建不会触发自己。来源突发共用同一个防抖窗口，执行也与其他监视命令一样串行化；每次执行打印耗时毫秒、计划与完成的输出数量，以及加上 `--sync-to` 时的镜像数量。
- `--sync-to <dir>` 将构建输出目录镜像到 Minecraft 资源包目录。目标不得与构建输出重叠、不得是符号链接，而且必须是空目录或已带 `.mc-asset-dev.json` 标记；未带标记且含有其他文件的目录会被拒绝，确保不会覆写外来内容。标记列出本工具管理的字节序相对路径：每次同步以原子写入这些路径，只移除上一轮管理、且已不在构建输出中的路径，最后才写入标记作为提交记录。路径以保留大小写的 realpath 解析并确认留在目标之内；符号链接的父目录、符号链接的管理文件，以及用 `..` 爬出目标的 manifest 条目，都会在写入任何内容前被拒绝。构建或同步失败会被记录且监视持续运行；目标保留最后一次成功的版本，直到修正后的来源重建并重新同步。游戏内重载仍由玩家自行处理（F3+T）。`pack dev` 在 `--json` 下把进度写到 stderr 且不输出信封，因为会话会比任何单一结果活得更久。
- 构建采用三段式执行：
  1. *解析与计划*：读取项目文件、配方、解析后的风格、lock 文件（`mc-asset.lock.json`）与源文件；在内存中完成变量展开、调色板映射与全部校验，不写入任何字节。
  2. *分类*：将每个预定产物比对 lock 文件与磁盘现况，划入四类：`new`（未记录且不存在；预定写入）、`own-clean`（已记录且输出哈希相符；输入未变则跳过，输入变更则预定重写）、`own-modified`（已记录但磁盘文件被修改；用户修改冲突）、`foreign`（未记录但磁盘已有文件；外部文件冲突）。若有任何产物为 `own-modified` 或 `foreign`，整批以 `PACK_BUILD_CONFLICT`（exit 4）拒绝，一个字节都不写，并在 `details.conflicts` 完整列出冲突路径。
  3. *写入*：先对全部目标执行 safe-output 只读预检（拒绝符号链接、路径别名与目录冲突）；全部通过后才以临时文件加 rename 原子写入各文件，最后再原子更新 `mc-asset.lock.json`。
- 模型与物品定义步骤：`model` 步骤写出 `assets/<namespace>/models/item/<item>.json`（父模型预设或自定义 modelSpec）；`itemDefinition` 步骤写出 `assets/<namespace>/items/<item>.json`（默认 simple 或 select／condition／range_dispatch 模板）。两者都以 `kind: model`／`kind: itemDefinition` 的 lock 条目与贴图产物一起规划。物品定义需资源包格式 46.0 及以上，否则返回 `RECIPE_VERSION_UNSUPPORTED`（带 `targetId` 与实际格式）；引用不存在模型时返回 `PACK_BROKEN_REFERENCE`；`minecraft` 命名空间需 `override: true`，否则返回 `RECIPE_INVALID`。没有声明 `source`、而且只有 `model`／`itemDefinition` 步骤的目标，只规划并写出这些 JSON 文件，不规划任何贴图输出；有 `source` 但没有 `output` 的目标，贴图写到 `<outputDir>/assets/<namespace>/textures/item/<target id>.png`；每一个规划的输出路径都必须在输出目录之下，否则是 `RECIPE_INVALID`。
- `--dry-run` 执行至分类阶段为止，不写入任何文件与 lock 文件，仅报告分类统计与预定输出列表。
- `pack catalog --vanilla <path>` 列出原版资源树下含 `assets/` 的 PNG 贴图。每条报告路径、分类（`textures/` 下第一段）、解码宽高、是否动画（同名 `.mcmeta` 或高宽比为整数倍且高大于宽），以及遮罩家族键（尺寸加不透明遮罩的 SHA-256；相同键属同一家族，代表为路径字节序最小者）。`--category` 精确匹配，`--page` 从 1 起算，`--page-size` 每页至多 1000 条，`--include-families` 附上家族索引。缺 `assets/` 或超出扫描预算报 `PACK_CATALOG_INVALID`。
- `pack extract --jar <path> --output-dir <dir>` 只取出调用方指定 jar 内的 `assets/` 条目。绝对路径、`..` 片段与加密条目报 `PACK_ARCHIVE_INVALID`，中央目录损坏亦同；条目数与解压字节沿用既有资源预算。`--force` 允许覆盖，`--mkdir` 创建缺失的父目录。
- 项目文件的 `style` 若是 `.style.json` 路径，`pack build` 与 `pack check` 都以项目文件所在目录为基准解析；配方文件中声明的 `style` 以该配方文件所在目录为基准；内置预设 id 不需要路径。
- `pack check [--project <file>]` 合并资源包验证与逐贴图风格度量。发现项目按代码计数分组；修复列表由 error 排在最前，其次按出现次数降序、代码字节序排序。每条条目含 code、level、count、最多三条 samplePaths 与建议。整包验证失败或有色彩预算超额时判定为 fail，其余 warning 保持原样。项目 `style` 无法读取或内容无效时，会报告一条带底层错误码（`STYLE_INVALID`）的 error 项目并使判定失败；`pack check` 不会改用 `vanilla`。
- `pack package --output <file.zip>` 将已构建的资源包目录打包为可重现的 zip 文件：项目文件、配方目录、lock 文件、`manifest.json`、点开头路径段与 `__MACOSX` 条目绝不打包；zip 根目录为 `pack.mcmeta`；条目按 UTF-8 字节序排序并使用固定时间戳。它同时在归档旁写出确定性的侧车 `manifest.json`，记录 `schemaVersion`、`zipPath`、`zipAbsolutePath`、zip 字节的小写 40 位十六进制 `sha1`、`sizeBytes`、`fileCount`、`packFormat`、`namespaces` 与 `assets` 符号计数；JSON 报告另外加上 `sha1` 与 `manifestPath`。相同输出目录重复运行保证产生相同的 zip 字节与 manifest SHA-1。
- `codegen <packDir> --target <java|kotlin|rust> --out <dir>` 读取 `assets/<namespace>/` 下的定义（旧式 `overrides` 与 1.21.4+ `items/` 分发中的 CustomModelData、物品模型、点阵字体字符码位，以及 `sounds.json` 的声音事件），并在 `--out` 下原子写出一个确定性的编译期常量源码文件（Java 与 Kotlin 用 `--package`／`--class-name`，Rust 用 `--module`；`--force` 与 `--mkdir` 沿用标准输出策略）。摘要报告 `target`、`outDir`、解析后的 `packageName`／`moduleName`／`className`、`files`、`fileCount`、`totalBytes`、`constants` 与 `symbols` 计数、`diagnostics`，以及 `manifestPath`（`<packDir>` 内或旁边存在 `manifest.json` 时）。
- `pack migrate <dir> --to-version <version> [--from-version <version>] [--dry-run]` 就地升级资源包根目录。省略 `--from-version` 时会从 `pack.mcmeta` 推断；降级会在暂存任何内容前被拒绝。升级到资源包格式 46.0 时，`assets/<namespace>/models/item/**` 下的旧式 `overrides` 会转成 `items/` 定义：`{"model": {"type": "minecraft:range_dispatch", "property": "minecraft:custom_model_data", "entries": [...], "fallback": {...}}}`，其中每个 `entries` 条目是 `{"threshold": <整数>, "model": {"type": "minecraft:model", "model": "<id>"}}`，`fallback` 使用相同的 model 对象形状。条目按 threshold 排序，重复的 `custom_model_data` 值以最后一条 overrides 为准。与旧式的精确匹配不同，`range_dispatch` 会选择最后一个 threshold 小于或等于当前值的条目，因此落在两个 threshold 之间的值会显示较低的变体，只有低于第一个条目的值才会落到 `fallback`。迁移后的 `overrides` 会从来源模型移除，`models/equipment/` 定义搬到 `equipment/`；`models/item/**` 以外的模型上的 `overrides` 保持不变，列为手动工作。从格式 97.1 起，带 `trim_overrides` 的装备定义即使 item 与 equipment 路径都没有跨界，也会列为手动工作。`pack.mcmeta` 在格式 65.0 以下会重设为钉选的旧式 `pack_format`，65.0 起则改写为 `min_format`／`max_format` 配对。每次写入都是原子操作，未知的 JSON 字段与未触及数字的原始拼写都会保留；读不到的 JSON 文件会报告 `unreadable-json` 并跳过，不会中断整批；已存在的定义、需要人为判断的 predicate、自定义 shader，或无法识别的素材目录，都会列为 `manual-action` 并保持不动。`--dry-run` 打印相同的结构化计划但不写入；`--json` 会把它放进成功信封。
- `pack fix <dir> [--metadata] [--naming] [--optimize] [--dry-run]` 只应用能证明安全的修复。`metadata` 会创建缺失的根 `pack.mcmeta`，并要求 `--minecraft-version`（否则 `INVALID_ARGUMENT`）：格式 65.0 以下写入单个整数 `pack_format`，65.0 起写入 `min_format`／`max_format` 配对。`naming` 只在完全匹配的小写文件存在、且原始拼写不存在时，才把资源位置引用改成小写；同名目录不算文件。`optimize` 只在像素不变且标准字节严格更小时重新编码 PNG，无法解码的 PNG 会报告 `undecodable-png` 而不中断整批。没有指定类别标志时，`metadata` 与 `naming` 会执行，`optimize` 不会。读不到的 JSON 文件，或没有小写目标的大写引用，会变成 `manual-action` 而不是猜测。每个变更的文件都以原子写入，无关文件绝不触碰；`--dry-run` 只报告计划不写入，`--json` 会把它放进成功信封。
- 构建错误码：`RECIPE_INVALID`（语法、字段、变量未用、占位符错误、不允许的命名空间或缺少 `override`；exit 2）、`RECIPE_UNSUPPORTED_VERSION`（配方文件版本过新；exit 5）、`RECIPE_OUTPUT_CONFLICT`（展开后输出路径重复；exit 2）、`RECIPE_VERSION_UNSUPPORTED`（目标格式不支持产物，如 46.0 前的物品定义；exit 2）、`RECIPE_SOURCE_MISSING`（源文件或原版素材目录不存在；exit 4）、`PACK_BUILD_CONFLICT`（产物分类冲突；exit 4）、`PACK_BROKEN_REFERENCE`（物品定义引用不存在模型；exit 3）、`PACK_LOCK_INVALID`（lock 文件损坏；exit 4）、`PACK_LOCK_UNSUPPORTED_VERSION`（lock 文件版本过新；exit 5）。资源预算上限（单次构建输出最多 4096 文件、源文件总计 256 MiB、解码像素 16M）触发 `RESOURCE_LIMIT_EXCEEDED`（exit 5）。

- `--source <path>` 会保存可编辑的 `.mcpx` 文本源码。
- `--in-place` 直接改写输入文件（对该目标等同 force）。
- `build --stdin` 与 `--operations -` 同时使用会报告 `ARGUMENT_CONFLICT`。
- `render --watch` 监视网格文件与 `--operations <path>` 文件（不监视 `--source`，那是输出）；`build --watch` 监视 `.mcpx` 源文件与 `--operations <path>` 文件，配合 `--stdin` 时只能监视操作文件。防抖、串行化、失败与退出码规则见[监视模式](#监视模式--watch)。
- 关于可编辑的 `.mcpx` v1 与 `.grid` 语法、规范小节顺序、精简／标记网格规则及错误码，请参阅 [`docs/mcpx-format.zh-CN.md`](mcpx-format.zh-CN.md)。

---

### 2. 空间与几何变换

| 命令 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `transform <input>` | PNG、JPEG、WebP、`.mcpx` | PNG 和／或 `.mcpx` | 空间变换：翻转、旋转、裁剪、填充、缩放、平移。 |

```text
transform <input> [--flip <h|v>] [--rotate <90|180|270>] [--crop <x,y,w,h>]
                  [--pad <l,t,r,b>] [--pad-color <hex|transparent>]
                  [--resize <WxH>] [--resize-mode <nearest|box|pixel-aware>]
                  [--translate <dx,dy>] [--selection <scope>] <file flags>
```

- 每次调用只能使用**一个**几何标志，同时使用多个会报告 `ARGUMENT_CONFLICT`。
- `--selection` 将操作限定在选择表达式：`all`、`rect:x,y,w,h`、`region:id`、`alpha[:layer]`、`color[:layer]:r,g,b,a`、`connected[:layer]:x,y`，或 JSON 表达式对象 `{"op": "union" | "intersect" | "subtract" | "invert", "operands": [...]}`（以 `{` 开头走 JSON 路径，其余解析为原子）。几何操作与 `--selection` 并用会报告 `ARGUMENT_CONFLICT`。

---

### 3. 调色板、量化与清理

| 命令 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `quantize <input>` | PNG、JPEG、WebP、`.mcpx` | PNG 和／或 `.mcpx` | 将不同颜色的数量缩减到目标值，或映射到指定调色板；保留色保持不变。 |
| `cleanup <input>` | PNG、JPEG、WebP、`.mcpx` | PNG 和／或 `.mcpx`；加 `--report` 时不写任何文件 | 检测或消除孤立点、噪点与离群像素；`--report` 为纯检测模式，不写文件。 |
| `palette extract <image>` | PNG、JPEG、WebP、`.mcpx` | 仅报告 | 提取图像中不重复的 RGBA 颜色。 |
| `palette inspect <image>` | PNG、JPEG、WebP、`.mcpx` | 仅报告 | 分析调色板分布、角色与对比度。 |
| `material list` | 无 | 仅报告 | 列出可用的内置材质定义。 |
| `material show <name>` | 无 | 仅报告 | 查看某个材质的色阶与定义。 |
| `recolor <source>` | `.mcpx`、PNG | PNG 和／或 `.mcpx` | 将颜色重新映射到内置材质调色板。 |
| `variant <source>` | `.mcpx`、PNG | `--output-dir` 下的多个文件 | 生成材质变体（例如 iron、copper、gold）。 |
| `style list` | 无 | 仅报告 | 列出内置风格预设。 |
| `style show <style>` | 无 | 仅报告 | 把某个风格（内置 id 或 `.style.json` 路径）解析为完整 JSON。 |
| `style export-palette <style>` | 无 | `.mcpx` 调色板文件 | 把单个家族或全部家族的调色板写成 `.mcpx`。 |
| `style create` | 无 | `.style.json` 文件 | 写出新的风格文件。 |
| `style lint <path>` | PNG、JPEG、WebP、`.mcpx` | 仅报告 | 度量一张图片并对照风格报告 findings。 |

```text
quantize <input> (--colors <N> | --palette <name|path>) [--keep-color <r,g,b,a> ...] [--selection <scope>] <file flags>
cleanup  <input> [--fix <classes>] [--allow-render-pass-change] [--selection <scope>] <file flags>
cleanup  <input> --report [--selection <scope>] [--json]
recolor  <source> (--material <name> | --family <name>) [--style <id|path>] [--region <id>] [--selection <scope>] <file flags>
variant  <source> (--materials <a,b,...> | --families <a,b,...>) [--style <id|path>] [--output-dir <dir>] [--selection <scope>] [--region <id>] [--name-template <tmpl>] [--mkdir] [--force] [--profile <p>]
style list
style show <style>
style export-palette <style> --family <id|all> --output <file.mcpx> [--force] [--mkdir]
style create --output <file.style.json> --id <id> [--name <name>] [--extends <id|path>] [--force] [--mkdir]
style lint <path> [--style <id|path>] [--category <name>] [--json]
style audit <paths...> [--style <id|path>] [--baseline <path>] [--json]
```

- `quantize` 必须恰好给出 `--colors` 或 `--palette` 之一：两者并用是 `ARGUMENT_CONFLICT`，都没给是 `INVALID_ARGUMENT`。`--palette` 接受内置材质名或 `.mcpx` 路径（最多 4096 色，按声明顺序，含未使用项）。每个像素按整数 RGBA 平方距离映射到最近的项；距离相同取靠前的项，alpha 为 0 的隐藏 RGB 也参与。
- `--keep-color <r,g,b,a>`（可重复）让该 RGBA 完全不变。配合 `--palette` 时，保留色必须是调色板中的项（否则 `INVALID_ARGUMENT`）。配合 `--colors` 时，每层只把选择范围内实际出现的不重复保留色计入预算，其余选中像素用剩余预算量化；预算用完则映射到保留色，保留色多于预算会在写入前返回 `INVALID_ARGUMENT`。使用 `--keep-color` 或 `--palette` 时，`--selection` 会把预算与映射限制在选中像素，范围外字节不变。
- 调色板文件是只读输入，任何输出参数（含 `--force`、`--in-place`）都不能覆盖它。量化用的调色板可能与写出的 `.mcpx` 声明板不同，后者沿用画布原有的板。`--json` 结果在使用时会多出 `palette` 与 `keepColors`（RGBA 对象）；`colorCount` 是各层量化调色板颜色数的最大值。
- `cleanup --fix <classes>`：以逗号分隔的类别列表（`isolated`、`noise`、`cluster`、`fringe`、`outlier`、`hole`、`aa`）。修改会影响 alpha 的类别时，必须加 `--allow-render-pass-change`。
- `palette` 与 `material` 子命令只输出报告，收到文件写入标志会被拒绝（`INVALID_ARGUMENT`）。
- `recolor` 与 `variant` 接受可编辑的 `.mcpx` 来源或扁平 PNG。`recolor` 必须指定 `--material <name>` 或 `--family <name>` 之一（两者都缺为 `INVALID_ARGUMENT`，两者都给为 `ARGUMENT_CONFLICT`）。`variant` 必须至少给出 `--materials <list>` 或 `--families <list>` 之一（两者都缺为 `INVALID_ARGUMENT`；两者可并存产出并集，产出文件名若重复则报错 `ARGUMENT_CONFLICT`）。`--name-template <tmpl>` 支持 `{stem}` 与 `{name}`（默认为 `{stem}_{name}`）。既有材质路径下，PNG 像素按整数明度分段映射到目标材质调色板（96 以下为暗部、96 到 159 为中间、160 以上为亮部）。调色板家族路径下（`--family`／`--families`，可配合 `--style` 或默认 `vanilla`），带 role 来源的 role 直接对应家族同名 role（`outline`、`shadow`、`dark`、`base`、`light`、`highlight`），`accent` 与 `custom` 按六段整数明度分段处理；平面 PNG 按六段整数明度分段对应（<43 outline、43–85 shadow、86–127 dark、128–170 base、171–213 light、≥214 highlight）；外框像素（四邻贴透明或边界）一律强制改写为目标家族的 `outline` 色；全透明像素（alpha 为 0）保持字节不变，包含隐藏 RGB；半透明像素强制覆写为完全不透明调色板色。`--region` 限定作用区域（区域外像素原样还原，找不到区域报错 `REGION_NOT_FOUND`）；`--selection` 限定写回范围，未选中像素原样还原。JPEG 与 WebP 仍会被拒绝（`INVALID_ARGUMENT`）。`variant` 的每个变体都从同一个原始来源独立生成；输入文件不会被修改；所有文件目标会在写入前先做联合预检。
- `style` 有四个内置预设：`vanilla`、`soft`、`fairy-flat`、`dark-frame`。每个预设都含十二个家族（`iron`、`gold`、`diamond`、`netherite`、`copper`、`wood`、`stone`、`emerald`、`amethyst`、`redstone`、`lapis`、`quartz`），每个家族六个角色（`outline`、`shadow`、`dark`、`base`、`light`、`highlight`），以及外框、光向、明暗级数、高光、抖动与动画规则。风格来源可以是内置 id，也可以是 `.style.json` 路径；自定义文件通过 `extends` 继承一个来源（最多八层），可覆盖单个字段、整个家族或分类阈值。
- `style list` 与 `style show` 只输出报告，不写任何文件。`style show` 打印解析后的文档：`formatVersion`、`id`、`name`、`description`、`palettes`、`outline`、`light`、`limits`、`highlight`、`dither`、`animation`、`categoryOverrides`，以及从所求来源一路走到基底的 `extendsChain`。
- `style export-palette --family <id|all> --output <file.mcpx>` 写出调色板文档：每行一个家族、每列一个角色，`[palette]` 按家族再按角色排序、`.` 排在最前对应 `#00000000`，并带 `kind = palette`。输出可直接喂给 `quantize --palette` 与 `generate --palette`。指定解析后不存在的家族是 `STYLE_FAMILY_NOT_FOUND`；没给 `--output` 则是 `OUTPUT_REQUIRED`。
- `style create` 先让文档通过校验，再写出 `{formatVersion, id, name, extends}`（`extends` 默认为 `vanilla`），写入同样走共用输出保护：目标必须以 `.style.json` 结尾、已有文件需要 `--force`、父目录不存在需要 `--mkdir`，而且目标不得是它继承的来源。工具不会改写自己没有创建的风格文件，其他命令也不会写风格文件。
- `style lint <path>` 会度量一张图片并对照指定风格（默认 `vanilla`）。报告先给 `metrics`（不透明像素数、不同颜色数、明度级数、动态范围、TL-BR 光向、覆盖率、最小边距、内侧外框像素数、外框明度差与色相差、色相箱、高光像素数与比例、缓冲率、抖动比例、主轴及其二阶矩、`firstFrameOnly`），再给 `findings`。每条 finding 都带 `code`、`level`、`measured`、`threshold`、`message` 与 `suggestion`。除 `STYLE_COLOR_BUDGET` 外全部是 warning，而它也是唯一能让本次运行失败的码；判定为 `pass`、`warnings` 或 `fail`，`fail` 的退出码与验证失败相同（3）。没有可比较对象的指标不产生 finding，只在 `skipped` 加一条（`no-opaque-pixels`、`animation-first-frame-only`）。`--category` 会套用该分类的阈值覆盖；未指定时，分类层级的规则（例如主轴角度）不检查。动画竖条默认只度量第一帧，并以 `firstFrameOnly` 标示；给 `--mcmeta <path>`（明确路径，永不从同名文件推导）或 `--frame-size <N|WxH>` 时改为逐帧测量并返回帧尺寸与逐帧结果，`--first-frame` 则只测直条的第一帧。指标另含斜轴受光 `crossAxisLightPermille`，且 `STYLE_HIGHLIGHT_COUNT.maxPixels` 会依画布面积缩放，大画布允许等比的高光像素数。
- `style audit <paths...>` 比对 2 到 256 张贴图组与基准（`--baseline`，或默认第一张）。报告各贴图尺寸、每对的遮罩重叠率与色板重叠率（千分率），以及全组最小值。尺寸不符报 `STYLE_FAMILY_SIZE_DRIFT`，遮罩重叠率低于 800‰ 报 `STYLE_FAMILY_SILHOUETTE_DRIFT`，色板重叠率低于 500‰ 报 `STYLE_FAMILY_PALETTE_DRIFT`。输出顺序与输入一致。`--mode distinct` 改为检测重复轮廓：返回每对轮廓 IoU 千分率，达到 `--max-overlap`（1–1000，默认 950）及以上报 `STYLE_DUPLICATE_SILHOUETTE`；`--first-frame` 只比较动画直条的第一个正方形格。
- `preview contact-sheet` 按顺序排布输入图像：每格包含一张按最近邻整数放大的图片及下方标签带。标签带高 8 像素（随图片放大）并使用原创 5x7 点阵字体（每字符宽 6 像素含间距）；文件名去扩展名，过长则截断加省略号，缺字以 `?` 替代并计入 `labelFallbacks`。底色可选 `dark`（`#373737`，文字 `#C6C6C6`）或 `light`（对调）。`pairMode: sequential` 将相邻两图并排于同一格。单页尺寸上限 1024x1024，超额时按输入顺序自动分页，多页输出需在路径中提供 `{page}`（否则返回 `INVALID_ARGUMENT`）。单图照排单格；零输入返回 `INVALID_ARGUMENT`。`contact-sheet` 是放在输入位置的模式关键字，不接受输入路径；可与 `--scale <N>` 并用（最近邻整数 1–16，应用于每一格与标签带），这是唯一可搭配 `--scale` 的模式，`--ascii`、`--palette-map`、`--nine-slice` 仍与之冲突（`ARGUMENT_CONFLICT`）。
- 风格文件以严格模式读取：未知字段、枚举外的值，或不是 `#RRGGBB` 的颜色都是 `STYLE_INVALID`，并带字段路径（例如 `palettes.stone.base: expected #RRGGBB, got "#12345"`）。读不到或解析失败的文件、版本高于支持范围的 `formatVersion`（`STYLE_UNSUPPORTED_VERSION`）、`extends` 循环（`STYLE_INHERITANCE_CYCLE`）、`id` 撞到内置预设名称，以及查不到的内置 id（`STYLE_NOT_FOUND`），都会带上文件路径、字段路径与解析链。

---

### 4. 像素画管线

| 命令 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `pixelize <image>` | PNG、JPEG、WebP | PNG 和／或 `.mcpx` | 确定性的 11 阶段「位图转像素画」管线。 |

```text
pixelize <image> --size <N|WxH> [--preset <item|block|gui|particle|generic>]
                  [--key-background <auto|#RRGGBB>] [--key-tolerance <0..64>] [--colors <N>] <file flags>
```

- 必须指定目标 `--size`（Minecraft 常见的正方形尺寸 16、32、64、128，或自定义 `WxH`）。
- 预设（preset）决定该用途的色彩预算、清理启发，以及会启用哪些管线阶段。`item` 预设会启用 crop、background、subject、edge、cluster；其余预设保持既有输出，按位不变。输入是单一张位图（不接受 `.mcpx`）；五个阶段都在这一个图层上执行。

---

### 5. 程序化生成、平铺与预览

| 命令 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `tile <input>` | PNG、JPEG、WebP、`.mcpx` | 仅报告，或 PNG | 接缝分析、边缘重复分析，或平铺修复与预览。 |
| `generate <pattern>` | 无 | PNG 和／或 `.mcpx` | 确定性的程序化贴图生成器。 |
| `preview <input>` | PNG、JPEG、WebP、`.mcpx` | 仅报告，或 PNG | ASCII 预览、调色板映射、九宫格参考线、最近邻放大、总览图、方块／背包情境，或与参考图并排比较。 |
| `gui-scale <input>` | PNG、JPEG、WebP、`.mcpx` | PNG | 以 mcmeta 的 stretch／tile／nine_slice 映射，把 GUI 精灵图缩放到明确的目标尺寸。 |

```text
tile     <input> [--preview <2x2|4x4|8x8>] [--edge-match <axis>] [--brightness-match <axis>]
                  [--output <png>] [--stdout] <file flags>
generate <pattern> --size <N|WxH> --palette <name|path> --seed <int>
                  [--output <png>] [--source <mcpx>] [--stdout] <file flags>
preview  <input> --ascii | --palette-map | --scale <N> | --nine-slice --mcmeta <path>
                  [--output <png>] [--stdout] <file flags>
preview  <input> --context <block|inventory> [--neighbor <path>]...
                  [--context-backfill <gray|procedural>] [--seed <int>]
                  [--view-scale <N>] [--output <png> | --stdout] <file flags>
preview  <input> --compare-with <reference.png> [--view-scale <N>]
                  [--output <png> | --stdout] <file flags>
preview  contact-sheet --inputs <paths...> [--columns <n>] [--background <name>]
                  [--pair-mode <mode>] [--scale <N>] [--output <png> | --stdout] <file flags>
gui-scale <input> --size <N|WxH> [--mcmeta <path>]
                  [--minecraft-version <v>|--resource-pack-version <f>]
                  [--output <png>] [--stdout] <file flags>
```

- `generate` 支持的确定性图样有 `noise`、`clustered-noise`、`stripes`、`checker`、`gradient`、`brick`、`spots`、`veins`、`cracks`、`grain`，并以 `--seed`（整数 0–4294967295）决定种子。
- `preview` 必须恰好指定一个模式标志：
  - `--ascii`：输出可与 `.grid` 互通的纯 ASCII 文本。
  - `--palette-map`：输出 JSON 调色板索引。
  - `--scale <N>`：以最近邻法放大并输出 PNG。
  - `--nine-slice`：按 `.mcmeta` 评估 GUI 九宫格边界，并附视觉参考线。
  - `--context <block|inventory>`：在输入精灵图周围合成情境。`block` 把精灵图当成 3x3 环的中心格铺排；`--neighbor <path>` 按行优先顺序（西北、北、东北、西、东、西南、南、东南）提供环上图片，最多重复八次，未填的格位由 `--context-backfill` 补上。八张图片按该顺序填入 3x3 网格的西北、北、东北、西、东、西南、南、东南格；中心格永远是输入精灵图。`inventory` 把精灵图画进带斜角的 18x18 物品格，内格为 16x16，并以 `ARGUMENT_CONFLICT` 拒绝 `--neighbor`。`--context-backfill` 接受 `gray`（平面 `#808080`，默认）或 `procedural`（由冻结的 xorshift32 流产生两种灰阶的 2x2 格）；`--seed`（无符号 32 位整数，默认 0）决定该流。`--view-scale`（整数 1 到 16，默认 1）以最近邻采样缩放整张 PNG。JSON 结果的 `mode` 为 `context-block` 或 `context-inventory`，另含 `context`：补底方式、seed、缩放、目标尺寸、每个环格的来源，以及 `inventory` 的格位尺寸。
  - `--compare-with <reference.png>`：并排产生三个面板——参考图、输入精灵图，以及差异标记（RGBA 不同为红色，其余为 `#404040`）——之间以一条缩放后的垂直分隔栏隔开。尺寸不同的候选图会先以最近邻采样到参考尺寸再比较。比较指标与差异标记读取原始 RGBA、不做合成，因此半透明像素保留自己的颜色与 alpha：同一张图自比会报告 `differing: 0` 且颜色数相同，只有 alpha 改变也算一个差异像素。显示用的候选面板仍保留合成后的字节。此模式会以 `ARGUMENT_CONFLICT` 拒绝 `--neighbor`、`--context-backfill` 与 `--seed`，不再默默忽略。JSON 结果报告两张图各自的相异 RGBA `colorCount`、可见像素的整数亮度 `mean`（固定三位小数）与 `contrast`（动态范围 `max - min`），以及 `pixelDiff` 的 `total`、`differing`、`ratio`（固定六位小数）、`maxChannelDelta` 与 `meanChannelDelta`（固定三位小数）。参考图由调用方提供；工具不内附任何参考图。
- `gui-scale`以 `.mcmeta` 的 `gui.scaling`（stretch／tile／nine_slice）规则，把 GUI 精灵图映射到明确的目标尺寸：
  - `--mcmeta` 必须是显式路径，绝不推导同名文件；省略即为 `stretch`。
  - 输出只有 PNG。
  - 九宫格边框不合法为 `INVALID_MCMETA`（状态码 2）。
  - 目标版本早于 `stretch_inner`（资源包格式 42）且该字段为 true 时，忽略该字段并报告 `STRETCH_INNER_IGNORED` warning。
  - 既有的 `preview --nine-slice` 保持 guide preview 语义，两者是不同入口。

---

### 6. 动画与精灵图集

| 命令 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `animate pack` | 帧目录（`.mcpx`） | PNG 精灵图集 | 将单张帧合并为精灵图集。 |
| `animate sweep <image>` | PNG 静态图 | 垂直精灵图集 PNG（可另附 `.mcmeta`） | 让一条反光带扫过一张静态图，第 0 帧是原图。 |
| `animate unpack <sheet>` | PNG 精灵图集 | 帧目录（`.mcpx`，`--format png` 时每帧一张 PNG） | 将动画图集切分为单张帧。 |
| `animate reorder` | 帧目录 | 帧目录 | 按索引列表重新排列动画帧。 |
| `animate resize` | 帧目录 | 帧目录 | 缩放动画组内的所有帧。 |
| `animate validate` | 帧目录、或图集 PNG 加 `--mcmeta`、或 `--mcmetas` 时间表 | 仅报告 | 按 `.mcmeta` 验证帧尺寸、播放序列索引与每步时间；`--deltas` 返回相邻帧变化与接缝，`--mcmetas` 返回共享 LCM 周期；重复或部分播放序列合法。 |
| `animate build` | 明示 `.grid` 列表（`--grids`）或帧目录（`--frames-dir`） | 垂直图集 PNG、其 `.mcmeta`，与可选 APNG（`--output-apng`） | 一条龙构建完整动画素材：打包帧、生成时间轴文档，并可写出可播放 APNG 预览。 |
| `animate preview` | 帧目录，或图集 PNG 加 `--mcmeta`（`--format apng` 写出可播放 APNG） | 报告、ASCII 预览，或 APNG 字节；`--output` 另写出图集 PNG | 预览动画序列；图集加 `.mcmeta` 可直接渲染为 APNG。 |

```text
animate pack     --frames-dir <dir> --layout <vertical|horizontal|grid> [--columns <N>]
                 [--output <png>] [--stdout] <file flags>
animate sweep    <image.png> [--angle <45|90|135|180>] [--width <N>] [--color <#RRGGBB>]
                 [--frames <N>] [--frametime <N>] [--hold-ticks <N>] [--style <id|path>]
                 [--output <png>] [--stdout] [--output-mcmeta <path>] <file flags>
animate unpack   <sheet.png> --layout <vertical|horizontal|grid> --frame-size <N|WxH>
                 [--columns <N>] [--format <mcpx|png>] [--mcmeta <path>] --output-dir <dir> <file flags>
animate reorder  --frames-dir <dir> --order <i,j,...> --output-dir <dir> <file flags>
animate resize   --frames-dir <dir> --frame-size <N|WxH> [--resize-mode <nearest|box|pixel-aware>]
                 --output-dir <dir> <file flags>
animate validate --frames-dir <dir> [--mcmeta <path>] [--profile <name>] [--json]
animate validate <sheet.png> --mcmeta <path> [--deltas] [--profile <name>] [--json]
animate validate --mcmetas <a.mcmeta>;<b.mcmeta> [--profile <name>] [--json]
animate preview  --frames-dir <dir> [--layout <vertical|horizontal|grid>] [--columns <N>]
                 [--output <png>] [--ascii] [--format <sheet|apng>] [--scale <N>]
                 [--mcmeta <path>] [--profile <name>] [--json]
animate preview  <sheet.png> --mcmeta <path> --format apng [--frame-size <N|WxH>] [--scale <N>]
                 [--output <png>] [--profile <name>] [--json]
animate build    (--grids <path...> | --frames-dir <dir>) --output <sheet.png> --output-mcmeta <path.mcmeta>
                 [--output-apng <path.apng>] [--frametime <N>] [--interpolate] [--preset <name>]
                 [--hold-ticks <N>] [--frames <list>] [--scale <N|1..16>] [--force] [--mkdir] [--profile <name>] [--json]
```

- `animate sweep` 输出一张垂直图集：第 0 帧是原图，之后每一帧把反光带往下一个位置推进。`--angle` 只接受 45、90、135、180，其他角度直接拒绝；条带坐标在 135 度是 `x - y`、45 度是 `x + y`、90 度是 `x`、180 度是 `y`，两个对角角度每帧前进两个坐标单位，水平与垂直每帧前进一个。`--width` 是条带宽度像素数（1 到 8），`--color` 是一个不透明的 `#RRGGBB`，`--frames` 是含第 0 帧的总帧数（1 到 64）。只有完全不透明的来源像素会被覆盖，所以整张图集的轮廓、透明度平面与 alpha 0 之下的隐藏色维持逐位元组相同。`--style` 指定内建预设 id 或 `.style.json` 文件（预设 `vanilla`）以取得动画预设值，单一旗标只覆盖其中一项。`--output-mcmeta` 另写出同伴文件，其中的 `frames` 依解析后风格的时间轴预设展开。`--output` 与 `--stdout` 至少要有一个。
- `mcmeta animation` 的 `--preset` 用具名时间轴展开 `frames`，取代手写清单：`hold-and-sweep` 让第 0 帧停留 `--hold-ticks`（预设 100）拍再往前播，`ping-pong` 去程与回程不重复两端，`pulse` 在去程与回程于两端各停一拍。`--preset` 与 `--frames` 互斥（`ARGUMENT_CONFLICT`）；单帧或两帧的图集展开时不会重复端点；清单中的裸索引维持原样，由 `--frametime` 决定它们的停留时间。
- `animate unpack --format png` 在 `--output-dir` 下每帧写出一张 PNG；预设仍是 `.mcpx`，其他值一律 `INVALID_ARGUMENT`。文件名沿用既有的补零规则（`frame_0.png` 到 `frame_9.png`）。`animate preview --output <png>` 依报告描述的同一种版面写出图集图片；不带 `--output` 时不写任何文件，报告内容完全不变。
- `animate preview --format apng` 写出可播放的 APNG，取代静态图集。它不需要 `--layout` 或 `--columns`，也不打包静态图集；默认的图集格式与 `--ascii` 仍要求 `--layout`，而 `--ascii` 搭配 `--format apng` 是 `ARGUMENT_CONFLICT`。不带 `--output` 时 APNG 字节写到 stdout；默认的 `--format sheet`、`--ascii` 以及所有既有报告字段与字节保持不变。`--scale <N>` 是 1 到 16 的整数（默认 1），以最近邻采样应用，缩放后的边长仍须符合既有的 4096 像素画布上限。显式的 `--mcmeta <path>` 提供 `animation.frametime`（以 Minecraft tick 为单位，按每秒 20 tick 换算成精确分数）、`frames` 播放顺序与 `interpolate`；不带时每帧按文件顺序各播一个 tick。启用插值时，N tick 的条目先播自己的帧一个 tick，接着是 N-1 张朝下一条目整数线性混合的帧，每张各一个 tick，因此该条目仍然正好播 N tick。每个 `apng[]` 条目在 `timeTicks` 保留原本的 tick 数，并以 `delayNum`／`delayDen` 报告实际输出的延迟。APNG 报告新增 `format`、`scale`、`apngWidth`、`apngHeight`、`apngFrameCount`，以及每张输出帧一条 `apng[]`，包含来源索引、可选的混合目标、混合步骤、tick 数与约分后的延迟；不含图集版面或图集尺寸字段。不使用时间戳或外部编码器，因此相同输入在 Bun 与 Node 上都产生逐字节相同的 APNG。图集形式 `animate preview <sheet.png> --mcmeta <path> --format apng` 直接以图集加文档渲染 APNG，`--frame-size` 可省略，省略时从 `.mcmeta` 或正方形除法推断。
- `animate build` 恰好接受一种帧来源——`--grids <path...>`（依序的 `.grid` 文件，可重复或一次给空格列表）或 `--frames-dir <dir>`（`.grid`/`.png`/`.mcpx` 按自然顺序），并要求明确的 `--output <sheet.png>` 与 `--output-mcmeta <path.mcmeta>`；两来源并用是冲突。它打包垂直图集、生成时间轴文档（`--frametime`、`--frames`、`--preset`/`--hold-ticks`、`--interpolate`），并可用 `--output-apng` 加 `--scale` 1–16 写出可播放 APNG。`--force` 覆盖既有目标、`--mkdir` 创建缺失父目录；`--stdout` 与 `--output-dir` 会被拒绝，因为 build 只写文件。
- `animate validate` 接受帧目录、图集 PNG 加明确 `--mcmeta`（永不从同名文件推导），或 `--mcmetas <a>;<b>;...` 时间表。`--deltas` 增加 `frameDeltas`（相邻帧变化像素数）、`seamDelta`（最后一帧回到第 0 帧）与低变化警告。`--mcmetas` 返回共享周期 `lcmTicks`/`lcmMs`，并逐时间表返回 `cycleTicks`/`cycleMs`/`loopClosed`/`cycles`，以精确整数 LCM 计算，可核对多条时间表是否有共同周期。

---

### 7. 检查、验证与资源包核对

| 命令 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `analyze <image>` | PNG、JPEG、WebP | 仅报告 | 结构与色彩指标（预测分类）。 |
| `inspect <input>` | PNG、JPEG、WebP、`.mcpx` | 仅报告（`--json` 的 view 另附 PNG 字节） | 冻结的结构报告或合成后的 view（只读）。 |
| `validate <asset>` | 资产文件（PNG） | 仅报告（有缺陷时状态码 3） | 验证单个资产贴图与可选的 `.mcmeta`。 |
| `validate-pack <path>` | 资源包根目录 | 仅报告（有缺陷时状态码 3） | 完整扫描资源包的完整性、命名空间、模型、贴图与图集。 |
| `compare <before> <after>` | 两张同尺寸 PNG | 仅报告或诊断 PNG（`--output`、`--stdout`） | 比较两张同尺寸 PNG，回报原始 RGBA 与可见差异像素数及差异框。 |

```text
analyze       <image> [--profile <p>] [--minecraft-version <v>] [--resource-pack-version <n>] [--json]
inspect       <input> --mode <structure|view|symmetry> [--axis <anti-diagonal|diagonal|vertical|horizontal|radial>] [--first-frame] [--crop <scope>] [--scale <N>] [--json]
validate      <asset> [--profile <p>] [--minecraft-version <v>] [--resource-pack-version <n>]
                      [--mcmeta <path>] [--min-colors <N>] [--max-colors <N>] [--json]
validate-pack <path>  [--minecraft-version <v>] [--resource-pack-version <n>]
                      [--vanilla <path>] [--dependency <path>]... [--json]
compare       <before> <after> [--output <path>] [--stdout] [--scale <N>] [--force] [--mkdir] [--json]
compare       <before> <after> --mode reference [--background-key <auto|#RRGGBB>] [--background-key-tolerance <0..64>]
                       [--image <overlay|side-by-side>] [--output <path>] [--stdout] [--scale <N>] [--force] [--mkdir] [--json]
```

- 验证的状态码：通过为 0；验证检查失败为 3（`VALIDATION_FAILED`）；调用语法错误为 2；文件系统错误为 4。
- 版本指定：`--minecraft-version` 接受 release 版本 `1.19.3` 到 `26.3`（例如 `1.19.3`、`1.21.4`、`26.3`；每个 release 对应其资源包格式）；`--resource-pack-version` 接受 `N` 或 `N.M`（例如 `84`、`97.1`），会规范化为 `major.minor`。两个标志互斥，都不给则保持引擎默认。
- 版本回显：人类可读报告打印 `target: minecraft <v> / resource-pack <f>`、`target: resource-pack <f>` 或 `target: default (engine defaults)`；`--json` 携带 `version: { minecraftVersion?, resourcePackVersion? }`，均为规范化后的 dotted 字符串。
- 色数预算：`--min-colors <N>`／`--max-colors <N>`（正整数；两者皆给且 min 大于 max 是参数错误）为 `validate` 加上不透明颜色检查，低于下限报 `COLOR_BUDGET_UNDER`、高于上限报 `COLOR_BUDGET_OVER`，皆让判定失败；省略任一边沿用冻结判定。
- 动画周期：给 `--mcmeta` 时，`animation` 区段返回 `cycleTicks`、`cycleMs`（每 tick 50 ms）与 `loopClosed`；播放序列最后一帧与第一帧不同时报 `ANIMATION_LOOP_NOT_CLOSED`（警告，本身不让判定失败）。
- 无标志时的解析：不带版本标志的 `validate-pack` 会读取根目录 `pack.mcmeta`，依次取 `pack.max_format`、`pack.min_format`、旧制 `pack.pack_format`（整数、`[major, minor]` 数组或 dotted 字符串，均规范化为 `major.minor`）；解析出的目标打印为 `pack.mcmeta resource-pack <f>`。`supported_formats` 不参与目标选择；没有可用值时只警告一次（`PACK_VERSION_UNDETERMINED`），不套用任何默认。
- `pack.mcmeta` 结构：`validate-pack` 把解析出的根目录 `pack.mcmeta` 拿去对游戏行为。`PACK_MCMETA_INVALID`（错误，会让扫描失败）处理游戏拒绝加载的写法：缺少 `pack` 区段或 `pack.description`、`min_format`／`max_format` 只写一半、负值或上下颠倒的范围、与声明范围不一致的 `supported_formats`（含 `min_format` 在 65 之后仍保留该字段）、落在声明 major 之外的旧制 `pack_format`、字符超出 `[-_a-zA-Z0-9.]` 的 overlay 目录名，以及违反旧格式规则的 overlay `formats` 字段（任一条目低于 65 时每条都要写，无人低于 65 时一律不得写）。`PACK_MCMETA_SUSPICIOUS`（警告，本身不会让扫描失败）处理加载正常但疑似失误的写法：pack 根目录没有的 overlay 目录、完全没写版本字段的 overlay 条目、落在声明范围外的扫描目标。游戏接受的值一律不报：超过已知版本的 `max_format`，以及语法不涵盖的写法——扫描只报它能证明的缺陷，不能证明的就安静。
- overlay 覆盖率：符合目标版本范围的 overlay 按声明顺序覆盖基础资源包，后面的条目优先；范围之外的条目不参与扫描。声明的目录不存在时只发出警告。
- `--vanilla`：调用端提供的原版资源树（pack 根目录形状，含 `assets/`）。提供后 `minecraft` 命名空间的引用会在该树中确认；未提供时报告 `PACK_UNRESOLVED_EXTERNAL` warning 并记入 coverage，不再直接判为缺失。
- `--dependency`：依赖资源包的根目录，可重复；第一个优先级最高。
- coverage：`validate` 与 `validate-pack` 的报告都带 `coverage: {status, skipped}`；`partial` 表示有检查因故跳过（例如 `vanilla-not-provided`、`unsupported-source-type`、`unsupported-regex`、`unknown-node-type`、`renderer-fields-not-interpreted`、`version-undetermined`、`model-documents-not-loaded`、`resource-type-not-interpreted: <类型>`、`trim-overrides-not-interpreted`、`particle-atlas-customized`、`internal-reference`、`pattern-reference`、`provider-not-interpreted`、`version-not-determined`、`feature-version-unknown`、`feature-not-in-version`、`unexpected-shape`、`gui-atlas-customized`），每个 skip 都带 `kind`／`reason`／`target`。每个 skip 也会同时以一则 `PACK_COVERAGE_SKIPPED` 警告报告。coverage 本身不改变状态码也不改变 verdict（通过仍为 0、失败仍为 3）。texture variable 的解析只读当前包的模型文件；超出该范围的变量以 `model-documents-not-loaded` coverage 报告，不跨依赖或原版包解析。在 `assets/<命名空间>/` 之下，扫描会读取 `textures`、`models`、`blockstates`、`items`、`atlases`、`equipment`、`particles`、`font`、`post_effect`、`waypoint_style` 和命名空间下的 `sounds.json`；`lang` 与 `sounds` 是惰性类型；其他顶层类型如 `shaders` 尚未解读，会让 coverage 变 `partial`，每个类型一笔 `uninterpreted-resource` skip（`resource-type-not-interpreted: <类型>`）加一则警告。装备 `layers.<部位类型>[].texture` 解析到 `textures/entity/equipment/<部位类型>/<路径>.png`（`models/equipment/` 只在 pack format 42.0 视为装备定义；`equipment/` 在 46.0 之后读取）；粒子 `textures[]` 解析到 `textures/particle/<路径>.png`；字体 `bitmap.file` 解析到 `textures/` 之下、`reference.id` 解析到另一个 `font/*.json`（pack format 15.0 之后读取）、`ttf.file` 解析到 `font/` 之下。在 item 定义不可用的 46.0 以前版本，旧式模型 `overrides[].model` 会解析，缺模型时为 `PACK_BROKEN_REFERENCE` 错误；46.0 之后完全不动。限制：包或依赖自带 `atlases/particles.json` 时粒子缺文件退成 skip，不检查粒子贴图；旧格式的 `trim_overrides` 仍会记为 skip；字体 `reference` 的 15.0 界线与粒子 `#` 内部引用规则是未经证实的推论；三个类型的最早版本未查证，旧但已知的版本仍可能报错；包含未解读类型的资源包会显示 `partial`；本工具没有在游戏客户端加载验证过。
- 贴图引用：模型贴图 ID 中的点保留为名称的一部分（`item/foo.v2` 解析到 `textures/item/foo.v2.png`），结尾明确带 `.png` 的输入仍兼容。字体 `bitmap.file` 是明确文件路径，直接使用原值。装备、粒子与字体的非法资源位置保留 `PACK_WRONG_PATH`、`PACK_NAMESPACE_PROBLEM`、`PACK_INVALID_FILENAME` 或 `PACK_CASE_MISMATCH`，不再改成 `PACK_BROKEN_REFERENCE`；空字符串维持 `PACK_BROKEN_REFERENCE`。确定缺文件与形状不符的 skip 维持原有分类。
- 系统文件忽略：`assets/` 下的操作系统元数据文件与归档镜像（`.DS_Store`、`Thumbs.db`、`desktop.ini`、`._*` AppleDouble 文件与 `__MACOSX` 目录）在资源包扫描时直接忽略，不产生任何 finding、不记录 coverage skip，也不改变 verdict。
- 未解读资源目录：位于 `assets/<命名空间>/<未解读类型>/` 目录内的文件跳过所有逐文件检查（文件名、JSON 语法、图像解码与错位检查均不再报告）；每个（命名空间，类型）保留一笔 `uninterpreted-resource` coverage skip 与一则 `PACK_COVERAGE_SKIPPED` 警告。直接位于命名空间目录底下的文件、`assets/` 根目录的命名空间层级问题，以及已解读类型（例如 `models/`）内放错位置的文件，均维持原本的代码与严重性层级报告。
- 原版贴图覆盖：提供 `--vanilla` 且原版树存在同路径贴图时，覆盖原版的贴图不再触发 `PACK_ORPHAN_TEXTURE`；未提供 `--vanilla` 时保持原样，且原版树中不存在的新自定义贴图仍会收到警告。
- 模板模型与贴图变量：被 `blockstates` 或 `items` 定义直接当作最终模型使用、且整条父模型链都无法解析的贴图变量，仍会报告 `PACK_BROKEN_REFERENCE` 错误；仅当作父模型使用、且子模型有在 `textures` 中提供该变量的模板模型，不产生任何 finding；未被任何定义或子模型使用且变量未解析的模型，以及单文件 `model validate`／`model inspect` 无从得知子模型时，报告 `PACK_UNRESOLVED_VARIABLE` 警告（状态码 0，不影响扫描判定结果）。提供 `--vanilla` 时，原版 `blockstates` 或 `items` 定义引用的被覆盖模型亦视为最终模型。
- 图集运行期贴图：模型引用的贴图若无对应文件，但可由资源包内或原版 atlas 的 `paletted_permutations` 条目在运行期生成时，不再报告 `PACK_MISSING_TEXTURE`；没有任何 atlas 能生成时维持原有的错误代码与严重性层级；缺少 atlas 信息时则维持现行行为。
- `inspect` 为只读，不接受文件标志（`INVALID_ARGUMENT`）：`--mode structure`（默认）报告图层（id、名称、索引、原始 alpha 边界、面积、可见性、不透明度、混合模式、原始 RGBA 颜色用量，含 alpha 为 0 下隐藏的颜色，截断至稳定的前 16 色）、区域（id、名称、索引、边界，只报面积）与重叠（图层方框交集加实际区域遮罩交集）；`--mode view` 以 `--crop <scope>`（选择表达式；空匹配为 `EMPTY_SELECTION`）与 `--scale <N>`（整数 1–16，最近邻；默认 1）渲染合成像素，在 `--json` 下返回六键 metadata（`mode`、`sourceDimensions`、`crop`、`scale`、`outputDimensions`、`colorFormat`）加 `pngBase64`。长边自动缩放（缩放前长边低于 128 时往 128 补整数倍，上限 16）只适用于 `apply_asset_operations` `feedback` 图像，不适用于 `inspect view`。输出任一边超过 1024px 时以 `RESOURCE_LIMIT_EXCEEDED` 拒绝并提示改用更小的 crop，不会静默缩小。`--mode symmetry` 返回不透明遮罩对 `--axis <anti-diagonal|diagonal|vertical|horizontal|radial>`（默认 `vertical`）的对称千分率；`--first-frame` 只测量动画直条的第一个正方形格，`--axis`／`--first-frame` 在 symmetry 模式之外会被拒绝。顶层 `inspect` 与 `palette inspect`（调色板特征）是不同入口，不要混淆。

---

### 8. Model Context Protocol（MCP）服务器

```text
mc-asset mcp [--toolsets <list>]...
```

启动原生 Model Context Protocol（MCP）stdio 服务器，供 LLM Agent 集成，提供原生工具，无需另起子进程。`--toolsets` 可重复并用逗号分隔；有效分组为 `core`、`textures`、`models` 和 `pack`，未提供标志时默认 `all` 加载全部。重复值按首次出现顺序去重，initialize 说明会报告加载的分组。例如 `mc-asset mcp --toolsets core,pack` 只注册这两个分组，降低 `tools/list` 的上下文开销；工具名称、输入模式和处理行为都不变。未知或空的分组会在 stdio 服务器启动前报告 `INVALID_ARGUMENT`（退出码 2），`--json` 使用标准错误信封。默认 `all` 列出的工具如下：
- `analyze_asset`
- `pixelize_asset`
- `render_pixel_asset`
- `apply_asset_operations`
- `recolor_asset`
- `create_variants`
- `validate_asset`
- `import_asset`
- `build_asset`
- `transform_asset`
- `quantize_asset`
- `cleanup_asset`
- `palette_asset`
- `material_asset`
- `tile_asset`
- `generate_asset`
- `preview_asset`
- `animate_asset`
- `validate_pack_asset`
- `scale_gui_asset`
- `inspect_asset`
- `optimize_asset`
- `model_asset`
- `mcmeta_asset`
- `compare_assets`

#### 8.1. 客户端配置片段

```text
mc-asset mcp config <claude-code|claude-desktop|cursor|opencode> [--json]
```

在 stdout 打印确定、可直接复制的 MCP 客户端配置片段，不写入文件，也不读取环境或家目录。每个片段都以 `mc-asset` 命令加 `mcp` 参数启动本地服务器，不含工作目录或机器专属路径。支持名称对应 README「配置方式」章节的四个客户端：`claude-code`、`claude-desktop`、`cursor`、`opencode`。

使用 `--json` 时，stdout 携带标准成功信封 `{"success":true,"result":{"client":"…","snippet":"…"}}`。未知客户端报告 `INVALID_ARGUMENT`（退出码 2）：`--json` 错误信封的 `error.details.client` 与 `error.details.supported` 会列出完整客户端列表，两个通道都不输出片段字节。

各客户端的片段形状：

- `claude-code`：`claude mcp add mc-asset -- mc-asset mcp` shell 命令。
- `claude-desktop` 和 `cursor`：含 `"command": "mc-asset"` 与 `"args": ["mcp"]` 的 `mcpServers` JSON 条目。
- `opencode`：含 `"type": "local"` 与 `"command": ["mc-asset", "mcp"]` 的 `mcp` 条目。

---

### 9. PNG 优化与 Java 模型

| 命令 | 输入 | 输出 | 说明 |
|---|---|---|---|
| `optimize <input...>` | 1 至 256 个明确的 PNG 文件 | 写到明确新路径的 PNG，或只出报告（`--dry-run`） | 无损重新编码成能精确表示像素的最小编码；没有更小的就保留源字节。 |
| `optimize --input-dir <dir>` | 包含 PNG 的目录（最多 4096 个 PNG，`--recursive`） | 保留相对目录结构写到 `--output-dir`，或只出报告（`--dry-run`） | 按 UTF-8 字节顺序扫描 PNG，检查预算上限（256 MiB 源文件、16,777,216 解码像素），无损重新编码各文件。 |
| `model inspect <file>` | Java 方块／物品模型 JSON | 只出报告 | 描述 parent、textures、elements、display 变换与解析后的引用。 |
| `model validate <file>` | Java 方块／物品模型 JSON | 只出报告（有缺陷时退出码 3） | 检查结构、UV、旋转、display 变换与引用是否有效。 |
| `model create` | 模型描述（`--spec`） | 模型 JSON | 按明确的描述创建模型文档。 |
| `model apply <file>` | 模型 JSON 加类型化操作（`--operations`） | 模型 JSON | 全部操作成功才写出新文档，否则一个都不应用。 |
| `model export <file>` | 模型 JSON，可选 binding（`--binding`） | 模型 JSON、物品定义、blockstate | 把模型放进资源包，并在旁边生成物品定义与 blockstate。 |
| `model preview <file>` | Java 方块／物品模型 JSON | 诊断 PNG | 绘制三视图或等角视图。 |

```text
optimize     <input...> (--output <png> | --output-dir <dir> | --stdout | --dry-run)
                        [--mode <auto|rgba|rgb|grayscale|grayscale-alpha|indexed>]
                        [--ancillary <preserve|strip>] [--force] [--mkdir] [--json]
optimize     --input-dir <dir> [--recursive] (--output-dir <dir> | --dry-run)
                        [--mode <auto|rgba|rgb|grayscale|grayscale-alpha|indexed>]
                        [--ancillary <preserve|strip>] [--force] [--mkdir] [--json]
model inspect  <file> [--pack <dir>] [--vanilla <dir>] [--dependency <dir>]...
                      [--minecraft-version <v>] [--resource-pack-version <n>] [--json]
model validate <file> [--pack <dir>] [--vanilla <dir>] [--dependency <dir>]...
                      [--minecraft-version <v>] [--resource-pack-version <n>] [--json]
model create   --spec <file|-> (--output <json> | --stdout) [--force] [--mkdir]
                      [--minecraft-version <v>] [--resource-pack-version <n>] [--json]
model apply    <file> --operations <file|-> (--output <json> | --stdout) [--force] [--mkdir]
                      [--minecraft-version <v>] [--resource-pack-version <n>] [--json]
model export   <file> [--output <json>] [--binding <file|->] [--item-output <json>]
                      [--blockstate-output <json>] [--pack <dir>] [--force] [--mkdir]
                      [--minecraft-version <v>] [--resource-pack-version <n>] [--json]
model preview  <file> [--pack <dir>] [--vanilla <dir>] [--dependency <dir>]...
                      [--minecraft-version <v>] [--resource-pack-version <n>]
                      [--size <64|128|256>] [--view <view>] [--view-direction <direction>]
                       [--display <slot>] [--lighting] [--tint <color> | --tints <json>]
                       (--output <png> | --stdout) [--force] [--mkdir] [--json] [--watch]
```

- `optimize` 的输入：可传入明确的 PNG 路径清单（1 至 256 个文件；不展开通配符、不遍历目录），或传入 `--input-dir <dir>`（可选 `--recursive`，最多 4096 个 PNG）。两者都提供会报告 `ARGUMENT_CONFLICT`；都没提供报告 `INVALID_ARGUMENT`。未指定 `--input-dir` 却提供 `--recursive` 报告 `ARGUMENT_CONFLICT`。
- 清单模式下，格式按签名判断，不是 PNG 的文件会报告 `UNSUPPORTED_IMAGE_FORMAT`。同一个文件出现两次，或两个输入在 `--output-dir` 下文件名相同，会报告 `ARGUMENT_CONFLICT`。
- 目录模式（`--input-dir`）：
  - 按 UTF-8 字节顺序遍历相对路径，输出目录保留原目录结构。创建中间输出目录需明确指定 `--mkdir`。
  - 绝不跟随符号链接：扫描范围内任何符号链接（含源根目录）或读取失败一律报告 `FILESYSTEM_ERROR`（`symlink-not-supported`）。
  - 源根目录与输出根目录必须互不相交：两者不得为别名（含大小写别名），也不得相互包含，违者报告 `ARGUMENT_CONFLICT`。
  - 写入前检查资源预算：最多 4096 个 PNG、总源文件大小上限 256 MiB（268,435,456 字节）、总解码像素上限 16,777,216，并沿用单图大小限制。任一超限皆报告 `RESOURCE_LIMIT_EXCEEDED` 且不自动分批。
  - 一般非 PNG 文件（如 `.mcmeta`、`.txt`、`.json`）自动跳过，不复制也不修改；目录内无任何 PNG 文件报告 `INVALID_ARGUMENT`。
  - 目录模式只接受 `--output-dir` 或 `--dry-run`；单文件输出（`--output`）或 `--stdout` 会报告 `ARGUMENT_CONFLICT`。
  - 在 `--dry-run` 下，不创建目录、不写文件，也不碰非 PNG 文件（`.mcmeta` 等），直接返回所有 PNG 的计算报告。
- `optimize` 的输出：清单模式下 `--output`（单个输入）、`--output-dir`（每个输入写成 `<dir>/<输入文件名>`）、`--stdout`（单个输入）、`--dry-run`（只算报告、不写文件）必须恰好一个。都没给是 `OUTPUT_REQUIRED`，多于一个是 `ARGUMENT_CONFLICT`。没有 `--in-place`：输入文件永远不会被改写。
- `--mode auto`（默认）选出能精确表示像素的最小编码，或保留源字节；指定模式会强制该编码，若无法精确表示像素则报告 `OPTIMIZE_MODE_NOT_EXACT`（退出码 5）。`--ancillary preserve`（默认）复制元数据块，并拒绝块内容依赖颜色布局的源文件；`strip` 会丢弃所有辅助块并列出被丢弃的项目。
- `optimize` 分三个阶段：先整批预检所有输出路径，再在内存里算完所有输入，最后才写文件。任何一个输入计算失败，就整批都不写，错误的 `details` 列出 `processed` 与 `notProcessed`。写文件中途失败时，已写入的文件保留（多文件写入为单文件原子提交，非跨文件事务），`details` 列出 `completed`、`failedTarget` 与 `notStarted`。无法缩小的文件（`unchanged`）仍会以源字节写出，`--dry-run` 除外。
- 人类可读输出每个文件一行：`ok optimize input=<p> output=<p|-> status=<s> source=<bytes> result=<bytes> mode=<mode>`；警告另起一行 `warning [CODE] message`。`--json` 带相同的结果，另含每个文件的 `candidates`、`preservedChunks`、`strippedChunks` 与 `totals`。
- `model inspect` 与 `model validate` 只读，不接受输出标志。`inspect` 一律退出 0；`validate` 在判定为 `fail` 时退出 3。给了 `--pack` 时，`<file>` 必须位于 `<pack>/assets/<命名空间>/models/` 之下；没给版本标志时，版本按 `pack.mcmeta` 推定（没有可用的值就视为版本不明，不套用默认）。
- `model create`／`model apply` 从文件或 `-`（stdin；每个命令最多一个 `-`）读 JSON，并且 `--output` 与 `--stdout` 必须恰好一个。它们只检查文档本身，不接受 `--pack`、`--vanilla`、`--dependency`。模型支持范围只含长方体 `elements`。
- `model export` 至少要有 `--output`、`--item-output`、`--blockstate-output` 之一。`--item-output` 需要 `binding.item`（反过来也一样），`--blockstate-output` 需要 `binding.blockstate`。`binding.item` 需要明确的版本且资源包格式在 46.0 以上，否则报告 `MODEL_UNSUPPORTED_VERSION`（退出码 5）。`--pack` 会加上布局与边界检查。`--force` 不适用于 `--item-output`、`--blockstate-output`，这两个文件永远不会被覆盖。
- `model preview` 默认输出 `front`、`right`、`top` 三个面板，边长通过 `--size` 选择 64、128 或 256，默认 64。选择 `--view isometric` 可输出一张等角视图，再用 `--view-direction` 选择 `south-east`（默认）、`south-west`、`north-west` 或 `north-east`。默认 PNG 宽为 `size * 3`、高为 `size`：正面显示北面，右侧显示东面，顶面显示上面且北方朝上。父模型链和贴图变量沿用现有的解析方式。渲染器支持元素旋转和半透明面；缺失贴图会显示棋盘格并发出警告，跳过或裁切的内容写入报告。输出必须在 `--output` 和 `--stdout` 中选一个，否则分别报告 `OUTPUT_REQUIRED` 或 `ARGUMENT_CONFLICT`；不支持的大小报告 `INVALID_ARGUMENT`。模型和贴图只读取，不会改写。
- `--display` 支持 `gui`、`firstperson_righthand`、`thirdperson_righthand`、`head`、`ground`、`fixed`，不能与 `--view` 同时使用。`--lighting` 使用固定的面光照系数；`--tint <#RRGGBB>` 对带 `tintindex` 的面着色，`--tints <json>` 按索引指定颜色，二者互斥。报告列出未应用的效果，包括 GUI 着色器光照。游戏客户端中的外观和光照尚未验证。
- 共用的写入保护（`optimize` 与 `model`）：第一个字节写出之前，所有目标都已检查完毕。与输入或其他输出互为别名、目标是目录、目标是符号链接（含悬空的，带 `--force` 也一样）、直接父目录是符号链接，以及 `model export` 时位于 `--pack` 之外的路径，都会被拒绝。已存在的文件除非 `--force` 适用，否则报告 `OUTPUT_EXISTS`。每个文件仍以原子重命名提交。
- `model preview --watch` 监视模型 JSON，以及 `--pack`、`--vanilla` 和每个 `--dependency` 根目录；`--texture` 为 preview 所拒绝，也不监视。防抖、串行化、失败与退出码规则见[监视模式](#监视模式--watch)。
- 报告只验证结构与引用是否有效。没有任何东西在游戏客户端里渲染过模型，所以外观、光照与游戏内行为都未验证。`model preview` 是诊断视图，不是游戏渲染器。

---

### 10. 实体贴图、装备、字体和粒子

```text
entity inspect [--layout <id|path>]
entity template [--layout <id|path>] [--output <path>] [--source <path>] [--stdout] [--no-fill] [--force] [--mkdir]
entity validate <texture> [--layout <id|path>]
entity preview <texture> [--layout <id|path>] [--size <n>] [--output <path> | --stdout] [--force] [--mkdir]
equipment <id> --namespace <namespace> --output-dir <dir> --layer <type[=texture]>... [--minecraft-version <v> | --resource-pack-version <v>] [--dyeable <type[=#RRGGBB]>...] [--player-texture <type>...] [--no-template] [--no-fill] [--force] [--mkdir]
font <spec> --output <path> --table <path> (--atlas <path> | --output-dir <dir>) [--force] [--mkdir]
particle <frames> --id <id> --namespace <namespace> --output-dir <dir> [--texture-prefix <prefix>] [--force] [--mkdir]
model import-bbmodel <file> [--minecraft-version <v> | --resource-pack-version <v>] [--output <file> | --stdout] [--textures <dir>] [--force] [--mkdir]
model export-bbmodel <file> [--output <file> | --stdout] [--texture <key=path>...] [--force] [--mkdir]
```

- `entity` 通过盒式 UV 布局检查、生成和预览贴图。默认布局为 `player_wide`，还可指定 `steve`、`player_slim`、`alex` 或布局 JSON 文件。`inspect` 列出各面的区域；`template` 输出 PNG 和／或可编辑源文件，`--no-fill` 保留透明区域。`validate` 检查尺寸，报告各面以外的不透明像素。`preview` 输出四个等角视角，面板默认大小为 128；游戏客户端中的外观尚未验证。
- `equipment` 按目标格式生成装备定义。`humanoid`、`humanoid_leggings` 和 `wings` 可以生成贴图模板；其他类型使用 `--no-template`。`--dyeable` 和 `--player-texture` 作用于指定的层类型。覆盖已有文件需要 `--force`，创建缺失目录需要 `--mkdir`。
- `font` 从规格文件读取图标、路径、字符与度量，按照高度和基线分组。只有一组时可用 `--atlas`，多组使用 `--output-dir`；定义和字符表各自指定输出路径。`particle` 接受单帧 PNG／`.mcpx` 或帧目录，并按文件名 UTF-8 字节排序。增加帧可能改变后续编号，旧文件不会自动删除；粒子 ID 不会与原版资源树核对。
- `model import-bbmodel` 导入 Java 方块／物品立方体项目，并把内嵌 PNG 写到 `--textures` 指定的根目录；`model export-bbmodel` 用可重复的 `--texture` 参数指定贴图。压缩项目和非立方体元素会被拒绝。转换结果尚未在游戏客户端验证。
- 错误码包括 `ENTITY_LAYOUT_INVALID`、`ENTITY_LAYOUT_UNSUPPORTED_VERSION`、`ENTITY_LAYOUT_OVERLAP`、`ENTITY_TEXTURE_SIZE_MISMATCH`、`EQUIPMENT_INVALID`、`EQUIPMENT_VERSION_UNSUPPORTED`、`FONT_INVALID`、`FONT_CODEPOINT_CONFLICT`、`FONT_UNSUPPORTED_VERSION`、`BBMODEL_UNSUPPORTED_FORMAT`、`BBMODEL_UNSUPPORTED_VERSION`、`BBMODEL_INVALID_DOCUMENT`、`BBMODEL_INVALID_TEXTURE`、`BBMODEL_MISSING_TEXTURE`。

### 11. Shell 自动补全

```text
mc-asset completion <bash|zsh|fish> [--json]
```

在 stdout 打印指定 shell 的确定性、无依赖补全脚本。可从 shell 配置加载（`source <(mc-asset completion bash)`），把 zsh 输出以 `_mc-asset` 之名放到 `fpath`，或将 fish 输出保存为 `~/.config/fish/completions/mc-asset.fish`。脚本涵盖其他 33 个顶层命令加上 `completion` 本身，并建议 `--json`、`--profile`、`--material`、`--preset`、`--minecraft-version`、`--force`、`--mkdir`、`--output` 与 `--output-dir`。脚本不含机器专属状态，因此同一 shell 总是产生逐字节相同的输出。

使用 `--json` 时，stdout 携带标准成功信封 `{"success":true,"result":{"shell":"bash","script":"..."}}`，而不是可直接 source 的脚本。不支持的 shell 报告 `INVALID_ARGUMENT`（退出码 2）：纯文本输出记录 `error [INVALID_ARGUMENT] ...`，`--json` 则输出含 `error.code` 与 `error.details.shell` 的标准错误信封。失败时不输出任何脚本字节。

### 13. Agent skills（`skills install`）

```text
skills install --target <claude|agents|agent|opencode|gemini|all> [--scope <project|user>] [--dir <path>] [--force] [--json]
```

把内置的 `mc-asset` 与 `minecraft-pixel-art` skills 复制到目标 agent 的 skills 目录。目标对应 `.claude/skills`、`.agents/skills`、`.agent/skills`、`.opencode/skills` 与 `.gemini/skills`；`all` 安装到全部五处。`--scope project`（默认）相对 `--dir` 或当前工作目录，`--scope user` 相对主目录。已存在的 skill 目录以 `OUTPUT_EXISTS` 拒绝，除非加 `--force` 覆盖。不带子命令的 `skills` 打印说明。这些 skills 随 npm 包与 Homebrew 公式发行，因此用已安装的 binary 也能执行 `skills install`。结果会列出每个已安装 skill 与目标目录。

### 12. 本地预览工作台（`studio`）

```text
mc-asset studio <path> [--port <n>] [--open] [--allow-write]
```

为单个贴图、模型或整个资源包启动本地网页工作台，并与磁盘上的文件保持同步。`<path>` 可以是目录（工作台根目录），也可以是单个文件（其所在目录成为根目录，并先打开该文件）。服务器只绑定 `127.0.0.1`；`--port` 指定端口（默认 `0`，由操作系统挑选空闲端口），`--open` 会同时用默认浏览器打开网址。网址打印在 stderr，会话持续到按下 Ctrl+C；与 `pack dev` 一样不输出 JSON 信封，因为会话会比任何单一结果存在得更久。

工作台可以查看：

- **`.mcpx` / `.grid` 源文件：** 逐图层显示开关，以及附带各项角色的编写调色板；点选一项会把角色不同的像素调暗（加上 `--allow-write` 时改用眼睛按钮或 Alt+点击）。
- **PNG 贴图：** 棋盘格、暗色或亮色底，以及与 `tile` 相同接缝与重复分数的 4×4 平铺视图。若存在 `<texture>.png.mcmeta`，`animation` 区段会按 `frametime`、`frames` 顺序与逐帧 `time` 播放（interpolate 以硬切换呈现），`gui.scaling` 区段则提供以 `gui-scale` 映射算出的宽高交互滑杆。
- **`models/` 下的模型 JSON：** 三视图、四个等角方向与每个 `--display` 槽位，可选择打光并显示预览报告，渲染引擎与 `model preview` 相同；在资源包内时，父模型与贴图会通过资源包解析。其他位置的 `.json` 以文本显示；若内容有 `elements` 列表或 `parent` 字符串，会多出 **Preview as model** 切换，以同样方式渲染。
- **编号帧：** 文件名以 `-N` 或 `_N` 结尾的 PNG、`.grid` 或 `.mcpx`（例如 `anim/frame-1.grid`），若同一文件夹有相同前缀与扩展名的相邻编号，就会出现 **Sequence** 视图：播放这段连号帧，可调速度（每秒 1 到 20 帧）、逐帧前后切换、点选帧列表，并可开启洋葱皮，把上一帧以淡淡的叠影显示。没有连号兄弟文件的文件不会出现序列控件。序列只供预览；要生成拼接图或 APNG 请用 `animate`。
- **比较：** PNG、`.grid` 与 `.mcpx` 视图有 **Compare** 模式：选择第二个资产（若有 `before`/`after`、`old`/`new` 或 `original`/`edited` 配对会预先选好），可左右并排，或用 **Diff overlay** 把第二个资产调暗，并以洋红色标示可见差异、青色标示被透明度遮住的原始 RGBA 差异。检查面板列出 `compare` 报告（`totalPixels`、`rawChangedPixels`、`visibleChangedPixels` 与两组范围）。浏览器对磁盘上的两个文件执行同一套比较引擎，所以数字与差异像素遮罩和 `mc-asset compare` 及其 `--output` 图一致；差异叠图需要两个资产尺寸相同，且和引擎的差异图一样限制最长边 1024 像素。
- **Markdown：** `README.md` 等 `.md` 文件以排版显示标题、段落、列表、引言与代码块，并可用 **Source** 切换回原始文本。所有字符都以文本插入，文件中的 HTML（包括 `<script>`）只会被显示、不会执行；只有绝对 `http(s)` 链接会变成链接，并在新标签页打开。
- **资源包**（根目录有 `pack.mcmeta` 或 `assets/`）：资产列表加上 `validate-pack` 诊断；点选带路径的诊断项会打开该资产。

根目录下的任何变更（来自编辑器、代理或其他 `mc-asset` 命令）都会通过 Server-Sent Events 推送到浏览器，当前视图会重新渲染，资产列表与资源包诊断也会一并更新。

导航与画布：

- **资产树：** 侧栏是可折叠的文件夹树，每种文件类型都有自己的图标。PNG、`.grid` 与 `.mcpx` 会显示小缩略图，只在该行滚入视图时才在浏览器中解码，大型资源包的列表不会因此变慢。筛选框会展开所有包含匹配项的文件夹；方向键可在树中移动（右／左键展开与折叠文件夹），Enter 打开文件。
- **总览：** 没有打开文件时，中央会显示根目录概况：各类资产的文件数、资源包的 `validate-pack` 结论与最常出现的诊断代码、最近打开的文件，以及快捷键表。按 **H** 或主页按钮可以回到总览，任何时候按 **?** 都会打开快捷键说明。
- **画布：** 缩放标签始终显示实际倍率，包括 **Fit** 算出的倍率（整数倍，画面放不下时为 50%／25%）。**+**、**−**、**0** 分别放大、缩小与回到适应视图；Ctrl/Cmd+滚轮以光标为中心缩放，按住空格键拖动可平移（不会画到像素）。**G** 切换像素网格，缩放到 6× 以上才会绘制。底部状态栏显示光标所在的像素坐标与 `#RRGGBBAA`／RGBA 值。fit 模式下，GUI scaling 预览会按边框编辑器下方剩余的空间计算大小，完整留在可视区内。
- **主题与记忆：** 界面跟随系统的亮色或暗色主题。展开的文件夹、最近打开的文件、上次打开的文件（下次打开时会在树中展开到该处）与网格开关，会按根目录记在浏览器的 local storage 中；无法使用存储时，这些设置只保留在当前标签页。

工作台默认只读。`--allow-write` 会开启轻量微调：

- **`.mcpx` / `.grid` 源文件：** 画笔、橡皮擦、填充、直线、矩形、吸管与矩形框选，支持单键切换工具（B、E、F、L、R、I、M）与撤销／重做（Ctrl/Cmd+Z、Ctrl/Cmd+Shift+Z）。直线与矩形在拖动时先预览，松开后才暂存成一个步骤；矩形默认画外框（`drawRect`），按住 Shift 则改为实心（`fillRect`）。两个镜像开关可让画笔、橡皮擦、直线与矩形同时画出水平、垂直或四向对称的副本，并放在同一个步骤里，一次撤销就会一起还原（引擎画线时若无法画出完全镜像的斜线，该副本改以 `setPixel` 暂存）。点调色板某一项会把它设为画笔颜色；改用眼睛按钮或 Alt+点击才会高亮该项的像素。与画笔颜色相同的调色板项会被标出，最近用过的八个画笔颜色可一键取用（浏览器的 local storage 可用时会保存）。每一项也有颜色控件，可在保留符号与角色的前提下重新着色该项的所有像素。编辑会先暂存并预览，按下 **Write**（Ctrl/Cmd+S）才写入；检查面板的 **Staged steps** 列表列出每一步的工具、范围与颜色，点选某一步会回到该步之后的状态（与撤销／重做共用同一份历史）。所有工具都只暂存标准的 [batch operations](#批处理操作规范--operations)（`drawLine`、`setPixel`、`floodFill`、`drawRect`、`fillRect`，改色则是每个图层一个以选区裁切的 `fillRect`），因此写入时会通过核心引擎执行，全有或全无，并以标准格式原子替换文件（不保留注释与排版）。`.grid` 文件会保持 `.grid` 格式，且必须保持单一图层；勾选 **+PNG** 会在源文件旁同时写出 `<name>.png`。
- **交给代理：** **Copy for agent** 会复制文件路径、有框选时的 `rect:x,y,w,h` 选区，以及一份可直接给 `apply_asset_operations` 或 `--operations` 使用的 batch：内容是暂存的步骤（每个操作都标明图层，改色会展开成对应的 `fillRect`）；没有暂存步骤时则是填满选区的 `fillRect`。
- **GUI 九宫格边界：** 拖拽精灵图上的四条参考线（或聚焦后用方向键），缩放预览会实时跟随，**Write border** 会把新的 `gui.scaling.border` 写回 `.mcmeta`，其他字段保持不变。
- **冲突：** 每次写入都会附上编辑起点内容的 sha256。若期间代理、编辑器或其他命令改过文件，写入会以 `409` 拒绝且不写入任何内容；工作台会保留你的暂存步骤，让你选择丢弃，或套用到新版本上。

安全性：

- 未加 `--allow-write` 时只提供 `GET` 请求，绝不写入。加上后，两个写入路由只在 `Origin` 是工作台本身、内容为 `application/json`，且 `X-MC-Asset-Token` 标头带有启动时随机生成并嵌入页面的 token 时才接受 `POST`；其他请求在读取内容前就被拒绝。写入会依序执行、替换前再检查一次哈希，且绝不替换符号链接。
- 所有文件 API 只接受相对于根目录的路径。绝对路径、盘符、反斜杠、空白、`.` 与 `..` 片段一律拒绝；跟随符号链接后的真实路径也必须留在真实根目录内，因此指向根目录外的链接同样会被拒绝。资产列表不跟随目录链接，并隐藏指向根目录外的文件链接。
- `Host` 不是 `127.0.0.1:<port>` 或 `localhost:<port>`（DNS rebinding），或 `Origin` 来自其他网站的请求，一律以 `403` 拒绝。页面附带严格的 Content-Security-Policy，且不发送任何跨源标头。

浏览器端代码随 CLI bundle 一起发布，并通过浏览器安全 SDK（`mc-asset/browser`）解析与渲染，不从 CDN 加载任何内容。PNG 像素与模型预览由服务器以核心编解码器与渲染器计算，因此工作台显示的内容与 CLI 逐字节一致。

### 配方步骤和验证范围

- 配方 `formatVersion: 2` 可使用 `blockModel`（八种父模型预设或自定义 `modelSpec`）和 `blockstate`（`variants` 或 `multipart`）。方块模型还会生成物品模型和物品定义，后者需要资源包格式 46.0。锁文件分别记录 `blockModel`、`blockItemModel`、`blockstate`；格式 1 的配方不接受这些步骤。格式 2 的物品定义支持嵌套模型节点，写入前会检查引用。
- 配方 `formatVersion: 3` 增加 `entityTemplate`、`equipment`、`font`、`particle`。实体布局和粒子帧可使用相对于配方的路径；装备层可指定类型、贴图及染色设置；字体步骤读取规格文件并可指定字符表路径。字体命名空间要与项目一致；默认字符表位于项目的 `font/<id>.table.json`，不会打包进资源包。
- 生成器读取的内容计入目标输入哈希。锁文件记录 `entityTemplate`、`entityTemplateSource`、`equipmentDefinition`、`equipmentTexture`、`fontDefinition`、`fontAtlas`、`fontTable`、`particleDefinition`、`particleTexture`；冲突检查和 `--dry-run` 沿用建造流程。配方仍声明的生成文件丢失时，`pack check` 报告 `PACK_GENERATED_OUTPUT_MISSING`。构建会清除本次配方不再声明的锁文件条目，但不会删除文件；其他配方无法规划时不会执行清理。只有锁文件记录的生成贴图跳过风格及孤立贴图检查。
- `validate-pack` 可解析音效文件或事件、后期效果的着色器与贴图、路标精灵，以及目标格式支持的装备 `trim_overrides`。自定义 GUI 图集可能导致 `gui-atlas-customized` 跳过；旧格式仍可能出现 `trim-overrides-not-interpreted`。原版资源树不含音效文件时，缺失的原版音效报告为外部引用警告。着色器 include 规则尚未解读；资源包尚未在游戏客户端加载验证。

---

## 批处理操作规范（`--operations`）

`import`、`render` 与 `build` 可通过 `--operations <path>` 或 `--operations -`（stdin）应用批处理像素编辑。

格式为操作对象组成的 JSON 数组：
```json
[
  { "type": "setPixel", "x": 0, "y": 0, "color": "#FF0000FF" },
  { "type": "drawLine", "from": [0, 0], "to": [15, 15], "color": "#00FF00FF" },
  { "type": "drawRect", "rect": { "x": 2, "y": 2, "width": 4, "height": 4 }, "color": "#0000FFFF" },
  { "type": "fillRect", "rect": { "x": 8, "y": 8, "width": 4, "height": 4 }, "color": "#FFFF00FF" },
  { "type": "floodFill", "x": 3, "y": 3, "color": "#FF00FFFF" },
  { "type": "clearPixel", "x": 0, "y": 0 },
  { "type": "ellipse", "rect": { "x": 1, "y": 1, "width": 6, "height": 4 }, "color": "#FF0000FF", "mode": "fill" },
  { "type": "polygonFill", "points": [[0, 0], [4, 0], [2, 3]], "color": "#00FF00FF" },
  { "type": "strokeMask", "layerId": "base", "source": "alpha:base", "color": "#FFFFFFFF" },
  { "type": "outline", "layerId": "base", "mode": "tinted", "family": "gold" }
]
```

同样的 JSON 形状也适用于 MCP 的 `apply_asset_operations`：可使用裸数组或 `{"operations": [...]}` 包裹；空数组是合法的无操作。每个操作都可附可选的字符串 `id`（同一批次内不可重复）。单图层画布可省略 `layerId`（默认为唯一图层）；多图层画布必须显式指定（`regionFromSelection`、`mergeLayer` 与区域操作不接受 `layerId`）。颜色为 `transparent`、`#RRGGBB` 或 `#RRGGBBAA`；坐标均为整数，不做四舍五入。

九个像素操作都可附可选的 `selection`（选择表达式的原子字符串或对象，语法与 `--selection` 相同）。只有被选中的像素会写入；未被选中的原始字节原样保留，含 alpha 为 0 下隐藏的 RGB。`fillRect` 在有 `selection` 时可省略 `rect`（填充范围取选择表达式的边界框，再以选择表达式裁剪）。这三种形状遵守冻结的整数几何与选择裁剪：`ellipse` 沿 `rect` 内接的椭圆填充或描边（`mode` 必填，`fill` 或 `outline`）；`polygonFill` 填充 `points` 围出的多边形；`strokeMask` 在 `layerId` 上描出 `source` 选择读取范围的轮廓，不绘制范围本身。`outline` 同样接受可选的 `selection`，且只绘制被选中的外框格。选择表达式一个像素都没命中时，以 `EMPTY_SELECTION` 拒绝写入并回滚整批；`quantize`／`cleanup`／`recolor` 的 `--selection` 路径维持既有的还原行为。

选择表达式可写原子（`all`、`rect:x,y,w,h`、`region:id`、`alpha[:layer]`、`color[:layer]:r,g,b,a`、`connected[:layer]:x,y`）或 JSON AST 对象（`{"op": "union" | "intersect" | "subtract" | "invert", "operands": [...]}`），深度上限 32、节点上限 1024。

| `type` | 必填键 | 选填键 | 示例 |
|---|---|---|---|
| `setPixel` | `x`、`y`、`color` | `layerId`、`selection`、`id` | `{"type": "setPixel", "x": 0, "y": 0, "color": "#FF0000FF"}` |
| `clearPixel` | `x`、`y` | `layerId`、`selection`、`id` | `{"type": "clearPixel", "x": 0, "y": 0}` |
| `drawLine` | `from`、`to`、`color` | `layerId`、`selection`、`id` | `{"type": "drawLine", "from": [0, 0], "to": [15, 15], "color": "#00FF00FF"}` |
| `drawRect` | `rect`、`color` | `layerId`、`selection`、`id` | `{"type": "drawRect", "rect": {"x": 2, "y": 2, "width": 4, "height": 4}, "color": "#0000FFFF"}` |
| `fillRect` | `color`（有 `selection` 时可省略 `rect`） | `layerId`、`rect`、`selection`、`id` | `{"type": "fillRect", "rect": {"x": 8, "y": 8, "width": 4, "height": 4}, "color": "#FFFF00FF"}` |
| `floodFill` | `x`、`y`、`color` | `layerId`、`selection`、`id` | `{"type": "floodFill", "x": 3, "y": 3, "color": "#FF00FFFF"}` |
| `ellipse` | `rect`、`color`、`mode`（`fill`／`outline`） | `layerId`、`selection`、`id` | `{"type": "ellipse", "rect": {"x": 1, "y": 1, "width": 6, "height": 4}, "color": "#FF0000FF", "mode": "fill"}` |
| `polygonFill` | `points`（`[x, y]` 整数对数组）、`color` | `layerId`、`selection`、`id` | `{"type": "polygonFill", "points": [[0, 0], [4, 0], [2, 3]], "color": "#00FF00FF"}` |
| `strokeMask` | `layerId`、`source`（选择表达式）、`color` | `selection`、`id` | `{"type": "strokeMask", "layerId": "base", "source": "alpha:base", "color": "#FFFFFFFF"}` |
| `createLayer` | （无） | `layerId`（新 id）、`name`、`id` | `{"type": "createLayer", "layerId": "shade"}` |
| `removeLayer` | `layerId` | `id` | `{"type": "removeLayer", "layerId": "shade"}` |
| `renameLayer` | `layerId`、`name` | `id` | `{"type": "renameLayer", "layerId": "shade", "name": "shadow"}` |
| `reorderLayer` | `layerId`、`toIndex` | `id` | `{"type": "reorderLayer", "layerId": "shade", "toIndex": 0}` |
| `duplicateLayer` | `layerId` | `newLayerId`、`name`、`id` | `{"type": "duplicateLayer", "layerId": "shade", "newLayerId": "shade-copy"}` |
| `mergeLayer` | `sourceId`、`targetId` | `id` | `{"type": "mergeLayer", "sourceId": "shade", "targetId": "base"}` |
| `clearLayer` | `layerId` | `id` | `{"type": "clearLayer", "layerId": "shade"}` |
| `fillLayer` | `layerId`、`color` | `id` | `{"type": "fillLayer", "layerId": "shade", "color": "#0000FFFF"}` |
| `moveLayer` | `layerId`、`dx`、`dy` | `id` | `{"type": "moveLayer", "layerId": "shade", "dx": 1, "dy": -1}` |
| `createRegion` | （无） | `regionId`（新 id）、`name`、`id` | `{"type": "createRegion", "regionId": "mask"}` |
| `removeRegion` | `regionId` | `id` | `{"type": "removeRegion", "regionId": "mask"}` |
| `renameRegion` | `regionId`、`name` | `id` | `{"type": "renameRegion", "regionId": "mask", "name": "cutout"}` |
| `reorderRegion` | `regionId`、`toIndex` | `id` | `{"type": "reorderRegion", "regionId": "mask", "toIndex": 0}` |
| `setRegionPixel` | `regionId`、`x`、`y`、`value` | `id` | `{"type": "setRegionPixel", "regionId": "mask", "x": 1, "y": 2, "value": 1}` |
| `stampRect` | `layerId`、`source`、`to`／`offset` 择一 | `transform`（`flip`：`h`／`v`；`rotate`：`0`／`90`／`180`／`270`）、`merge`（默认 `replace`／`source-over`）、`carryRegions`（默认 false）、`selection`、`id` | `{"type": "stampRect", "layerId": "base", "source": "rect:8,8,8,8", "offset": {"dx": 0, "dy": 8}}` |
| `regionFromSelection` | `selection`、`mode`（`create`／`update`） | `regionId`、`name`、`id` | `{"type": "regionFromSelection", "selection": "alpha:base", "mode": "create", "regionId": "body"}` |
| `outline` | `layerId`；`mode` 为 `uniform` 时须有 `color`（`#RRGGBB`） | `mode`（默认 `tinted`／`selective`／`uniform`／`black`／`strip`）、`position`（默认 `inside`／`outside`）、`family`、`luminanceDropPermille`（默认 120，0..400）、`saturationRatioPermille`（默认 1000，0..2000）、`maxHueOffsetDegrees`（默认 5，0..180）、`snapFamilies`（默认 true）、`selection`、`id` | `{"type": "outline", "layerId": "base", "mode": "tinted", "family": "gold"}` |

`outline` 为 `layerId` 上非全透明的像素描边：`inside`（默认）改写本体边缘的像素，`outside` 则画在贴着本体的空像素上，范围与外侧描边相同。`tinted`（默认）在整数 HSL 空间把相邻本体色调暗，亮度按 `luminanceDropPermille` 下降、饱和度按 `saturationRatioPermille` 缩放；`selective` 只在背光面使用同一个推导色，光源在左上时也就是 `x >= cx` 或 `y >= cy`，其中 `cx`、`cy` 是本体坐标的整数平均；`uniform` 用 `color` 填满外框，该模式必填 `color`，其他模式给出会被视为错误；`black` 填满不透明纯黑；`strip` 把每个本体边缘像素换成最暗的相邻内部像素借此移除已有外框，不透明像素的数量完全不变，空像素的隐藏字节也原样保留。每个外框格读取的是这次不会被改写的本体像素——`inside` 读内部像素，`outside` 读相邻的本体像素——读不到就保持原色。`family` 接受十二个内建家族之一（`iron`、`gold`、`diamond`、`netherite`、`copper`、`wood`、`stone`、`emerald`、`amethyst`、`redstone`、`lapis`、`quartz`）；`snapFamilies` 为 true 时，推导出的外框色会对齐该家族在内建原版色阶中更接近的 `outline` 或 `shadow`，其他家族 id 一律 `INVALID_ARGUMENT`。`maxHueOffsetDegrees` 只记录给风格检查，不改变输出。全部运算都是整数，因此相同的输入字节一定得到相同的输出字节。

`drawLine` 的 `from`／`to` 为 `[x, y]` 整数对；`stampRect` 的 `to` 为 `{x, y}`，`offset` 为 `{dx, dy}`。`rect` 一律是 `{x, y, width, height}`，宽高至少为 1；`toIndex` 为 0 或正整数；`value` 为 `0`（外部）或 `1`（内部）。`polygonFill` 最多 4096 个点，超过为 `RESOURCE_LIMIT_EXCEEDED`；自交的环为 `SELF_INTERSECTING_POLYGON`，孔洞不支持（嵌套的环会被视为各自独立的轮廓）。`stampRect` 复制 `source` 读取范围而不清空它（`source` 决定读什么，`selection` 只裁剪写入；`to` 固定变换后输出的左上角，`offset` 相对来源边界平移，两者并存为 `ARGUMENT_CONFLICT`）。未知的 `type` 为 `INVALID_ARGUMENT`；重复的 `id` 为 `DUPLICATE_OPERATION_ID`。

批处理执行是原子的：只要有一个操作无效，就会回滚所有更改。（MCP 的 `apply_asset_operations` 另接受 `atomic: false`，此时会跑完每个操作，以各操作的 applied／failed 状态报告，不再回滚。）

---

## 退出状态码注册表

| 状态码 | 类别 | 说明 | 示例 |
|---|---|---|---|
| **0** | 成功 | 命令顺利完成。 | 验证全部通过、成功渲染。 |
| **1** | 内部错误 | 未处理的引擎缺陷（`INTERNAL_ERROR`）。 | 引擎发生非预期失败。 |
| **2** | 无效调用 | 语法错误、标志冲突、缺少必要参数。 | 缺少 `--output`、同时使用 `--force --in-place`、`MODEL_INVALID_JSON`、`MODEL_INVALID_OPERATION`。 |
| **3** | 资产验证失败 | 引擎运行正常，但资产或资源包未通过验证。 | `VALIDATION_FAILED`、贴图损坏、`.mcmeta` 有误、模型发现项（`MODEL_INVALID_STRUCTURE`、`MODEL_INVALID_UV`、`MODEL_INVALID_ROTATION`、`MODEL_INVALID_DISPLAY`、`MODEL_VERSION_FEATURE`、`MODEL_SUSPICIOUS_VALUE`）。 |
| **4** | 文件系统拒绝 | 文件已存在且未加 `--force`，或缺少目录且未加 `--mkdir`。 | `OUTPUT_EXISTS`、`FILESYSTEM_ERROR`。 |
| **5** | 不支持／资源上限 | 输入格式不支持，或超出画布上限。 | 图像头损坏、`UNSUPPORTED_IMAGE_FORMAT`、`OPTIMIZE_MODE_NOT_EXACT`、`MODEL_UNSUPPORTED_VERSION`。 |

---

## 常见错误排查指南（Troubleshooting）

| 错误代码 | 状态码 | 触发原因 | 建议排查与修复方式 |
|---|---|---|---|
| `EMPTY_SELECTION` | 2 | 批处理操作的 `selection`，或 `inspect --mode view` 的 `--crop`，没有选中任何像素。 | 用 `inspect --mode structure` 确认图层与区域范围，再放宽选择表达式。 |
| `ARGUMENT_CONFLICT` | 2 | 同时传入互斥选项（如 `--force` 与 `--in-place`、多个几何标志、`--selection` 搭配几何标志、`stampRect` 同时给出 `to` 与 `offset`）。 | 去掉其中一个冲突的选项。 |
| `OUTPUT_EXISTS` | 4 | 输出文件已存在，但未加上 `--force` 标志。 | 加上 `--force` 确认覆盖，或指定新的 `--output` 路径。 |
| `FILESYSTEM_ERROR` | 4 | 无法读取输入文件，或输出的上级目录不存在且未加上 `--mkdir`。 | 确认输入路径，或加上 `--mkdir` 自动创建缺少的目录。 |
| `PACK_UNRESOLVED_EXTERNAL` | 0（警告） | `minecraft` 命名空间的引用（模型 parent、材质、模型，或装备、粒子、字体的引用）在没有原版资源树时无法解析。以警告加上 `vanilla-not-provided` 覆盖率条目报告，本身不会让扫描失败。 | 加上 `--vanilla <path>` 指定解包后之原版资源根目录以供校验。 |
| `PACK_REFERENCE_CYCLE` | 3 | 模型的 `parent` 链或材质变量绕回自身（如 `#a -> #b -> #a`）。 | 在 model JSON 的 `parent` 或 `textures` 中切断循环。 |
| `INVALID_MCMETA` | 2 | `.mcmeta` 格式有误；对 `gui-scale` 而言，也包括九宫格边框占满整个中段（`left + right >= width` 或 `top + bottom >= height`）。 | 保持 `left + right < width` 且 `top + bottom < height`。 |
| `STYLE_INVALID` | 2 | `.style.json` 有未知字段、枚举外的值，或不是 `#RRGGBB` 的颜色；也包括读不到或解析失败的风格文件，以及加载不到的 `extends` 来源。 | 按消息中的字段路径修正（`palettes.stone.base: expected #RRGGBB, got "#12345"`）；整文件失败会带上路径。 |
| `STYLE_NOT_FOUND` | 2 | `style show` 或 `style export-palette` 给的 id 不是四个内置预设之一。 | 改用 `vanilla`、`soft`、`fairy-flat`、`dark-frame`，或 `.style.json` 路径。 |
| `STYLE_INHERITANCE_CYCLE` | 2 | `extends` 链回到已经走过的风格（最多八层）。 | 移除循环；消息会列出重复的那段链。 |
| `STYLE_FAMILY_NOT_FOUND` | 2 | `--family` 指定的家族不在解析后的风格里（例如文档用 `null` 删除之后）。 | 从 `style show <style>` 的结果选一个家族，或不要删除它。 |
| `STYLE_UNSUPPORTED_VERSION` | 5 | `.style.json` 的 `formatVersion` 高于工具支持的版本。 | 把 `formatVersion` 设为 1，并按这个版本调整文档内容。 |
| `PACK_INIT_CONFLICT` | 4 | `pack init` 发现预定要创建的路径已经存在（文件或骨架目录）。 | 看 `conflicts` 清单，把这些路径删除或改名后再跑一次；这次没有写任何文件。 |
| `PACK_PROJECT_INVALID` | 2 | 项目文件字段未知、不符类型，或指向项目根之外的路径；`pack init` 没有加 `--allow-minecraft-namespace` 却使用 `minecraft` 命名空间也是这个码。 | 按消息里的字段路径修正该字段；`namespace` 的情况则是换一个命名空间，或加上这个明确同意的开关。 |
| `PACK_PROJECT_NOT_FOUND` | 2 | 明确指定路径的项目文件读不到。 | 检查路径；指令不会往父目录搜索项目文件。 |
| `PACK_PROJECT_UNSUPPORTED_VERSION` | 5 | 项目文件的 `formatVersion` 高于工具支持的版本。 | 把 `formatVersion` 设为 1，并按这个版本调整项目文件内容。 |
| `RECIPE_INVALID` | 2 | 配方文件字段无效、未知字段、变量未被任何目标使用，或占位符语法错误。 | 按提示修正配方 JSON 字段或移除未使用的变量。 |
| `RECIPE_UNSUPPORTED_VERSION` | 5 | 配方文件声明的 `formatVersion` 高于当前支持的版本。 | 将 `formatVersion` 设为 1 并调整为本版本格式。 |
| `RECIPE_OUTPUT_CONFLICT` | 2 | 配方目标展开后产生重复的输出路径。 | 确保所有目标与变量展开后输出路径各自唯一。 |
| `RECIPE_VERSION_UNSUPPORTED` | 2 | 配方步骤产出目标资源包格式不支持的项目（例如 46.0 前的 `items/` 物品定义）。 | 改为兼容的目标版本，或为旧版本移除该步骤。 |
| `RECIPE_SOURCE_MISSING` | 4 | 配方源文件不存在，或使用 `vanilla` 来源但项目文件未配置 `vanillaSource`。 | 检查源路径，或在 `mc-asset.pack.json` 配置 `vanillaSource`。 |
| `PACK_BUILD_CONFLICT` | 4 | `pack build` 发现预定输出被用户手动修改（`own-modified`）或未经 lock 记录而已存在于磁盘（`foreign`）。 | 检查 details 中的 `conflicts` 列表；将冲突文件移除或移开后重跑。本次未写入任何文件。 |
| `PACK_LOCK_INVALID` | 4 | `mc-asset.lock.json` 格式错误、无法解析，或条目哈希无效。 | 修复 lock 文件语法，或将其删除以重新干净构建。 |
| `PACK_LOCK_UNSUPPORTED_VERSION` | 5 | lock 文件声明的 `formatVersion` 高于当前支持的版本。 | 将 `formatVersion` 设为 1 并调整为本版本格式。 |
| `PACK_GUI_SCALING_BORDER` | 3 | `validate-pack` 发现某个 GUI 贴图的九宫格边框没有留下中段（判断方式同 `INVALID_MCMETA`）。 | 缩小该贴图 `.mcmeta` 里的边框。 |
| `PACK_MCMETA_INVALID` | 3 | 根目录 `pack.mcmeta` 写了游戏拒绝加载的内容：缺少 `pack` 区段或 `pack.description`、`min_format`／`max_format` 只写一半、负值或上下颠倒的范围、与声明范围不一致的 `supported_formats`、落在声明 major 之外的旧制 `pack_format`、不合法的 overlay 目录名，或违反旧格式规则的 overlay `formats` 字段。 | 把指出的字段修好（范围两端都要能读、声明的 major 要一致），或拿掉规则不准写的旧字段。 |
| `PACK_MCMETA_SUSPICIOUS` | 0（警告） | 包照常加载，但写法疑似失误：pack 根目录没有的 overlay 目录、完全没写版本字段的 overlay 条目，或落在声明范围外的扫描目标。以警告报告，本身不会让扫描失败。 | 补上缺少的 overlay 目录、给该条目一个版本范围，或把扫描目标改回声明范围内。 |
| `PACK_UNRESOLVED_VARIABLE` | 0（警告） | 模型贴图变量在父模型链中均未解析，且该模型既未被 blockstate 或 items 定义直接当作最终模型使用，亦无子模型在 `textures` 中提供该变量（或单文件 `model validate`／`model inspect` 无从得知子模型）。以警告报告，本身不会让扫描失败。 | 在继承该模板的子模型中提供缺少的变量，或在不再使用的模型中移除陈旧的变量引用。 |
| `RESOURCE_LIMIT_EXCEEDED` | 5 | 超过硬性上限：多边形超过 4096 点、选择 AST 深度超过 32 或节点超过 1024、`inspect view` 输出边长超过 1024px，或画布尺寸与内存上限。 | 减少顶点或简化选择表达式；大图用 `--crop` 分块查看。 |
| `OPTIMIZE_MODE_NOT_EXACT` | 5 | `optimize --mode <名称>` 强制的编码无法精确表示像素（例如对带透明度的源文件指定 `rgb`）。 | 改用 `--mode auto`，或选一个能容纳所有像素的模式。 |
| `MODEL_UNSUPPORTED_VERSION` | 5 | 目标版本无法表示所要求的特性，或 `model export` 使用 `binding.item` 时没有明确的 46.0 以上资源包版本。 | 传入支持该特性的 `--minecraft-version` 或 `--resource-pack-version`。 |
| `UNSUPPORTED_MINECRAFT_TEXTURE_FORMAT` | 5 | 使用 `minecraft:*` 资产配置，但输出路径不是 `.png`。 | Minecraft 贴图一律输出 `.png`。 |

### 动画构建、预览与验证说明

动画构建、图集直出 APNG、`--deltas` 与 `--mcmetas` 的完整说明见 §6。

## 生成 mcmeta 设置

从 PNG 生成动画或 GUI 缩放设置：

```sh
mc-asset mcmeta animation sheet.png --frame-size 16 --frametime 2 --frames '[0,{"index":1,"time":4},0]' --minecraft-version 1.21.2 --output sheet.png.mcmeta
mc-asset mcmeta gui panel.png --type nine_slice --border 4 --stretch-inner --resource-pack-version 42 --stdout
```

动画帧只支持单排或单列，尺寸必须整除 PNG；不接受网格。`--frame-size <N|WxH>` 可省略：PNG 高度能被宽度整除时自动推断正方形格大小，其余形状仍须明确指定。`frametime` 默认 1，`frames` 接受索引或 `{index,time}` 对象，可重复或只播放部分帧；省略时依序播放全部帧。时間必须是正整数，索引不得越界；`--interpolate` 启用插值。`--preset <hold-and-sweep|ping-pong|pulse>` 以具名时间轴展开播放顺序，取代手写 `frames`，并让两端或首帧停留 `--hold-ticks`，不能与 `--frames` 同时使用。GUI 必须指定 `--type <stretch|tile|nine_slice>`，tile 与 nine_slice 以 PNG 尺寸作设计尺寸。nine_slice 必须指定 `--border <N|json>`，四边 left、top、right、bottom 为非负整数，中央必须保留正面积；只有 nine_slice 接受 `--stretch-inner`。

CLI 必须明确选择 `--output <path.mcmeta>` 或 `--stdout` 其中之一，不猜同名路径。已存在的目标需要 `--force`，它会整个文件替换，不保留其他区段；`--mkdir` 允许建立缺少的父目录。来源 PNG 与无关的同名设置不变，输入别名与符号链接会被拒绝。输出只含指定区段，以固定键顺序的紧凑 JSON 加一个结尾换行生成。

版本选项 `--minecraft-version` 与 `--resource-pack-version` 只能选一个。GUI scaling 需要 pack format 16.0，stretch_inner 需要 42.0；不相容会在输出前回报 `ARGUMENT_CONFLICT`。未指定版本，或版本在 12.0 到 97.1 之外，会回报 `versionChecked: false` 与 `VERSION_NOT_CHECKED`，但不会跳过 GUI 最低版本限制。动画依据文档格式及历史在表内标示已检查，并非逐版本游戏客户端实测。来源见[材质动画与历史](https://minecraft.wiki/w/Resource_pack#Texture_animation)（interpolate 在 14w25a 加入，早于支持表）、[GUI scaling](https://www.minecraft.net/en-us/article/minecraft-snapshot-23w31a) 与 [pack format](https://minecraft.wiki/w/Pack_format)。这些检查确认设置结构与已知版本相容性，不代表已验证游戏内外观或行为。

## 比较 PNG 的变化

```sh
mc-asset compare before.png after.png --json
mc-asset compare before.png after.png --output diff.png --scale 4
mc-asset compare before.png after.png --stdout --json > diff.png
```

只接受尺寸相同的 PNG；尺寸不同返回 `INVALID_ARGUMENT`。未指定 `--output` 或 `--stdout` 时只返回报告，不写文件。使用 `--stdout` 时，PNG 字节写入 stdout，报告写入 stderr。`--output` 与 `--stdout` 不能同时使用。

报告包含 `width`、`height`、`totalPixels`、`rawChangedPixels`、`visibleChangedPixels`、`rawBounds`、`visibleBounds`。原始差异逐一比较解码后的 RGBA 通道，包括 alpha 为零时隐藏的 RGB。可见差异采用现有 flatten 合成规则，但双方 alpha 都为零时忽略 RGB。差异框采用原图坐标，以从零开始的 `{x,y,width,height}` 表示，包含最后一个变化像素；没有差异时为 `null`。

诊断 PNG 用洋红色（`255,0,255,255`）标记可见差异，用青色（`0,255,255,255`）标记仅有原始差异的像素，未变像素为透明（`0,0,0,0`）。该图是诊断标记，不是修改后的素材。`--scale` 接受 1 到 16 的整数，默认为 1，通过 nearest 放大标记图，不改变报告统计。图像放大后的长边不得超过 1024 像素，超限返回 `RESOURCE_LIMIT_EXCEEDED`，不会自动缩小。仅报告模式沿用现有 PNG 解码器限制。

两个源文件都不会被改写。显式输出路径必须以 `.png` 结尾；源文件别名、符号链接目标或父目录都会被拒绝。覆盖现有目标需要 `--force`，创建缺少的父目录需要 `--mkdir`；这两个选项都需要文件输出路径。所有输出先通过检查，才写入文件或发送 stdout 图像字节。

加 `--mode reference` 后两张 PNG 可不同尺寸：参考图以最近采样对齐到候选图网格，在对齐网格上比较不透明轮廓。报告带 `mode: "reference"`、两边原始尺寸、对齐后 `width`/`height`、`totalPixels`、`intersectionPixels`、`unionPixels`、`referenceOnlyPixels`、`candidateOnlyPixels` 与 `silhouetteIouPermille`（`floor(intersection * 1000 / union)`，union 为空时为 0）。`--background-key <auto|#RRGGBB>` 先把参考底色去背再取轮廓（`auto` 取样不透明外圈；`--background-key-tolerance <0..64>` 默认 16，为 Chebyshev 容差），省略时直接用 alpha。`--image <overlay|side-by-side>` 写出视觉诊断（`overlay` 以一色标示仅参考图像素、另一色标示仅候选图像素；`side-by-side` 并排参考与候选图），同样遵守 `--output`／`--stdout`／`--scale`／`--force`／`--mkdir` 规则与 1024 像素边上限；不带 `--image` 时仅回报告。
