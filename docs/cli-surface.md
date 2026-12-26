# CLI Surface Specification

[English](cli-surface.md) | [繁體中文](cli-surface.zh-TW.md) | [简体中文](cli-surface.zh-CN.md)

## Contents

- [Global Flags](#global-flags)
- [Common File Flags (File-Producing Commands)](#common-file-flags-file-producing-commands)
  - [Safety & Filesystem Guarantees](#safety--filesystem-guarantees)
- [Watch Mode (`--watch`)](#watch-mode---watch)
- [Command Reference](#command-reference)
  - [1. Intake, Authoring & Source Build](#1-intake-authoring--source-build)
  - [2. Spatial & Geometric Transformations](#2-spatial--geometric-transformations)
  - [3. Palette, Quantization & Cleanup](#3-palette-quantization--cleanup)
  - [4. Pixel Art Pipeline](#4-pixel-art-pipeline)
  - [5. Procedural Generation, Tiles & Previews](#5-procedural-generation-tiles--previews)
  - [6. Animation & Sprite Sheets](#6-animation--sprite-sheets)
  - [7. Inspection, Validation & Pack Verification](#7-inspection-validation--pack-verification)
  - [8. Model Context Protocol (MCP) Server](#8-model-context-protocol-mcp-server)
    - [8.1. Client configuration snippets](#81-client-configuration-snippets)
  - [9. PNG Optimization & Java Models](#9-png-optimization--java-models)
  - [10. Entity textures, equipment, fonts and particles](#10-entity-textures-equipment-fonts-and-particles)
  - [11. Shell completion](#11-shell-completion)
  - [12. Local preview workbench (`studio`)](#12-local-preview-workbench-studio)
  - [13. Agent skills (`skills install`)](#13-agent-skills-skills-install)
  - [Recipe steps and validation coverage](#recipe-steps-and-validation-coverage)
- [Batch Operations Specification (`--operations`)](#batch-operations-specification---operations)
- [Exit Code Registry](#exit-code-registry)
- [Troubleshooting & Common Pitfalls](#troubleshooting--common-pitfalls)

---

Entry point: `mc-asset` (or `bun src/cli/index.ts` during local development).

Global behavior follows deterministic standards (channels, `OUTPUT_EXISTS`/`--force`/`--mkdir`, atomic writes, `--force`/`--in-place` mutual exclusion) and standardized exit codes via the `src/core/errors.ts` registry.

Release history, including when each command and operation arrived, lives in [`CHANGELOG.md`](../CHANGELOG.md).

---

## Global Flags

```text
--json       Emit structured JSON envelope to stdout (or stderr if artifact is to stdout)
--help       Print help and exit (code 0)
--version    Print toolchain version (code 0)
```

---

## Common File Flags (File-Producing Commands)

All commands that produce or modify files adhere to strict path and safety rules:

```text
--output <path>   Explicit output file path (no implicit filenames)
--stdout          Artifact bytes written to stdout (envelope and logs route to stderr)
--force           Allow overwriting an existing target (otherwise OUTPUT_EXISTS, exit 4)
--mkdir           Create missing parent directories (otherwise FILESYSTEM_ERROR, exit 4)
--in-place        Target the input path directly (mutually exclusive with --force)
--input <path>    Input path backing --in-place when not provided as positional argument
--profile <name>  Asset profile: generic | minecraft:item | minecraft:block | minecraft:gui | minecraft:particle
```

### Safety & Filesystem Guarantees

- **Explicit Targets Required**: Omitting `--output`, `--stdout`, `--source`, or `--in-place` on a file-producing command raises `OUTPUT_REQUIRED` (exit 2) and creates zero files.
- **Normalized Path Comparison**: Target paths are resolved to absolute normalized paths folded with Unicode NFC and case-folding. Aliasing the input without `--in-place` or defining duplicate output targets raises `ARGUMENT_CONFLICT` (exit 2) before any bytes land.
- **Per-File Atomic Commit**: Each output file is staged in an exclusive temporary file (`O_EXCL`) in the target directory and committed via atomic rename. Failed writes leave no partial artifacts.
- **Minecraft Profile Constraints**: Minecraft texture profiles (`minecraft:item`, `minecraft:block`, `minecraft:gui`, `minecraft:particle`) require `.png` outputs. Non-PNG extensions fail with `UNSUPPORTED_MINECRAFT_TEXTURE_FORMAT` (exit 5).

---

## Watch Mode (`--watch`)

`render`, `build`, and `model preview` accept `--watch`. With the flag the command runs once immediately, then re-runs the same action whenever a watched input changes. Without the flag, behavior and exit codes are exactly as documented below. `pack dev` is the pack-project form of the same loop: it always watches, and adds an optional safe mirror into a resource pack directory (see the pack section).

- **Debounce and serialization**: filesystem events are coalesced in a 100 ms window; a change arriving while a run is in progress queues exactly one later run, so runs never overlap.
- **Failure policy**: a failing run is logged and watching continues; a failed run never changes the final exit code. `SIGINT` closes every watcher, cancels pending work, and exits 0.
- **Explicit outputs**: output paths never become implicit. Watch mode allows the same explicit targets to be overwritten on each re-run; `--in-place` keeps its existing rules and refuses `--force` as usual.
- **Exact watch scope**: `render` watches the grid file (positional or `--input`) and an `--operations <path>` file; `--source` is an output and is not watched. `build` watches the `.mcpx` source (positional or `--input`) and an `--operations <path>` file; with `--stdin` there is no source file to watch. `model preview` watches the model JSON and the roots given by `--pack`, `--vanilla`, and each `--dependency`; directory roots are watched recursively so nested texture edits fire; `--texture` belongs to `model export-bbmodel` and is refused by preview, so it is not watched.
- **One-shot fallback**: when there is no file input to watch (for example `build --stdin` without `--operations`) or every watcher fails to open (for example a missing input path), the command runs once, reports why it is not watching, and exits with that run's code instead of waiting forever.

---

## Command Reference

### 1. Intake, Authoring & Source Build

| Command | Input | Output | Description |
|---|---|---|---|
| `import <image>` | Raster file (PNG, JPEG, WebP) | PNG and/or `.mcpx` | Decodes raster formats into Pixel Canvas. |
| `render <grid>` | ASCII Grid file (`.grid`) | PNG and/or `.mcpx` | Compiles human/Agent-authored ASCII grids. |
| `build [source]` | `.mcpx` source file or stdin (`--stdin`) | PNG and/or `.mcpx` | Builds editable source files into textures or re-serializes source. |
| `pack init <dir>` | None | Project skeleton | Creates the project document, pack root metadata, placeholder icon, and the resource pack directories. |
| `pack build` | Project document (`mc-asset.pack.json`), recipes | Resource pack textures, item definitions, and lockfile | Builds a pack project from its recipes, tracking outputs with a lockfile. |
| `pack dev [dir]` | Pack project sources | Incremental rebuilds and an optional mirrored pack | Watches the project, debounces source changes, and optionally mirrors the built pack into a resource pack directory. |
| `pack catalog` | Vanilla tree containing `assets/` | Read-only texture listing | Lists textures with category, size, animation flag, and mask family. |
| `pack extract` | Caller-specified client jar | Copied `assets/` files | Extracts only `assets/` entries into an output directory. |
| `pack check` | Project document (`mc-asset.pack.json`) | Read-only verdict with fix list | Merges pack validation and style measurement with an ordered fix list. |
| `pack package` | Built pack directory | Reproducible `.zip` and sidecar `manifest.json` | Packages the pack directory into a byte-identical zip and writes a sidecar `manifest.json` with its SHA-1 and asset summary. |
| `pack migrate <dir>` | Resource pack root | Migrated pack files and a manual-action list | Converts legacy overrides into `items/` definitions, retargets `pack.mcmeta`, and relocates equipment definitions. |
| `pack fix <dir>` | Resource pack root | Repaired files and a manual-action list | Applies deterministic safe repairs: missing metadata, case-only reference fixes, optional lossless PNG re-encoding. |
| `codegen <packDir>` | Resource pack directory (`assets/<namespace>/`) | Java, Kotlin, or Rust constant source file | Extracts CustomModelData, Item Models, Bitmap Font code points, and sound events into deterministic compile-time constants. |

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

- `pack init <dir>` writes one skeleton in a single preflighted batch: the project document `mc-asset.pack.json` in the project root, `pack/pack.mcmeta` for the pinned target, a 64x64 `pack/pack.png` placeholder icon, and the directories `recipes/`, `pack/assets/<ns>/textures/item`, `pack/assets/<ns>/textures/block`, `pack/assets/<ns>/models/item`, plus `pack/assets/<ns>/items/` from resource pack format 46.0 on. `--namespace` and `--minecraft-version` are required; every other setting has a default (project name from the directory name, description from the name, `vanilla` style, `pack` output directory, `recipes` recipe directory).
- The project document records `formatVersion`, `name`, `description`, `namespace`, `allowMinecraftNamespace`, `minecraftVersion`, `resourcePackVersion`, `style`, `outputDir`, `recipeDir`, and `vanillaSource`, and is read in strict mode: an unknown field, a value outside its shape, or a path leaving the project root is `PACK_PROJECT_INVALID` naming the field, an unreadable path is `PACK_PROJECT_NOT_FOUND`, and a newer `formatVersion` is `PACK_PROJECT_UNSUPPORTED_VERSION`. `--resource-pack-version` overrides the format the release version maps to; the release version stays in the document either way, and no command rewrites the document afterwards.
- The root metadata follows the pinned target: from resource pack format 65.0 the document declares `min_format` and `max_format` for that target and leaves the legacy `pack_format` out; below it the document carries the single legacy major. The generated document is checked in memory against the same root metadata rules `validate-pack` applies before it is written, so a document with a finding never reaches the disk. A release version outside `1.19.3` through `26.3` is `INVALID_ARGUMENT` naming the version, and nothing is written.
- Every planned path is read before the first byte. A path that already exists refuses the whole batch with `PACK_INIT_CONFLICT` and a `conflicts` list of every relative path already in place, so a rerun is refused instead of half-overwriting; a symbolic link, in the project directory or anywhere below it, is refused with `FILESYSTEM_ERROR` and is never written through. `init` takes no `--force` and no `--mkdir`: a project is created once.
- `namespace: minecraft` overrides the game's own assets, so it needs `--allow-minecraft-namespace`; without it the call is `PACK_PROJECT_INVALID` naming `namespace`.
- The placeholder icon is an original 64x64 motif painted from integer geometry (a checker field, a bordered plate, and a diamond mark), so the same request always writes the same bytes.
- `pack build [--project <file>] [--recipe <file>] [--dry-run]` builds the pack project from its recipes. `--project` specifies the project document and defaults to `./mc-asset.pack.json` (the only implicit path in the toolchain; all other paths must be explicit). `--recipe` targets a single recipe file; when omitted, every `*.recipe.json` in `recipeDir` is read in byte-sorted order.
- `pack dev [dir]` runs `pack build` once, then re-runs it whenever a source inside the project changes. `--project` and `--recipe` select the same inputs as `pack build`; the optional directory argument is a shorthand for `--project <dir>/mc-asset.pack.json`. It watches the project directory recursively, so the project document, recipes, `.mcpx` / `.grid` sources, textures, and models all fire. The lockfile, the configured output directory, and the sync target are excluded so a rebuild never triggers itself. Source bursts share one debounce window and runs are serialized exactly like other watch commands; each run prints elapsed milliseconds, the planned and completed output counts, and, with `--sync-to`, the mirror counts.
- `--sync-to <dir>` mirrors the built output directory into a Minecraft resource pack directory. The target must not overlap the build output, must not be a symbolic link, and must be empty or already carry a `.mc-asset-dev.json` marker; an unmarked directory with other files is refused so foreign content is never overwritten. The marker lists the byte-sorted relative paths this tool manages: each sync writes those paths atomically, removes only paths that were managed by the previous run and are no longer in the build output, and writes the marker last as the commit record. Paths are resolved with case-preserving realpath and checked to stay inside the target; symlinked parents, symlinked managed files, and manifest entries that climb out with `..` are refused before anything is written. A build or sync failure is logged and the watch stays alive; the target keeps its last successful version until a corrected source rebuilds and re-syncs. The game reload is left to the player (F3+T). `pack dev` reports progress on stderr under `--json` and emits no envelope, because the session outlives any single result.
- Build execution runs in three stages:
  1. *Parse & Plan*: Reads the project document, recipes, resolved style, lockfile (`mc-asset.lock.json`), and source files; expands variables, resolves palettes and outlines, and validates all planned outputs in memory without writing any bytes.
  2. *Classify*: Compares each planned output against the lockfile and disk state into four judgements: `new` (not in lock, not on disk; planned for write), `own-clean` (in lock with matching output hash; skipped if input hash is unchanged, or planned for rewrite if input hash changed), `own-modified` (in lock but disk file output hash differs; user-modified conflict), and `foreign` (not in lock but file exists on disk; conflict). If any output is `own-modified` or `foreign`, the entire batch is refused with `PACK_BUILD_CONFLICT` (exit 4), writing nothing and listing all conflicting paths in `details.conflicts`.
  3. *Write*: Performs safe-output preflights across all targets (refusing symlinks, aliases, and directory collisions). Only when all targets pass, files are written atomically, and `mc-asset.lock.json` is updated atomically as the final step.
- Model and item definition steps: a `model` step writes `assets/<namespace>/models/item/<item>.json` (parent preset or custom modelSpec); an `itemDefinition` step writes `assets/<namespace>/items/<item>.json` (simple default or the select/condition/range_dispatch template). Both are planned as `kind: model` / `kind: itemDefinition` lock entries alongside texture outputs. Item definitions require resource-pack format 46.0 or higher, otherwise `RECIPE_VERSION_UNSUPPORTED` with `targetId` and the actual format; references to missing models fail with `PACK_BROKEN_REFERENCE`; in the `minecraft` namespace they require `override: true`, otherwise `RECIPE_INVALID`. A target that declares no `source` and carries only `model` / `itemDefinition` steps plans and writes those JSON documents only and plans no texture output. A target with a `source` and no `output` writes its texture to `<outputDir>/assets/<namespace>/textures/item/<target id>.png`, and every planned output path must stay below the output directory (`RECIPE_INVALID` otherwise).
- `--dry-run` stops after classification, writing no files and no lockfile, and reports the classification counts and planned outputs.
- A `style` that is a `.style.json` path resolves against the directory holding the project document, in both `pack build` and `pack check`; a `style` declared inside a recipe resolves against that recipe file's directory; builtin preset ids need no path.
- `pack catalog --vanilla <path>` lists the PNG textures under a vanilla tree containing `assets/`. Each entry reports its path, category (the first segment under `textures/`), decoded width and height, whether it is animated (a same-name `.mcmeta` sidecar or an integer aspect ratio taller than wide), and its mask family key (image size plus the SHA-256 of the opaque mask; identical keys share a family whose representative is the byte-smallest path). `--category` filters by exact match, `--page` starts at 1, `--page-size` caps at 1000 entries per page, and `--include-families` adds the family index. A tree without `assets/` or a scan above budget is `PACK_CATALOG_INVALID`.
- `pack extract --jar <path> --output-dir <dir>` copies only `assets/` entries from a caller-specified client jar. Absolute paths, `..` segments, and encrypted entries are `PACK_ARCHIVE_INVALID`, as is a damaged central directory; entry counts and decompressed bytes follow the existing resource budgets. `--force` allows overwriting and `--mkdir` creates missing parents.
- `pack check [--project <file>]` merges pack validation with per-texture style measurement. Findings group by code with counts; the fix list orders error codes first, then by descending count, then by code byte order. Each fix entry carries code, level, count, up to three sample paths, and a suggestion. The verdict fails when pack validation fails or any texture hits the color budget error, otherwise warnings stay warnings. A project `style` that cannot be read or is invalid is reported as an error finding carrying the underlying code (`STYLE_INVALID`) and fails the verdict; `pack check` does not fall back to `vanilla`.
- `pack package --output <file.zip>` writes the built pack directory as a reproducible zip: project documents, recipe directories, lock files, `manifest.json`, dot segments, and `__MACOSX` entries never ship; the zip root is `pack.mcmeta`; entries sort by UTF-8 byte order with fixed timestamps. It also writes a deterministic sidecar `manifest.json` beside the archive recording `schemaVersion`, `zipPath`, `zipAbsolutePath`, the lowercase 40-char hexadecimal `sha1` of the zip bytes, `sizeBytes`, `fileCount`, `packFormat`, `namespaces`, and `assets` symbol counts; the JSON report adds `sha1` and `manifestPath`. The same output directory packages to identical bytes and manifest SHA-1 on every run.
- `codegen <packDir> --target <java|kotlin|rust> --out <dir>` reads `assets/<namespace>/` definitions (CustomModelData from legacy `overrides` and 1.21.4+ `items/` dispatches, Item Models, Bitmap Font code points, and `sounds.json` sound events) and atomically writes one deterministic compile-time constants source file under `--out` (`--package` / `--class-name` for Java and Kotlin, `--module` for Rust; `--force` and `--mkdir` follow the standard output policy). The summary reports `target`, `outDir`, the resolved `packageName` / `moduleName` / `className`, `files`, `fileCount`, `totalBytes`, the `constants` and `symbols` counts, `diagnostics`, and `manifestPath` (when a `manifest.json` exists inside or beside `<packDir>`).
- `pack migrate <dir> --to-version <version> [--from-version <version>] [--dry-run]` upgrades a pack root in place. `--from-version` is inferred from `pack.mcmeta` when omitted; a downgrade is refused before anything is staged. Reaching resource-pack format 46.0 converts legacy `overrides` under `assets/<namespace>/models/item/**` into an `items/` definition: `{"model": {"type": "minecraft:range_dispatch", "property": "minecraft:custom_model_data", "entries": [...], "fallback": {...}}}`, where each `entries` item is `{"threshold": <integer>, "model": {"type": "minecraft:model", "model": "<id>"}}` and `fallback` uses the same model-object shape. Entries are sorted by threshold and a repeated `custom_model_data` value keeps the last override. Unlike the legacy exact match, `range_dispatch` selects the last entry whose threshold is less than or equal to the current value, so a value between two thresholds shows the lower variant and only values below the first entry reach the fallback. The migrated `overrides` are removed from the source model and `models/equipment/` definitions move to `equipment/`; `overrides` on models outside `models/item/**` stay untouched as manual work. From format 97.1 an equipment definition carrying `trim_overrides` is also reported as manual work even when neither the item nor the equipment path crosses. `pack.mcmeta` is retargeted to the pinned legacy `pack_format` below format 65.0, or to a `min_format`/`max_format` pair from 65.0 on. Every write is atomic, unknown JSON fields and the original spelling of untouched numbers survive, an unreadable JSON file is reported as `unreadable-json` and skipped without stopping the batch, and a definition that already exists, a predicate that needs a judgement call, a custom shader, or an unrecognised asset directory is reported as a `manual-action` and left untouched. `--dry-run` prints the same structured plan without writing; `--json` puts it in the success envelope.
- `pack fix <dir> [--metadata] [--naming] [--optimize] [--dry-run]` applies only repairs it can prove safe. `metadata` creates a missing root `pack.mcmeta` and requires `--minecraft-version` (`INVALID_ARGUMENT` otherwise): below format 65.0 it writes one integer `pack_format`, from 65.0 on it writes a `min_format`/`max_format` pair. `naming` lowercases a resource-location reference only when the exact lowercase file exists and the original spelling does not; a directory with the same name is not a file. `optimize` re-encodes a PNG when the pixels are unchanged and the canonical bytes are strictly smaller, and an undecodable PNG is reported as `undecodable-png` instead of stopping the batch. With no category flag, `metadata` and `naming` apply and `optimize` does not. An unreadable JSON file, or an uppercase reference with no lowercase target, becomes a `manual-action` instead of a guess. Every changed file is written atomically and unrelated files are never touched; `--dry-run` reports the plan without writing and `--json` puts it in the success envelope.
- Build error codes: `RECIPE_INVALID` (syntax, schema, unused variables, placeholder errors, unallowed namespace or missing `override`; exit 2), `RECIPE_UNSUPPORTED_VERSION` (recipe format version above supported; exit 5), `RECIPE_OUTPUT_CONFLICT` (duplicate output paths after expansion; exit 2), `RECIPE_VERSION_UNSUPPORTED` (output unsupported by target format, such as `items/` before pack format 46.0; exit 2), `RECIPE_SOURCE_MISSING` (source file or required `vanillaSource` missing; exit 4), `PACK_BUILD_CONFLICT` (output classified as own-modified or foreign; exit 4), `PACK_BROKEN_REFERENCE` (item definition references a missing model; exit 3), `PACK_LOCK_INVALID` (corrupted or unparseable lockfile; exit 4), and `PACK_LOCK_UNSUPPORTED_VERSION` (lockfile format version above supported; exit 5). Resource limits (max 4096 outputs, 256 MiB source bytes, 16M decoded pixels) trigger `RESOURCE_LIMIT_EXCEEDED` (exit 5).

- `--source <path>` saves the editable `.mcpx` text source.
- `--in-place` rewrites the input file in-place (implies force for that target).
- `build --stdin` together with `--operations -` is `ARGUMENT_CONFLICT`.
- `render --watch` watches the grid file and an `--operations <path>` file (not `--source`, which is an output). `build --watch` watches the `.mcpx` source and an `--operations <path>` file; with `--stdin` only an operations file can be watched. See [Watch Mode](#watch-mode---watch) for debounce, serialization, failure, and exit-code rules.
- For the editable `.mcpx` v1 and `.grid` grammar, canonical section order, compact/token grid rules, and error codes, see [`docs/mcpx-format.md`](mcpx-format.md).

---

### 2. Spatial & Geometric Transformations

| Command | Input | Output | Description |
|---|---|---|---|
| `transform <input>` | PNG, JPEG, WebP, `.mcpx` | PNG and/or `.mcpx` | Spatial transformations: flip, rotate, crop, pad, resize, translate. |

```text
transform <input> [--flip <h|v>] [--rotate <90|180|270>] [--crop <x,y,w,h>]
                  [--pad <l,t,r,b>] [--pad-color <hex|transparent>]
                  [--resize <WxH>] [--resize-mode <nearest|box|pixel-aware>]
                  [--translate <dx,dy>] [--selection <scope>] <file flags>
```

- Exactly **one** geometry flag allowed per invocation; combining multiple flags raises `ARGUMENT_CONFLICT`.
- `--selection` scopes operations to a selection expression: `all`, `rect:x,y,w,h`, `region:id`, `alpha[:layer]`, `color[:layer]:r,g,b,a`, `connected[:layer]:x,y`, or a JSON expression object `{"op": "union" | "intersect" | "subtract" | "invert", "operands": [...]}` (a leading `{` enters the JSON path; anything else parses as an atom). Geometry operations combined with `--selection` raise `ARGUMENT_CONFLICT`.

---

### 3. Palette, Quantization & Cleanup

| Command | Input | Output | Description |
|---|---|---|---|
| `quantize <input>` | PNG, JPEG, WebP, `.mcpx` | PNG and/or `.mcpx` | Reduces distinct colors to a target count, or maps them onto an explicit palette; reserved colors stay unchanged. |
| `cleanup <input>` | PNG, JPEG, WebP, `.mcpx` | PNG and/or `.mcpx`, or nothing with `--report` | Detects or eliminates isolated, noise, or outlier pixels; `--report` is detection only and writes no files. |
| `palette extract <image>` | PNG, JPEG, WebP, `.mcpx` | Report only | Extracts unique RGBA colors from the image. |
| `palette inspect <image>` | PNG, JPEG, WebP, `.mcpx` | Report only | Analyzes palette distribution, roles, and contrast. |
| `material list` | None | Report only | Lists available built-in material definitions. |
| `material show <name>` | None | Report only | Inspects color ramps and definitions for a material. |
| `recolor <source>` | `.mcpx`, PNG | PNG and/or `.mcpx` | Remaps colors to a built-in material palette. |
| `variant <source>` | `.mcpx`, PNG | Multi-file under `--output-dir` | Generates material variants (e.g. iron, copper, gold). |
| `style list` | None | Report only | Lists the builtin style presets. |
| `style show <style>` | None | Report only | Resolves one style (builtin id or `.style.json` path) into its full JSON. |
| `style export-palette <style>` | None | `.mcpx` palette file | Writes the palette of one family, or of every family, as `.mcpx`. |
| `style create` | None | `.style.json` file | Writes a new style document. |
| `style lint <path>` | PNG, JPEG, WebP, `.mcpx` | Report only | Measures one image against a style and reports findings. |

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
style lint <path> [--style <id|path>] [--category <name>] [--mcmeta <path>] [--frame-size <size>] [--first-frame] [--json]
style audit <paths...> [--style <id|path>] [--baseline <path>] [--mode <family|distinct>] [--max-overlap <permille>] [--first-frame] [--json]
```

- `quantize` needs exactly one of `--colors` or `--palette`: both is `ARGUMENT_CONFLICT`, neither is `INVALID_ARGUMENT`. `--palette` takes a builtin material name or an `.mcpx` path (at most 4096 colors, declared `[palette]` order, unused entries included). Each pixel maps to the nearest entry by integer squared RGBA distance; an exact tie takes the earlier entry, and hidden RGB under alpha 0 takes part.
- `--keep-color <r,g,b,a>` (repeatable) keeps that exact RGBA unchanged. With `--palette`, every kept color must be a palette entry (`INVALID_ARGUMENT`). With `--colors`, each layer counts only the distinct kept colors present in the selected pixels against the budget, then quantizes the other selected pixels with the remaining budget; with no budget left they map to the kept colors, and more kept colors than the budget is `INVALID_ARGUMENT` before any write. With `--keep-color` or `--palette`, `--selection` limits the budget and the mapping to selected pixels; pixels outside stay byte-identical.
- The palette file is read-only input: no output flag, including `--force` and `--in-place`, may overwrite it. The quantized palette can differ from the declared palette of a written `.mcpx`, which keeps the canvas palette. The `--json` result adds `palette` and `keepColors` (RGBA objects) when used; `colorCount` is the largest per-layer quantized palette size.
- `cleanup --fix <classes>`: Comma-separated list (`isolated`, `noise`, `cluster`, `fringe`, `outlier`, `hole`, `aa`). Modifying alpha-affecting classes requires `--allow-render-pass-change`.
- `palette` and `material` subcommands are read-only reports and reject file write flags (`INVALID_ARGUMENT`).
- `recolor` and `variant` accept an editable `.mcpx` source or a flat PNG. `recolor` requires either `--material <name>` or `--family <name>` (mutually exclusive: neither is `INVALID_ARGUMENT`, both is `ARGUMENT_CONFLICT`). `variant` requires at least one of `--materials <list>` or `--families <list>` (neither is `INVALID_ARGUMENT`; both coexist producing the union of both, and colliding output filenames raise `ARGUMENT_CONFLICT`). `--name-template <tmpl>` supports `{stem}` and `{name}` (defaulting to `{stem}_{name}`). On the existing material path, PNG pixels map by integer luminance bands (<96 shadow, 96–159 base, ≥160 highlight) onto the target material palette. On the palette family path (`--family` / `--families`, using `--style` or defaulting to `vanilla`), role-aware sources map roles directly to the family roles (`outline`, `shadow`, `dark`, `base`, `light`, `highlight`) while `accent` and `custom` follow the six integer luminance bands; flat PNG sources map by the six bands (<43 outline, 43–85 shadow, 86–127 dark, 128–170 base, 171–213 light, ≥214 highlight); outline pixels (adjacent to transparency or canvas boundary) are forced to the target family's `outline` color; fully transparent pixels (alpha 0) stay byte-identical including hidden RGB; translucent pixels are forced to fully opaque ramp colors. `--region` limits the write to that region's mask (outside pixels stay byte-identical, and a missing region raises `REGION_NOT_FOUND`); `--selection` scopes the write-back, restoring unselected pixels verbatim. JPEG and WebP are still refused (`INVALID_ARGUMENT`). Each variant starts from the pristine source; inputs are never modified; file targets are preflighted as one union before the first byte lands.
- `style` carries four builtin presets — `vanilla`, `soft`, `fairy-flat`, `dark-frame` — each with twelve families (`iron`, `gold`, `diamond`, `netherite`, `copper`, `wood`, `stone`, `emerald`, `amethyst`, `redstone`, `lapis`, `quartz`) and six roles per family (`outline`, `shadow`, `dark`, `base`, `light`, `highlight`), plus outline, light, level, highlight, dither, and animation rules. A style source is a builtin id or a `.style.json` path; a custom document inherits one source through `extends` (at most eight levels) and overrides single fields, whole families, or per-category limits.
- `style list` and `style show` report only and write nothing. `style show` prints the resolved document: `formatVersion`, `id`, `name`, `description`, `palettes`, `outline`, `light`, `limits`, `highlight`, `dither`, `animation`, `categoryOverrides`, and the `extendsChain` it walked from the requested source down to the base.
- `style export-palette --family <id|all> --output <file.mcpx>` writes a palette document: one row per family and one column per role, `[palette]` in family-then-role order with `.` first as `#00000000`, and `kind = palette`. The result is accepted directly by `quantize --palette` and `generate --palette`. A family the style does not resolve is `STYLE_FAMILY_NOT_FOUND`; without `--output` the command is `OUTPUT_REQUIRED`.
- `style create` writes `{formatVersion, id, name, extends}` (`extends` defaults to `vanilla`) after the document validates, then writes through the shared output guard: the target must end in `.style.json`, an existing file needs `--force`, a missing parent needs `--mkdir`, and a target may not be the style it extends. The tool never rewrites a style file it did not create; no other command writes one.
- `style lint <path>` measures one image and compares it against a style (default `vanilla`). It reports `metrics` (opaque pixels, distinct colors, level count, dynamic range, TL-BR light direction, cross-axis light direction (`crossAxisLightPermille`), coverage, smallest margin, inside-outline pixels, outline gap and hue offset, hue bins, highlight pixels and ratio, buffer ratio, dither permille, main axis with its second moments, and `firstFrameOnly`), then `findings`. Every finding carries `code`, `level`, `measured`, `threshold`, `message`, and `suggestion`. All findings are warnings except `STYLE_COLOR_BUDGET`, the only code that can turn the run into a failure; the verdict is `pass`, `warnings`, or `fail`, and a `fail` verdict exits 3 like a failing validation. A metric with nothing to compare produces no finding and a `skipped` entry (`no-opaque-pixels`, `animation-first-frame-only`). `--category` applies that category's threshold overrides; without it the category-scoped rules (such as the main-axis angle check) stay quiet. Without `--mcmeta` or `--frame-size` an animation strip is measured as its first frame and says so through `firstFrameOnly`. With `--mcmeta <path>` (explicit, never derived) or `--frame-size <N|WxH>`, every frame is measured in turn and the report carries the frame size and per-frame results; `--first-frame` measures only the leading frame of the strip. `STYLE_HIGHLIGHT_COUNT.maxPixels` scales with the canvas area, so a larger canvas allows proportionally more highlight pixels instead of flagging a correctly drawn big sprite.
- `style audit <paths...>` compares a texture group of 2 to 256 inputs against one baseline (explicit `--baseline`, or the first input). It reports per-texture sizes, every pair's mask overlap and palette overlap in permille, and the group minima. A size mismatch is `STYLE_FAMILY_SIZE_DRIFT`, the lowest mask overlap below 800 permille is `STYLE_FAMILY_SILHOUETTE_DRIFT`, and the lowest palette overlap below 500 permille is `STYLE_FAMILY_PALETTE_DRIFT`. Outputs follow input order. With `--mode distinct` the audit instead hunts duplicate silhouettes: every pair's silhouette IoU permille is reported and any pair at or above `--max-overlap` (1–1000, default 950) is `STYLE_DUPLICATE_SILHOUETTE`. `--first-frame` compares only the leading square frame of animation strips.
- `preview contact-sheet` lays inputs out in row-major order: each cell holds one image scaled by the nearest integer plus a label band below it. The band is 8 pixels tall (scaled with the image) and uses the original 5x7 pixel font, one 6-pixel advance per character; the text is the file stem, truncated with an ellipsis when too wide, and characters the font lacks render as `?` with a `labelFallbacks` count. The background is `dark` (`#373737` sheet, `#C6C6C6` text) or `light` (swapped). `pairMode: sequential` places two inputs side by side in one cell. Every page stays within 1024x1024; overflow paginates in input order, and multi-page output requires `{page}` in the output path (`INVALID_ARGUMENT` otherwise). One input still lays a single cell; zero inputs are `INVALID_ARGUMENT`. `contact-sheet` is the mode keyword in the input position and takes no input path; it may be combined with `--scale <N>` (nearest-neighbour integer 1–16, applied to every cell and the label band), which is the one mode `--scale` pairs with, while `--ascii`, `--palette-map`, and `--nine-slice` still conflict (`ARGUMENT_CONFLICT`).
- A style file is read in strict mode: an unknown field, a value outside its enumeration, or a color that is not `#RRGGBB` is `STYLE_INVALID` naming the field path (for example `palettes.stone.base: expected #RRGGBB, got "#12345"`). A file that cannot be read or parsed, a `formatVersion` above the supported one (`STYLE_UNSUPPORTED_VERSION`), an `extends` cycle (`STYLE_INHERITANCE_CYCLE`), an id that reuses a builtin name, and an unknown builtin id (`STYLE_NOT_FOUND`) each carry the document path, the field path, and the chain.

---

### 4. Pixel Art Pipeline

| Command | Input | Output | Description |
|---|---|---|---|
| `pixelize <image>` | PNG, JPEG, WebP | PNG and/or `.mcpx` | Deterministic 11-stage raster-to-pixel-art pipeline, with optional tolerance background keying and an explicit color budget. |

```text
pixelize <image> --size <N|WxH> [--preset <item|block|gui|particle|generic>]
                  [--key-background <auto|#RRGGBB>] [--key-tolerance <0..64>] [--colors <N>] <file flags>
```

- Target `--size` is required (standard Minecraft squares: 16, 32, 64, 128, or custom `WxH`).
- Preset sets the color budget, cleanup heuristics, and which pipeline stages run for an asset role. The `item` preset enables the crop, background, subject, edge, and cluster stages; all other presets keep their existing output byte-identical. The input is a single raster (never `.mcpx`); the five stages run over that one layer.
- `--key-background <auto|#RRGGBB>` keys out a background by tolerance instead of the preset backdrop rule: `auto` samples the opaque outer ring, `#RRGGBB` names the key colour, and `--key-tolerance <0..64>` (default 16, Chebyshev distance) widens or narrows the match. Key-removal candidates become transparent even when a near-tolerance gradient survives in the reference.
- `--colors <N>` overrides the preset color budget with an explicit quantize budget (1–4096); omitted it keeps the preset budget. The budget never crosses the preset's cleanup heuristics; it only changes how many colours the final quantize may keep.

---

### 5. Procedural Generation, Tiles & Previews

| Command | Input | Output | Description |
|---|---|---|---|
| `tile <input>` | PNG, JPEG, WebP, `.mcpx` | Report only, or PNG | Seam analysis, edge repetition analysis, or tile fix/preview. |
| `generate <pattern>` | None | PNG and/or `.mcpx` | Deterministic procedural texture generator. |
| `preview <input>` | PNG, JPEG, WebP, `.mcpx` | Report only, or PNG | ASCII preview, palette map, 9-slice guide, nearest upscale, contact sheet, block/inventory context, or a side-by-side reference comparison. |
| `gui-scale <input>` | PNG, JPEG, WebP, `.mcpx` | PNG | Scales a GUI sprite to an explicit target size with the mcmeta stretch/tile/nine_slice mapping. |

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

- `generate` supports deterministic patterns (`noise`, `clustered-noise`, `stripes`, `checker`, `gradient`, `brick`, `spots`, `veins`, `cracks`, `grain`) seeded via `--seed` (integer 0–4294967295).
- `preview` requires exactly one mode flag:
  - `--ascii`: Outputs `.grid`-compatible plain ASCII text representation.
  - `--palette-map`: Emits JSON palette indexing.
  - `--scale <N>`: Nearest-neighbor upscale PNG output.
  - `--nine-slice`: Evaluates GUI 9-slice borders from `.mcmeta` with visual guides.
  - `--context <block|inventory>`: Synthesizes a scene around the input sprite. `block` tiles the sprite as the centre cell of a 3x3 ring; `--neighbor <path>` supplies ring images in row-major order (north-west, north, north-east, west, east, south-west, south, south-east) and may repeat up to eight times, with unfilled cells taken from `--context-backfill`. The eight images fill the north-west, north, north-east, west, east, south-west, south, and south-east cells of the 3x3 grid in that order; the centre cell is always the input sprite. `inventory` draws the sprite inside a beveled 18x18 slot with a 16x16 inner cell, and refuses `--neighbor` as `ARGUMENT_CONFLICT`. `--context-backfill` accepts `gray` (flat `#808080`, the default) or `procedural` (2x2 cells of two gray tones from the frozen xorshift32 stream); `--seed` (unsigned 32-bit integer, default 0) keys that stream. `--view-scale` (integer 1 to 16, default 1) scales the whole PNG with nearest-neighbor sampling. The JSON result reports `mode` as `context-block` or `context-inventory` plus `context` with the backfill, seed, scale, target size, each ring slot's source, and the slot dimensions for `inventory`.
  - `--compare-with <reference.png>`: Builds three side-by-side panels — the reference, the input sprite, and a difference marker (red for a pixel whose RGBA differs, `#404040` otherwise) — separated by one scaled column. A candidate of a different size is nearest-sampled to the reference size before comparison. Comparison metrics and the difference marker read raw RGBA without compositing, so a translucent pixel keeps its colour and alpha: comparing an image with itself reports `differing: 0` and matching color counts, and an alpha-only change counts as one differing pixel. The displayed candidate panel keeps its composited bytes. `--neighbor`, `--context-backfill`, and `--seed` are refused with `ARGUMENT_CONFLICT` in this mode instead of being ignored. The JSON result reports distinct RGBA `colorCount` for both images, integer luminance `mean` (fixed three decimals) and `contrast` (dynamic range `max - min`) for visible pixels, and `pixelDiff` with `total`, `differing`, `ratio` (fixed six decimals), `maxChannelDelta`, and `meanChannelDelta` (fixed three decimals). The reference is supplied by the caller; no reference image is bundled with the tool.
- `gui-scale` maps a GUI sprite to an explicit target size with the `.mcmeta` `gui.scaling` stretch/tile/nine_slice rules:
  - `--mcmeta` is an explicit path and is never derived from a same-named sibling; omitting it means `stretch`.
  - Output is PNG only.
  - Illegal nine_slice borders are `INVALID_MCMETA` (exit 2).
  - When the target predates `stretch_inner` (resource-pack format 42) and the field is true, it is ignored with a `STRETCH_INNER_IGNORED` warning.
  - The existing `preview --nine-slice` stays a guide preview; the two are separate entries.

---

### 6. Animation & Sprite Sheets

| Command | Input | Output | Description |
|---|---|---|---|
| `animate pack` | Frames directory (`.mcpx`) | PNG sprite sheet | Combines individual frames into a sprite sheet. |
| `animate sweep <image>` | PNG still image | Vertical sprite sheet PNG (plus an optional `.mcmeta`) | Sweeps a highlight band across one still image, frame 0 being the untouched source. |
| `animate unpack <sheet>` | PNG sprite sheet | Frames directory (`.mcpx`, or one PNG per frame with `--format png`) | Slices an animation sheet into individual frames. |
| `animate reorder` | Frames directory | Frames directory | Re-sequences animation frames according to index list. |
| `animate resize` | Frames directory | Frames directory | Rescales all frames in an animation set. |
| `animate validate` | Frames directory, or a sheet PNG with `--mcmeta`, or `--mcmetas` timelines | Report only | Validates frame dimensions, playback-sequence indices, and per-step times against `.mcmeta`; `--deltas` reports adjacent frame changes and the loop seam, `--mcmetas` reports the shared LCM cycle; repeated or partial playback sequences are legal. |
| `animate build` | Explicit `.grid` files (`--grids`) or a frames directory (`--frames-dir`) | Vertical sheet PNG, its `.mcmeta`, and an optional APNG (`--output-apng`) | Builds a complete animation asset in one step: packs the frames, generates the timeline document, and optionally writes a playable APNG preview. |
| `animate preview` | Frames directory, or a sheet PNG with `--mcmeta` (`--format apng` writes a playable APNG) | Report or ASCII preview, plus the sheet PNG with `--output`, or APNG bytes | Previews an animation sequence; a sheet plus its `.mcmeta` renders straight to APNG. |
| `mcmeta animation` | PNG sprite sheet (one column or horizontal row, `.mcpx` not accepted) | `.mcmeta` text (`.json` not accepted) | Generates the `animation` section from PNG dimensions, or expands a timeline preset into `frames`. The PNG is only read. |
| `mcmeta gui` | PNG design sprite | `.mcmeta` text (`.json` not accepted) | Generates `gui.scaling` with its design dimensions. The PNG is only read. |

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

- `animate sweep` writes one vertical sheet whose frame 0 is the untouched source and whose later frames carry the band further along its axis. `--angle` takes 45, 90, 135, or 180 and refuses every other angle; the band coordinate is `x - y` at 135, `x + y` at 45, `x` at 90, and `y` at 180, and it advances two coordinate units per frame on the two diagonals and one on the straight angles. `--width` is the band width in pixels (1 to 8), `--color` one opaque `#RRGGBB`, and `--frames` the number of frames including frame 0 (1 to 64). Only fully opaque source pixels are repainted, so the silhouette, the alpha plane, and every hidden colour under alpha 0 stay byte-identical across the whole sheet. `--style` names a builtin preset id or a `.style.json` file (default `vanilla`) and supplies the animation defaults; a flag overrides exactly one of them. `--output-mcmeta` writes the companion document, whose `frames` follow the resolved style's timeline preset. One of `--output` or `--stdout` is required.
- `--preset` on `mcmeta animation` expands a named timeline into `frames` instead of taking an explicit list: `hold-and-sweep` rests frame 0 for `--hold-ticks` (default 100) and then plays forward, `ping-pong` plays forward and back without repeating either end, and `pulse` rests both ends for `--hold-ticks` on the way out and back. `--preset` and `--frames` are exclusive (`ARGUMENT_CONFLICT`), a sheet of one or two frames expands without repeating an end, and plain entries stay bare indices so `--frametime` applies to them.
- `animate unpack --format png` writes one PNG per frame under `--output-dir`; the default stays `.mcpx` and every other value is `INVALID_ARGUMENT`. Frame names keep the historical zero padding (`frame_0.png` … `frame_9.png`). `animate preview --output <png>` writes the sheet image in exactly the layout the report describes; without `--output` nothing is written and the report is unchanged.
- `animate preview --format apng` writes a playable APNG instead of the static sheet. It needs no `--layout` or `--columns` and packs no static sheet; `--layout` stays required for the default sheet and for `--ascii`, and combining `--ascii` with `--format apng` is `ARGUMENT_CONFLICT`. Without `--output` the APNG bytes go to stdout; the default `--format sheet`, `--ascii`, and every existing report field and byte stay unchanged. `--scale <N>` is an integer from 1 to 16 (default 1) applied with nearest-neighbour sampling, and the scaled edges must still fit the existing 4096-pixel canvas limit. An explicit `--mcmeta <path>` supplies `animation.frametime` (in Minecraft ticks, converted to an exact fraction at 20 ticks per second), the `frames` playback order, and `interpolate`; without it every frame plays for one tick in file order. With interpolation an entry of N ticks shows its own frame for one tick followed by N-1 integer linearly blended frames toward the next entry, each lasting one tick, so the entry still plays for exactly N ticks. Each `apng[]` entry keeps the entry's original tick count in `timeTicks` and its emitted frame delay in `delayNum` / `delayDen`. The APNG report adds `format`, `scale`, `apngWidth`, `apngHeight`, `apngFrameCount`, and one `apng[]` entry per emitted frame with its source index, optional blend target, blend step, tick count, and reduced delay; it has no sheet layout or sheet dimension fields. No timestamps or external encoders are used, so identical inputs produce byte-identical APNG files on Bun and Node.

---

### 7. Inspection, Validation & Pack Verification

| Command | Input | Output | Description |
|---|---|---|---|
| `analyze <image>` | PNG, JPEG, WebP | Report only | Structural and color metrics (predicted classification). |
| `inspect <input>` | PNG, JPEG, WebP, `.mcpx` | Report only (plus PNG bytes in `--json` view) | Frozen structure report or composited view (read-only). |
| `validate <asset>` | Asset file (PNG) | Report only (exit 3 on defect) | Validates single asset texture and optional `.mcmeta`. |
| `validate-pack <path>` | Resource Pack root directory | Report only (exit 3 on defect) | Full scan of resource pack integrity, namespaces, models, textures, and atlases. |
| `compare <before> <after>` | Two same-size PNGs | Report only, or diagnostic PNG (`--output`, `--stdout`) | Compares two same-size PNGs and reports raw RGBA and visible difference pixel counts and bounds. |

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

- Validation exit behavior: Exit 0 on pass; Exit 3 (`VALIDATION_FAILED`) when validation checks fail; Exit 2 on invocation syntax error; Exit 4 on filesystem error.
- Version targeting: `--minecraft-version` accepts release versions `1.19.3` through `26.3` (for example `1.19.3`, `1.21.4`, `26.3`; each release maps to its resource-pack format); `--resource-pack-version` accepts `N` or `N.M` (e.g. `84`, `97.1`) and normalizes to `major.minor`. The two flags are mutually exclusive, and omitting both keeps engine defaults.
- Version echo: human reports print `target: minecraft <v> / resource-pack <f>`, `target: resource-pack <f>`, or `target: default (engine defaults)`; `--json` carries `version: { minecraftVersion?, resourcePackVersion? }` with normalized dotted strings.
- Color budget: `--min-colors <N>` / `--max-colors <N>` (positive integers; both set with min above max is an argument error) add opaque-colour budget checks to `validate` — below the minimum is `COLOR_BUDGET_UNDER`, above the maximum is `COLOR_BUDGET_OVER`, each failing the verdict. Omitting a bound keeps the frozen verdict for that side.
- Animation cycle: with `--mcmeta`, the `animation` section reports `cycleTicks`, `cycleMs` (50 ms per tick) and `loopClosed`; a playback sequence whose last frame differs from its first is `ANIMATION_LOOP_NOT_CLOSED` (a warning that never fails the verdict by itself).
- No-flag resolution: `validate-pack` without a version flag reads the root `pack.mcmeta` for `pack.max_format`, then `pack.min_format`, then legacy `pack.pack_format` (integer, `[major, minor]` array, or dotted string, normalized to `major.minor`); the resolved target prints as `pack.mcmeta resource-pack <f>`. `supported_formats` is ignored for targeting, and with no usable value the scan warns once (`PACK_VERSION_UNDETERMINED`) and applies no default.
- `pack.mcmeta` structure: `validate-pack` checks the parsed root `pack.mcmeta` against game behavior. `PACK_MCMETA_INVALID` (error, fails the scan) covers what the game refuses to load: a missing `pack` section or `pack.description`, half a `min_format` / `max_format` range, negative or inverted bounds, a `supported_formats` field that disagrees with the declared range (including its presence at `min_format` 65 or later), a retained legacy `pack_format` outside the declared majors, an overlay directory name outside `[-_a-zA-Z0-9.]`, and an overlay `formats` field that contradicts the old-format rule (required on every entry when any entry reaches below 65, forbidden when none does). `PACK_MCMETA_SUSPICIOUS` (warning, never fails the scan by itself) covers what loads but looks wrong: an overlay directory the pack root does not hold, an overlay entry with no version field at all, and a scan target outside the declared range. Values the game accepts are never accused: a `max_format` beyond every known version, and anything outside the accepted syntax, which the scan leaves alone because it only reports defects it can prove.
- Overlay coverage: overlays whose declared ranges cover the scan target are merged over the base pack in declaration order, with later entries winning. An overlay outside the range contributes nothing. A declared directory the pack root does not hold warns without a skip.
- `--vanilla`: caller-provided vanilla resource tree (pack-root shape, including `assets/`). Once provided, `minecraft`-namespace references are confirmed against that tree; without it they report a `PACK_UNRESOLVED_EXTERNAL` warning and a coverage entry instead of a missing-asset error.
- `--dependency`: dependency pack roots, repeatable; the first occurrence has the highest priority.
- Coverage: `validate` and `validate-pack` reports carry `coverage: {status, skipped}`; `partial` means some checks were skipped (for example `vanilla-not-provided`, `unsupported-source-type`, `unsupported-regex`, `unknown-node-type`, `renderer-fields-not-interpreted`, `version-undetermined`, `model-documents-not-loaded`, `resource-type-not-interpreted: <type>`, `trim-overrides-not-interpreted`, `particle-atlas-customized`, `internal-reference`, `pattern-reference`, `provider-not-interpreted`, `version-not-determined`, `feature-version-unknown`, `feature-not-in-version`, `unexpected-shape`, `gui-atlas-customized`), each skip with `kind` / `reason` / `target`. Every skip is also reported as a `PACK_COVERAGE_SKIPPED` warning. Coverage never changes the exit code or the verdict by itself (pass stays 0, fail stays 3). Texture-variable resolution reads the current pack's model documents only; a variable that leaves them is reported as `model-documents-not-loaded` coverage instead of being resolved across dependency or vanilla packs. Under `assets/<namespace>/` the scan reads `textures`, `models`, `blockstates`, `items`, `atlases`, `equipment`, `particles`, `font`, `post_effect`, and `waypoint_style`, plus namespace-level `sounds.json`; `lang` and `sounds` are inert; other top-level types such as `shaders` are uninterpreted and make coverage `partial` with one `uninterpreted-resource` skip (`resource-type-not-interpreted: <type>`) and one warning per type. Equipment `layers.<layerType>[].texture` resolves to `textures/entity/equipment/<layerType>/<path>.png` (`models/equipment/` counts as equipment definitions only at pack format 42.0; `equipment/` is read at 46.0 and later); particle `textures[]` resolves to `textures/particle/<path>.png`; font `bitmap.file` resolves under `textures/`, `reference.id` to another `font/*.json` (read at pack format 15.0 and later), and `ttf.file` under `font/`. On a pack format below 46.0 where item definitions are unavailable, legacy model `overrides[].model` entries are resolved and a miss is a `PACK_BROKEN_REFERENCE` error; at 46.0 and later they are left untouched. Limits: a customized particle atlas (`atlases/particles.json` in the pack or a dependency) turns particle misses into skips; `trim_overrides` is skipped on older formats; the font `reference` 15.0 boundary and the particle `#` internal-reference rule are unconfirmed inferences; the earliest format of the three types is unconfirmed, so an old but known format can still report errors; unread resource types report `partial` coverage; nothing is verified by loading it in the game client.
- Texture references: dots in model texture IDs remain part of the name (`item/foo.v2` resolves to `textures/item/foo.v2.png`); an explicit trailing `.png` remains compatible. Font `bitmap.file` is an explicit file path and is used unchanged. Invalid equipment, particle, and font resource locations retain `PACK_WRONG_PATH`, `PACK_NAMESPACE_PROBLEM`, `PACK_INVALID_FILENAME`, or `PACK_CASE_MISMATCH` instead of `PACK_BROKEN_REFERENCE`; empty strings keep `PACK_BROKEN_REFERENCE`. Determined missing files and unexpected-shape skips keep their existing codes.
- Ignored system artifacts: OS metadata files and archive mirrors (`.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*` AppleDouble files, and `__MACOSX` directories) under `assets/` are silently ignored during pack scanning and produce no findings, skips, or verdict changes.
- Uninterpreted resource directories: files inside uninterpreted top-level resource type directories (`assets/<namespace>/<type>/...`) skip all per-file checks (filename, JSON syntax, image decoding, and misplaced-file checks); each distinct (namespace, type) pair keeps exactly one `uninterpreted-resource` coverage skip and one `PACK_COVERAGE_SKIPPED` warning. Files directly under a namespace directory, namespace-level problems at the `assets/` root, and misplaced files inside interpreted types (such as `models/`) still report as before with their original codes and severity levels.
- Vanilla texture overrides: when `--vanilla` is supplied and the vanilla tree holds a texture at an identical relative path, that texture override no longer triggers `PACK_ORPHAN_TEXTURE`; without `--vanilla`, and for custom textures absent from the vanilla tree, the warning stays.
- Template models and texture variables: a texture variable that cannot be resolved across its full parent chain still reports a `PACK_BROKEN_REFERENCE` error when the model is used directly as a final model by `blockstates` or `items` definitions. Template models used solely as parent models produce no finding when a descendant child model supplies that variable in its `textures` mapping. Models not referenced by any definition or child model that contain unresolved variables, as well as single-file `model validate` and `model inspect` invocations where child models cannot be determined, report a `PACK_UNRESOLVED_VARIABLE` warning (exit 0, does not affect the scan verdict). When `--vanilla` is provided, models referenced by vanilla `blockstates` or `items` definitions also count as final models.
- Atlas runtime-generated textures: when a model texture reference has no corresponding file but can be generated at runtime by `paletted_permutations` entries in pack or vanilla atlases, it no longer triggers `PACK_MISSING_TEXTURE`. When no atlas can generate the referenced texture, the existing code and defect level are maintained; when atlas information is unavailable, existing behavior is preserved.
- `inspect` is read-only and takes no file flags (`INVALID_ARGUMENT`): `--mode structure` (default) reports layers (id, name, index, raw-alpha bounds, area, visibility, opacity, blend mode, raw RGBA color usage with hidden alpha-zero colors and stable top-16 truncation), regions (id, name, index, bounds, area only), and overlaps (layer box intersections plus real region-mask intersections); `--mode view` renders the composited pixels with `--crop <scope>` (a selection expression; an empty match is `EMPTY_SELECTION`) and `--scale <N>` (integer 1–16, nearest; default 1), returning the six-key metadata (`mode`, `sourceDimensions`, `crop`, `scale`, `outputDimensions`, `colorFormat`) plus `pngBase64` under `--json`. The long-edge auto-scale (a pre-scale long edge below 128 scales up toward 128, capped at 16) applies to the `apply_asset_operations` `feedback` images only, never to `inspect view`. Outputs beyond the 1024px edge are `RESOURCE_LIMIT_EXCEEDED` with a crop hint instead of a silent downscale. `--mode symmetry` reports the opaque-mask symmetry permille for `--axis <anti-diagonal|diagonal|vertical|horizontal|radial>` (default `vertical`); `--first-frame` measures only the leading square frame of an animation strip, and `--axis`/`--first-frame` are refused outside symmetry mode. Do not confuse top-level `inspect` with `palette inspect` (palette characteristics).

---

### 8. Model Context Protocol (MCP) Server

```text
mc-asset mcp [--toolsets <list>]...
```

Runs the native Model Context Protocol (MCP) stdio server for LLM agent integration. Provides native tools without subprocess spawning. `--toolsets` is repeatable and comma-separated; valid groups are `core`, `textures`, `models`, and `pack`, with `all` (the default when the flag is absent) loading every group. Values are deduplicated in first-seen order and the initialize instructions report the loaded groups. For example, `mc-asset mcp --toolsets core,pack` registers only those two groups, cutting the `tools/list` context cost; tool names, schemas, and handler behavior do not change. An unknown or empty group raises `INVALID_ARGUMENT` (exit 2) with the supported list before the stdio server starts, and `--json` uses the standard error envelope. The default `all` surface lists:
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

#### 8.1. Client configuration snippets

```text
mc-asset mcp config <claude-code|claude-desktop|cursor|opencode> [--json]
```

Prints a deterministic, copy-paste MCP client snippet to stdout, with no file
writes and no environment or home-directory reads. Every snippet launches the
local server with the command `mc-asset` and the argument `mcp`, so no working
directory or machine-specific path is embedded. The supported names match the
four clients in the README Configuration section: `claude-code`,
`claude-desktop`, `cursor`, and `opencode`.

With `--json`, stdout carries the standard success envelope
`{"success":true,"result":{"client":"…","snippet":"…"}}`. An unknown client
raises `INVALID_ARGUMENT` (exit 2): the `--json` error envelope has
`error.details.client` and `error.details.supported` with the full client list,
and no snippet bytes are emitted on either channel.

The snippet shape per client:

- `claude-code`: the `claude mcp add mc-asset -- mc-asset mcp` shell command.
- `claude-desktop` and `cursor`: a `mcpServers` JSON entry with
  `"command": "mc-asset"` and `"args": ["mcp"]`.
- `opencode`: an `mcp` entry with `"type": "local"` and
  `"command": ["mc-asset", "mcp"]`.

---

### 9. PNG Optimization & Java Models

| Command | Input | Output | Description |
|---|---|---|---|
| `optimize <input...>` | One to 256 explicit PNG files | PNG files at explicit new paths, or a report only (`--dry-run`) | Lossless re-encoding into the smallest exact encoding, or the source bytes kept when nothing smaller exists. |
| `optimize --input-dir <dir>` | Directory containing PNG files (up to 4096 PNGs, `--recursive`) | Preserved relative directory structure under `--output-dir`, or a report only (`--dry-run`) | Scans PNGs in UTF-8 byte order, enforces budget limits (256 MiB source, 16,777,216 decoded pixels), and losslessly re-encodes each file. |
| `model inspect <file>` | Java block/item model JSON | Report only | Describes parent, textures, elements, display transforms, and resolved references. |
| `model validate <file>` | Java block/item model JSON | Report only (exit 3 on defect) | Checks structure, UV, rotation, display transforms, and reference validity. |
| `model create` | A model description (`--spec`) | Model JSON | Builds a model document from an explicit description. |
| `model apply <file>` | Model JSON plus typed operations (`--operations`) | Model JSON | Applies all operations or none, then writes a new document. |
| `model export <file>` | Model JSON, optional binding (`--binding`) | Model JSON, item definition, blockstate | Places a model in a pack and generates the item definition and blockstate next to it. |
| `model preview <file>` | Java block/item model JSON | Diagnostic PNG | Renders three orthographic views or one isometric view. |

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

- `optimize` input: either explicit PNG paths (1 to 256 files; no globs, no directories) or `--input-dir <dir>` (`[--recursive]`, up to 4096 PNGs). Providing both raises `ARGUMENT_CONFLICT`; providing neither raises `INVALID_ARGUMENT`. `--recursive` without `--input-dir` raises `ARGUMENT_CONFLICT`.
- In explicit path mode, files are detected from the PNG signature; non-PNG files raise `UNSUPPORTED_IMAGE_FORMAT`. Duplicates or basename collisions under `--output-dir` raise `ARGUMENT_CONFLICT`.
- In directory mode (`--input-dir`):
  - Traverses directory entries in strict UTF-8 byte order of relative paths and preserves the relative directory structure under `--output-dir`. Missing intermediate output directories require `--mkdir`.
  - Symbolic links are never followed: any symlink in the scan scope or a symlinked input root raises `FILESYSTEM_ERROR` (`symlink-not-supported`).
  - Source and output directories must be disjoint: they cannot be aliases (including case-folding aliases) and cannot contain each other; violations raise `ARGUMENT_CONFLICT`.
  - Resource budgets are enforced before writing: at most 4096 PNG files, at most 256 MiB (268,435,456 bytes) total source size, at most 16,777,216 total decoded pixels, and per-file size limits. Exceeding any budget raises `RESOURCE_LIMIT_EXCEEDED` without automatic batching.
  - Regular non-PNG files (such as `.mcmeta`, `.txt`, `.json`) are skipped and never copied or modified; a directory with no PNG files raises `INVALID_ARGUMENT`.
  - Directory mode accepts only `--output-dir` or `--dry-run`; single-file outputs (`--output`) and `--stdout` are refused with `ARGUMENT_CONFLICT`.
  - Under `--dry-run`, no directory is created, no file is written, and non-PNG files (`.mcmeta` etc.) are never touched; the report returns computed results for every PNG.
- `optimize` output: for explicit inputs, exactly one of `--output` (a single input), `--output-dir` (each input written as `<dir>/<input name>`), `--stdout` (a single input), or `--dry-run` (computes the report, writes nothing). None raises `OUTPUT_REQUIRED`; more than one raises `ARGUMENT_CONFLICT`. There is no `--in-place`: inputs are never rewritten.
- `--mode auto` (default) picks the smallest encoding that holds the pixels exactly, or keeps the source bytes; a named mode forces that encoding and raises `OPTIMIZE_MODE_NOT_EXACT` (exit 5) when it cannot hold the pixels exactly. `--ancillary preserve` (default) copies metadata chunks and refuses sources whose chunks depend on the color layout; `strip` drops every ancillary chunk and lists what it dropped.
- `optimize` phases: every output path is preflighted together first, then every input is computed in memory, then files are written. If any input fails to compute, nothing is written and the error `details` list `processed` and `notProcessed`. If a write fails midway, files already written stay (multi-file writes are atomic per file, not a transaction), and `details` list `completed`, `failedTarget`, and `notStarted`. A file that cannot be made smaller (`unchanged`) is still written with the source bytes, except under `--dry-run`.
- Human output is one line per file: `ok optimize input=<p> output=<p|-> status=<s> source=<bytes> result=<bytes> mode=<mode>`; warnings follow as `warning [CODE] message`. `--json` carries the same result with per-file `candidates`, `preservedChunks`, `strippedChunks`, and `totals`.
- `model inspect` and `model validate` are read-only and take no output flags. `inspect` always exits 0; `validate` exits 3 when the verdict is `fail`. With `--pack`, `<file>` must sit under `<pack>/assets/<namespace>/models/` and the version comes from `pack.mcmeta` when no version flag is given (no usable value means the version is undetermined and no default is applied).
- `model create` / `model apply` read their JSON from a file or `-` (stdin; at most one `-` per command) and need exactly one of `--output` or `--stdout`. They check the document itself and refuse `--pack`, `--vanilla`, and `--dependency`. Model support covers cuboid `elements` only.
- `model export` needs at least one of `--output`, `--item-output`, `--blockstate-output`. `--item-output` needs `binding.item` (and the reverse), and `--blockstate-output` needs `binding.blockstate`. `binding.item` needs an explicit version at pack format 46.0 or later, otherwise `MODEL_UNSUPPORTED_VERSION` (exit 5). `--pack` adds layout and boundary checks. `--force` never applies to `--item-output` or `--blockstate-output`, which are never overwritten.
- `model preview` defaults to three panels (`front`, `right`, `top`), each `--size` pixels (64, 128, or 256; default 64). `--view isometric` selects one panel; `--view-direction` selects `south-east` (default), `south-west`, `north-west`, or `north-east` and requires the isometric view. The default PNG is `size * 3` by `size`: front shows the north face, right the east face, and top the up face with north at the top. Parent chains and texture variables use the existing resolution context. The renderer supports rotated elements and translucent faces. Missing textures use a checkerboard and raise a warning; skipped or clipped content appears in the report. Exactly one of `--output` or `--stdout` is required (`OUTPUT_REQUIRED` or `ARGUMENT_CONFLICT` otherwise); an unsupported size is `INVALID_ARGUMENT`. The model and textures are read-only.
- `--display` selects `gui`, `firstperson_righthand`, `thirdperson_righthand`, `head`, `ground`, or `fixed` and cannot be combined with `--view`. `--lighting` applies fixed face-shading factors; `gui_light: front` is flat. `--tint <#RRGGBB>` colors every face with a `tintindex`, while `--tints <json>` maps indices to colors; these two options are exclusive. The report lists effects it could not apply, including GUI shader lighting. Preview appearance, lighting, and in-game behavior have not been verified in a Minecraft client.
- Shared write protection (`optimize` and `model`): every target is checked before the first byte is written. Outputs that alias an input or another output, directory targets, symlink targets (dangling ones included, even with `--force`), symlinked parent directories, and paths outside `--pack` for `model export` are refused. Existing files raise `OUTPUT_EXISTS` unless `--force` applies. Each file is still committed by an atomic rename.
- `model preview --watch` watches the model JSON plus the `--pack`, `--vanilla`, and each `--dependency` root; `--texture` is refused by preview and is not watched. See [Watch Mode](#watch-mode---watch) for debounce, serialization, failure, and exit-code rules.
- Reports verify structure and reference validity only. Nothing renders a model in the game client, so appearance, lighting, and in-game behavior are not verified. `model preview` is a diagnostic view, not a game renderer.

---

### 10. Entity textures, equipment, fonts and particles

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

### 13. Agent skills (`skills install`)

```text
skills install --target <claude|agents|agent|opencode|gemini|all> [--scope <project|user>] [--dir <path>] [--force] [--json]
```

Copies the bundled `mc-asset` and `minecraft-pixel-art` skills into the target agent's skills directory. Targets map to `.claude/skills`, `.agents/skills`, `.agent/skills`, `.opencode/skills`, and `.gemini/skills`; `all` installs into all five. `--scope project` (default) is relative to `--dir` or the working directory; `--scope user` is relative to the home directory. An existing skill directory is refused with `OUTPUT_EXISTS` unless `--force` replaces it. Running `skills` with no subcommand prints its help. The bundled skills ship inside the npm package and the Homebrew formula, so `skills install` works from an installed binary. The result lists every installed skill and target directory.

- Entity layouts default to `player_wide`; `steve`, `player_slim`, `alex`, and a layout JSON path are accepted. `inspect` lists face rectangles; `template` writes a colored PNG and/or editable source with a region per face, and `--no-fill` leaves faces transparent. `validate` checks dimensions and warns about nontransparent pixels outside faces. `preview` wraps the texture around the parts in four labeled isometric views; its default panel size is 128. Client appearance is unverified.
- `equipment` writes a definition and, for `humanoid`, `humanoid_leggings`, or `wings`, a texture template per layer. Other layer types require `--no-template`. Layer types depend on the target format; `--dyeable` and `--player-texture` apply to the named layer type. Existing outputs require `--force`; missing directories require `--mkdir`.
- A font spec lists icons and their image paths, metrics and code points. Icons are grouped by height and ascent; use `--atlas` for one group or `--output-dir` for multiple groups. The definition and character table require explicit paths. A particle input is one PNG or `.mcpx` frame, or a directory of frames sorted by UTF-8 filename bytes. Sprite names use the sorted index. Adding frames may renumber sprites, and old files are not deleted. The particle id is not checked against a vanilla tree.
- Blockbench exchange supports Java Block/Item projects containing cubes. Import extracts embedded PNGs under `--textures`; export uses repeatable `--texture` mappings. Compressed projects and non-cube elements are refused. Conversion does not establish in-game appearance.
- New errors include `ENTITY_LAYOUT_INVALID`, `ENTITY_LAYOUT_UNSUPPORTED_VERSION`, `ENTITY_LAYOUT_OVERLAP`, `ENTITY_TEXTURE_SIZE_MISMATCH`, `EQUIPMENT_INVALID`, `EQUIPMENT_VERSION_UNSUPPORTED`, `FONT_INVALID`, `FONT_CODEPOINT_CONFLICT`, `FONT_UNSUPPORTED_VERSION`, `BBMODEL_UNSUPPORTED_FORMAT`, `BBMODEL_UNSUPPORTED_VERSION`, `BBMODEL_INVALID_DOCUMENT`, `BBMODEL_INVALID_TEXTURE`, and `BBMODEL_MISSING_TEXTURE`.

### 11. Shell completion

```text
mc-asset completion <bash|zsh|fish> [--json]
```

Prints a deterministic, dependency-free completion script for the named shell to stdout. Source it from a shell profile (`source <(mc-asset completion bash)`), place the zsh output on the `fpath` as `_mc-asset`, or save the fish output as `~/.config/fish/completions/mc-asset.fish`. The scripts cover all 33 other top-level commands plus `completion` itself, and suggest `--json`, `--profile`, `--material`, `--preset`, `--minecraft-version`, `--force`, `--mkdir`, `--output`, and `--output-dir`. They hold no machine-specific state, so the same shell always produces byte-identical output.

With `--json`, stdout carries the standard success envelope `{"success":true,"result":{"shell":"bash","script":"..."}}` instead of a directly sourceable script. An unsupported shell is `INVALID_ARGUMENT` (exit 2): plain output logs `error [INVALID_ARGUMENT] ...`, while `--json` emits the standard error envelope with `error.code` and `error.details.shell`. No script bytes are emitted on failure.

### 12. Local preview workbench (`studio`)

```text
mc-asset studio <path> [--port <n>] [--open] [--allow-write]
```

Starts a local web workbench for a texture, a model, or a whole resource pack, and keeps it in sync with the files on disk. `<path>` is a directory (the workbench root) or a single file (its directory becomes the root and the file opens first). The server binds `127.0.0.1` only; `--port` picks the port (default `0`, a free port chosen by the OS) and `--open` also opens the URL in the default browser. The URL is printed on stderr, the session runs until Ctrl+C, and, like `pack dev`, no JSON envelope is emitted because the session outlives any single result.

What the workbench shows:

- **`.mcpx` / `.grid` sources:** per-layer visibility toggles and the authoring palette with each entry's role; clicking an entry dims every pixel that does not share its role (with `--allow-write`, use the eye button or Alt+click).
- **PNG textures:** checker, dark, or light backgrounds and a 4×4 tile view with the same seam and repetition scores as `tile`. When `<texture>.png.mcmeta` exists, an `animation` section plays with its `frametime`, `frames` order, and per-frame `time` (interpolation is shown as hard cuts), and a `gui.scaling` section gets interactive width and height sliders rendered with the `gui-scale` mapping.
- **Model JSON under `models/`:** the three-view, the four isometric directions, and every `--display` slot, with optional lighting and the preview report, rendered by the same engine as `model preview`. Inside a resource pack, parents and textures resolve through the pack. A `.json` file anywhere else shows as text, and when its content has an `elements` list or a `parent` string it gets a **Preview as model** switch that renders it the same way.
- **Numbered frames:** a PNG, `.grid`, or `.mcpx` whose name ends in `-N` or `_N` (for example `anim/frame-1.grid`) gets a **Sequence** view when the same folder holds the neighbouring numbers with the same prefix and extension. It plays the consecutive run with a speed picker (1 to 20 frames per second), previous/next frame stepping, a clickable frame list, and an optional onion skin that shows the previous frame as a faint ghost. A file without numbered neighbours shows no sequence controls. The sequence is preview-only; `animate` builds sheets and APNGs.
- **Compare:** PNG, `.grid`, and `.mcpx` views have a **Compare** mode: pick a second asset (a `before`/`after`, `old`/`new`, or `original`/`edited` partner is preselected) and show both side by side, or a **Diff overlay** with the second asset dimmed and changed pixels in magenta (visible change) or cyan (raw RGBA change hidden by alpha). The inspector lists the `compare` report (`totalPixels`, `rawChangedPixels`, `visibleChangedPixels`, and both bounds). The browser runs the same compare engine on the files on disk, so the numbers and the changed-pixel mask match `mc-asset compare` and its `--output` image; the overlay needs both assets to have the same size and is limited to a 1024-pixel longest edge, like the engine's diff image.
- **Markdown:** `.md` files such as `README.md` show formatted headings, paragraphs, lists, block quotes, and code blocks, with a **Source** switch for the raw text. Every character is inserted as text, so HTML in the file (including `<script>`) is shown, never run; only absolute `http(s)` links become links and they open in a new tab.
- **Resource packs** (a root with `pack.mcmeta` or `assets/`): the asset list plus the `validate-pack` findings; clicking a finding with a path opens that asset.

Every change under the root (from an editor, an agent, or another `mc-asset` command) is pushed to the browser over Server-Sent Events and the open view re-renders; the asset list and pack findings refresh too.

Finding your way around:

- **Asset tree:** the sidebar is a collapsible folder tree with an icon per file type. PNG, `.grid`, and `.mcpx` rows get a small thumbnail, decoded in the browser only when the row scrolls into view, so a large pack does not slow the list down. The filter box opens every folder that holds a match; the arrow keys move through the tree (Right/Left open and close folders) and Enter opens a file.
- **Overview:** with no file open, the stage shows the root at a glance: file counts per asset type, the `validate-pack` verdict and most frequent finding codes for a resource pack, recently opened files, and the keyboard shortcuts. **H** or the home button returns to it, and **?** opens the shortcut list anywhere.
- **Canvas:** the zoom label always shows the real scale, including the one **Fit** picked (whole steps, or 50% / 25% for a picture larger than the view). **+**, **−**, and **0** zoom in, out, and back to fit; Ctrl/Cmd+wheel zooms at the pointer, and holding Space while dragging pans (it never paints). **G** toggles a pixel grid drawn from 6× zoom up. The status bar shows the pixel coordinate and `#RRGGBBAA` / RGBA value under the pointer. In fit mode the GUI scaling preview is sized to the space left below the border editor, so it stays fully visible.
- **Theme and memory:** the interface follows the system light or dark theme. Expanded folders, recently opened files, the last opened file (revealed in the tree on the next visit), and the grid toggle are remembered per root in the browser's local storage; when storage is blocked the studio keeps them for the open tab only.

The workbench is read-only by default. `--allow-write` enables light touch-ups:

- **`.mcpx` / `.grid` sources:** brush, eraser, flood fill, line, rectangle, color picker, and rectangle selection, with single-key tools (B, E, F, L, R, I, M) and undo/redo (Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z). Line and rectangle preview while you drag and stage one step when you release; the rectangle is an outline (`drawRect`), or filled (`fillRect`) while Shift is held. The two mirror toggles paint horizontally, vertically, or four-way symmetric copies for the brush, eraser, line, and rectangle, staged in the same step so one undo removes them together (a mirrored diagonal that the engine's line walk would not paint as an exact mirror image is staged as `setPixel` operations). Clicking a palette entry makes its color the brush color; the eye button or Alt+click highlights that entry's pixels instead. The palette entry matching the brush color is marked, and the last eight brush colors stay one click away (kept in the browser's local storage when it is available). Each entry also has a color control that recolors every pixel of that entry while keeping its symbol and role. Edits stay staged and previewed until **Write** (Ctrl/Cmd+S); the **Staged steps** list in the inspector shows each step's tool, area, and color, and clicking a step goes back to the state after it (the same history undo and redo move through). Every tool stages standard [batch operations](#batch-operations-specification---operations) (`drawLine`, `setPixel`, `floodFill`, `drawRect`, `fillRect`, and a selection-clipped `fillRect` per layer for a recolor), so the write runs them through the core engine, all-or-nothing, and replaces the file atomically in canonical form (comments and formatting are not kept). `.grid` files stay in `.grid` form and must remain a single layer; **+PNG** also writes `<name>.png` next to the source.
- **Agent hand-off:** **Copy for agent** copies the file, the `rect:x,y,w,h` selection when there is one, and one batch for `apply_asset_operations` or `--operations`: the staged steps (each operation names its layer, and a recolor becomes its `fillRect` operations), or a `fillRect` for the selection when nothing is staged.
- **GUI nine-slice borders:** drag the four guides on the sprite (or focus one and use the arrow keys); the scaled preview follows, and **Write border** stores the new `gui.scaling.border` in the `.mcmeta`, keeping its other fields.
- **Conflicts:** every write carries the sha256 of the bytes the edit started from. If an agent, an editor, or another command changed the file meanwhile, the write is refused with `409` and nothing is written; the workbench keeps your staged steps and offers to discard them or re-apply them on the new version.

Safety:

- Without `--allow-write` only `GET` requests are served and nothing is ever written. With it, the two write routes accept `POST` only when the `Origin` is the studio itself, the body is `application/json`, and the `X-MC-Asset-Token` header carries the random token generated at start-up and embedded in the page; anything else is refused before the body is read. Writes are serialized, re-check the hash right before replacing, and never replace a symbolic link.
- Every file API takes a root-relative path. Absolute paths, drive letters, backslashes, empty, `.` and `..` segments are refused, and the real path (after following symbolic links) must stay inside the real root, so a link that points outside the root is refused as well. The asset list never follows directory links and hides file links that leave the root.
- Requests whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>` (DNS rebinding), or whose `Origin` is another site, are refused with `403`. The page is served with a strict Content-Security-Policy and no cross-origin headers.

The browser code is part of the CLI bundle and uses the browser-safe SDK (`mc-asset/browser`) for parsing and rendering; nothing is loaded from a CDN. PNG pixels and model previews are computed by the server with the core codec and renderer, so what the workbench shows matches the CLI byte for byte.

### Recipe steps and validation coverage

- Recipe `formatVersion: 2` adds `blockModel` (eight parent presets or a custom `modelSpec`) and `blockstate` (`variants` or `multipart`). A block model also generates an item model and item definition; the latter requires resource-pack format 46.0. Lock kinds are `blockModel`, `blockItemModel`, and `blockstate`. Version 1 recipes reject these steps. Version 2 item definitions also support recursive model nodes and validate their references before writing.
- Recipe `formatVersion: 3` adds `entityTemplate`, `equipment`, `font`, and `particle` steps. Entity layouts and particle frames can be paths relative to the recipe; equipment layers describe type and optional texture, dyeability and player texture; font uses a spec and optional table path. The font spec namespace must match the project namespace. The default table is `font/<id>.table.json` in the project, outside the shipped pack.
- Generator inputs contribute to the target hash. The lock tracks `entityTemplate`, `entityTemplateSource`, `equipmentDefinition`, `equipmentTexture`, `fontDefinition`, `fontAtlas`, `fontTable`, `particleDefinition`, and `particleTexture`. Conflicts and `--dry-run` use the same planning rules as other outputs. `pack check` reports `PACK_GENERATED_OUTPUT_MISSING` for a missing locked generator output still declared by a current recipe. A build prunes obsolete entries owned by recipes it plans, without deleting files; unplannable siblings prevent pruning. Only locked generated textures skip style and orphan checks.
- `validate-pack` resolves sound events to sound files or other events, post-effect shader references and effect textures, waypoint sprites, and equipment `trim_overrides` where the target format supports them. A customized GUI atlas can yield the `gui-atlas-customized` coverage skip; older targets can still yield `trim-overrides-not-interpreted`. A missing vanilla sound in a vanilla tree without sound files is an unresolved external warning. Shader include rules remain uninterpreted. Pack validation has not been verified by loading the pack in a Minecraft client.

---

## Batch Operations Specification (`--operations`)

Batch pixel edits can be applied to `import`, `render`, and `build` via `--operations <path>` or `--operations -` (stdin).

Format is JSON array of operations:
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

The same JSON shape is accepted by `apply_asset_operations` on the MCP surface: a bare array or an `{"operations": [...]}` envelope; an empty array is a valid no-op. Every operation accepts an optional string `id` (unique within one batch). `layerId` defaults to the sole layer on single-layer canvases; set it explicitly when the canvas has more than one layer (`regionFromSelection`, `mergeLayer`, and the region operations take no `layerId`). Colors are `transparent`, `#RRGGBB`, or `#RRGGBBAA`; coordinates are integers, never rounded.

The nine pixel operations accept an optional `selection` (a selection-expression atom string or object, same grammar as `--selection`). Only selected pixels are written; every unselected raw byte is restored verbatim, including hidden RGB under alpha 0. `fillRect` may omit `rect` when `selection` is present (the fill covers the selection bounds, clipped by the selection). The three shapes follow the frozen integer geometry and selection clipping: `ellipse` fills or outlines the ellipse inscribed in `rect` (`mode` is required, `fill` or `outline`); `polygonFill` fills the polygon named by `points`; `strokeMask` outlines the `source` selection read scope on `layerId` without painting the scope itself. `outline` takes the same optional `selection` and only paints the selected frame cells. A selection that matches no pixels refuses the write with `EMPTY_SELECTION` and rolls the batch back; the `quantize` / `cleanup` / `recolor` `--selection` paths keep their existing restore behavior instead.

Selection expressions name atoms (`all`, `rect:x,y,w,h`, `region:id`, `alpha[:layer]`, `color[:layer]:r,g,b,a`, `connected[:layer]:x,y`) or a JSON AST object (`{"op": "union" | "intersect" | "subtract" | "invert", "operands": [...]}`), capped at depth 32 and 1024 nodes.

| `type` | Required keys | Optional keys | Example |
|---|---|---|---|
| `setPixel` | `x`, `y`, `color` | `layerId`, `selection`, `id` | `{"type": "setPixel", "x": 0, "y": 0, "color": "#FF0000FF"}` |
| `clearPixel` | `x`, `y` | `layerId`, `selection`, `id` | `{"type": "clearPixel", "x": 0, "y": 0}` |
| `drawLine` | `from`, `to`, `color` | `layerId`, `selection`, `id` | `{"type": "drawLine", "from": [0, 0], "to": [15, 15], "color": "#00FF00FF"}` |
| `drawRect` | `rect`, `color` | `layerId`, `selection`, `id` | `{"type": "drawRect", "rect": {"x": 2, "y": 2, "width": 4, "height": 4}, "color": "#0000FFFF"}` |
| `fillRect` | `color` (`rect` required unless `selection` is present) | `layerId`, `rect`, `selection`, `id` | `{"type": "fillRect", "rect": {"x": 8, "y": 8, "width": 4, "height": 4}, "color": "#FFFF00FF"}` |
| `floodFill` | `x`, `y`, `color` | `layerId`, `selection`, `id` | `{"type": "floodFill", "x": 3, "y": 3, "color": "#FF00FFFF"}` |
| `ellipse` | `rect`, `color`, `mode` (`fill` / `outline`) | `layerId`, `selection`, `id` | `{"type": "ellipse", "rect": {"x": 1, "y": 1, "width": 6, "height": 4}, "color": "#FF0000FF", "mode": "fill"}` |
| `polygonFill` | `points` (array of `[x, y]` integer pairs), `color` | `layerId`, `selection`, `id` | `{"type": "polygonFill", "points": [[0, 0], [4, 0], [2, 3]], "color": "#00FF00FF"}` |
| `strokeMask` | `layerId`, `source` (selection expression), `color` | `selection`, `id` | `{"type": "strokeMask", "layerId": "base", "source": "alpha:base", "color": "#FFFFFFFF"}` |
| `createLayer` | (none) | `layerId` (new id), `name`, `id` | `{"type": "createLayer", "layerId": "shade"}` |
| `removeLayer` | `layerId` | `id` | `{"type": "removeLayer", "layerId": "shade"}` |
| `renameLayer` | `layerId`, `name` | `id` | `{"type": "renameLayer", "layerId": "shade", "name": "shadow"}` |
| `reorderLayer` | `layerId`, `toIndex` | `id` | `{"type": "reorderLayer", "layerId": "shade", "toIndex": 0}` |
| `duplicateLayer` | `layerId` | `newLayerId`, `name`, `id` | `{"type": "duplicateLayer", "layerId": "shade", "newLayerId": "shade-copy"}` |
| `mergeLayer` | `sourceId`, `targetId` | `id` | `{"type": "mergeLayer", "sourceId": "shade", "targetId": "base"}` |
| `clearLayer` | `layerId` | `id` | `{"type": "clearLayer", "layerId": "shade"}` |
| `fillLayer` | `layerId`, `color` | `id` | `{"type": "fillLayer", "layerId": "shade", "color": "#0000FFFF"}` |
| `moveLayer` | `layerId`, `dx`, `dy` | `id` | `{"type": "moveLayer", "layerId": "shade", "dx": 1, "dy": -1}` |
| `createRegion` | (none) | `regionId` (new id), `name`, `id` | `{"type": "createRegion", "regionId": "mask"}` |
| `removeRegion` | `regionId` | `id` | `{"type": "removeRegion", "regionId": "mask"}` |
| `renameRegion` | `regionId`, `name` | `id` | `{"type": "renameRegion", "regionId": "mask", "name": "cutout"}` |
| `reorderRegion` | `regionId`, `toIndex` | `id` | `{"type": "reorderRegion", "regionId": "mask", "toIndex": 0}` |
| `setRegionPixel` | `regionId`, `x`, `y`, `value` | `id` | `{"type": "setRegionPixel", "regionId": "mask", "x": 1, "y": 2, "value": 1}` |
| `stampRect` | `layerId`, `source`, one of `to` / `offset` | `transform` (`flip`: `h` / `v`; `rotate`: `0` / `90` / `180` / `270`), `merge` (`replace` default / `source-over`), `carryRegions` (default false), `selection`, `id` | `{"type": "stampRect", "layerId": "base", "source": "rect:8,8,8,8", "offset": {"dx": 0, "dy": 8}}` |
| `regionFromSelection` | `selection`, `mode` (`create` / `update`) | `regionId`, `name`, `id` | `{"type": "regionFromSelection", "selection": "alpha:base", "mode": "create", "regionId": "body"}` |
| `outline` | `layerId`; `color` (`#RRGGBB`) when `mode` is `uniform` | `mode` (`tinted` default / `selective` / `uniform` / `black` / `strip`), `position` (`inside` default / `outside`), `family`, `luminanceDropPermille` (default 120, 0..400), `saturationRatioPermille` (default 1000, 0..2000), `maxHueOffsetDegrees` (default 5, 0..180), `snapFamilies` (default true), `selection`, `id` | `{"type": "outline", "layerId": "base", "mode": "tinted", "family": "gold"}` |

`outline` frames the non-transparent pixels of `layerId`: `inside` (default) rewrites the body edge pixels, and `outside` paints the empty cells that touch the body, the same footprint an outside stroke uses. `tinted` (default) darkens the adjacent body colour in integer HSL, dropping HSL lightness by `luminanceDropPermille` and scaling saturation by `saturationRatioPermille`; `selective` applies the same derived colour only to the backlit side, which with the light at the top left means `x >= cx` or `y >= cy` for the integer body centre; `uniform` fills the frame with `color`, which is required here and refused on every other mode; `black` fills it with opaque black; `strip` removes an existing frame by copying the darkest neighbouring interior pixel over each body edge pixel, so the body never changes size and empty pixels keep their hidden bytes. Each frame cell reads the body pixels the pass does not rewrite — the interior body pixels for `inside`, the adjacent body pixels for `outside` — and a cell with no such pixel keeps its current colour. `family` takes one of the twelve builtin families (`iron`, `gold`, `diamond`, `netherite`, `copper`, `wood`, `stone`, `emerald`, `amethyst`, `redstone`, `lapis`, `quartz`); while `snapFamilies` is true the derived colour snaps to the closer of that family's `outline` and `shadow` steps on the builtin vanilla ramp, and any other family id is `INVALID_ARGUMENT`. `maxHueOffsetDegrees` is recorded for style checks and never changes the output. All of the arithmetic is integer-only, so the same input bytes always produce the same output bytes.

In `drawLine`, `from` and `to` are `[x, y]` integer pairs; in `stampRect`, `to` is `{x, y}` and `offset` is `{dx, dy}`. `rect` is always `{x, y, width, height}` with width and height at least 1; `toIndex` is 0 or a positive integer; `value` is `0` (outside) or `1` (inside). `polygonFill` takes at most 4096 points (`RESOURCE_LIMIT_EXCEEDED` beyond that); a self-intersecting ring is `SELF_INTERSECTING_POLYGON`, and holes are unsupported (nested rings read as separate outlines). `stampRect` copies the `source` read scope without clearing it (`source` decides what is read, `selection` only clips the write; `to` pins the transformed output's top-left, `offset` shifts it relative to the source bounds, and passing both is `ARGUMENT_CONFLICT`). Unknown `type` values are `INVALID_ARGUMENT`; duplicate `id` values are `DUPLICATE_OPERATION_ID`.

Batch execution is atomic: the first invalid operation rolls back all changes. (`apply_asset_operations` on the MCP surface additionally accepts `atomic: false`, which runs every operation and reports per-operation applied/failed statuses instead of rolling back.)

---

## Exit Code Registry

| Code | Category | Meaning | Examples |
|---|---|---|---|
| **0** | Success | Command completed successfully. | Clean validation, successful render. |
| **1** | Internal Error | Unhandled engine defect (`INTERNAL_ERROR`). | Unexpected engine failure. |
| **2** | Invalid Invocation | Syntax error, conflicting flags, missing required parameters. | Missing `--output`, conflicting `--force --in-place`, `MODEL_INVALID_JSON`, `MODEL_INVALID_OPERATION`. |
| **3** | Asset Validation Failure | Engine executed properly, but the asset or pack failed validation. | `VALIDATION_FAILED`, broken textures, bad `.mcmeta`, model findings (`MODEL_INVALID_STRUCTURE`, `MODEL_INVALID_UV`, `MODEL_INVALID_ROTATION`, `MODEL_INVALID_DISPLAY`, `MODEL_VERSION_FEATURE`, `MODEL_SUSPICIOUS_VALUE`). |
| **4** | Filesystem Refusal | File exists without `--force`, missing directories without `--mkdir`. | `OUTPUT_EXISTS`, `FILESYSTEM_ERROR`. |
| **5** | Unsupported / Resource Limit | Input format not supported, canvas limits exceeded. | Corrupt image header, `UNSUPPORTED_IMAGE_FORMAT`, `OPTIMIZE_MODE_NOT_EXACT`, `MODEL_UNSUPPORTED_VERSION`. |

---

## Troubleshooting & Common Pitfalls

| Error Code | Exit | Root Cause | Remediation |
|---|---|---|---|
| `EMPTY_SELECTION` | 2 | A batch operation's `selection` or the `inspect --mode view` `--crop` matched no pixels. | Check layer and region bounds with `inspect --mode structure`, then widen the expression. |
| `ARGUMENT_CONFLICT` | 2 | Mutually exclusive options supplied together (`--force` + `--in-place`, more than one geometry flag, `--selection` with a geometry flag, both `to` and `offset` in `stampRect`). | Drop one of the conflicting options. |
| `OUTPUT_EXISTS` | 4 | Destination file already exists and `--force` was omitted. | Provide `--force` to confirm overwrite, or specify a new `--output` target. |
| `FILESYSTEM_ERROR` | 4 | An input cannot be read, or the output's parent directory does not exist and `--mkdir` was omitted. | Check the input path, or pass `--mkdir` to create missing directories. |
| `PACK_UNRESOLVED_EXTERNAL` | 0 (warning) | A `minecraft`-namespace reference (model parent, texture, model, or an equipment, particle, or font reference) cannot be resolved without the vanilla tree. Reported as a warning plus a `vanilla-not-provided` coverage entry; it never fails the scan by itself. | Supply `--vanilla <path>` pointing to an extracted vanilla asset root to verify external references. |
| `PACK_REFERENCE_CYCLE` | 3 | A model `parent` chain or a texture variable refers back to itself. | Break the loop in the model JSON (`parent` or `textures`). |
| `INVALID_MCMETA` | 2 | A malformed `.mcmeta`; for `gui-scale`, also nine-slice borders that leave no middle band (`left + right >= width` or `top + bottom >= height`). | Keep `left + right < width` and `top + bottom < height`. |
| `STYLE_INVALID` | 2 | A `.style.json` field is unknown, outside its enumeration, or carries a color that is not `#RRGGBB`; also an unreadable or unparsable style file, and an `extends` target that cannot be loaded. | Read the field path in the message (`palettes.stone.base: expected #RRGGBB, got "#12345"`) and fix exactly that field; a file-level failure names the path. |
| `STYLE_NOT_FOUND` | 2 | `style show` or `style export-palette` was given a style id that is not one of the four builtin presets. | Use `vanilla`, `soft`, `fairy-flat`, `dark-frame`, or a `.style.json` path. |
| `STYLE_INHERITANCE_CYCLE` | 2 | An `extends` chain returns to a style it already walked (at most eight levels). | Remove the loop; the message lists the repeated chain. |
| `STYLE_FAMILY_NOT_FOUND` | 2 | `--family` names a family the resolved style does not carry (for example after a document deleted one with `null`). | Pick a family from `style show <style>`, or stop deleting it. |
| `STYLE_UNSUPPORTED_VERSION` | 5 | A `.style.json` declares a `formatVersion` above the supported one. | Set `formatVersion` to 1 and adjust the document to this release. |
| `PACK_INIT_CONFLICT` | 4 | `pack init` found a path it would create already in place (a file, or a directory of the skeleton). | Read the `conflicts` list, remove or rename those paths, then run `pack init` again; nothing was written. |
| `PACK_PROJECT_INVALID` | 2 | A project document field is unknown, outside its shape, or names a path leaving the project root; `pack init` was also refused a `minecraft` namespace without `--allow-minecraft-namespace`. | Read the field path in the message and fix exactly that field; for `namespace`, either pick a different namespace or pass the opt-in flag. |
| `PACK_PROJECT_NOT_FOUND` | 2 | A project document was given at an explicit path that cannot be read. | Check the path; the commands never search parent directories for the document. |
| `PACK_PROJECT_UNSUPPORTED_VERSION` | 5 | A project document declares a `formatVersion` above the supported one. | Set `formatVersion` to 1 and adjust the document to this release. |
| `RECIPE_INVALID` | 2 | A recipe document has an invalid field, unknown field, unused variable, or invalid placeholder syntax. | Fix the named field or remove unused variables in the recipe JSON. |
| `RECIPE_UNSUPPORTED_VERSION` | 5 | A recipe document declares a `formatVersion` above the supported one. | Set `formatVersion` to 1 and adjust the recipe to this release. |
| `RECIPE_OUTPUT_CONFLICT` | 2 | Recipe target expansion produced duplicate output paths. | Ensure all targets and variable permutations expand to distinct output paths. |
| `RECIPE_VERSION_UNSUPPORTED` | 2 | A recipe step produces an output not supported by the target pack format (e.g. `items/` item definitions before pack format 46.0). | Target a compatible Minecraft release or remove the step for older versions. |
| `RECIPE_SOURCE_MISSING` | 4 | A recipe source file does not exist, or a `vanilla` source is used without `vanillaSource` configured in the project document. | Check the source path or configure `vanillaSource` in `mc-asset.pack.json`. |
| `PACK_BUILD_CONFLICT` | 4 | `pack build` found an output file modified by user (`own-modified`) or already present on disk without lock tracking (`foreign`). | Review the `conflicts` list in details; remove or relocate the conflicting files before rebuilding. Nothing was written. |
| `PACK_LOCK_INVALID` | 4 | `mc-asset.lock.json` is malformed, unparseable, or contains invalid entries or hashes. | Fix the lockfile syntax or remove it to perform a clean rebuild. |
| `PACK_LOCK_UNSUPPORTED_VERSION` | 5 | A lockfile declares a `formatVersion` above the supported one. | Set `formatVersion` to 1 and adjust the lockfile to this release. |
| `PACK_GUI_SCALING_BORDER` | 3 | `validate-pack` found a GUI sprite whose nine-slice borders leave no middle band (same test as `INVALID_MCMETA`). | Shrink the borders in that sprite's `.mcmeta`. |
| `PACK_MCMETA_INVALID` | 3 | The root `pack.mcmeta` declares something the game refuses to load: a missing `pack` section or `pack.description`, half a `min_format` / `max_format` range, negative or inverted bounds, a `supported_formats` field that disagrees with the declared range, a retained legacy `pack_format` outside the declared majors, an illegal overlay directory name, or an overlay `formats` field that contradicts the old-format rule. | Fix the named field so both range ends read and the declared majors agree, or drop the legacy field the rule forbids. |
| `PACK_MCMETA_SUSPICIOUS` | 0 (warning) | The pack still loads, but something looks wrong: an overlay directory the pack root does not hold, an overlay entry with no version field, or a scan target outside the declared range. Reported as a warning; it never fails the scan by itself. | Add the missing overlay directory, give the entry a version range, or re-target the scan into the declared range. |
| `PACK_UNRESOLVED_VARIABLE` | 0 (warning) | A texture variable cannot be resolved across its parent chain, and the model is neither used directly as a final model by blockstate or item definitions nor supplied with that variable by any child model (or single-file `model validate` / `model inspect` cannot determine child models). Reported as a warning; it never fails the scan by itself. | Define the missing variable in child models inheriting from this template, or remove the obsolete variable reference if the model is unused. |
| `RESOURCE_LIMIT_EXCEEDED` | 5 | A hard limit was crossed: more than 4096 polygon points, a selection AST deeper than 32 or larger than 1024 nodes, an `inspect view` output edge over 1024px, or the canvas size and memory limits. | Use fewer points or a smaller selection expression; view a large canvas in pieces with `--crop`. |
| `OPTIMIZE_MODE_NOT_EXACT` | 5 | `optimize --mode <name>` forced an encoding that cannot hold the pixels exactly (for example `rgb` on a source with transparency). | Use `--mode auto`, or a mode that can hold every pixel. |
| `MODEL_UNSUPPORTED_VERSION` | 5 | The target version cannot express a requested feature, or `model export` with `binding.item` has no explicit version of pack format 46.0 or later. | Pass `--minecraft-version` or `--resource-pack-version` that supports the feature. |
| `UNSUPPORTED_MINECRAFT_TEXTURE_FORMAT` | 5 | A `minecraft:*` profile with an output path that does not end in `.png`. | Write Minecraft textures as `.png`. |

### Animation build, preview, and validation notes

- `animate build` takes exactly one frame source — `--grids <path...>` (explicit `.grid` files in order; repeatable or one space-separated list) or `--frames-dir <dir>` (`.grid`/`.png`/`.mcpx` frames in natural order) — plus explicit `--output <sheet.png>` and `--output-mcmeta <path.mcmeta>`; giving both sources is an argument conflict. It packs a vertical sheet, generates the timeline document (`--frametime`, `--frames`, `--preset`/`--hold-ticks`, `--interpolate`), and optionally writes a playable APNG with `--output-apng` at `--scale` 1–16. `--force` replaces existing targets and `--mkdir` creates missing parents; `--stdout` and `--output-dir` are rejected because build writes files only.
- `animate preview <sheet.png> --mcmeta <path> --format apng` renders a sheet plus its explicit `.mcmeta` straight to a playable APNG (timing, frame order, and interpolation from the document); `--frame-size <N|WxH>` may be omitted and is then inferred from the `.mcmeta` or by square division, and `--scale` sets the APNG frame scale (1–16, default 1). The frames-directory form keeps its report/`--ascii` behaviour and the optional sheet `--output`.
- `animate validate` accepts a frames directory, a sheet PNG with an explicit `--mcmeta` (never derived from a sibling), or `--mcmetas <a>;<b>;...` timelines. `--deltas` adds `frameDeltas` (changed pixels between adjacent frames), `seamDelta` (last frame back to frame 0), and low-delta warnings for a frozen-looking loop. `--mcmetas` reports the shared cycle `lcmTicks`/`lcmMs` and, per timeline, `cycleTicks`/`cycleMs`/`loopClosed`/`cycles`, computed with exact integer LCM so several timelines can be checked for a common period.

## Generate metadata with mcmeta

Generate an animation or GUI scaling document from a PNG:

```sh
mc-asset mcmeta animation sheet.png --frame-size 16 --frametime 2 --frames '[0,{"index":1,"time":4},0]' --minecraft-version 1.21.2 --output sheet.png.mcmeta
mc-asset mcmeta gui panel.png --type nine_slice --border 4 --stretch-inner --resource-pack-version 42 --stdout
```

Animation requires a single row or column of equal-sized frames that divide the PNG exactly; grids are rejected. `--frame-size <N|WxH>` may be omitted when the PNG height divides evenly by its width: the square frame size is then inferred automatically; any other shape still requires an explicit `--frame-size`. `frametime` defaults to 1. `frames` accepts indices or `{index,time}` objects, including repeated or partial sequences; omitted means all frames in order. Times are positive integers and indices must be in range. `--interpolate` enables interpolation. `--preset <hold-and-sweep|ping-pong|pulse>` expands the playback order instead of an explicit `frames` list, resting the ends for `--hold-ticks` ticks or holding frame 0, and cannot be combined with `--frames`. GUI requires `--type <stretch|tile|nine_slice>`; tile and nine_slice use the PNG dimensions as design dimensions. Nine_slice requires `--border <N|json>` (four nonnegative sides: left, top, right, bottom) with a positive center. Only nine_slice accepts `--stretch-inner`.

CLI requires exactly one explicit `--output <path.mcmeta>` or `--stdout`; it never guesses a sibling name. Existing outputs require `--force`, which replaces the entire file and preserves no other sections. `--mkdir` permits missing parent directories. Inputs and unrelated sibling metadata remain unchanged; aliases and symbolic links are refused. Output is compact JSON with fixed key order and one trailing newline, containing only the requested section.

Use one of `--minecraft-version` or `--resource-pack-version`. GUI scaling requires pack format 16.0; stretch_inner requires 42.0. An incompatible target is `ARGUMENT_CONFLICT` before output. With no target, or a target outside 12.0 through 97.1, `versionChecked` is false with `VERSION_NOT_CHECKED`; this does not bypass GUI minimum versions. Animation is marked checked within that table based on the documented format and its history; this is not a per-release game-client test. See [texture animation and its history](https://minecraft.wiki/w/Resource_pack#Texture_animation) (interpolate added in 14w25a, before the supported release table), [GUI scaling](https://www.minecraft.net/en-us/article/minecraft-snapshot-23w31a), and [pack formats](https://minecraft.wiki/w/Pack_format). These checks establish metadata structure and known version compatibility, not appearance or behavior in a game client.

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

With `--mode reference` the two PNGs may differ in size: the reference is nearest-sampled onto the candidate grid and the opaque silhouettes are compared there. The report carries `mode: "reference"`, both original sizes, the aligned `width`/`height`, `totalPixels`, `intersectionPixels`, `unionPixels`, `referenceOnlyPixels`, `candidateOnlyPixels`, and `silhouetteIouPermille` (`floor(intersection * 1000 / union)`, 0 when the union is empty). `--background-key <auto|#RRGGBB>` keys the reference backdrop before the silhouette is taken (`auto` samples the opaque outer ring; `--background-key-tolerance <0..64>`, default 16, is the Chebyshev tolerance); omitted, alpha is used as-is. `--image <overlay|side-by-side>` writes a visual diagnostic (`overlay` marks reference-only pixels one colour and candidate-only pixels another over the candidate; `side-by-side` places reference and candidate next to each other) honouring the same `--output`/`--stdout`/`--scale`/`--force`/`--mkdir` rules and the 1024-pixel edge limit; without `--image` the command is report only.
