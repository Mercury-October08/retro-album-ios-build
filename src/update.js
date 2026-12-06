// 更新客户端：统一处理桌面端（Electron IPC）与移动端/Web（系统浏览器下载）
import { api } from './api.js'

export const APP_VERSION = '1.1.0'
export const APP_VERSION_CODE = 2

export function currentPlatform() {
  if (typeof window !== 'undefined' && window.retroDesktop) return 'win'
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios'
  if (/Android/i.test(ua)) return 'android'
  return 'web'
}

export function isDesktop() {
  return typeof window !== 'undefined' && !!window.retroDesktop
}

// 检查更新：桌面端走 IPC（能拿到打包版本号），其余走 HTTP API
export async function checkUpdate() {
  const platform = currentPlatform()
  if (platform === 'win' && isDesktop()) {
    const info = await window.retroDesktop.info()
    const result = await window.retroDesktop.checkUpdate(info.version)
    return { ...result, platform, currentVersion: info.version }
  }
  return api.checkUpdate(platform, APP_VERSION, platform === 'android' ? APP_VERSION_CODE : undefined)
}

// 下载并安装
export async function downloadAndInstall(update, onProgress) {
  if (!update?.downloadUrl) throw new Error('没有可用的安装包地址')
  if (update.platform === 'win' && isDesktop()) {
    const res = await window.retroDesktop.downloadAndInstall(update.downloadUrl, update.fileName, onProgress)
    if (res && res.ok === false) throw new Error(res.error || '安装失败')
    return res
  }
  // 移动端 / Web：用系统浏览器打开下载链接
  const full = update.downloadUrl.startsWith('http')
    ? update.downloadUrl
    : `${location.origin}${update.downloadUrl}`
  window.open(full, '_blank')
  return { ok: true, message: '已在浏览器打开下载，请按提示安装' }
}

// 离线选择安装包（仅桌面端）
export function pickInstaller() {
  return isDesktop() ? window.retroDesktop.pickInstaller() : Promise.resolve(null)
}
export function installFromFile(filePath) {
  return isDesktop() ? window.retroDesktop.installFromFile(filePath) : Promise.resolve({ ok: false })
}
