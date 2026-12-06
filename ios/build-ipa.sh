#!/bin/bash
# 在 Mac 上导出 Retro相册 的正式签名 IPA（需要 Apple Developer 账号）。
# 免费方案请用 build-unsigned-ipa.sh，再用 Sideloadly / AltStore 自签安装。
# 用法：把整个 local-album 项目拷到 Mac，在 ios 目录执行 bash build-ipa.sh
# 前提：Node.js 24+、Xcode 26，且 Xcode 已配置签名 Team。

set -e
cd "$(dirname "$0")/App"

echo "==> 1/3 安装前端依赖并构建"
cd ../..
npm ci
npm run build
test -f dist/index.html || { echo "web build missing"; exit 1; }
npx cap sync ios
cd ios/App

echo "==> 2/3 Archive（Capacitor 9 使用 SPM，构建 App.xcodeproj）"
# 签名方式请在 Xcode 中先选好 Team：
xcodebuild -project App.xcodeproj \
  -target App \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  -archivePath ./build/App.xcarchive \
  clean archive

echo "==> 3/3 导出 IPA（development 分发，适合个人真机安装）"
xcodebuild -exportArchive \
  -archivePath ./build/App.xcarchive \
  -exportPath ./build/ipa \
  -exportOptionsPlist ./ExportOptions.plist

echo "完成：IPA 在 ios/App/build/ipa/ 目录"
echo "提示：上架/TestFlight 请把 ExportOptions.plist 的 method 改为 app-store 并填真实 teamID。"
