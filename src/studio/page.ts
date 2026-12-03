/**
 * The workbench HTML shell. Styles are inline (allowed by the page CSP);
 * the only script is `/client.js`, served from the same origin. The colour
 * tokens follow the system theme (`prefers-color-scheme`).
 */
export const STUDIO_STYLES = `
:root {
	color-scheme: dark;
	--bg: #14161a;
	--panel: #1b1e22;
	--panel-2: #23272c;
	--raised: #2a2f35;
	--line: #2f343a;
	--line-strong: #434950;
	--text: #e3e5e2;
	--muted: #8f969e;
	--accent: #7fc46a;
	--accent-ink: #0f1d0a;
	--accent-soft: color-mix(in srgb, var(--accent) 20%, transparent);
	--warn: #e0b04a;
	--error: #e2665c;
	--check-a: #2a2d31;
	--check-b: #35393e;
	--grid-line: rgba(255, 255, 255, .34);
	--backdrop: rgba(6, 8, 10, .62);
	--k-png: #6fa8dc;
	--k-grid: #7fc46a;
	--k-mcpx: #b48ae0;
	--k-model: #e0a75e;
	--k-mcmeta: #9aa4ae;
	--k-json: #cdbf63;
	--k-text: #9aa4ae;
	--k-other: #6f7780;
	--mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
	--sans: system-ui, -apple-system, "Segoe UI", sans-serif;
}
@media (prefers-color-scheme: light) {
	:root {
		color-scheme: light;
		--bg: #e3e6e9;
		--panel: #f4f5f6;
		--panel-2: #eaecee;
		--raised: #ffffff;
		--line: #d4d8dc;
		--line-strong: #b5bbc1;
		--text: #1b1f23;
		--muted: #59616a;
		--accent: #3a7a2b;
		--accent-ink: #ffffff;
		--accent-soft: color-mix(in srgb, var(--accent) 14%, transparent);
		--warn: #8f6200;
		--error: #b3362b;
		--check-a: #d8dbdf;
		--check-b: #eef0f2;
		--backdrop: rgba(30, 34, 38, .36);
		--k-png: #2e6ea6;
		--k-grid: #3a7a2b;
		--k-mcpx: #7a49ae;
		--k-model: #a5631a;
		--k-mcmeta: #626c76;
		--k-json: #7d7218;
		--k-text: #626c76;
		--k-other: #7b838b;
	}
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
	background: var(--bg);
	color: var(--text);
	font: 13px/1.45 var(--sans);
	display: grid;
	grid-template-rows: 44px minmax(0, 1fr);
	grid-template-columns: 272px minmax(0, 1fr) 300px;
	grid-template-areas: "top top top" "side stage inspect";
}
svg.icon { display: block; flex: none; }
header {
	grid-area: top;
	display: flex;
	align-items: center;
	gap: 10px;
	padding: 0 10px 0 14px;
	border-bottom: 1px solid var(--line);
	background: var(--panel);
	min-width: 0;
}
header .brand { display: flex; align-items: center; gap: 8px; color: var(--accent); flex: none; }
header h1 { font-size: 13px; margin: 0; font-weight: 650; color: var(--text); }
header .root { font-family: var(--mono); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
header .spacer { flex: 1; }
header .actions { display: flex; gap: 4px; }
.badge { font: 11px var(--mono); padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); white-space: nowrap; }
.badge.live { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 50%, var(--line)); }
.badge.edit { color: var(--warn); border-color: color-mix(in srgb, var(--warn) 45%, var(--line)); }
.badge.off { color: var(--error); }
aside, #inspect { overflow: auto; background: var(--panel); min-height: 0; }
aside { grid-area: side; border-right: 1px solid var(--line); display: flex; flex-direction: column; }
#inspect { grid-area: inspect; border-left: 1px solid var(--line); padding: 12px; display: flex; flex-direction: column; gap: 10px; }
.side-head { padding: 10px 10px 6px; display: flex; flex-direction: column; gap: 6px; }
#filter { width: 100%; }
#tree-note { color: var(--muted); font-size: 11px; min-height: 0; }
#tree-note:empty { display: none; }
input, select, button { font: inherit; color: inherit; }
input[type=search], select { background: var(--panel-2); border: 1px solid var(--line); border-radius: 6px; padding: 5px 8px; }
input[type=search]::placeholder { color: var(--muted); }
button { background: var(--panel-2); border: 1px solid var(--line); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
button:hover { border-color: var(--line-strong); background: var(--raised); }
button[aria-pressed=true] { background: var(--accent-soft); color: var(--accent); border-color: color-mix(in srgb, var(--accent) 60%, var(--line)); }
button:focus-visible, input:focus-visible, select:focus-visible, li:focus-visible, [tabindex]:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
button.tool { width: 30px; height: 30px; padding: 0; display: inline-grid; place-items: center; color: var(--text); }
button.tool[aria-pressed=true] { color: var(--accent); }
button.tool.labelled, button.labelled { width: auto; display: inline-flex; align-items: center; gap: 6px; padding: 0 10px 0 7px; height: 30px; }
button.tool[data-inactive][aria-pressed=true] { color: var(--muted); }
button.primary { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); font-weight: 600; }
button.primary:hover { background: color-mix(in srgb, var(--accent) 88%, var(--text)); }
button:disabled { opacity: .45; cursor: default; }
ul { list-style: none; margin: 0; padding: 0; }
#tree { flex: 1; overflow: auto; padding: 2px 0 12px; min-height: 0; }
#tree li { display: flex; align-items: center; gap: 6px; height: 26px; padding-right: 10px; cursor: pointer; white-space: nowrap; user-select: none; }
#tree li .name { overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 1; }
#tree li.file .name { font-family: var(--mono); font-size: 12px; }
#tree li.folder .name { font-weight: 550; }
#tree li .count { font: 11px var(--mono); color: var(--muted); }
#tree li:hover { background: var(--panel-2); }
#tree li[aria-selected=true] { background: var(--accent-soft); box-shadow: inset 2px 0 0 var(--accent); }
#tree .twisty { width: 12px; flex: none; color: var(--muted); display: grid; place-items: center; }
#tree .twisty svg { width: 12px; height: 12px; transition: transform .12s ease; }
#tree li[aria-expanded=true] .twisty svg { transform: rotate(90deg); }
.glyph { width: 16px; height: 16px; flex: none; display: grid; place-items: center; color: var(--muted); }
.folder-glyph { color: var(--k-model); opacity: .85; }
.glyph.has-thumb { background-image: conic-gradient(var(--check-b) 25%, var(--check-a) 0 50%, var(--check-b) 0 75%, var(--check-a) 0); background-size: 8px 8px; border-radius: 2px; box-shadow: 0 0 0 1px var(--line); }
.thumb-img { width: 16px; height: 16px; object-fit: contain; image-rendering: pixelated; display: block; }
.kind-png { color: var(--k-png); }
.kind-grid { color: var(--k-grid); }
.kind-mcpx { color: var(--k-mcpx); }
.kind-model { color: var(--k-model); }
.kind-mcmeta { color: var(--k-mcmeta); }
.kind-json { color: var(--k-json); }
.kind-text { color: var(--k-text); }
.kind-other { color: var(--k-other); }
#diagnostics { max-height: 38%; overflow: auto; border-top: 1px solid var(--line); flex: none; }
#diagnostics h2 { font-size: 12px; font-weight: 600; margin: 10px 12px 4px; }
#diagnostics li { padding: 6px 12px; border-top: 1px solid var(--line); cursor: default; overflow-wrap: anywhere; }
#diagnostics li.clickable { cursor: pointer; }
#diagnostics li.clickable:hover { background: var(--panel-2); }
#diagnostics .code { font: 11px var(--mono); }
#diagnostics .code.path { color: var(--muted); }
#diagnostics .error .code:first-child { color: var(--error); }
#diagnostics .warning .code:first-child { color: var(--warn); }
#diagnostics .msg { color: var(--muted); font-size: 12px; }
.verdict { padding: 0 12px 8px; font: 12px var(--mono); }
.verdict.pass { color: var(--accent); }
.verdict.fail { color: var(--error); }
main { grid-area: stage; display: grid; grid-template-rows: auto minmax(0, 1fr) auto; min-width: 0; min-height: 0; }
#toolbar { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; padding: 7px 12px; border-bottom: 1px solid var(--line); background: var(--panel); min-height: 45px; }
#toolbar .group { display: flex; gap: 4px; align-items: center; }
#toolbar .group + .group { padding-left: 12px; border-left: 1px solid var(--line); }
#toolbar label { color: var(--muted); font-size: 12px; display: flex; gap: 6px; align-items: center; }
#toolbar .badge.zoom { min-width: 64px; text-align: center; color: var(--text); padding: 3px 8px; }
.toolbar-title { font-weight: 600; }
#stage { position: relative; overflow: auto; display: grid; padding: 24px; background-color: var(--check-a); }
#stage > * { margin: auto; }
#stage[data-bg=checker] { background-image: conic-gradient(var(--check-b) 25%, transparent 0 50%, var(--check-b) 0 75%, transparent 0); background-size: 16px 16px; }
#stage[data-bg=dark] { background: #0b0b0c; }
#stage[data-bg=light] { background: #e9e8e3; }
#stage.is-home { background: var(--bg); padding: 0; display: block; }
#stage.pan-ready, #stage.pan-ready * { cursor: grab !important; }
#stage.panning, #stage.panning * { cursor: grabbing !important; }
#stage canvas, #stage img { image-rendering: pixelated; image-rendering: crisp-edges; }
.surface { position: relative; display: inline-block; line-height: 0; box-shadow: 0 0 0 1px rgba(127,127,127,.4); }
.pixel-grid { position: absolute; inset: 0; pointer-events: none; mix-blend-mode: difference; background-image: linear-gradient(to right, var(--grid-line) 1px, transparent 1px), linear-gradient(to bottom, var(--grid-line) 1px, transparent 1px); }
#stage pre { max-width: 100%; white-space: pre-wrap; font: 12px var(--mono); background: var(--panel); padding: 12px; border-radius: 8px; }
#stage .empty { color: var(--muted); text-align: center; max-width: 360px; }
#statusbar { display: flex; gap: 14px; align-items: center; padding: 0 12px; height: 28px; border-top: 1px solid var(--line); background: var(--panel); color: var(--muted); font: 11px var(--mono); white-space: nowrap; min-width: 0; }
#status { flex: 1; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
#status.error { color: var(--error); }
#readout { display: flex; gap: 8px; align-items: center; color: var(--text); flex: none; }
#readout .chip { width: 14px; height: 14px; border-radius: 3px; background: linear-gradient(var(--chip), var(--chip)), conic-gradient(#999 25%, #666 0 50%, #999 0 75%, #666 0); background-size: auto, 6px 6px; box-shadow: 0 0 0 1px var(--line-strong); }
#readout .rgba { color: var(--muted); }
#inspect section, .card { background: var(--panel-2); border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px 12px; }
#inspect section h2, .card h2 { font-size: 12px; font-weight: 600; margin: 0 0 8px; color: var(--text); }
.kv { display: grid; grid-template-columns: auto 1fr; gap: 3px 12px; font: 12px var(--mono); margin: 0; }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; overflow-wrap: anywhere; }
.layers li, .palette li { display: flex; gap: 8px; align-items: center; padding: 4px 0; font: 12px var(--mono); }
.palette li { cursor: pointer; border-radius: 6px; padding: 3px 6px; margin: 0 -6px; }
.palette li:hover { background: var(--raised); }
.palette li[aria-pressed=true] { background: var(--accent-soft); }
.swatch { width: 18px; height: 18px; border-radius: 4px; box-shadow: inset 0 0 0 1px var(--line-strong); flex: none; background-image: conic-gradient(#888 25%, #555 0 50%, #888 0 75%, #555 0); background-size: 8px 8px; position: relative; }
.swatch i { position: absolute; inset: 0; border-radius: 4px; }
.role { color: var(--muted); margin-left: auto; }
.range { display: grid; grid-template-columns: 52px 1fr 40px; gap: 6px; align-items: center; font: 12px var(--mono); margin: 4px 0; }
.note { color: var(--muted); font-size: 12px; margin: 6px 0 0; }
.error-text { color: var(--error); }
input[type=color] { width: 28px; height: 26px; padding: 0; border: 1px solid var(--line); border-radius: 4px; background: none; cursor: pointer; }
.palette li input[type=color] { width: 20px; height: 18px; margin-left: 4px; }
.edit-wrap { position: relative; line-height: 0; }
.edit-wrap .selection { position: absolute; outline: 1px dashed #fff; box-shadow: 0 0 0 1px #000; background: rgba(127,196,106,.18); pointer-events: none; }
.conflict { border: 1px solid var(--error); border-radius: 8px; padding: 8px 10px; margin: 8px 0; }
.conflict strong { color: var(--error); }
.conflict p { margin: 4px 0 8px; color: var(--muted); }
.conflict button { margin: 0 6px 6px 0; }
.palette li[aria-pressed=true] .swatch { box-shadow: 0 0 0 2px var(--accent); }
button.tool.mini { width: 22px; height: 22px; flex: none; }
.palette li button.tool.mini { margin-left: 4px; }
.recent { display: inline-flex; gap: 3px; align-items: center; }
button.swatch-button { padding: 2px; line-height: 0; border-radius: 5px; }
.edit-wrap .mirror-axis { position: absolute; pointer-events: none; border: 0 dashed var(--accent); }
.edit-wrap .mirror-axis.vertical { top: 0; bottom: 0; width: 0; border-left-width: 1px; }
.edit-wrap .mirror-axis.horizontal { left: 0; right: 0; height: 0; border-top-width: 1px; }
#inspect section h3 { font-size: 11px; font-weight: 600; margin: 10px 0 4px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; }
ol.steps { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; max-height: 220px; overflow: auto; }
ol.steps button { width: 100%; text-align: left; font: 11px var(--mono); padding: 3px 6px; background: none; border-color: transparent; overflow-wrap: anywhere; }
ol.steps button:hover { background: var(--raised); }
ol.steps button[aria-current=step] { background: var(--accent-soft); color: var(--accent); border-color: color-mix(in srgb, var(--accent) 50%, var(--line)); }
ol.steps li.undone button { color: var(--muted); text-decoration: line-through; }
pre.summary { font: 11px var(--mono); background: var(--panel); padding: 8px; border-radius: 6px; white-space: pre-wrap; overflow-wrap: anywhere; }
.nine-wrap { display: flex; flex-direction: column; align-items: center; gap: 8px; }
.nine-editor { position: relative; line-height: 0; }
.nine-editor .guide { position: absolute; background: #ff5ab4; }
.nine-editor .guide.v { top: 0; bottom: 0; width: 2px; margin-left: -1px; cursor: ew-resize; }
.nine-editor .guide.h { left: 0; right: 0; height: 2px; margin-top: -1px; cursor: ns-resize; }
.nine-editor .guide::after { content: ""; position: absolute; inset: -5px; }
.nine-editor .guide:focus-visible { outline: 2px solid var(--accent); }
.nine-actions { display: flex; gap: 6px; align-items: center; }
#stage:has(.nine-wrap) { display: flex; flex-direction: column; align-items: center; justify-content: flex-start; }
#stage:has(.nine-wrap) > * { margin: 0; flex: none; }
#stage:has(.nine-wrap) > .nine-wrap { margin: auto 0 20px; }
#stage:has(.nine-wrap) > :last-child { margin-bottom: auto; }
.compare-pair { display: flex; flex-wrap: wrap; gap: 2px 24px; align-items: flex-start; justify-content: center; }
.compare-figure { margin: 0; display: flex; flex-direction: column; align-items: center; gap: 6px; }
.compare-figure figcaption { font: 11px var(--mono); color: var(--muted); background: var(--panel); padding: 1px 6px; border-radius: 4px; max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.legend li { display: flex; gap: 8px; align-items: center; padding: 3px 0; font-size: 12px; }
ol.frames { list-style: none; margin: 8px 0 0; padding: 0; display: flex; flex-direction: column; gap: 2px; max-height: 220px; overflow: auto; }
ol.frames button { width: 100%; text-align: left; font: 11px var(--mono); padding: 3px 6px; background: none; border-color: transparent; overflow-wrap: anywhere; }
ol.frames button:hover { background: var(--raised); }
ol.frames button[aria-current=step] { background: var(--accent-soft); color: var(--accent); border-color: color-mix(in srgb, var(--accent) 50%, var(--line)); }
#stage:has(.markdown) { background: var(--bg); display: block; }
.markdown { max-width: 760px; margin: 0 auto; padding: 4px 8px 32px; line-height: 1.6; color: var(--text); overflow-wrap: anywhere; }
.markdown h1, .markdown h2, .markdown h3, .markdown h4, .markdown h5, .markdown h6 { line-height: 1.25; margin: 1.4em 0 .5em; font-weight: 650; }
.markdown h1 { font-size: 24px; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
.markdown h2 { font-size: 19px; padding-bottom: 4px; border-bottom: 1px solid var(--line); }
.markdown h3 { font-size: 16px; }
.markdown h4, .markdown h5, .markdown h6 { font-size: 14px; }
.markdown > :first-child { margin-top: 0; }
.markdown p, .markdown ul, .markdown ol, .markdown blockquote { margin: 0 0 .9em; }
.markdown ul { list-style: disc; padding-left: 1.4em; }
.markdown ol { list-style: decimal; padding-left: 1.6em; }
.markdown blockquote { border-left: 3px solid var(--line-strong); padding: 2px 12px; color: var(--muted); }
.markdown code { font: 12px var(--mono); background: var(--panel-2); padding: 1px 4px; border-radius: 4px; }
#stage .markdown pre { margin: 0 0 1em; padding: 10px 12px; overflow: auto; white-space: pre; background: var(--panel); border: 1px solid var(--line); }
.markdown pre code { background: none; padding: 0; }
.markdown hr { border: 0; border-top: 1px solid var(--line); margin: 1.4em 0; }
.markdown a { color: var(--accent); }
.home { max-width: 980px; margin: 0 auto; padding: 28px 28px 40px; display: flex; flex-direction: column; gap: 22px; }
.home-title { font-size: 22px; line-height: 1.2; font-weight: 650; margin: 0 0 6px; font-family: var(--mono); letter-spacing: -.01em; overflow-wrap: anywhere; }
.home-meta { display: flex; flex-wrap: wrap; gap: 4px 0; margin: 0; color: var(--muted); }
.home-meta span + span::before { content: ""; display: inline-block; width: 1px; height: 11px; background: var(--line-strong); margin: 0 10px; vertical-align: -1px; }
.home-hint { margin: 10px 0 0; color: var(--muted); }
.home-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; align-items: start; }
.card { background: var(--panel); }
.composition { display: flex; gap: 2px; height: 10px; border-radius: 3px; overflow: hidden; margin: 2px 0 12px; }
.composition .part { background: currentColor; min-width: 3px; }
.kinds li, .codes li { display: flex; align-items: center; gap: 8px; padding: 4px 0; border-top: 1px solid var(--line); }
.kinds li:first-child, .codes li:first-child { border-top: 0; }
.kind-name { flex: 1; color: var(--text); }
.kind-count { font: 12px var(--mono); color: var(--muted); }
.codes .code { flex: 1; font: 12px var(--mono); overflow-wrap: anywhere; }
.codes .error .code { color: var(--error); }
.codes .warning .code { color: var(--warn); }
.verdict-line { display: flex; gap: 10px; align-items: baseline; margin-bottom: 8px; }
.verdict-line strong { font-size: 16px; }
.verdict-line.pass strong { color: var(--accent); }
.verdict-line.fail strong { color: var(--error); }
.verdict-line span { color: var(--muted); }
.recent-list { display: flex; flex-direction: column; gap: 2px; }
.recent-item { display: flex; align-items: center; gap: 8px; width: 100%; text-align: left; background: none; border-color: transparent; padding: 5px 6px; }
.recent-item:hover { background: var(--panel-2); border-color: var(--line); }
.recent-name { font: 12px var(--mono); }
.recent-dir { color: var(--muted); font-size: 12px; margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; }
.shortcut-groups { display: grid; gap: 12px; }
.shortcut-group h3 { font-size: 12px; font-weight: 600; margin: 0 0 4px; color: var(--muted); }
.shortcuts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 0; align-items: center; }
.shortcuts dt { display: flex; gap: 3px; align-items: center; }
.shortcuts dd { margin: 0; }
.shortcuts .plus { color: var(--muted); font-size: 11px; }
kbd { font: 11px var(--mono); padding: 1px 6px; border-radius: 4px; border: 1px solid var(--line-strong); border-bottom-width: 2px; background: var(--raised); color: var(--text); white-space: nowrap; }
dialog#shortcuts { width: min(640px, calc(100vw - 32px)); max-height: calc(100vh - 64px); overflow: auto; background: var(--panel); color: var(--text); border: 1px solid var(--line-strong); border-radius: 10px; padding: 16px 18px 18px; }
dialog#shortcuts::backdrop { background: var(--backdrop); }
dialog#shortcuts .shortcut-groups { grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px 24px; }
.dialog-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 12px; }
.dialog-head h2 { margin: 0; font-size: 15px; font-weight: 650; }
@media (prefers-reduced-motion: reduce) {
	#tree .twisty svg { transition: none; }
}
@media (max-width: 1100px) {
	body { grid-template-columns: 236px minmax(0, 1fr) 260px; }
}
@media (max-width: 900px) {
	body { grid-template-columns: 220px minmax(0, 1fr); grid-template-areas: "top top" "side stage"; }
	#inspect { display: none; }
	header .root { display: none; }
}
@media (max-width: 640px) {
	body { grid-template-columns: minmax(0, 1fr); grid-template-rows: 44px minmax(0, 34vh) minmax(0, 1fr); grid-template-areas: "top" "side" "stage"; }
	aside { border-right: 0; border-bottom: 1px solid var(--line); }
	#mode-badge { display: none; }
	.home { padding: 20px 16px 32px; }
	.home-cards { grid-template-columns: minmax(0, 1fr); }
	#readout .rgba { display: none; }
}
`;

