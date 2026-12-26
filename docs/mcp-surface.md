# MCP Surface (frozen)

[English](mcp-surface.md) | [繁體中文](mcp-surface.zh-TW.md) | [简体中文](mcp-surface.zh-CN.md)

Entry point: `mc-asset mcp` starts a stdio MCP server. Stdout carries
only MCP JSON-RPC; diagnostics go to stderr; the process ends cleanly
when stdin closes. The server hangs directly off Core and never
reimplements image logic.

## Toolsets

`mc-asset mcp` registers all 32 tools by default. `--toolsets <list>` narrows
the registration to selected groups; the flag is repeatable and each value
may be comma-separated, so `--toolsets core,pack` and
`--toolsets core --toolsets pack` are equivalent. `all`, or omitting the flag,
loads everything. Values are deduplicated in first-seen order.

| Group | Tools |
|---|---|
| `core` | `analyze_asset`, `validate_asset`, `inspect_asset`, `compare_assets`, `optimize_asset`, `palette_asset`, `material_asset` |
| `textures` | `pixelize_asset`, `render_pixel_asset`, `apply_asset_operations`, `recolor_asset`, `create_variants`, `import_asset`, `build_asset`, `transform_asset`, `quantize_asset`, `cleanup_asset`, `tile_asset`, `generate_asset`, `preview_asset`, `animate_asset`, `scale_gui_asset`, `mcmeta_asset`, `style_asset` |
| `models` | `model_asset`, `entity_asset`, `equipment_asset`, `particle_asset`, `font_asset` |
| `pack` | `pack_asset`, `validate_pack_asset`, `codegen_asset` |

Filtering only changes which tools appear in `tools/list`: it lowers the
schema and description context a client pays for up front. Tool names, input
schemas, and handler behavior stay frozen for every group. The initialize
instructions name the loaded groups (or all groups). An unknown or empty
group raises `INVALID_ARGUMENT` with the supported list and exit code 2
before the stdio server starts, on both plain and `--json` invocations.

Tool names are frozen. Earlier drafts called the batch-edit tool
`edit_asset`; the frozen name is `apply_asset_operations`.

Minecraft targets span `1.19.3` through `26.3`. Among the tools, twelve (`import_asset` through `validate_pack_asset`) exist for full CLI parity. Release history lives in [`CHANGELOG.md`](../CHANGELOG.md).

Capability base: full CLI parity — intake and source build, spatial
transforms, palette and quantization, the deterministic pixelize
pipeline, procedural generation, tiles and previews, animation sheets,
and single-asset plus whole-pack validation.

Pixel work never requires hundreds of per-pixel tool calls: authorship
at pixel granularity travels through the ASCII Grid document, the batch
operations array, or the editable `.mcpx` source returned inline. There
is no `set_pixel` tool on purpose.

## Tools

