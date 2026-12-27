<p align="center"><img src="site/icon.svg" width="100" alt="Framilo"></p>
<h1 align="center">Framilo</h1>
<p align="center">Study motion frame by frame. Keep your notes on the shot.<br>A Windows video reference player for animators, VFX artists and editors.</p>
<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="https://github.com/kekedouou/Framilo/releases/tag/standalone-v1.0.1"><b>Download for Windows</b></a> ·
  <a href="https://kekedouou.github.io/Framilo/">Website</a> ·
  <a href="https://kekedouou.github.io/Framilo/#try">Try it online</a> ·
  <a href="https://kekedouou.github.io/Framilo/guide.html">Guide in Chinese</a>
</p>

<p align="center"><a href="https://kekedouou.github.io/Framilo/#try"><img src="docs/assets/framilo-player.gif" width="860" alt="Circle the spinning helmet, save a note and open the sidebar in the desktop app. Select to try the web demo"></a></p>

The shot lasts two seconds. The character looks up and a helmet spins away. With Framilo, “when does it come loose?” and “how does it turn?” can be two separate notes, each pinned to the frame that answers it.

**Windows x64 · 1.0.1 · Free for personal and commercial use.** Runs offline without an account or Eagle. Select the animation above to try the web demo.

## Isolate a few frames

Drag horizontally to find the start of the action, then use the scroll wheel to step one frame at a time. Press **R** to select a range on the timeline and **R** again to confirm. The shaded band shows your selection. Use **L** to toggle looping and drag vertically to adjust the speed.

<p align="center"><img src="docs/assets/framilo-range-detail.png" width="670" alt="Loop selection between two handles on the timeline"></p>

## Mark the detail

Press **N** to annotate. Trace the helmet with the pen or use an arrow to show the direction of travel. Pick a color that stands out against the shot, add a note and press **Enter** to save.

<p align="center"><img src="docs/assets/framilo-tools-detail.png" width="300" alt="Pen, arrow and color swatches"></p>

## Compare two moments

Press **B** to open the sidebar and select a thumbnail to compare the moment the helmet comes loose with its position mid-turn. In the library, double-click a note thumbnail to jump to its frame. Keep a clip in the library by adding it to favorites, filing it in a category or saving a note.

<p align="center"><img src="docs/assets/framilo-records-detail.png" width="520" alt="Two note thumbnails beside the saved yellow outline"></p>

## Picture quality and display

Press **O** for settings. The quality menu on the left shows the proxy switch beside its resolution. The display panel on the right controls the theme and the green cache bar.

<p align="center">
  <img src="docs/assets/framilo-quality-detail.png" width="48%" alt="Quality and proxy switch">
  <img src="docs/assets/framilo-display-dark-detail.png" width="48%" alt="Theme and cache display settings">
</p>

For repeated scrubbing through high-resolution clips, hold the right button on a cover, move up and release to generate a proxy. Move right and release to toggle an existing proxy. Turning it off keeps the file. The frame cache defaults to a 4 GiB memory budget. [Proxy and frame cache details in Chinese](docs/engineering/video-proxy-and-frame-cache.md)

## Install on Windows

