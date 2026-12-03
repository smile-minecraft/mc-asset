/**
 * The workbench HTML shell. Styles are inline (allowed by the page CSP);
 * the only script is `/client.js`, served from the same origin.
 */
export const STUDIO_STYLES = `
:root {
	color-scheme: dark;
	--bg: #16171a;
	--panel: #1e2024;
	--panel-2: #25282d;
	--line: #33363c;
	--text: #e6e6e3;
	--muted: #9a9c9f;
	--accent: #7fc46a;
	--accent-ink: #10200a;
	--warn: #e0b04a;
	--error: #e2665c;
	--mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
	--sans: system-ui, -apple-system, "Segoe UI", sans-serif;
}
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
	background: var(--bg);
	color: var(--text);
	font: 13px/1.45 var(--sans);
	display: grid;
	grid-template-rows: 44px 1fr;
	grid-template-columns: 280px 1fr 300px;
	grid-template-areas: "top top top" "side stage inspect";
}
header {
	grid-area: top;
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 0 14px;
	border-bottom: 1px solid var(--line);
	background: var(--panel);
}
header h1 { font-size: 13px; margin: 0; font-weight: 600; letter-spacing: .02em; }
header .root { font-family: var(--mono); color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
header .spacer { flex: 1; }
.badge { font: 11px var(--mono); padding: 2px 8px; border-radius: 999px; border: 1px solid var(--line); color: var(--muted); }
.badge.live { color: var(--accent); border-color: color-mix(in srgb, var(--accent) 50%, var(--line)); }
.badge.off { color: var(--error); }
aside, #inspect { overflow: auto; background: var(--panel); }
aside { grid-area: side; border-right: 1px solid var(--line); display: flex; flex-direction: column; }
#inspect { grid-area: inspect; border-left: 1px solid var(--line); padding: 12px; }
section h2 { font-size: 11px; text-transform: uppercase; letter-spacing: .08em; color: var(--muted); margin: 14px 12px 6px; font-weight: 600; }
#inspect section h2 { margin: 12px 0 6px; }
#filter { margin: 10px 12px 0; width: calc(100% - 24px); }
input, select, button { font: inherit; color: inherit; }
input[type=search], select { background: var(--panel-2); border: 1px solid var(--line); border-radius: 6px; padding: 5px 8px; }
button { background: var(--panel-2); border: 1px solid var(--line); border-radius: 6px; padding: 4px 10px; cursor: pointer; }
button:hover { border-color: var(--muted); }
button[aria-pressed=true] { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
button:focus-visible, input:focus-visible, select:focus-visible, li:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
ul { list-style: none; margin: 0; padding: 0; }
#tree { flex: 1; overflow: auto; padding-bottom: 12px; }
#tree li { padding: 3px 12px; font-family: var(--mono); font-size: 12px; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#tree li:hover { background: var(--panel-2); }
#tree li[aria-selected=true] { background: color-mix(in srgb, var(--accent) 22%, transparent); color: #fff; }
#tree li .dir { color: var(--muted); }
#diagnostics { max-height: 38%; overflow: auto; border-top: 1px solid var(--line); }
#diagnostics li { padding: 6px 12px; border-bottom: 1px solid var(--line); cursor: default; overflow-wrap: anywhere; }
#diagnostics li.clickable { cursor: pointer; }
#diagnostics li.clickable:hover { background: var(--panel-2); }
#diagnostics .code { font: 11px var(--mono); }
#diagnostics .error .code { color: var(--error); }
#diagnostics .warning .code { color: var(--warn); }
#diagnostics .msg { color: var(--muted); font-size: 12px; }
#diagnostics .verdict { padding: 6px 12px; font: 12px var(--mono); }
main { grid-area: stage; display: grid; grid-template-rows: auto 1fr auto; min-width: 0; min-height: 0; }
#toolbar { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 8px 12px; border-bottom: 1px solid var(--line); background: var(--panel); min-height: 44px; }
#toolbar .group { display: flex; gap: 4px; align-items: center; padding-right: 8px; margin-right: 2px; border-right: 1px solid var(--line); }
#toolbar .group:last-child { border-right: 0; }
#toolbar label { color: var(--muted); font-size: 12px; display: flex; gap: 6px; align-items: center; }
#stage { position: relative; overflow: auto; display: grid; place-items: center; padding: 24px; }
#stage.bg-checker { background-color: #2a2c30; background-image: conic-gradient(#3a3d42 25%, transparent 0 50%, #3a3d42 0 75%, transparent 0); background-size: 16px 16px; }
#stage.bg-dark { background: #0b0b0c; }
#stage.bg-light { background: #e9e8e3; }
#stage canvas { image-rendering: pixelated; image-rendering: crisp-edges; box-shadow: 0 0 0 1px rgba(127,127,127,.35); }
#stage pre { max-width: 100%; white-space: pre-wrap; font: 12px var(--mono); background: var(--panel); padding: 12px; border-radius: 8px; }
#stage .empty { color: var(--muted); text-align: center; max-width: 360px; }
#status { padding: 6px 12px; border-top: 1px solid var(--line); background: var(--panel); color: var(--muted); font: 11px var(--mono); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#status.error { color: var(--error); }
.kv { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; font: 12px var(--mono); }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; overflow-wrap: anywhere; }
.layers li, .palette li { display: flex; gap: 8px; align-items: center; padding: 4px 0; font: 12px var(--mono); }
.palette li { cursor: pointer; border-radius: 6px; padding: 3px 6px; margin: 0 -6px; }
.palette li:hover { background: var(--panel-2); }
.palette li[aria-pressed=true] { background: color-mix(in srgb, var(--accent) 22%, transparent); }
.swatch { width: 18px; height: 18px; border-radius: 4px; box-shadow: inset 0 0 0 1px rgba(255,255,255,.18); flex: none; background-image: conic-gradient(#888 25%, #555 0 50%, #888 0 75%, #555 0); background-size: 8px 8px; position: relative; }
.swatch i { position: absolute; inset: 0; border-radius: 4px; }
.role { color: var(--muted); margin-left: auto; }
.range { display: grid; grid-template-columns: 52px 1fr 40px; gap: 6px; align-items: center; font: 12px var(--mono); margin: 4px 0; }
.note { color: var(--muted); font-size: 12px; }
@media (max-width: 900px) {
	body { grid-template-columns: 220px 1fr; grid-template-areas: "top top" "side stage"; }
	#inspect { display: none; }
}
`;

