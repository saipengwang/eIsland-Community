<div align="center">

<img src="assets/readme/banner.svg" alt="eIsland" width="100%" />

# eIsland — Windows 桌面灵动岛

[![Release](https://img.shields.io/github/v/release/saipengwang/eIsland-Community?style=flat-square&color=5be6da&label=release)](https://github.com/saipengwang/eIsland-Community/releases/latest)
[![Platform](https://img.shields.io/badge/平台-Windows%2010%20%7C%2011-8da8ff?style=flat-square)](#下载安装)
[![License](https://img.shields.io/badge/许可证-GPL--3.0-b08fd8?style=flat-square)](LICENSE)

[**下载安装包**](https://github.com/saipengwang/eIsland-Community/releases/latest) · [问题反馈](https://github.com/saipengwang/eIsland-Community/issues) · [更新日志](docs/CHANGE_LOG.md)

</div>

> [!NOTE]
> 本项目基于 [JNTMTMTM/eIsland](https://github.com/JNTMTMTM/eIsland)（GPLv3）二次开发，在此基础持续修复问题并扩展功能。原项目以 GPLv3 及附加条款开源，转发时请保留原作者署名，详见[许可证](#许可证)。

## 一座岛，四种形态

<p align="center">
  <img src="assets/readme/states.webp" alt="eIsland 待机、悬停、展开与最大展开四种状态" width="100%" />
</p>

<p align="center"><b>待机</b> → <b>悬停</b> → <b>展开</b> → <b>最大展开</b><br/><sub>鼠标悬停即可预览，滚轮继续深入。</sub></p>

## 功能一览

<table>
  <tr>
    <td width="50%"><img src="assets/readme/pill.webp" alt="胶囊内的歌词、快捷工具与天气" /><p align="center"><b>歌词与悬停视图</b></p></td>
    <td width="50%"><img src="assets/readme/music.webp" alt="带同步歌词的音乐播放器" /><p align="center"><b>音乐与歌词</b></p></td>
  </tr>
  <tr>
    <td><img src="assets/readme/ai-chat.webp" alt="AI 智能体对话" /><p align="center"><b>AI 智能体对话</b></p></td>
    <td><img src="assets/readme/todo.webp" alt="待办清单" /><p align="center"><b>待办清单</b></p></td>
  </tr>
  <tr>
    <td><img src="assets/readme/countdown.webp" alt="NASA 壁纸上的倒计时事件" /><p align="center"><b>倒计时与壁纸</b></p></td>
    <td><img src="assets/readme/wallpaper-market.webp" alt="壁纸市场" /><p align="center"><b>壁纸市场</b></p></td>
  </tr>
  <tr>
    <td><img src="assets/readme/calculator.webp" alt="函数计算器" /><p align="center"><b>函数计算器</b></p></td>
    <td><img src="assets/readme/world-clock.webp" alt="世界时钟" /><p align="center"><b>世界时钟</b></p></td>
  </tr>
  <tr>
    <td><img src="assets/readme/toolbox.webp" alt="工具箱" /><p align="center"><b>工具箱</b></p></td>
    <td><img src="assets/readme/mini-game.webp" alt="2048 小游戏" /><p align="center"><b>小游戏</b></p></td>
  </tr>
  <tr>
    <td><img src="assets/readme/settings.webp" alt="设置快速导航" /><p align="center"><b>设置中心</b></p></td>
    <td><img src="assets/readme/light-calendar.webp" alt="浅色主题日历" /><p align="center"><b>浅色主题</b></p></td>
  </tr>
  <tr>
    <td colspan="2"><img src="assets/readme/standalone.webp" alt="带网址收藏的独立窗口" /><p align="center"><b>独立窗口与网址收藏</b></p></td>
  </tr>
</table>

## 下载安装

前往 [Releases](https://github.com/saipengwang/eIsland-Community/releases/latest) 下载 Windows x64 安装包（命名格式 `eIsland_<版本>_x64-setup.exe`）。

系统要求：Windows 10 22H2 或更高版本（x64），需安装 [WebView2 运行时](https://developer.microsoft.com/microsoft-edge/webview2/)（Win11 已内置）。

## 从源码构建

环境要求：Node.js `24.22.1`（与 [`.nvmrc`](.nvmrc) 一致）、Rust（Windows MSVC 工具链）、Visual Studio C++ 生成工具、WebView2。

```sh
git clone https://github.com/saipengwang/eIsland-Community.git
cd eIsland
npm ci --ignore-scripts
npm ci --prefix cli --ignore-scripts
npm ci --prefix temp/app --ignore-scripts
npm run plugins:build   # 准备 FFmpeg 与 ffprobe
npm run dev             # 以热重载方式启动开发环境
```

构建安装包：

```sh
npm run package         # 构建 NSIS 安装包（默认产物：src-tauri/target/release/bundle/nsis/）
```

> 本地打包默认启用更新器产物签名（`createUpdaterArtifacts`）。若尚未配置更新器签名私钥，可临时关闭该环节：
>
> ```sh
> npx tauri build --config '{"bundle":{"createUpdaterArtifacts":false}}'
> ```

仓库内置 GitHub Actions 工作流 [`build-windows.yml`](.github/workflows/build-windows.yml)：

- **推送 `v*` 标签**（如 `v27.0.3`）时自动构建 NSIS 安装包，并上传到对应的 GitHub Release，所有人可下载；
- **手动触发**（`workflow_dispatch`）时仅构建并上传构建产物（Artifact），便于验证。

### 技术栈

[![Tauri](https://img.shields.io/badge/Tauri-24C8D8?style=flat-square&logo=tauri&logoColor=white)](https://v2.tauri.app/)
[![React](https://img.shields.io/badge/React-20232A?style=flat-square&logo=react&logoColor=61DAFB)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Vite](https://img.shields.io/badge/Vite-646CFF?style=flat-square&logo=vite&logoColor=white)](https://vite.dev/)
[![Zustand](https://img.shields.io/badge/Zustand-443E38?style=flat-square)](https://github.com/pmndrs/zustand)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![i18next](https://img.shields.io/badge/i18next-26A69A?style=flat-square&logo=i18next&logoColor=white)](https://www.i18next.com/)
[![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white)](https://vitest.dev/)

## 反馈问题

欢迎在 [Issues](https://github.com/saipengwang/eIsland-Community/issues) 中反馈问题或提出功能建议。

## 致谢

- 本项目基于 [JNTMTMTM/eIsland](https://github.com/JNTMTMTM/eIsland) 二次开发，感谢原作者的出色工作；
- 图标来自 [iconfont](https://www.iconfont.cn/)；
- 内置壁纸为 NASA Artemis II 任务实拍照片，来自 [NASA](https://www.nasa.gov/)，按 NASA 图像使用政策使用，不代表 NASA 对本项目的认可。

截图中的音乐、待办、对话与壁纸市场内容均为演示数据。

## 许可证

本项目遵循 **GNU General Public License v3.0（GPLv3）** 或更高版本（`GPL-3.0-or-later`）开源。

依据 GPLv3 第 7(b) 条的有限附加条款，所有副本、修改版本及程序展示的相应法律声明中必须保留以下作者署名：

- Copyright (C) 2026-present JNTMTMTM (https://github.com/JNTMTMTM)
- Copyright (C) 2026-present pyisland.com (https://pyisland.com)

完整条款（含标准 GPLv3 正文及附加条款）见仓库根目录的 [`LICENSE`](LICENSE) 文件。
