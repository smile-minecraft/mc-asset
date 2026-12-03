/**
 * The studio keyboard map. The home overview, the `?` dialog, and toolbar
 * tooltips all read from this one table so they never disagree.
 */

export interface Shortcut {
	readonly keys: readonly string[];
	readonly action: string;
	/** The keys are alternatives (shown with `/`), not a chord. */
	readonly either?: boolean;
	/** Only active with `--allow-write`. */
	readonly editing?: boolean;
}

export interface ShortcutGroup {
	readonly title: string;
	readonly items: readonly Shortcut[];
}

export const SHORTCUTS: readonly ShortcutGroup[] = [
	{
		title: "Navigate",
		items: [
			{ keys: ["/"], action: "Filter assets" },
			{
				keys: ["↑", "↓"],
				either: true,
				action: "Move through the asset tree",
			},
			{ keys: ["→", "←"], either: true, action: "Open or close a folder" },
			{ keys: ["Enter"], action: "Open the file or toggle the folder" },
			{ keys: ["H"], action: "Back to the overview" },
			{ keys: ["?"], action: "Show keyboard shortcuts" },
		],
	},
	{
		title: "Canvas",
		items: [
			{ keys: ["+"], action: "Zoom in" },
			{ keys: ["−"], action: "Zoom out" },
			{ keys: ["0"], action: "Fit to view" },
			{ keys: ["Ctrl/Cmd", "Wheel"], action: "Zoom at the pointer" },
			{ keys: ["Space", "Drag"], action: "Pan the canvas" },
			{ keys: ["G"], action: "Toggle the pixel grid" },
		],
	},
	{
		title: "Edit",
		items: [
			{ keys: ["B"], action: "Brush", editing: true },
			{ keys: ["E"], action: "Eraser", editing: true },
			{ keys: ["F"], action: "Flood fill", editing: true },
			{ keys: ["L"], action: "Line", editing: true },
			{ keys: ["R"], action: "Rectangle", editing: true },
			{ keys: ["Shift", "Drag"], action: "Filled rectangle", editing: true },
			{ keys: ["I"], action: "Color picker", editing: true },
			{ keys: ["M"], action: "Rectangle selection", editing: true },
			{
				keys: ["Alt", "Click"],
				action: "Highlight a palette entry's pixels",
				editing: true,
			},
			{ keys: ["Ctrl/Cmd", "Z"], action: "Undo", editing: true },
			{ keys: ["Ctrl/Cmd", "Shift", "Z"], action: "Redo", editing: true },
			{ keys: ["Ctrl/Cmd", "S"], action: "Write staged edits", editing: true },
		],
	},
];

/** `Zoom in (+)` style tooltip text for an action in the table. */
export function withShortcut(label: string, action: string): string {
	for (const group of SHORTCUTS) {
		const item = group.items.find((entry) => entry.action === action);
		if (item !== undefined)
			return `${label} (${item.keys.join(item.either === true ? " / " : "+")})`;
	}
	return label;
}
