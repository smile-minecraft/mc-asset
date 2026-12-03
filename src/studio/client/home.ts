/// <reference lib="dom" />
/**
 * The overview shown while no asset is open: what the root holds, the
 * validate-pack verdict for a resource pack, recently opened files, and the
 * keyboard map.
 */
import {
	ASSET_KIND_LABELS,
	ASSET_KIND_ORDER,
	type AssetKind,
	type AssetStats,
	assetKind,
	formatBytes,
	hasThumbnail,
} from "./assets.ts";
import { h } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import { SHORTCUTS } from "./shortcuts.ts";

export interface Finding {
	readonly code: string;
	readonly level: "error" | "warning";
	readonly message: string;
	readonly path?: string;
}

export interface ValidateResponse {
	readonly available: boolean;
	readonly error?: string;
	readonly report?: {
		readonly verdict: "pass" | "fail";
		readonly target: string;
		readonly findings: readonly Finding[];
	};
}

export type ValidationState =
	| { readonly state: "idle" }
	| { readonly state: "loading" }
	| { readonly state: "done"; readonly result: ValidateResponse }
	| { readonly state: "failed"; readonly message: string };

export interface HomeContext {
	readonly name: string;
	readonly pack: boolean;
	readonly writable: boolean;
	readonly stats: AssetStats;
	readonly validation: ValidationState;
	readonly recent: readonly { path: string; size: number }[];
	readonly persistent: boolean;
	open(path: string): void;
	thumbnail(
		slot: HTMLElement,
		path: string,
		kind: AssetKind,
		size: number,
	): void;
}

export function kindIcon(kind: AssetKind): IconName {
	return kind;
}

/** A 16 px slot holding the type icon, later replaced by a thumbnail. */
export function fileGlyph(
	ctx: Pick<HomeContext, "thumbnail">,
	path: string,
	size: number,
): HTMLElement {
	const kind = assetKind(path);
	const slot = h("span", { className: `glyph kind-${kind}` }, [
		icon(kindIcon(kind)),
	]);
	if (hasThumbnail(kind)) ctx.thumbnail(slot, path, kind, size);
	return slot;
}

function card(
	title: string,
	className: string,
	children: (Node | string)[],
): HTMLElement {
	return h("section", { className: `card ${className}` }, [
		h("h2", {}, [title]),
		...children,
	]);
}

function plural(count: number, one: string, many = `${one}s`): string {
	return `${count} ${count === 1 ? one : many}`;
}

function composition(stats: AssetStats): HTMLElement {
	const kinds = ASSET_KIND_ORDER.filter((kind) => stats.byKind[kind] > 0);
	const bar = h(
		"div",
		{ className: "composition", "aria-hidden": "true" },
		kinds.map((kind) => {
			const part = h("span", { className: `part kind-${kind}` });
			part.style.flexGrow = String(stats.byKind[kind]);
			return part;
		}),
	);
	const list = h(
		"ul",
		{ className: "kinds" },
		kinds.map((kind) =>
			h("li", {}, [
				h("span", { className: `glyph kind-${kind}` }, [icon(kindIcon(kind))]),
				h("span", { className: "kind-name" }, [ASSET_KIND_LABELS[kind]]),
				h("span", { className: "kind-count" }, [String(stats.byKind[kind])]),
			]),
		),
	);
	return h("div", {}, [bar, list]);
}