The server registers 32 tools with the default `all` selection (see [Toolsets](#toolsets)).

| Tool | Reads | Writes | Result |
|---|---|---|---|
| `analyze_asset` | Raster image (PNG, JPEG, WebP) | Nothing | Read-only report: dimensions, palette, predicted alpha classification (never effective), pixel-art characteristics, recommendations |
| `pixelize_asset` | Reference raster (PNG, JPEG, WebP; never `.mcpx`), optional `keyBackground` / `keyTolerance` / `colors` | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`) | Deterministic pipeline output: inline PNG image block and/or editable source |
| `render_pixel_asset` | ASCII Grid: exactly one of inline `gridText` or a `gridPath` file, plus an optional batch | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`) | Inline PNG image block and/or editable source |
| `apply_asset_operations` | Editable `.mcpx` source plus an operations array | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`) | Applied count with per-operation statuses; atomic by default (first failure rolls back) |
| `recolor_asset` | Editable `.mcpx` source or flat PNG, builtin material id or family id, optional region id, selection, style | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`) | Inline PNG image block and/or recolored source with change counts |
| `create_variants` | Editable `.mcpx` source or flat PNG, builtin material ids and/or family ids, selection, region, nameTemplate | Required explicit output directory (`force`, `mkdir`) | Per-entry `<stem>_<name>.png` plus `.mcpx`, each from the pristine source |
| `validate_asset` | Asset file (PNG), optional explicit `.mcmeta` path used verbatim, optional `minColors` / `maxColors` budgets | Nothing | Read-only verdict with findings (plus `cycleTicks` / `cycleMs` / `loopClosed` when `--mcmeta` animation is present) |
| `import_asset` | Raster image (PNG, JPEG, WebP) plus an optional batch | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`) | Inline PNG image block and/or editable source |
| `build_asset` | Editable `.mcpx` source plus an optional batch | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`) | Inline PNG image block and/or built source |
| `transform_asset` | Raster image or `.mcpx`, one geometry flag (a selection raises `ARGUMENT_CONFLICT`) | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`) | Inline PNG image block and/or editable source |
| `scale_gui_asset` | Raster image or `.mcpx`, optional explicit `.mcmeta` path | Optional explicit PNG path (`force`, `mkdir`) | Scaled PNG (explicit path or inline image block) with the parsed scaling summary |
| `quantize_asset` | Raster image or `.mcpx`, exactly one of a color count (`colors`) or `palette` (builtin material name or `.mcpx` path), optional `keepColors` (RGBA objects), optional selection | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`) | Inline PNG image block and/or editable source |
| `cleanup_asset` | Raster image or `.mcpx`, optional fix classes, optional selection, optional `reportOnly` | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`); nothing when `reportOnly` | Inline PNG image block and/or editable source, or detected/fixed counts (`reportOnly`) |
| `palette_asset` | Image, one `mode` (`extract` / `inspect`) | Nothing | Read-only report: unique colors, or distribution, roles, and contrast |
| `material_asset` | None (`list`) or a builtin material name (`show` via `mode` + `name`) | Nothing | Read-only report: material list or color ramps |
| `tile_asset` | Raster image or `.mcpx`, optional preview grid and match axes | Optional explicit PNG path (`force`, `mkdir`) | Seam and edge report, or preview PNG |
| `generate_asset` | None (pattern + size + palette + seed) | Optional explicit PNG / `.mcpx` paths (`force`, `mkdir`) | Deterministic procedural inline PNG image block and/or editable source |
| `preview_asset` | Raster image or `.mcpx`, one `mode` (`ascii` / `palette-map` / `scale` / `nine-slice` / `contact-sheet`) | Optional explicit PNG path (`scale`, `nine-slice`, `contact-sheet`), with `force` / `mkdir` | Read-only report, preview PNG, or contact-sheet pages |
| `animate_asset` | Frames directory, sprite sheet, or one still image (`sweep`), one `mode` (`pack` / `sweep` / `unpack` / `reorder` / `resize` / `validate` / `preview` / `build`), optional `grids` or `framesDir` (`build`), `mcmetaPath`, `deltas`, `mcmetas`, `outputApngPath`, `buildScale` | Explicit PNG / APNG paths (`pack`, `sweep`, `build`, `preview`) or output directory (`unpack`, `reorder`, `resize`), with `force` / `mkdir` | Sheet PNG, frames, APNG preview, or read-only report |
| `validate_pack_asset` | Resource pack root, plus optional vanilla tree and dependency roots | Nothing | Read-only verdict with findings and a coverage object |
| `inspect_asset` | Editable `.mcpx` source or raster image (raster reads as a single base layer), one `mode` (`structure` / `view` / `symmetry`), view-only `crop` and `scale`, symmetry-only `axis` and `firstFrame` | Nothing | Read-only report (structure), composited PNG image block plus metadata (view), or symmetry permille (symmetry) |
| `optimize_asset` | PNG files (1 to 256 explicit paths) or a directory (`inputDir`, up to 4096 PNGs, optional `recursive`) | Optional explicit PNG output path (single explicit input), or an output directory (`force`, `mkdir`) | Per-file report (source and result size, mode, candidates, chunks, warnings) plus totals; inline PNG image block for one input without an output |
| `model_asset` | Java block/item model JSON, one `mode` (`inspect` / `validate` / `create` / `apply` / `export` / `preview` / `import-bbmodel` / `export-bbmodel`), optional pack, vanilla, and dependency roots | Optional explicit `.json` paths (model, item definition, blockstate), or an explicit `.png` path (`preview`), with `force` / `mkdir` | Read-only report (`inspect`, `validate`), the model document and generated bindings (`create`, `apply`, `export`), diagnostic PNG (`preview`), or Blockbench conversion artifacts |
| `mcmeta_asset` | PNG sprite sheet (`animation`) or design sprite (`gui`), mode-specific parameters, version fields | Optional explicit `.mcmeta` output path (`force`, `mkdir`) | Generated `.mcmeta` text and metadata summary (writes file only with `outputPath`) |
| `compare_assets` | Two PNGs (same size, or any sizes with `mode: "reference"`), `image` (`none` / `diff` / `overlay` / `side-by-side`), `scale` (1–16), reference-only `backgroundKey` / `backgroundKeyTolerance` | Optional explicit PNG output path (`force`, `mkdir`; only with a visual `image`) | Comparison report (dimensions, raw and visible difference counts, bounds; reference mode adds `silhouetteIouPermille`) plus optional standard PNG image block (writes file only with `outputPath`) |
| `style_asset` | Style presets and `.style.json` sources, raster images (`lint` one, `audit` many), one `mode` (`list` / `show` / `export-palette` / `create` / `lint` / `audit`), lint-only `mcmetaPath` / `frameSize` / `firstFrame`, audit-only `auditMode` / `maxOverlap` | Optional explicit `.mcpx` path (`export-palette`) or `.style.json` path (`create`), with `force` / `mkdir` | Preset list, resolved style, palette `.mcpx` text or file, the written style document, a style report, a family audit, or a distinct-silhouette audit |
| `pack_asset` | Resource pack projects: one `mode` (`init` / `build` / `catalog` / `extract` / `check` / `package`), project directory, project path, vanilla tree, or client jar | The new project directory (`init`), generated textures, item definitions, and lockfile (`build`), read-only listings (`catalog` / `check`), copied files (`extract`, `force` / `mkdir`), or a reproducible zip (`package`, `force` / `mkdir`) | Report of the created project skeleton (`init`), build plan, output classifications, and write report (`build`), texture listing with families (`catalog`), extraction counts (`extract`), fix list (`check`), or delivery report (`package`) |
| `entity_asset` | Builtin or custom entity layout and optional texture | Explicit template or preview paths (`force`, `mkdir`) | Layout inspection, texture validation, or diagnostic images |
| `equipment_asset` | Namespace, id, layers and target version | Optional resource pack directory (`force`, `mkdir`) | Equipment definition and optional templates |
| `font_asset` | Font spec and icon images | Optional definition, atlas and table paths (`force`, `mkdir`) | Font definition, atlas and icon table |
| `particle_asset` | Frame directory or PNG / `.mcpx` frame | Required resource pack directory (`force`, `mkdir`) | Particle definition and frame textures |
| `codegen_asset` | Resource pack root (`assets/<namespace>/`), target language, optional package / module / class names | One generated source file in `outputDir` (`force`, `mkdir`) | Report of the written file, the constant counts, the pack-read diagnostics, and `manifestPath` |

## Input semantics

- Every file path is explicit. Producing tools never invent filenames;
  read-only tools never write.
- Every writing tool accepts the same optional output policy: `force`
  (default false) replaces an existing target atomically, and `mkdir`
  (default false) creates missing parent directories. With both omitted
  the guard keeps its historical result and message byte for byte: an
  occupied path is `OUTPUT_EXISTS`, a missing parent is `FILESYSTEM_ERROR`.
  Neither flag derives a path from an input or invents a filename.
- `profile` is one of `generic`, `minecraft:item`, `minecraft:block`,
  `minecraft:gui`, `minecraft:particle`; omitted means `generic`.
- `minecraftVersion` / `resourcePackVersion` (analyze, validate,
  validate-pack) select the compatibility behavior; accepts release
  versions `1.19.3` through `26.3` (for example `1.19.3`, `1.21.4`,
  `26.3`) and resource-pack `N` or `N.M` (e.g. `84`, `97.1`),
  normalized to `major.minor`. Omitted means engine defaults.
- Subcommand tools merge CLI modes into a `mode` field: `palette_asset`
  (`extract` / `inspect`), `material_asset` (`list` / `show`),
  `style_asset` (`list` / `show` / `export-palette` / `create` / `lint` / `audit`),
  `pack_asset` (`init` / `build` / `catalog` / `extract` / `check` / `package`),
  `preview_asset` (`ascii` / `palette-map` / `scale` / `nine-slice` / `contact-sheet`),
  `animate_asset` (`pack` / `sweep` / `unpack` / `reorder` / `resize` /
  `validate` / `preview` / `build`).
- `style_asset` carries the four builtin presets (`vanilla`, `soft`,
  `fairy-flat`, `dark-frame`), each with twelve families and six roles
  (`outline`, `shadow`, `dark`, `base`, `light`, `highlight`).
  `list` reports the presets and, with `paths`, the custom `.style.json`
  sources it can load; a `paths` entry that cannot load fails the call with
  `STYLE_INVALID`. `show` takes `style` (builtin id or `.style.json` path)
  and returns the resolved document plus its `extendsChain`. `export-palette`
  takes `style` and `family` (a family id or `all`): without
  `outputMcpxPath` the palette `.mcpx` text returns in the result, with it
  the file is written (`force` replaces it). `create` takes `outputPath`
  and `id`, plus optional `name` (defaults to the id), `extends` (defaults
  to `vanilla`), `overrides` merged into the document, `force`, and `mkdir`.
  A style file is strict: an unknown field, an enumeration value outside
  its list, or a color that is not `#RRGGBB` is `STYLE_INVALID` naming the
  field path, and other codes cover an unknown id (`STYLE_NOT_FOUND`), an
  `extends` cycle (`STYLE_INHERITANCE_CYCLE`), a newer `formatVersion`
  (`STYLE_UNSUPPORTED_VERSION`), and a family the style does not resolve
  (`STYLE_FAMILY_NOT_FOUND`). The tool never rewrites a style file it did
  not create.
