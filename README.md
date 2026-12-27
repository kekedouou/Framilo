<p align="center"><img src="site/icon.svg" width="100" alt="Framilo"></p>
<h1 align="center">Framilo</h1>
<p align="center">把动作拆成帧，把笔记留在画面上。<br>给动画师、特效师和剪辑师的 Windows 视频参考工具。</p>
<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="https://github.com/kekedouou/Framilo/releases/tag/standalone-v1.0.1"><b>下载 Windows 版</b></a> ·
  <a href="https://kekedouou.github.io/Framilo/">官网</a> ·
  <a href="https://kekedouou.github.io/Framilo/#try">在线体验</a> ·
  <a href="https://kekedouou.github.io/Framilo/guide.html">使用指南</a>
</p>

<p align="center"><a href="https://kekedouou.github.io/Framilo/#try"><img src="docs/assets/framilo-player.gif" width="860" alt="在独立版中圈出翻转的头盔，保存文字标注并打开记录栏。点击在线体验"></a></p>

镜头只有两秒。角色抬头，头盔脱落，翻转着飞了出去。用 Framilo 看参考时，你可以把「什么时候脱落」和「怎么转的」分成两条笔记，各自留在对应的画面上。

**Windows x64 · 1.0.1 · 个人与商业使用免费**。独立版离线运行，无需账号或 Eagle。点击上方动图可在官网试用内置样片。

## 选出要反复看的几帧

左右拖动画面找到动作起点，滚动滚轮逐帧微调。按 **R** 在时间轴上选取一段，再按 **R** 确认。两端之间的色带就是选区。按 **L** 切换循环，上下拖动画面调整播放速度。

<p align="center"><img src="docs/assets/framilo-range-detail.png" width="670" alt="时间轴上两端标记之间的循环范围"></p>

## 圈出重点

按 **N** 进入标注。用画笔勾出头盔的轮廓，或用箭头指出运动方向。选一个和背景反差大的颜色，写下观察，按 **Enter** 保存。

<p align="center"><img src="docs/assets/framilo-tools-detail.png" width="300" alt="画笔、箭头和圈画颜色"></p>

## 在两条笔记间来回对照

按 **B** 展开记录栏，单击缩略图就能比较头盔刚脱落和翻转后的姿态。回到视频库，也可以双击标注缩略图直接定位。收藏视频、归入分类或保存标注，都能把它留在库中。

<p align="center"><img src="docs/assets/framilo-records-detail.png" width="520" alt="两张记录缩略图和当前帧上保存的黄色圈画"></p>

## 画质与显示

按 **O** 打开设置。左图是画质菜单，带图标的档位可以切换已有代理。右图是显示选项，可以切换明暗主题和缓存绿条。

<p align="center">
  <img src="docs/assets/framilo-quality-detail.png" width="48%" alt="画质与代理开关">
  <img src="docs/assets/framilo-display-dark-detail.png" width="48%" alt="主题与缓存绿条设置">
</p>

反复拖动高分辨率视频时，可以在视频封面按住右键，向上移动后松开，按提示生成代理。向右移动后松开可切换已有代理，关闭会保留文件。帧缓存默认内存额度为 4 GiB。[代理与帧缓存说明](docs/engineering/video-proxy-and-frame-cache.md)

## Windows 独立版

