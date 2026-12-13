# ROT13 — global plugin for Thymer

Adds two commands to the Command Palette (Ctrl/Cmd+P):

- **ROT13: Selection**: applies ROT13 to the selected text, even across several lines.
- **ROT13: Whole page**: applies ROT13 to every line of the active page (the page title is left unchanged).

Only text is changed (plain, bold, italic, code, and the title of titled links). URLs, hashtags, mentions, references, dates and icons stay as they are. ROT13 undoes itself: run the same command again to get the original text back.

## Installation from URL

As a workspace administrator: **Plugins → Add plugin → Install from URL** and paste:

```
https://github.com/han-rucan/thymer-plugin-rot13
```

## Manual installation

1. In Thymer: Command Palette → **Plugins** → **Add Plugin** → **Create a Plugin** (global plugin).
2. In **Custom Code**, delete the whole template that is already there (`class Plugin … onLoad() { … }`) and paste `plugin.js` in its place. Do not paste it inside `onLoad()`. Then paste `plugin.json` into **Configuration** and choose **Preview → Save**.

## Tests

```bash
node --test
```

They cover the pure logic (ROT13 and segment transformation). Reading the selection depends on Thymer's DOM, because the SDK has no API for the selection: test it in the app.

## License

MIT, see [LICENSE](LICENSE).
