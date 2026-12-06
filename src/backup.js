import { api } from './api.js'

const PREFS_KEY = 'retro-album-backup-state'
const DEVICE_KEY = 'retro-album-device'

function plugin(name) {
  try {
    const cap = window.Capacitor
    if (!cap || !cap.isNativePlatform || !cap.isNativePlatform()) return null
    return cap.Plugins?.[name] || null
  } catch { return null }
}

export function isNative() {
  try {
    return !!(window.Capacitor?.isNativePlatform?.())
  } catch { return false }
}

function toBlob(filePath, mimeType) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('GET', filePath, true)
    xhr.responseType = 'blob'
    xhr.onload = () => xhr.status === 200 || filePath.startsWith('capacitor://')
      ? resolve(new Blob([xhr.response], { type: mimeType || 'image/jpeg' }))
      : reject(new Error('read file failed: ' + xhr.status))
    xhr.onerror = () => reject(new Error('read file error'))
    xhr.send()
  })
}

async function stableHash(str) {
  try {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str))
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
  } catch {
    let h = 0
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0
    return ('fallback' + h.toString(16)).padEnd(32, '0')
  }
}

async function getDeviceName() {
  try {
    let name = localStorage.getItem(DEVICE_KEY)
    if (name) return name
    const Device = plugin('Device')
    if (Device) {
      const info = await Device.getInfo()
      name = `${info.platform}-${info.model || info.osVersion}`
    } else {
      name = 'Web'
    }
    localStorage.setItem(DEVICE_KEY, name)
    return name
  } catch { return 'unknown' }
}

async function readState() {
  try {
    const Preferences = plugin('Preferences')
    if (Preferences) {
      const { value } = await Preferences.get({ key: PREFS_KEY })
      return value ? JSON.parse(value) : {}
    }
    const raw = localStorage.getItem(PREFS_KEY)
    return raw ? JSON.parse(raw) : {}
  } catch { return {} }
}

async function writeState(state) {
  const value = JSON.stringify(state)
  try {
    const Preferences = plugin('Preferences')
    if (Preferences) await Preferences.set({ key: PREFS_KEY, value })
    else localStorage.setItem(PREFS_KEY, value)
  } catch { try { localStorage.setItem(PREFS_KEY, value) } catch {} }
}

async function canRun(settings) {
  if (!settings.autoBackup) return { ok: false, reason: '自动备份已关闭' }
  const Network = plugin('Network')
  if (settings.wifiOnly && Network) {
    const { connection } = await Network.getStatus()
    if (connectionType !== 'wifi') return { ok: false, reason: '仅 WiFi 上传，当前非 WiFi' }
  }
  const Device = plugin('Device')
  if (settings.chargingOnly && Device) {
    try {
      const battery = await Device.getBatteryInfo()
      if (battery && battery.isCharging === false) return { ok: false, reason: '仅充电时上传' }
    } catch {}
  }
  return { ok: true }
}

let connectionType = 'unknown'

async function refreshNetwork() {
  const Network = plugin('Network')
  if (!Network) return
  try {
    const status = await Network.getStatus()
    connectionType = status.connectionType || 'unknown'
  } catch {}
}

export class BackupEngine {
  constructor(onEvent = () => {}) {
    this.onEvent = onEvent
    this.running = false
    this.timer = null
    this.settings = null
  }

  emit(type, payload = {}) {
    this.onEvent({ type, ...payload })
  }

  async init(settings) {
    this.settings = settings
    await refreshNetwork()
    const Network = plugin('Network')
    if (Network) {
      Network.addListener?.('networkStatusChange', (status) => { connectionType = status.connectionType })
    }
    this.restart()
  }

  restart() {
    if (this.timer) clearInterval(this.timer)
    const minutes = Math.max(1, this.settings?.scanIntervalMin || 15)
    this.timer = setInterval(() => this.scan().catch(() => {}), minutes * 60 * 1000)
    if (isNative()) setTimeout(() => this.scan().catch(() => {}), 3000)
  }

  setSettings(settings) {
    this.settings = settings
    this.restart()
  }

