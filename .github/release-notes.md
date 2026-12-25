Openfold is an editor for Markdown, HTML and edgeless boards, with a built-in MCP server.

**New**

- Fonts for text on boards: every font installed on your computer, your own `.ttf` and `.otf` files, and Google Fonts. Google fonts are downloaded once and then work offline. Exported files keep the fonts you added.
- Your documents now live in the app's own data folder, and you can choose another one: File > Change Library Folder…. Files that version 0.1.0 kept in Documents/Openfold move over the first time you open this version.
- Linux builds, for x86_64 and ARM64.

**Which file**

| System | File |
| --- | --- |
| Mac with Apple silicon, macOS 13 or later | `.dmg` |
| Debian, Ubuntu | `.deb`: `amd64` for Intel and AMD, `arm64` for ARM |
| Fedora, openSUSE | `.rpm`: `x86_64` for Intel and AMD, `aarch64` for ARM |
| Other Linux | `.AppImage`: `amd64` or `aarch64`. Make it executable, then run it |

Apple has not checked this app, so macOS stops it the first time. Open System Settings > Privacy & Security and choose Open Anyway.

The Linux builds are new and have been tried much less than the Mac one. HTML pages, and boards with HTML documents on them, cannot be exported as PDF or PNG on Linux yet. Please report what else does not work.
