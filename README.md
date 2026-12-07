# Vault Perspectives

Show only the folders you need in the File Explorer. Save named views of your vault and switch the native File Explorer between them in one click.

![Demo](assets/demo.gif)

![Screenshot](assets/screenshot.png)

- **Perspectives**: each perspective is a named set of folders and files. Switching hides everything else in the File Explorer; nothing in your vault is moved or changed.
- **Manual or dynamic**: pick folders by hand, or let a dynamic perspective match folders by name keyword, files by name keyword, and notes by a frontmatter property value. New matching folders and notes appear automatically.
- **Native tree**: icons, drag and drop, folding and context menus keep working, because the plugin only hides rows of the built-in File Explorer.
- **Toolbar**: chips above the File Explorer switch perspectives in one click, with a search box that filters within the current perspective (exact name or folder scope).
- **Safe by default**: the built-in **All files** perspective shows the whole vault, and an empty perspective falls back to it at startup.

## Usage

1. Open **Settings → Vault Perspectives** and create a perspective.
2. Choose **Manual folders** and add folders or paths, or choose **Dynamic folders** and add keywords or property rules.
3. Click its chip above the File Explorer, or use a command.

Commands (Command palette):

- **Switch perspective**
- **Switch to previous view**
- **Reset filters and show all files**
- **Add current folder to active perspective**
- **Refresh current dynamic perspective** / **Refresh all dynamic perspectives**
- **Manage perspectives**

## Settings

- **Notify when creating in a hidden location**: show a notice when a new file or folder lands outside the current perspective.
- **Perspectives**: rename, reorder, delete, and edit the folders, keywords, exclusions and property rules of each perspective.

## Compatibility

Requires Obsidian 1.5.0 or later, desktop only. Developed and tested on Obsidian 1.15.

The File Explorer has no public API for hiding rows, so the plugin reads the File Explorer's internal item list. If a future Obsidian version changes it, the plugin stops filtering and shows all files instead of hiding anything by mistake; your perspectives stay saved.

## Data and privacy

Perspectives and settings are saved in the plugin's own `data.json` inside your vault's `.obsidian/plugins/vault-perspectives/`. The plugin makes no network requests.

## Installation

From Obsidian: **Settings → Community plugins → Browse**, search for "Vault Perspectives".

Manual: download `main.js`, `manifest.json` and `styles.css` from the latest release into `<vault>/.obsidian/plugins/vault-perspectives/`, then enable the plugin.

## Development

```
npm install
npm test
npm run build
```

## License

[MIT](LICENSE)
