# Retro相册

一个只存在你自己电脑里的相册：手机把照片上传到家里的 Windows 电脑，电脑和手机都能统一浏览。照片不经过任何公网云服务。

## 功能

- **自动备份**：Android/iOS App 后台定时扫描相册，只传新增照片；增量清单 + 哈希去重
- **断点续传**：分块上传（2MB/块），中断后从已传分块继续；失败自动重试 3 次
- **备份策略**：开关、仅 WiFi、仅充电、扫描间隔、备份后释放本地空间（服务端确认后才删）
- **回收站**：删除先进回收站，可恢复或彻底删除，到期（默认 30 天）自动清理
- 手机 / 电脑批量上传照片（拖拽或多选）
- 按拍摄日期分组的时间线浏览；相册分组；收藏；原图下载
- 读取 EXIF 拍摄时间与 GPS；按文件内容哈希去重
- 响应式界面：手机单列、电脑多列；PWA 可添加到主屏幕

### 备份设置在哪

App / 网页右上角 **⚙** → 设置自动备份开关、WiFi/充电限制、扫描间隔、回收站保留天数；「备份」页可查看状态、已备份数量、手动上传和本轮进度。

## 目录结构

```
local-album/
├── server/           后端服务（Express + 文件存储）
│   ├── index.js      API 路由与静态托管
│   └── store.js      JSON 元数据 + 原图/缩略图读写
├── src/              前端源码（React + Vite）
│   ├── App.jsx       页面与交互（含备份/回收站/更新视图）
│   ├── api.js        请求封装（含分块上传、更新检查）
│   ├── backup.js     自动备份引擎（扫描/增量/续传/重试）
│   ├── update.js     更新客户端（桌面 IPC / 移动端下载）
│   └── style.css     样式
├── public/           PWA 资源（manifest / icon / service worker）
├── electron/         Windows 桌面壳（含自动更新 IPC）
├── android/          Android 工程（正式签名 keystore 在 app/retro-album.jks）
├── .github/workflows/ GitHub Actions 免费 iOS 编译配置
├── ios/              iOS 工程（build-unsigned-ipa.sh 免费包 / build-ipa.sh 正式签名包）
├── updates/          更新包托管（manifest.json + 各端安装包）
├── release/          交付的安装包（仅安装版）
├── dist/             前端构建产物
└── data/             运行时数据（开发模式；安装版在 %APPDATA%/Retro相册/data）
```

## 快速开始

环境要求：Node.js 22+；使用 Capacitor 9 CLI 出 iOS 包时需 Node.js 24+ 与 Xcode 26。

```bash
cd local-album
npm install
npm run build
npm start
```

启动后终端会打印两个地址：

- 本机访问：`http://localhost:3000`
- 局域网访问：`http://192.168.x.x:3000`（手机用这个）

首次运行请记下终端里显示的**局域网地址**，手机需要用它。

## 手机上传

1. 手机和电脑连**同一个 WiFi**。
2. 手机浏览器打开终端显示的局域网地址，例如 `http://192.168.31.169:3000`。
3. 点「＋ 上传」→ 选择照片 → 开始上传。可一次选几十张。
4. （可选）浏览器菜单里选「添加到主屏幕」，之后就能像 App 一样打开。

iOS 用 Safari，Android 用 Chrome 体验最好。

## 三端安装包（当前版本 1.1.0）

交付的安装包都在 `release/` 目录，**只有安装版，没有便携版 / 解压即用版**：

| 平台 | 文件 | 说明 |
|------|------|------|
| Windows | `Retro相册-Setup-1.1.0.exe` | NSIS 安装版，可自选安装目录、建桌面快捷方式；支持覆盖安装升级 |
| Android | `Retro相册-1.1.0.apk` | 正式签名 release 版（V2 签名），Android 7.0+；支持覆盖安装升级 |
| iOS | `release/ios/Retro相册-unsigned.ipa`（GitHub Actions 生成，需自签） | 免费：公开仓库 Actions 编译；Windows 用 Sideloadly 自签安装 |

### 安装与升级

