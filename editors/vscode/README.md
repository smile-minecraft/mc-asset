# mc-asset for VS Code and Cursor

Editor support for the [mc-asset](https://github.com/smile-minecraft/mc-asset) text pixel formats `.mcpx` and `.grid`:

- **Syntax highlighting** for the header, section headers (`[canvas]`, `[palette]`, `[layer <id>]`, `[region <id>]`, `[grid]`, `[grid tokens]`, `[mask]`), key/value lines, palette symbols, colors and roles, `;` comments, and grid or mask cells.
- **Inline color swatches** next to every palette color. The color picker writes canonical `#RRGGBBAA`, the same form the `.mcpx` serializer writes.
- **Live pixel preview** (*mc-asset: Open Pixel Preview to the Side*, also on the editor title bar). The preview re-renders as you type, follows the active `.mcpx` / `.grid` editor, and has integer zoom, a fit mode, checker / dark / light backgrounds, and per-layer visibility toggles. Parse errors are shown with their error code.

The preview parses and composites with the browser-safe mc-asset SDK (`src/sdk/browser.ts`), so the pixels match `mc-asset render`.

## Build and install locally

This extension is not published to the Marketplace. From this directory:

```sh
bun install --frozen-lockfile
bun run build       # dist/extension.js and dist/webview.js
bun run typecheck
bun run test
bun run package     # dist/mc-asset-vscode.vsix
code --install-extension dist/mc-asset-vscode.vsix    # or: cursor --install-extension ...
```

The extension has its own `package.json` and lockfile; nothing here is part of the `mc-asset` npm package or the CLI bundle.