- `style_asset` in `lint` mode takes `inputPath` plus the optional `style`
  (default `vanilla`) and `category`, and returns the frozen report: `mode`,
  `path`, `style`, `category`, the same `metrics` block `analyze_asset`
  reports under `styleMetrics`, `findings`, `skipped`, and `verdict`
  (`pass`, `warnings`, `fail`). Each finding carries `code`, `level`,
  `measured`, `threshold`, `message`, and `suggestion`; every code is a
  warning except `STYLE_COLOR_BUDGET`. A metric with nothing to compare
  reports no finding and a `skipped` reason instead. `category` applies that
  category's threshold overrides. Metrics include `crossAxisLightPermille`,
  and the `STYLE_HIGHLIGHT_COUNT` budget scales with canvas area
  (`maxPixels`). `mcmetaPath` (explicit, never derived) or `frameSize`
  (`N` or `WxH`) measures every frame of an animation strip in turn;
  `firstFrame: true` measures only the leading frame; without either, the
  strip is measured as its first frame (`firstFrameOnly: true`). The image
  is read only.
- `style_asset` in `audit` mode takes `inputPaths` (2 to 256 texture paths)
  plus the optional `style` and `baselinePath` (defaults to the first input),
  and compares the group against one baseline: per-texture sizes, every pair's
  mask overlap and palette overlap in permille, and the group minima. A size
  mismatch is `STYLE_FAMILY_SIZE_DRIFT`, the lowest mask overlap below 800
  permille is `STYLE_FAMILY_SILHOUETTE_DRIFT`, and the lowest palette overlap
  below 500 permille is `STYLE_FAMILY_PALETTE_DRIFT`. Outputs follow input order.
  With `auditMode: "distinct"` the audit instead reports every pair's
  silhouette IoU permille and flags pairs at or above `maxOverlap`
  (1–1000, default 950) as `STYLE_DUPLICATE_SILHOUETTE`; `firstFrame: true`
  compares only the leading square frame of animation strips.
