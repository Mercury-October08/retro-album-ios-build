#!/bin/bash
# 免费方案：在 Mac 上生成未签名 IPA，然后在 Windows 用 Sideloadly / AltStore 自签安装。
# 前提：Node.js 24+、Xcode 26。用法：bash build-unsigned-ipa.sh

set -e
cd "$(dirname "$0")/.."

echo "==> 1/4 安装依赖并构建前端"
npm ci
npm run build
test -f dist/index.html || { echo "web build missing"; exit 1; }

echo "==> 2/4 同步 Capacitor iOS 工程"
npx cap sync ios

# Capacitor 9 插件要求 iOS 16+，cap sync 可能把目标写回 15，这里强制修正。
perl -pi -e 's/\.iOS\(\.v15\)/.iOS(.v16)/' App/CapApp-SPM/Package.swift
perl -pi -e 's/IPHONEOS_DEPLOYMENT_TARGET = 15\.0;/IPHONEOS_DEPLOYMENT_TARGET = 16.0;/g' App/App.xcodeproj/project.pbxproj

echo "==> 3/4 编译未签名 iOS App"
cd ios/App
xcodebuild \
  -project App.xcodeproj \
  -target App \
  -configuration Release \
  -destination 'generic/platform=iOS' \
  SYMROOT="$PWD/build/ios" \
  OBJROOT="$PWD/build/ios" \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  build

echo "==> 4/4 打包 IPA"
APP="$(find build/ios/Release-iphoneos -maxdepth 1 -name 'App.app' -type d | head -n 1)"
test -n "$APP" || { echo "App.app not found"; exit 1; }
mkdir -p build/ipa/Payload
cp -R "$APP" build/ipa/Payload/
cd build/ipa
zip -qry ../Retro相册-unsigned.ipa Payload

echo "完成：ios/App/build/Retro相册-unsigned.ipa"
echo "Windows 上用 Sideloadly 拖入此 IPA，填普通 Apple ID 签名安装即可。"
