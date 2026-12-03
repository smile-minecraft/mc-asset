import * as vscode from "vscode";
import { findPaletteColors, formatHexColor, toByte } from "./colors.ts";

const LANGUAGES = ["mcpx", "mc-asset-grid"] as const;

function isPixelDocument(document: vscode.TextDocument): boolean {
	return (LANGUAGES as readonly string[]).includes(document.languageId);
}

function nonce(): string {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
	const bytes = new Uint8Array(24);
	globalThis.crypto.getRandomValues(bytes);
	return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

/** One preview panel that follows the active .mcpx / .grid editor. */
class PreviewPanel {
	private static current: PreviewPanel | undefined;
	private readonly disposables: vscode.Disposable[] = [];
	private document: vscode.TextDocument | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;

	static show(context: vscode.ExtensionContext, document: vscode.TextDocument): void {
		if (PreviewPanel.current !== undefined) {
			PreviewPanel.current.panel.reveal(vscode.ViewColumn.Beside, true);
			PreviewPanel.current.follow(document);
			return;
		}
		const panel = vscode.window.createWebviewPanel(
			"mcAsset.preview",
			"Pixel Preview",
			{ viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
			{
				enableScripts: true,
				retainContextWhenHidden: true,
				localResourceRoots: [vscode.Uri.joinPath(context.extensionUri, "dist")],
			},
		);
		PreviewPanel.current = new PreviewPanel(panel, context, document);
	}

	private constructor(
		private readonly panel: vscode.WebviewPanel,
		context: vscode.ExtensionContext,
		document: vscode.TextDocument,
	) {
		const script = panel.webview.asWebviewUri(
			vscode.Uri.joinPath(context.extensionUri, "dist", "webview.js"),
		);
		const token = nonce();
		const csp = [
			"default-src 'none'",
			`img-src ${panel.webview.cspSource} data: blob:`,
			`style-src ${panel.webview.cspSource} 'unsafe-inline'`,
			`script-src 'nonce-${token}'`,
		].join("; ");
		panel.webview.html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pixel Preview</title></head>
<body><div id="app"></div>
<script type="module" nonce="${token}" src="${script.toString()}"></script>
</body></html>`;
		this.disposables.push(
			panel.onDidDispose(() => this.dispose()),
			panel.webview.onDidReceiveMessage((message: { type?: string }) => {
				if (message.type === "ready") this.post();
			}),
			vscode.workspace.onDidChangeTextDocument((event) => {
				if (event.document === this.document) this.schedule();
			}),
			vscode.window.onDidChangeActiveTextEditor((editor) => {
				if (editor !== undefined && isPixelDocument(editor.document)) {
					this.follow(editor.document);
				}
			}),
		);
		this.follow(document);
	}

	private follow(document: vscode.TextDocument): void {
		this.document = document;
		this.panel.title = `Preview ${vscode.workspace.asRelativePath(document.uri)}`;
		this.post();
	}

	private schedule(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = setTimeout(() => this.post(), 120);
	}

	private post(): void {
		const document = this.document;
		if (document === undefined) return;
		void this.panel.webview.postMessage({
			type: "update",
			kind: document.languageId === "mcpx" ? "mcpx" : "grid",
			name: vscode.workspace.asRelativePath(document.uri),
			text: document.getText(),
		});
	}

	private dispose(): void {
		PreviewPanel.current = undefined;
		if (this.timer !== undefined) clearTimeout(this.timer);
		for (const disposable of this.disposables) disposable.dispose();
	}
}

export function activate(context: vscode.ExtensionContext): void {
	context.subscriptions.push(
		vscode.languages.registerColorProvider(
			LANGUAGES.map((language) => ({ language })),
			{
				provideDocumentColors(document) {
					return findPaletteColors(document.getText()).map(
						(color) =>
							new vscode.ColorInformation(
								new vscode.Range(color.line, color.start, color.line, color.end),
								new vscode.Color(color.r / 255, color.g / 255, color.b / 255, color.a / 255),
							),
					);
				},
				provideColorPresentations(color) {
					return [
						new vscode.ColorPresentation(
							formatHexColor(
								toByte(color.red),
								toByte(color.green),
								toByte(color.blue),
								toByte(color.alpha),
							),
						),
					];
				},
			},
		),
		vscode.commands.registerCommand("mcAsset.showPreview", () => {
			const editor = vscode.window.activeTextEditor;
			if (editor === undefined || !isPixelDocument(editor.document)) {
				void vscode.window.showInformationMessage(
					"Open a .mcpx or .grid file to preview it.",
				);
				return;
			}
			PreviewPanel.show(context, editor.document);
		}),
	);
}

export function deactivate(): void {}
