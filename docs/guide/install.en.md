**English** | [中文](install.zh.md)

[← Back to README](../../README_en.md)

# Download and install

Download official installers only from [GitHub Releases](https://github.com/EthanYoQ/Pagekin/releases/latest).

System requirements: Windows x64, or macOS (separate installers for Apple Silicon and Intel). You also need a model service: a cloud API key, or a local inference service such as Ollama.

### Windows x64

```text
ai-novel-writer-setup-<version>.exe
```

1. Run the installer. An upgrade updates only the application and does not delete books, character cards, or settings. Back up important work first anyway.
2. After installation, check for updates under "Settings → About & updates". A new version is announced first. It downloads only after you choose "Download update", and when it finishes you choose to restart now or later.
3. Older portable ZIP builds cannot get the updater automatically. Install an official installer manually once.

You can also install with Windows Package Manager (WinGet), which downloads the official Windows x64 installer from Pagekin GitHub Releases.

```powershell
winget install --id EthanYoQ.Pagekin --exact --source winget
```

The installer is not code-signed at present. Windows may show an unknown-publisher warning. Continue only after confirming that the download page is this repository's official GitHub Release.

### macOS (Apple Silicon and Intel)

```text
ai-novel-writer-mac-arm64-<version>-installer.dmg
ai-novel-writer-mac-x64-<version>-installer.dmg
```

1. `arm64` is for Apple Silicon Macs (M1, M2, M3, M4, and later). `x64` is for Intel Macs.
2. Drag the app from the DMG to Applications and launch it. The app announces new versions but does not download or replace itself on macOS. Updating opens the official Release page so you can download the installer for your architecture.
3. Both installers are ad-hoc signed, have no Developer ID signature, and are not notarized. If Gatekeeper blocks the app, confirm that it came from this repository's official GitHub Release, then Control-click the app in Finder and choose "Open", or allow it in "System Settings → Privacy & Security".

## FAQ

### How do I upgrade to 1.5.x?

If you have 1.1.0 or later installed, you get an in-app update notice (on macOS, download the new installer by hand). For a project from 1.1.0 or earlier, choose "Import" in the library and then "Import an old project copy". Importing creates a new copy and leaves the original project untouched. Some very old projects cannot be imported. Keep using the original version to open them.

**Before you upgrade to 1.5.6, back up important books.** If you are upgrading from 1.2.x or later, open each book in your current version, go to "Settings → Project backup", and select "Export local archive". When 1.5.6 opens a project, it upgrades the project data. After that, 1.5.5 and earlier cannot open the project, and they cannot restore archives exported from 1.5.6. If you write the same book on more than one computer, upgrade all of them to 1.5.6.

1.5.0 and 1.5.3 also upgraded the project data. After 1.5.0 opens a project, 1.4.x and earlier cannot open it or restore archives exported from 1.5.0. After 1.5.3 opens a project, 1.5.0 and earlier cannot open it or restore archives exported from 1.5.3.

### Windows or macOS says the installer is unsafe. What should I do?

The Windows installer is unsigned, and the Mac installers are only ad-hoc signed and not notarized by Apple, so the system warns you. After confirming the installer came from this repository's official GitHub Release, follow the steps under "Download and install" to allow it.

If Pagekin helps, star it on [the repository page](https://github.com/EthanYoQ/Pagekin).