- `pack_asset` creates one resource pack project. `init` takes
  `projectDir`, `namespace`, and `minecraftVersion` (all required) plus
  optional `name` (defaults to the directory name), `description`
  (defaults to the name), `style` (defaults to `vanilla`), and
  `resourcePackVersion` (overrides the format the release version maps
  to, while the release version stays in the document), with
  `allowMinecraftNamespace` required for `namespace: minecraft`. One
  preflighted batch writes `mc-asset.pack.json`, `pack/pack.mcmeta`, a
  64x64 `pack/pack.png` placeholder icon, and the resource pack
  directories, and the result reports the pinned format plus every file
  and directory it created. The root metadata follows the target: from
  resource pack format 65.0 it declares `min_format` and `max_format`
  for that target and leaves the legacy `pack_format` out, below it the
  document carries the single legacy major, and the generated document
  is checked in memory before it is written. An unknown release version
  or a namespace outside `[a-z][a-z0-9_.-]{0,63}` is
  `INVALID_ARGUMENT`. An occupied path refuses the whole batch with
  `PACK_INIT_CONFLICT` and a `conflicts` list of every relative path
  already in place, and a symbolic link is `FILESYSTEM_ERROR` and never
  written through; the tool takes no `force` and no `mkdir`. The project
  document is read in strict mode by the commands that consume it: an
  unknown field or a path leaving the project root is
  `PACK_PROJECT_INVALID` naming the field, an unreadable path is
  `PACK_PROJECT_NOT_FOUND`, and a newer `formatVersion` is
  `PACK_PROJECT_UNSUPPORTED_VERSION`.
- `pack_asset` in `catalog` mode lists the textures under a caller-given
  vanilla tree containing `assets/`. It takes `vanillaPath` (required),
  `category` (exact match), `page` (from 1), `pageSize` (at most 1000),
  and `includeFamilies` (adds the mask family index). Each entry reports
  path, category, decoded size, animation flag, and mask family key, and
  the result reports `total` plus the current page. A tree without
  `assets/` or a scan above budget is `PACK_CATALOG_INVALID`.
- `pack_asset` in `extract` mode copies only `assets/` entries from a
  caller-specified client jar into `outputDir` (required `jarPath` and
  `outputDir`, optional `force` and `mkdir`). Absolute paths, `..`
  segments, and encrypted entries are `PACK_ARCHIVE_INVALID`, as is a
  damaged central directory; entry counts and decompressed bytes follow
  the existing resource budgets. The result reports the extracted file
  count and byte total.
- `pack_asset` in `check` mode merges pack validation with per-texture style
  measurement. It takes `projectPath` (required) plus optional `vanillaPath`
  and `minecraftVersion`. Findings group by code with counts; the fix list
  orders error codes first, then by descending count, then by code byte order.
  The verdict fails when pack validation fails or any texture hits the color
  budget error, otherwise warnings stay warnings.
- `pack_asset` in `package` mode writes the built pack directory as a
  reproducible zip. It takes `projectPath` (required) and `outputPath`
  (required `.zip`), plus optional `force` and `mkdir`. Project documents,
  recipe directories, lock files, dot segments, and `__MACOSX` entries never
  ship; the zip root is `pack.mcmeta`; entries sort by UTF-8 byte order with
  fixed timestamps. The result reports the output path, file count, and byte
  total.
- `pack_asset` in `package` mode also writes a `manifest.json` sidecar
  beside the zip (the sibling of the archive, never one of its entries). The
  manifest records `schemaVersion`, `zipPath`, `zipAbsolutePath`, the
  lowercase hexadecimal `sha1` of the zip bytes, `sizeBytes`, `fileCount`,
  the declared `packFormat` (`null` when `pack.mcmeta` declares none), the
  namespace list, and the asset counts read from `assets/<namespace>/`. The
  result adds `sha1` and `manifestPath`, so a delivery can be pinned to the
  exact archive bytes. Rewriting an existing zip keeps the sidecar in step with
  the newest archive.
- `pack_asset` in `build` mode executes recipe-driven asset builds for a resource pack project (§10.2). It requires `projectPath` (pointing to `mc-asset.pack.json`), and accepts optional `recipe` (a single recipe file; omitted reads every `*.recipe.json` in `recipeDir` in byte-sorted order) and optional `dryRun` (boolean). It executes the three-stage build: memory-only parse and planning, output classification against `mc-asset.lock.json` and disk state (`new`, `own-clean`, `own-modified`, `foreign`), and atomic writes followed by updating `mc-asset.lock.json`. If any planned output is `own-modified` or `foreign`, the call is refused with `PACK_BUILD_CONFLICT` and `details.conflicts`, writing nothing. Lockfile errors raise `PACK_LOCK_INVALID` or `PACK_LOCK_UNSUPPORTED_VERSION`, recipe errors raise `RECIPE_INVALID`, `RECIPE_UNSUPPORTED_VERSION`, `RECIPE_OUTPUT_CONFLICT`, `RECIPE_VERSION_UNSUPPORTED`, or `RECIPE_SOURCE_MISSING`. Build errors also raise `PACK_LOCK_INVALID` / `PACK_LOCK_UNSUPPORTED_VERSION` (lockfile), and `model` / `itemDefinition` steps generate model (`models/item/<item>.json`) and item definition (`items/<item>.json`) documents following the templates in §5.4 with `kind: model` / `kind: itemDefinition` lock entries; item definitions require resource-pack format 46.0 or higher, missing models raise `PACK_BROKEN_REFERENCE`, and a `minecraft` namespace without `override: true` is `RECIPE_INVALID`. With `dryRun: true`, planning and classification run without writing files or updating the lockfile. The result reports `mode: "build"`, `recipeId`, `outputs` array of planned paths and classifications, `completed` list, and `dryRun`.
- `codegen_asset` reads the same `assets/<namespace>/` definitions as the
  `codegen` CLI command and writes one deterministic compile-time constants
  source file for the requested `target` (`java`, `kotlin`, or `rust`) into
  `outputDir`, honouring `force` and `mkdir`. Java and Kotlin take optional
  `packageName` and `className`; Rust takes an optional `moduleName`. An outer
  name that matches a nested block type (`CustomModelData`, `ItemModels`,
  `BitmapFonts`, `SoundEvents`) gains a trailing underscore, and string
  constants are declared as `java.lang.String` / `kotlin.String` so a class
  named `String` cannot shadow them. The result reports the written file,
  `fileCount`, `totalBytes`, the `constants` and `symbols` counts, the
  pack-read `diagnostics`, and `manifestPath` when the pack carries one.