export function studioPageHtml(title: string, writeToken?: string): string {
	const safeTitle = title
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
${writeToken === undefined ? "" : `<meta name="mc-asset-write-token" content="${writeToken}">\n`}<title>mc-asset studio · ${safeTitle}</title>
<style>${STUDIO_STYLES}</style>
</head>
<body>
<header>
	<span class="brand" id="brand"><h1>mc-asset studio</h1></span>
	<span class="root" id="root-label">${safeTitle}</span>
	<span class="spacer"></span>
	<span class="badge" id="mode-badge">read-only</span>
	<span class="badge" id="live-badge">connecting</span>
	<span class="actions">
		<button type="button" class="tool" id="home-button" aria-label="Overview" title="Overview (H)" aria-keyshortcuts="H"></button>
		<button type="button" class="tool" id="help-button" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" aria-keyshortcuts="Shift+?"></button>
	</span>
</header>
<aside aria-label="Assets">
	<div class="side-head">
		<input type="search" id="filter" placeholder="Filter assets  /" aria-label="Filter assets" aria-keyshortcuts="/" autocomplete="off" spellcheck="false">
		<div id="tree-note" role="status" aria-live="polite"></div>
	</div>
	<ul id="tree" role="tree" aria-label="Asset files"></ul>
	<div id="diagnostics" hidden>
		<h2>Pack check</h2>
		<div class="verdict" id="verdict">Running validate-pack…</div>
		<ul id="findings"></ul>
	</div>
</aside>
<main>
	<div id="toolbar" role="toolbar" aria-label="View controls"></div>
	<div id="stage" data-bg="checker" class="is-home"><p class="empty">Loading assets…</p></div>
	<div id="statusbar">
		<span id="status" role="status" aria-live="polite"></span>
		<span id="readout" aria-label="Pixel under the pointer"></span>
	</div>
</main>
<div id="inspect" aria-label="Inspector"></div>
<dialog id="shortcuts" aria-labelledby="shortcuts-title"></dialog>
<script type="module" src="/client.js"></script>
</body>
</html>
`;
}

export function missingClientHtml(): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>mc-asset studio</title><style>${STUDIO_STYLES}</style></head><body><main style="grid-area: stage; padding: 24px"><p>The studio client bundle is missing. Run <code>bun run build</code> once, then restart <code>mc-asset studio</code>.</p></main></body></html>`;
}