export function studioPageHtml(title: string): string {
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
<title>mc-asset studio · ${safeTitle}</title>
<style>${STUDIO_STYLES}</style>
</head>
<body>
<header>
	<h1>mc-asset studio</h1>
	<span class="root" id="root-label">${safeTitle}</span>
	<span class="spacer"></span>
	<span class="badge" id="mode-badge">read-only</span>
	<span class="badge" id="live-badge">connecting</span>
</header>
<aside aria-label="Assets">
	<input type="search" id="filter" placeholder="Filter assets" aria-label="Filter assets">
	<section><h2>Assets</h2></section>
	<ul id="tree" role="listbox" aria-label="Asset files"></ul>
	<div id="diagnostics" hidden>
		<section><h2>validate-pack</h2></section>
		<div class="verdict" id="verdict"></div>
		<ul id="findings"></ul>
	</div>
</aside>
<main>
	<div id="toolbar" role="toolbar" aria-label="View controls"></div>
	<div id="stage" class="bg-checker"><p class="empty">Pick an asset on the left.</p></div>
	<div id="status" role="status" aria-live="polite"></div>
</main>
<div id="inspect" aria-label="Inspector"></div>
<script type="module" src="/client.js"></script>
</body>
</html>
`;
}

export function missingClientHtml(): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>mc-asset studio</title><style>${STUDIO_STYLES}</style></head><body><main style="grid-area: stage; padding: 24px"><p>The studio client bundle is missing. Run <code>bun run build</code> once, then restart <code>mc-asset studio</code>.</p></main></body></html>`;
}