- **首次安装**：Windows 双击 exe 按提示安装；Android 把 APK 传到手机点击安装（需允许"安装未知来源应用"）。
- **覆盖升级**：Windows / Android 新版本直接装到旧版本上即可，无需卸载，签名一致会保留照片和设置。iOS 免费版用你自己的 Apple ID 自签，包名相同，重签后覆盖安装通常也保留数据。
- **数据不丢**：安装版把照片库放在用户目录（`%APPDATA%/Retro相册/data`，Android/iOS 为 App 数据目录），不在程序安装目录里，所以覆盖安装 / 重装都不会删照片。
- **应用内更新**：打开 App → 右上角「更新」检查新版本。Windows / Android 可一键下载安装（桌面端还能离线选包）；iOS 免费版只能下载新 IPA 后重新侧载，无法静默安装。新版本发布时把安装包放进 `updates/` 并更新 `updates/manifest.json`。

> Windows 覆盖安装全流程：检查到新版本 → 下载安装包 → 程序自动退出 → 后台静默完成安装 → 重新打开即新版本。

### 手机 App 连接电脑

手机 App 需要知道电脑的 IP：**首次打开 App → 点右上角 ⚙ → 填 `http://电脑IP:3000` → 保存**。电脑端启动时终端会显示局域网地址（如 `http://192.168.31.169:3000`）。网页版无需设置，默认同源。

首次使用 App 时，系统会请求相册访问权限（Android: 读取图片/视频；iOS: 照片库），允许后自动备份引擎才会工作。之后 App 会在后台按设定的间隔扫描相册：新照片分块上传，已备份的自动跳过，断网或中断后下次自动续传。在「备份」页能看到实时进度与结果。

### iOS 说明（免费方案：公开 GitHub Actions 编译 + Windows 自签安装）

iOS 仍然无法在 Windows 本机编译，但可以**不花一分钱**出包：把项目推到公开 GitHub 仓库，GitHub Actions 的 macOS runner 免费且不限分钟。CI 固定 Node.js 24 + Xcode 26（Capacitor 9 要求）。

1. 把仓库设为 Public 并推送代码。`.github/workflows/build-ios-unsigned.yml` 支持手动触发（`workflow_dispatch`）和推送 `v*` tag。
2. 在 Actions 页面点 **Run workflow**，跑完从 Artifacts 下载 `Retro相册-unsigned.ipa`。这是**未签名**包。
3. Windows 上从 https://sideloadly.io 下载 Sideloadly，并安装 iTunes / Apple Devices 驱动；数据线连 iPhone 并点「信任此电脑」。
4. 把 IPA 拖进 Sideloadly，填**普通 Apple ID**（不用付费开发者账号），点 Start；手机上到「设置 → 通用 → VPN与设备管理」信任开发者。iOS 16+ 需先开启「开发者模式」。
5. 免费 Apple ID 签名 **7 天过期**、最多 **3 个侧载 App**；到期用 Sideloadly 重新签一次即可。也可用 AltStore / SideStore 自动续签（AltServer 支持 Windows）。

系统要求：iOS 16+（Capacitor 9 插件硬性要求最低 16.0，iOS 15 设备无法安装此 IPA）。

限制：免费方案不能上架 App Store / TestFlight，iOS 上也做不到静默覆盖更新；新版本需要重新下载 IPA 并侧载。若只想自己用，也可以直接用手机浏览器访问电脑地址并「添加到主屏幕」，功能一样且完全不受签名限制。

本地有 Mac 时，在 `ios/` 执行 `bash build-unsigned-ipa.sh` 可直接生成同样的未签名 IPA；`bash build-ipa.sh` 保留给已有付费开发者账号、需要正式签名/上架的场景（Capacitor 9 使用 SPM，脚本已改为 `-project App.xcodeproj`）。

## 开发模式

```bash
npm run dev
```

前端在 `http://localhost:5173`（热更新），自动代理 `/api` 到后端 3000 端口。

## 数据与安全

- 所有照片存在 `data/photos/`，缩略图在 `data/thumbs/`，元数据在 `data/library.json`。
- 服务默认监听 `0.0.0.0:3000`，即局域网内任何人都能访问和上传。**仅在可信的家用局域网使用**。
- 若需限制访问，可在路由器上做隔离，或在 `server/index.js` 里加一层简单口令中间件。
- 备份时直接复制整个 `data/` 目录即可。

## 可调配置

通过环境变量启动：

```bash
PORT=8080 npm start                    # 改端口
ALBUM_DATA_DIR="D:/MyPhotos" npm start # 改数据目录
```

## 后续可迭代方向

- 人脸 / 地点聚类、自然语言搜索、视频支持
- 上传时自动按地点或设备归类
- 加登录口令、多用户隔离
- 用 Capacitor 把前端打包成真正的 Android/iOS 安装包