- `apply_asset_operations` takes an array of operation objects, each
  with a `type` (the Core batch vocabulary: the nine pixel operations
  `setPixel`, `clearPixel`, `drawLine`, `drawRect`, `fillRect`,
  `floodFill`, `ellipse`, `polygonFill`, `strokeMask`, plus layer and
  region operations, `stampRect`, `regionFromSelection`, and the rest)
  plus its per-type arguments.
  `atomic` defaults to true; with `atomic: false` every operation runs
  and the result reports per-operation applied/failed statuses instead
  of rolling back. Pixel operations accept an optional
  `selection` expression; an empty match refuses the write with
  `EMPTY_SELECTION` and rolls the batch back.
- `outline` is the twenty-sixth operation `type`. It frames the
  non-transparent pixels of one `layerId`, on the body edge (`inside`,
  default) or on the empty cells touching the body (`outside`), in five
  modes: `tinted` (darkened adjacent body colour, integer HSL),
  `selective` (backlit side only, light at the top left), `uniform` (a
  required `#RRGGBB` colour), `black`, and `strip` (an existing frame
  becomes the neighbouring interior colour). `color` on any other mode is
  `INVALID_ARGUMENT`; `family` accepts one of the twelve builtin families
  and snaps the derived colour to the closer `outline` or `shadow` step of
  the builtin vanilla ramp while `snapFamilies` is true, otherwise an
  unknown family id is `INVALID_ARGUMENT`. `luminanceDropPermille`
  (default 120), `saturationRatioPermille` (default 1000), and
  `maxHueOffsetDegrees` (default 5) are integers; the last one is recorded
  for style checks and never changes the output. It accepts the same
  optional `selection`. The per-type table is in `docs/cli-surface.md`.
- Selection expressions name atoms (`all`, `rect:x,y,w,h`, `region:id`,
  `alpha[:layer]`, `color[:layer]:r,g,b,a`, `connected[:layer]:x,y`) or
  a JSON AST object (`{"op": "union" | "intersect" | "subtract" |
  "invert", "operands": [...]}`), capped at depth 32 and 1024 nodes.
  `polygonFill` takes at most 4096 points; a self-intersecting ring is
  `SELF_INTERSECTING_POLYGON`, and holes are unsupported.
- `apply_asset_operations` accepts an optional `feedback` object
  (`image`: `none` / `full` / `changed`; `scale`: integer 1–16;
  `crop`: selection expression; `diff`: `none` / `summary`). Absent
  `feedback` still returns the same report fields; its inline PNG is a
  standard image content block instead of text bytes. With
  `feedback`, the result carries a `feedback` object (`image`,
  `imageIncluded`, optional `noVisibleChange`, optional `diff` with
  `raw` / `composited` / `structural` / `outsideSelectionUnchanged`)
  and never duplicates PNG bytes in the text block: an included image
  travels as a standard image content block (`type: "image"`,
  `mimeType: "image/png"`). `changed` renders the composited
  change bounds (the crop is ignored) and reports `noVisibleChange`
  instead of an image when nothing visible moved; guide pixels (grids,
  checkers) never enter artwork bytes. A `crop` with `none` is
  `INVALID_ARGUMENT`.
- `inspect_asset` takes `inputPath` plus `mode`: `structure` returns
  layers (bounds, area, visibility, raw RGBA color usage), regions
  (identity, bounds, area only), and overlaps; `view` returns the
  composited PNG as an image block plus the six-key metadata, with the
  same crop/scale/1024px-edge rules as the top-level `inspect` command.
  View scale defaults to 1 and is explicit when given, so the inline
  small-image auto-scale below never applies to `view`.
- `recolor_asset` requires either `material` or `family` (mutually exclusive: neither is `INVALID_ARGUMENT`, both is `ARGUMENT_CONFLICT`). `style` defaults to `vanilla`. `selection` limits the write scope, restoring unselected pixels verbatim.
- `create_variants` requires at least one of `materials` or `families` (neither is `INVALID_ARGUMENT`; both coexist producing the union of both, and colliding output filenames raise `ARGUMENT_CONFLICT`). `nameTemplate` supports `{stem}` and `{name}` (defaulting to `{stem}_{name}`).
- On the material path, flat PNG pixels map by integer luminance bands (<96 shadow, 96–159 base, ≥160 highlight) onto the target material palette. On the palette family path (`family` / `families`), role-aware sources map roles directly to the family roles (`outline`, `shadow`, `dark`, `base`, `light`, `highlight`) while `accent` and `custom` follow the six integer luminance bands; flat PNG sources map by the six bands (<43 outline, 43–85 shadow, 86–127 dark, 128–170 base, 171–213 light, ≥214 highlight); outline pixels (adjacent to transparency or canvas boundary) are forced to the target family's `outline` color; fully transparent pixels stay byte-identical including hidden RGB; translucent pixels are forced to fully opaque ramp colors. A missing region keeps `REGION_NOT_FOUND`. Each variant starts from the same pristine source; JPEG and WebP are still refused.
- The full per-type parameter table lives in the “Batch Operations Specification”
  section of [CLI Surface](cli-surface.md); both surfaces share that JSON shape.
- `scale_gui_asset` takes `size` (`N` or `WxH`), an optional
  `mcmetaPath` (omitted means `stretch`), and optional version fields;
  output is PNG only.