1. 打开 [1.0.1 发行页](https://github.com/kekedouou/Framilo/releases/tag/standalone-v1.0.1)，在 **Assets** 中只下载 **Framilo-1.0.1-win-x64-Setup.exe**。安装包已包含媒体工具。
2. 安装包未做数字签名，Windows 可能提示发布者未知。在下载目录用 PowerShell 核对下方摘要。来源不明、摘要不符或系统阻止时，请停止安装。
3. 首次安装时选择程序位置。升级会沿用原位置。打开 Framilo，把视频拖进窗口或点击「打开视频」。关闭窗口后程序会驻留，从系统托盘可以恢复或退出。

<details>
<summary>核对安装包 SHA-256</summary>

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\Framilo-1.0.1-win-x64-Setup.exe'
```

`c85d0d4a09acb11dcb409ed61bad2231de1668abf753ff0fc671e86fcf361d2b`

</details>

## 常用操作

| 操作 | 快捷方式 |
| --- | --- |
| 播放或暂停 | 单击画面或按空格 |
| 上一帧 / 下一帧 | 滚轮向上 / 向下 |
| 定位 / 调速 | 左右 / 上下拖动画面 |
| 选择片段 / 循环 | R / L |
| 标注 / 展开记录 | N / B |
| 保存文字 / 换行 | Enter / Shift + Enter |
| 设置 / 全屏 | O / F11 |
| 快捷轮盘 | 按住右键，移向目标后松开 |

## 更新、备份与限制

**从 1.0.0 升级**　先导出重要标注，在旧版设置中记下标注目录，再从系统托盘退出。备份 `%LOCALAPPDATA%\Framilo` 和实际标注目录，另存原片和旧安装包。直接运行新安装包，选择「立即升级」。请勿先卸载旧版或手动删除程序目录。

**在 1.0.1 查找标注**　打开「设置 → 高级 → 标注导入与导出 → 打开标注文件夹」。标注导出包不含视频，可能带有文件路径，分享前请检查。需要回退时请先读[发行说明](https://github.com/kekedouou/Framilo/releases/tag/standalone-v1.0.1)。

无代理的 4K HEVC 视频首次大幅拖动时可能短暂停顿，远跳可能需要等待准确帧。个别中文输入法的候选框可能短时残留。官网仅演示内置静音片段，网页中的操作在刷新后清空。

## 从源码运行

<details>
<summary>在 Windows x64 上装配独立版或 Eagle 插件</summary>

源码包含两个应用和共用播放器。使用单独的测试账号与源码目录，保留文件原始换行。运行应用会建立本地偏好和联动登记。准备 Node.js 22.12 或更高版本、npm 和 Windows .NET Framework 4 的 64 位 C# 编译器。

```powershell
cd apps/standalone
npm ci --no-audit --no-fund
node node_modules/electron/install.js
cd ../..
node scripts/build-task-host.cjs
node scripts/assemble-standalone.cjs
```

从[同次发行](https://github.com/kekedouou/Framilo/releases/tag/standalone-v1.0.1)下载 `Framilo-ffmpeg-9.0.2-win-x64.zip`，按 `scripts/installer/media.json` 的 `archiveSha256` 核验并解压。然后执行

```powershell
node scripts/prepare-standalone-tools.cjs "解压目录绝对路径"
.\apps\standalone\Framilo.cmd
```

装配会编译写锁恢复工具并记录摘要。媒体工具源码和构建说明见 `Framilo-ffmpeg-9.0.2-src.zip`，按 `sourceSha256` 核验。自行重编可能改变构建标识，装配只接受核验过的工具。随附 FilmCraft 原生桥，相关源码见 `native/filmcraft`。重编需要另备上游源码、锁定依赖、离线缓存、Q 盘映射和 Rust 1.95.0 Windows GNU 工具链。原构建脚本会修改上游工作副本，请勿直接在日用环境执行。

如需同时装配 Eagle 插件，在独立副本中将最后的装配命令换为 `node scripts/assemble-apps.cjs`。插件目录为 `apps/eagle-plugin`。请勿覆盖已注册的插件或手动打包目录。以上步骤生成运行目录，安装器另行构建。

</details>

## 反馈与许可

在 [GitHub Issues](https://github.com/kekedouou/Framilo/issues) 反馈时，请附上版本、系统、视频编码和复现步骤。请勿公开私人路径、标注包或未获授权的作品。

应用可免费用于个人和商业工作。自有源码公开供查阅，暂未采用开源许可证，未另行授予再利用或再发行许可。第三方组件适用[各自许可](https://github.com/kekedouou/Framilo/blob/standalone-v1.0.1/THIRD-PARTY.txt)。

动图与截图使用 [Wing It!](https://studio.blender.org/projects/wing-it/pages/licensing/) © Blender Foundation 的节选。片段经静音、缩放、转码，在 Framilo 中添加标注后录制。影片素材遵循 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。