1. Open the [1.0.1 release](https://github.com/kekedouou/Framilo/releases/tag/standalone-v1.0.1). Under **Assets**, download only **Framilo-1.0.1-win-x64-Setup.exe**. The installer includes the media tools.
2. This release is unsigned. Windows may report an unknown publisher. Check the hash in PowerShell from your download folder. Stop if the source is unclear, the hash differs or Windows blocks the file.
3. Choose a location on first install. Upgrades keep the current location. Drag a clip into Framilo or select Open Video. Closing the window leaves the app in the system tray. Restore or exit it from there.

<details>
<summary>Verify the installer SHA-256</summary>

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\Framilo-1.0.1-win-x64-Setup.exe'
```

`c85d0d4a09acb11dcb409ed61bad2231de1668abf753ff0fc671e86fcf361d2b`

</details>

## Shortcuts

| Action | Control |
| --- | --- |
| Play or pause | Click the picture or press Space |
| Previous / next frame | Scroll up / down |
| Seek / adjust speed | Drag horizontally / vertically |
| Select range / toggle loop | R / L |
| Annotate / show notes | N / B |
| Save text / insert a new line | Enter / Shift + Enter |
| Settings / full screen | O / F11 |
| Radial menu | Hold the right button, move to a tool and release |

## Updates, backups and limitations

**Updating from 1.0.0**　Export important notes, check the location of your annotations in the old settings, then quit from the system tray. Back up `%LOCALAPPDATA%\Framilo` and the actual annotation folder. Keep the original clips and the previous installer. Run the new installer and choose **立即升级** (Upgrade). Do not uninstall the old version or delete its folder first.

**Finding your annotations in 1.0.1**　Go to Settings → Advanced → Import and Export Annotations → Open Annotation Folder (打开标注文件夹). Exports omit the videos but can include local paths. Check them before sharing. Read the [release notes](https://github.com/kekedouou/Framilo/releases/tag/standalone-v1.0.1) before rolling back.

Large seeks in 4K HEVC footage can pause briefly without a proxy. An exact frame may take time to load. A few Chinese input methods may leave their suggestion window visible briefly. The web demo uses silent sample clips and resets on refresh.

## Run from source

<details>
<summary>Assemble the standalone app or Eagle plugin on Windows x64</summary>

Use a separate test account and checkout. Preserve original line endings. Running the app creates preferences and local integration records. Install Node.js 22.12 or later, npm and the 64-bit .NET Framework 4 C# compiler.

```powershell
cd apps/standalone
npm ci --no-audit --no-fund
node node_modules/electron/install.js
cd ../..
node scripts/build-task-host.cjs
node scripts/assemble-standalone.cjs
```

Download `Framilo-ffmpeg-9.0.2-win-x64.zip` from the [same release](https://github.com/kekedouou/Framilo/releases/tag/standalone-v1.0.1). Check it against `archiveSha256` in `scripts/installer/media.json` and extract it. Substitute the absolute folder path below.

```powershell
node scripts/prepare-standalone-tools.cjs "C:\path\to\extracted-tools"
.\apps\standalone\Framilo.cmd
```

Assembly compiles the write-lock recovery utility and records its digest. The media source and build instructions are in `Framilo-ffmpeg-9.0.2-src.zip`. Verify `sourceSha256`. Rebuilds can change build IDs. Assembly accepts only verified tools. The FilmCraft bridge is included. See `native/filmcraft` for source and provenance. Rebuilding it requires the upstream source, locked dependencies, offline cache, Q drive mapping and Rust 1.95.0 Windows GNU toolchain. The reference build script modifies the upstream working copy. Run it only in isolation.

To assemble both apps in a separate checkout, replace the final assembly command with `node scripts/assemble-apps.cjs`. The plugin lives in `apps/eagle-plugin`. Keep registered plugins and manually packaged copies separate. These steps produce an application directory. The installer has a separate build process.

</details>

## Feedback and licensing

Please include your app version, Windows version, codec and reproduction steps in [GitHub Issues](https://github.com/kekedouou/Framilo/issues). Leave out personal paths, note bundles and footage you do not have permission to share.

The 1.0.1 application is free for personal and commercial use. The project's own source is available for inspection. No open-source license or additional rights to reuse or redistribute it have been granted. [Third-party terms](https://github.com/kekedouou/Framilo/blob/standalone-v1.0.1/THIRD-PARTY.txt) apply to their respective components.

Footage from [Wing It!](https://studio.blender.org/projects/wing-it/pages/licensing/) © Blender Foundation, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The excerpt was muted, resized, transcoded and recorded with annotations in Framilo.