function packCheck(ctx: HomeContext): HTMLElement {
	const validation = ctx.validation;
	if (validation.state === "idle" || validation.state === "loading") {
		return card("Pack check", "pack-check", [
			h("p", { className: "note" }, ["Running validate-pack…"]),
		]);
	}
	if (validation.state === "failed") {
		return card("Pack check", "pack-check", [
			h("p", { className: "note error-text" }, [
				`validate-pack could not run: ${validation.message}`,
			]),
		]);
	}
	const result = validation.result;
	if (result.error !== undefined || result.report === undefined) {
		return card("Pack check", "pack-check", [
			h("p", { className: "note error-text" }, [
				`validate-pack could not run: ${result.error ?? "no report"}`,
			]),
		]);
	}
	const report = result.report;
	const errors = report.findings.filter((f) => f.level === "error").length;
	const warnings = report.findings.length - errors;
	const byCode = new Map<string, { level: Finding["level"]; count: number }>();
	for (const finding of report.findings) {
		const entry = byCode.get(finding.code);
		if (entry === undefined)
			byCode.set(finding.code, { level: finding.level, count: 1 });
		else entry.count += 1;
	}
	const codes = [...byCode.entries()]
		.sort((a, b) =>
			a[1].level !== b[1].level
				? a[1].level === "error"
					? -1
					: 1
				: b[1].count - a[1].count || (a[0] < b[0] ? -1 : 1),
		)
		.slice(0, 6);
	const verdict = h("div", { className: `verdict-line ${report.verdict}` }, [
		h("strong", {}, [report.verdict === "pass" ? "Passes" : "Fails"]),
		h("span", {}, [
			`${plural(errors, "error")}, ${plural(warnings, "warning")}`,
		]),
	]);
	const firstOpenable = report.findings.find(
		(finding) => finding.path !== undefined,
	);
	return card("Pack check", "pack-check", [
		verdict,
		codes.length === 0
			? h("p", { className: "note" }, ["No findings."])
			: h(
					"ul",
					{ className: "codes" },
					codes.map(([code, entry]) =>
						h("li", { className: entry.level }, [
							h("span", { className: "code" }, [code]),
							h("span", { className: "kind-count" }, [String(entry.count)]),
						]),
					),
				),
		firstOpenable?.path === undefined
			? ""
			: h("p", { className: "note" }, [
					"The full list is under the asset tree; click a finding to open its file.",
				]),
	]);
}

function recentList(ctx: HomeContext): HTMLElement {
	if (ctx.recent.length === 0) {
		return card("Recently opened", "recent", [
			h("p", { className: "note" }, [
				ctx.persistent
					? "Files you open show up here."
					: "Browser storage is unavailable, so recent files are kept for this tab only.",
			]),
		]);
	}
	return card("Recently opened", "recent", [
		h(
			"ul",
			{ className: "recent-list" },
			ctx.recent.map((file) => {
				const slash = file.path.lastIndexOf("/");
				return h("li", {}, [
					h(
						"button",
						{
							type: "button",
							className: "recent-item",
							title: file.path,
							onclick: () => ctx.open(file.path),
						},
						[
							fileGlyph(ctx, file.path, file.size),
							h("span", { className: "recent-name" }, [
								file.path.slice(slash + 1),
							]),
							h("span", { className: "recent-dir" }, [
								slash < 0 ? "" : file.path.slice(0, slash),
							]),
						],
					),
				]);
			}),
		),
	]);
}

export function shortcutTable(writable: boolean): HTMLElement {
	return h(
		"div",
		{ className: "shortcut-groups" },
		SHORTCUTS.filter((group) =>
			group.items.some((item) => writable || item.editing !== true),
		).map((group) =>
			h("div", { className: "shortcut-group" }, [
				h("h3", {}, [group.title]),
				h(
					"dl",
					{ className: "shortcuts" },
					group.items
						.filter((item) => writable || item.editing !== true)
						.flatMap((item) => [
							h(
								"dt",
								{},
								item.keys.flatMap((key, index) => [
									index === 0
										? ""
										: h("span", { className: "plus" }, [
												item.either === true ? "/" : "+",
											]),
									h("kbd", {}, [key]),
								]),
							),
							h("dd", {}, [item.action]),
						]),
				),
			]),
		),
	);
}

export function renderHome(ctx: HomeContext): HTMLElement {
	const stats = ctx.stats;
	const heading = h("div", { className: "home-head" }, [
		h("h2", { className: "home-title" }, [ctx.name]),
		h("p", { className: "home-meta" }, [
			h("span", {}, [ctx.pack ? "Resource pack" : "Folder"]),
			h("span", {}, [plural(stats.total, "file")]),
			h("span", {}, [plural(stats.folders, "folder")]),
			h("span", {}, [formatBytes(stats.totalBytes)]),
			h("span", {}, [ctx.writable ? "Editing enabled" : "Read-only"]),
		]),
		h("p", { className: "home-hint" }, [
			"Open a file from the tree on the left, or press ",
			h("kbd", {}, ["/"]),
			" to filter by name.",
		]),
	]);
	const cards: HTMLElement[] = [
		card("What's here", "contents", [
			stats.total === 0
				? h("p", { className: "note" }, ["No files under this root yet."])
				: composition(stats),
		]),
	];
	if (ctx.pack) cards.push(packCheck(ctx));
	cards.push(
		recentList(ctx),
		card("Keyboard", "keys", [shortcutTable(ctx.writable)]),
	);
	return h("div", { className: "home" }, [
		heading,
		h("div", { className: "home-cards" }, cards),
	]);
}