- `optimize_asset` takes either `inputPaths` (1 to 256 explicit PNG files) or `inputDir` (a directory containing PNG files, up to 4096 PNGs, optional `recursive` defaulting to false). Giving both raises `ARGUMENT_CONFLICT`; giving neither raises `INVALID_ARGUMENT`. In directory mode:
  - Relative paths are traversed in strict UTF-8 byte order and preserved under `outputDir`.
  - Symbolic links are never followed: any symlink in the scan scope raises `FILESYSTEM_ERROR` (`symlink-not-supported`).
  - Source and output directories must be disjoint and cannot contain or alias each other (`ARGUMENT_CONFLICT`).
  - Preflight enforces budget limits before writing: at most 4096 PNGs, at most 256 MiB source size, and at most 16,777,216 total decoded pixels (`RESOURCE_LIMIT_EXCEEDED`).
  - Non-PNG regular files (`.mcmeta` etc.) are skipped and never copied; a directory with no PNGs raises `INVALID_ARGUMENT`.
  - Directory mode accepts only `outputDir` (which must already exist unless `mkdir` is true) or `dryRun: true`; single-file `outputPath` or embedding is refused.
- Other `optimize_asset` fields: optional `mode` (`auto` default, `rgba`, `rgb`, `grayscale`, `grayscale-alpha`, `indexed`), `ancillary` (`preserve` default, `strip`), `dryRun`, `outputPath` (exactly one explicit input), and `outputDir`. For explicit inputs, several inputs need `outputDir` or `dryRun`; otherwise the tool raises `INVALID_ARGUMENT`. A forced `mode` that cannot hold the pixels exactly is `OPTIMIZE_MODE_NOT_EXACT`.
- `model_asset` takes `mode` plus the fields that mode needs: `inputPath`
  (`inspect`, `validate`, `apply`, `export`, `preview`), `spec` (`create`), `operations`
  (`apply`, 1 to 1000), `binding` (`export`), `packPath` / `vanillaPath` /
  `dependencyPaths` (`inspect`, `validate`, `preview`; `packPath` also `export`),
  `outputPath`, `itemOutputPath`, and `blockstateOutputPath`. A field the
  mode does not accept is `INVALID_ARGUMENT` naming the field and the mode.
  Model support covers cuboid `elements` only.
- `model_asset` preview defaults to three panels; `view: "isometric"` selects one panel and `viewDirection` sets its camera. `display` instead selects a display slot and cannot be combined with `view`. `lighting: true` applies fixed face shading based on `gui_light`; `tint` colors every face with `tintindex`, while `tints` maps individual indices to colors; `tint` and `tints` cannot be combined. `size` is 64, 128 or 256. Without `outputPngPath`, the PNG is an image block; otherwise it is written to that path. Missing textures and unsupported features are reported as partial coverage. Ambient occlusion, world lighting, shadows and game poses are not reproduced; game-client appearance is unverified.
- `validate_pack_asset` takes an optional `vanillaPath` and ordered `dependencyPaths` (earlier entries win). Its reference checks include equipment, particle, font, sound, post-effect and waypoint-style resources as well as models and blockstates. Unsupported or unresolved checks are reported in coverage.
- Recipe builds also generate block models and blockstates, entity templates, equipment, fonts and particles. `check` verifies generated outputs recorded in the lock; locked generated textures are excluded from hand-painted style and unreferenced-texture findings.
- `entity_asset` supports `inspect`, `template`, `validate` and `preview`; the preview is diagnostic and has not been verified in a game client. `equipment_asset` requires a target version; only humanoid, humanoid_leggings and wings have verified template layouts, and `template: false` emits a definition alone. `font_asset` accepts exactly one of `spec` and `specPath`. `particle_asset` writes a definition and frames to `outputDir`, and overrides existing particle types rather than adding new ones. These tools expose `force` and `mkdir` like every other writing tool.
- `transform_asset` / `animate_asset` accept `nearest` / `box` /
  `pixel-aware` for `resizeMode`.
- When an output path is omitted, the artifact is returned in the tool
  result: a PNG as a standard image content block, a `.mcpx` as text.
  A written PNG keeps the original bytes; pass an output path whenever
  exact bytes matter, because the inline block is a display preview that
  may be nearest-upscaled (see Inline images below).
- Inline images: every inline PNG arrives after the JSON text block as
  `{"type": "image", "mimeType": "image/png", "data": "<base64>"}`. The
  text block never repeats those bytes. When an inline PNG's original
  long edge is below 64, it is nearest-upscaled by the smallest integer
  factor that reaches 64 (at least 2, capped at 16); the factor is
  reported as `imageScale` in the text metadata (omitted at 1), while
  `width` / `height` stay the source dimensions. A call with an explicit
  display scale (`preview_asset scale`, `inspect_asset view` scale,
  `compare_assets` scale) never auto-upscales, and a call with an output
  path returns no image block at all.

## Output semantics

- `analyze_asset` adds one block to its report, `styleMetrics`: the frozen
  integer style measurement (opaque pixels, colors, levels, dynamic range,
  TL-BR, coverage, margin, outline pixels, outline gap and hue offset, hue
  bins, highlight and buffer, dither, main axis, and `firstFrameOnly`). Its
  existing fields are unchanged, and the image is still only read.
- Read-only tools (`analyze_asset`, `validate_asset`, `palette_asset`,
  `material_asset`, `validate_pack_asset`) return reports;
  `validate_asset` reports `fail` with findings rather than raising.
  In `style_asset`, `list` and `show` are read-only; `export-palette` and
  `create` write only to their explicit output path, and the style sources
  they read stay unchanged. `pack_asset` writes a new project directory
  once (`init`), or builds generated textures and updates `mc-asset.lock.json` (`build`).
- Validation reports carry `coverage: {status, skipped}`; `partial`
  lists each skipped check with its kind and reason, and never changes
  the exit code.