  async scan() {
    if (this.running) return
    const check = await canRun(this.settings || {})
    if (!check.ok) {
      this.emit('skipped', { reason: check.reason })
      return
    }
    const PhotoLibrary = plugin('PhotoLibrary')
    if (!PhotoLibrary) {
      this.emit('skipped', { reason: '当前为网页版，无相册读取能力' })
      return
    }
    this.running = true
    this.emit('start')
    try {
      const auth = await PhotoLibrary.checkAuthorization?.()
      if (auth?.authorizationStatus !== 'authorized' && auth?.status !== 'granted') {
        const req = await PhotoLibrary.requestAuthorization?.()
        if (req?.authorizationStatus !== 'authorized' && req?.status !== 'granted') {
          this.emit('error', { message: '相册权限未授予' })
          return
        }
      }
      const device = await getDeviceName()
      const state = await readState()
      state.uploaded ||= {}

      const { assets } = await PhotoLibrary.getLibrary({
        includeImages: true,
        includeVideos: false,
        useOriginalFileNames: true,
        thumbnailWidth: 128,
        thumbnailHeight: 128,
      })

      const pending = []
      for (const asset of assets || []) {
        const hash = await stableHash(`${asset.id}|${asset.size}|${asset.creationDate || ''}`)
        if (state.uploaded[hash]?.done) continue
        pending.push({
          key: hash,
          hash,
          name: asset.fileName || `${asset.id}.jpg`,
          size: asset.size || 0,
          mime: asset.mimeType || 'image/jpeg',
          takenAt: asset.creationDate,
          gps: asset.latitude != null && asset.longitude != null
            ? { lat: asset.latitude, lng: asset.longitude } : null,
          asset,
        })
      }

      if (!pending.length) {
        this.emit('done', { total: 0 })
        return
      }

      const sync = await api.syncCheck(pending.map((p) => ({
        key: p.key, name: p.name, size: p.size, hash: p.hash,
      })), device)

      const toUpload = []
      for (const item of pending) {
        const result = sync.results.find((r) => r.key === item.key)
        if (!result || result.status === 'duplicate') {
          state.uploaded[item.hash] = { done: true, at: Date.now() }
          continue
        }
        toUpload.push({ ...item, chunks: result.chunks || [], serverStatus: result.status })
      }

      await writeState(state)
      this.emit('scan', { found: pending.length, toUpload: toUpload.length })

      let ok = 0, failed = 0
      for (const item of toUpload) {
        try {
          await this.uploadOne(item, device, state)
          ok++
        } catch (e) {
          failed++
          this.emit('item-error', { name: item.name, message: e.message })
        }
      }
      await writeState(state)
      this.emit('done', { total: pending.length, ok, failed })
    } catch (e) {
      this.emit('error', { message: e.message })
    } finally {
      this.running = false
    }
  }

  async uploadOne(item, device, state) {
    const fileUrl = item.asset.file?.webPath || item.asset.file?.path
    if (!fileUrl) throw new Error('无文件地址')

    const blob = await toBlob(fileUrl, item.mime)
    const totalChunks = Math.max(1, Math.ceil(blob.size / (2 * 1024 * 1024)))
    const init = await api.uploadInit({
      name: item.name,
      size: blob.size,
      mime: item.mime,
      device,
      hash: item.hash,
      chunks: totalChunks,
    })

    if (init.status === 'duplicate') {
      state.uploaded[item.hash] = { done: true, at: Date.now() }
      this.emit('item', { name: item.name, status: 'duplicate' })
      return
    }

    const uploaded = new Set(init.chunks || item.chunks || [])
    const CHUNK = 2 * 1024 * 1024
    for (let i = 0; i < totalChunks; i++) {
      if (uploaded.has(i)) continue
      const part = blob.slice(i * CHUNK, Math.min((i + 1) * CHUNK, blob.size))
      let retries = 0
      while (true) {
        try {
          await api.uploadChunk(init.uploadId, i, part)
          uploaded.add(i)
          break
        } catch (e) {
          retries++
          if (retries >= 3) throw e
          await new Promise((r) => setTimeout(r, 1000 * retries))
        }
      }
      this.emit('progress', { name: item.name, percent: Math.round((uploaded.size / totalChunks) * 100) })
    }

    const result = await api.uploadComplete(init.uploadId, {
      takenAt: item.takenAt,
      gps: item.gps,
    })
    state.uploaded[item.hash] = { done: true, at: Date.now(), id: result.id }
    this.emit('item', { name: item.name, status: result.status === 'duplicate' ? 'duplicate' : 'ok' })

    if (this.settings?.localDeleteAfterBackup && result.status === 'ok') {
      this.emit('local-release', { name: item.name, note: '服务端已确认，可释放本地空间' })
    }
  }
}