- Mixed tools (`tile_asset`, `preview_asset`, `animate_asset`) return
  reports in read-only modes and write only to the explicit output
  path or directory in writing modes.
- Producing tools return the applied count, per-operation statuses,
  warnings, and either the explicit paths written or the inline artifacts
  (image blocks for PNGs, text for `.mcpx` / `.json` / `.mcmeta`).
- `optimize_asset` and `model_asset` accept `force` and `mkdir` like the other
  writing tools, and never write in place. With both omitted an existing output
  is `OUTPUT_EXISTS` and a missing parent directory is `FILESYSTEM_ERROR`;
  `force` replaces a whole target atomically and `mkdir` creates missing
  parents. Every target is checked before the first
  byte is written; aliases of an input, symlink targets, and symlinked parent
  directories are refused. Multi-file writes commit each target atomically rather
  than as a transaction: if a write fails midway, files already committed stay,
  and error details report `completed`, `failedTarget`, and `notStarted`.
  Without an output path the result carries the PNG as a standard image
  content block (`type: "image"`, `mimeType: "image/png"`) plus the
  metadata text; `modelText`, `itemText`, and `blockstateText` remain
  text fields.
- `optimize_asset` and `model_asset` report pixel equality, structure, and
  reference validity only. No game client renders the result, so appearance
  and in-game behavior are not verified. `model_asset` in `preview` mode is
  a diagnostic view, not a game renderer.

## Error model

A failed tool call returns one JSON text block with `isError: true`. Its
`code` and `message` stay the frozen pair the CLI reports: the `[CODE] `
prefix is removed and CLI-only `--force` / `--mkdir` sentences are dropped.
MCP carries those options as the `force` and `mkdir` input fields, not as
flags, so the message text never changes when they are supplied. `details`
appears only when the underlying failure carries it. Clients should branch
on `code`, not on message text.

Some errors can add an optional, path-free `hint` after those fields: a
short next step for a failure whose remedy is unambiguous. Every tool
surface (image, model, and entity) uses the same optional hint field and the
same conditions below, so the field has one meaning across the whole MCP
surface. It is advisory — absence is normal and must never be treated as a
contract violation.

| Code | Condition | `hint` |
|---|---|---|
| `OUTPUT_EXISTS` | an explicit output path is already occupied | `Use a different outputPath or remove the existing file.` |
| `EMPTY_SELECTION` | a selection or crop expression matched no pixels | `Widen the selection expression or omit it.` |
| `FILESYSTEM_ERROR` | the parent or output directory is missing | `Create the parent directory first.` |
| `RESOURCE_LIMIT_EXCEEDED` | an image edge limit (crop, view, or preview) was exceeded | `Use crop/scale, or a smaller preview size.` |
| `PACK_BUILD_CONFLICT` | planned outputs conflict with the lockfile or disk | `Run pack check and resolve the conflicting paths.` |

All other codes omit `hint`, and a code above omits it when the message
points at a different cause — for example a polygon point budget, a pack
budget, or an unreadable input. The hint never carries a caller-supplied or
internal path; `message` and `details` remain the only fields where paths
appear. It never suggests a CLI flag.

- `validate_asset` accepts optional `minColors` / `maxColors` (positive integers): below the minimum is `COLOR_BUDGET_UNDER`, above the maximum is `COLOR_BUDGET_OVER`, each failing the verdict; omitting a bound keeps the frozen verdict for that side. With `mcmetaPath` animation present, the section reports `cycleTicks`, `cycleMs` and `loopClosed`, and a non-closing playback sequence is the `ANIMATION_LOOP_NOT_CLOSED` warning.
- `inspect_asset` `mode: "symmetry"` reports the opaque-mask symmetry permille for `axis` (`anti-diagonal` / `diagonal` / `vertical` / `horizontal` / `radial`, default `vertical`); `firstFrame: true` measures only the leading square frame of an animation strip. `axis` and `firstFrame` outside symmetry mode are refused.
- `animate_asset` `mode: "build"` takes exactly one of `grids` (`.grid` files in order) or `framesDir`, plus explicit `outputPngPath`, `outputMcmetaPath`, and optional `outputApngPath`; timeline fields are `frametime`, `buildTimeline`, `preset`, `holdTicks`, `buildInterpolate`, and `buildScale` (1–16). `mode: "preview"` with a sheet `inputPath`, explicit `mcmetaPath`, and `format: "apng"` renders APNG from the sheet (frame size inferred from the mcmeta or by square division when omitted). `mode: "validate"` accepts `deltas: true` for `frameDeltas`/`seamDelta` and low-delta warnings, and `mcmetas` (multiple `.mcmeta` paths) for the shared `lcmTicks`/`lcmMs` cycle with per-timeline `cycles` counts.
- `cleanup_asset` `reportOnly: true` is detection only: it returns detected/fixed counts with no image or file writes, and conflicts with `fix`, `outputPngPath`, `outputMcpxPath`, `force`, and `mkdir`.
- `pixelize_asset` optional `keyBackground` (`auto` or `#RRGGBB`), `keyTolerance` (0–64, default 16) and `colors` (1–4096) override background keying and the colour budget; omitted, the preset behaviour is kept.
- `compare_assets` `mode: "reference"` aligns different sizes onto the candidate grid and scores `silhouetteIouPermille`; `backgroundKey`/`backgroundKeyTolerance` key the reference backdrop, and `image: "overlay"` / `"side-by-side"` select the reference visual layouts.

## Generate metadata with mcmeta

Generate an animation or GUI scaling document from a PNG:

```sh
mc-asset mcmeta animation sheet.png --frame-size 16 --frametime 2 --frames '[0,{"index":1,"time":4},0]' --minecraft-version 1.21.2 --output sheet.png.mcmeta
mc-asset mcmeta gui panel.png --type nine_slice --border 4 --stretch-inner --resource-pack-version 42 --stdout
```

Animation requires `--frame-size <N|WxH>` and a single row or column of equal-sized frames that divide the PNG exactly; grids are rejected. `frametime` defaults to 1. `frames` accepts indices or `{index,time}` objects, including repeated or partial sequences; omitted means all frames in order. Times are positive integers and indices must be in range. `--interpolate` enables interpolation. GUI requires `--type <stretch|tile|nine_slice>`; tile and nine_slice use the PNG dimensions as design dimensions. Nine_slice requires `--border <N|json>` (four nonnegative sides: left, top, right, bottom) with a positive center. Only nine_slice accepts `--stretch-inner`.

CLI requires exactly one explicit `--output <path.mcmeta>` or `--stdout`; it never guesses a sibling name. Existing outputs require `--force`, which replaces the entire file and preserves no other sections. `--mkdir` permits missing parent directories. Inputs and unrelated sibling metadata remain unchanged; aliases and symbolic links are refused. Output is compact JSON with fixed key order and one trailing newline, containing only the requested section.

Use one of `--minecraft-version` or `--resource-pack-version`. GUI scaling requires pack format 16.0; stretch_inner requires 42.0. An incompatible target is `ARGUMENT_CONFLICT` before output. With no target, or a target outside 12.0 through 97.1, `versionChecked` is false with `VERSION_NOT_CHECKED`; this does not bypass GUI minimum versions. Animation is marked checked within that table based on the documented format and its history; this is not a per-release game-client test. See [texture animation and its history](https://minecraft.wiki/w/Resource_pack#Texture_animation) (interpolate added in 14w25a, before the supported release table), [GUI scaling](https://www.minecraft.net/en-us/article/minecraft-snapshot-23w31a), and [pack formats](https://minecraft.wiki/w/Pack_format). These checks establish metadata structure and known version compatibility, not appearance or behavior in a game client.

### mcmeta_asset

Use `mode` (`animation` or `gui`) and `inputPath` (PNG). `animation`: `frameSize` (omitted infers square frames when the height divides by the width), `frametime`, `frames`, `preset`, `holdTicks`, `interpolate`; `gui`: `type`, `border`, `stretchInner`. `preset` (`hold-and-sweep`, `ping-pong`, or `pulse`) expands `frames` from a named timeline, resting frame 0 or both ends for `holdTicks` (default 100) instead of taking a list; `preset` and `frames` together are `ARGUMENT_CONFLICT`. `minecraftVersion` / `resourcePackVersion` select the target. Fields belonging to the other mode are `INVALID_ARGUMENT`, including false values. `outputPath` writes an explicit `.mcmeta` file with optional `force` / `mkdir`; without `outputPath`, the result includes `mcmetaText` and writes nothing (`force` / `mkdir` require a path). Results include `mode`, `width`, `height`, `versionChecked`, `version`, `target`, `warnings`, and either `output` or `mcmetaText`.

```json
{"mode":"gui","inputPath":"panel.png","type":"nine_slice","border":4,"stretchInner":true,"resourcePackVersion":"42"}
```

## Compare PNG changes

```sh
mc-asset compare before.png after.png --json
mc-asset compare before.png after.png --output diff.png --scale 4
mc-asset compare before.png after.png --stdout --json > diff.png
```

Only same-size PNGs are accepted; different dimensions raise `INVALID_ARGUMENT`. Without `--output` or `--stdout`, the command returns a report and writes nothing. With `--stdout`, PNG bytes go to stdout and the report goes to stderr. `--output` and `--stdout` are mutually exclusive.

The report contains `width`, `height`, `totalPixels`, `rawChangedPixels`, `visibleChangedPixels`, `rawBounds`, and `visibleBounds`. Raw differences compare decoded RGBA channels, including hidden RGB under alpha zero. Visible differences use the existing flatten composition rules but ignore RGB when both pixels have alpha zero. Bounds are zero-based `{x,y,width,height}` rectangles in original-image coordinates, including the last changed pixel; no differences means `null`.

The diagnostic PNG marks visible changes magenta (`255,0,255,255`), raw-only changes cyan (`0,255,255,255`), and unchanged pixels transparent (`0,0,0,0`). It is a diagnostic marker image, not the modified asset. `--scale` is an integer from 1 to 16, default 1, and uses nearest sampling without changing report statistics. Image output, including scaling, must have a longest edge of at most 1024 pixels or raises `RESOURCE_LIMIT_EXCEEDED`; it is never automatically downscaled. Report-only comparisons retain the existing PNG decoder limits.

Both sources remain unchanged. An explicit output must end in `.png`; source aliases and symbolic-link outputs or parents are refused. Existing targets require `--force`; missing parent directories require `--mkdir`. These flags require a file output path. Every output is checked before any file or stdout artifact bytes are emitted.

### compare_assets

Pass `beforePath` and `afterPath` for two same-size PNGs. `image` is `none` (default, report only) or `diff`. `scale` is an integer from 1 to 16, default 1. `outputPath` is accepted only with `image: "diff"`; it writes an explicit `.png`, with optional `force` and `mkdir`. Without `outputPath`, diff mode returns a standard `image/png` image content block alongside the JSON report; Base64 is not duplicated in text. `force` and `mkdir` require `outputPath`.

The report and diagnostic colors, original-coordinate bounds, 1024-pixel scaled-image limit, source protection, and errors follow the PNG comparison rules above. No source is rewritten.

```json
{"beforePath":"before.png","afterPath":"after.png","image":"diff","scale":4}
```
