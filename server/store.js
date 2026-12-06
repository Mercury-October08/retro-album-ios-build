import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

// 安装版：数据放在用户目录（%APPDATA%/Retro相册/data），覆盖安装升级时不会被清除。
// 开发模式：ALBUM_DATA_DIR 未设置时沿用项目内 data，方便调试。
function resolveDataDir() {
  // 安装版由 Electron 显式传入 ALBUM_DATA_DIR（用户目录），网页/开发版用项目内 data
  if (process.env.ALBUM_DATA_DIR) return path.resolve(process.env.ALBUM_DATA_DIR)
  return path.resolve('data')
}

const DATA_DIR = resolveDataDir()
const PHOTOS_DIR = path.join(DATA_DIR, 'photos')
const THUMBS_DIR = path.join(DATA_DIR, 'thumbs')
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads')
const UPGRADES_DIR = path.join(DATA_DIR, 'upgrades')
const DB_FILE = path.join(DATA_DIR, 'library.json')

for (const dir of [DATA_DIR, PHOTOS_DIR, THUMBS_DIR, UPLOADS_DIR, UPGRADES_DIR]) {
  fs.mkdirSync(dir, { recursive: true })
}

// 从旧的项目内 data 目录一次性迁移到外置数据目录（升级保留老照片）
function migrateLegacyData() {
  if (DATA_DIR === path.resolve('data')) return
  const legacy = path.resolve('data')
  if (!fs.existsSync(path.join(legacy, 'library.json'))) return
  if (fs.existsSync(path.join(DATA_DIR, 'library.json'))) return
  try {
    fs.copyFileSync(path.join(legacy, 'library.json'), path.join(DATA_DIR, 'library.json'))
    for (const sub of ['photos', 'thumbs']) {
      const src = path.join(legacy, sub)
      if (!fs.existsSync(src)) continue
      fs.mkdirSync(path.join(DATA_DIR, sub), { recursive: true })
      for (const f of fs.readdirSync(src)) {
        fs.copyFileSync(path.join(src, f), path.join(DATA_DIR, sub, f))
      }
    }
    console.log(`[迁移] 已将旧数据从 ${legacy} 复制到 ${DATA_DIR}`)
  } catch (e) {
    console.warn('[迁移] 旧数据迁移失败:', e.message)
  }
}
migrateLegacyData()

const DEFAULT_SETTINGS = {
  autoBackup: true,
  wifiOnly: true,
  chargingOnly: false,
  scanIntervalMin: 15,
  localDeleteAfterBackup: false,
  trashRetentionDays: 30,
}

function emptyDb() {
  return { photos: [], albums: [], settings: { ...DEFAULT_SETTINGS } }
}

function readDb() {
  try {
    const db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))
    db.photos ||= []
    db.albums ||= []
    db.settings = { ...DEFAULT_SETTINGS, ...(db.settings || {}) }
    return db
  } catch {
    return emptyDb()
  }
}

function persist(db) {
  const tmp = `${DB_FILE}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2))
  fs.renameSync(tmp, DB_FILE)
}

function mutate(fn) {
  const db = readDb()
  const result = fn(db)
  persist(db)
  return result
}

const isLive = (p) => !p.deletedAt

export function listPhotos({ includeDeleted = false } = {}) {
  const all = readDb().photos
  return includeDeleted ? all : all.filter(isLive)
}

export function listTrash() {
  return readDb().photos.filter((p) => p.deletedAt).sort((a, b) => new Date(b.deletedAt) - new Date(a.deletedAt))
}

export function getPhoto(id) {
  return readDb().photos.find((p) => p.id === id) || null
}

export function addPhoto(meta) {
  return mutate((db) => {
    db.photos.unshift(meta)
    return meta
  })
}

export function updatePhoto(id, patch) {
  return mutate((db) => {
    const photo = db.photos.find((p) => p.id === id)
    if (!photo) return null
    Object.assign(photo, patch, { updatedAt: new Date().toISOString() })
    return photo
  })
}

function deleteFiles(photo) {
  try { fs.unlinkSync(path.join(PHOTOS_DIR, photo.filename)) } catch {}
  try { fs.unlinkSync(path.join(THUMBS_DIR, `${photo.id}.jpg`)) } catch {}
}

export function softDeletePhoto(id) {
  return mutate((db) => {
    const photo = db.photos.find((p) => p.id === id)
    if (!photo || photo.deletedAt) return null
    photo.deletedAt = new Date().toISOString()
    photo.updatedAt = photo.deletedAt
    return photo
  })
}

export function restorePhoto(id) {
  return mutate((db) => {
    const photo = db.photos.find((p) => p.id === id)
    if (!photo) return null
    photo.deletedAt = null
    photo.updatedAt = new Date().toISOString()
    return photo
  })
}

export function permanentDeletePhoto(id) {
  const photo = mutate((db) => {
    const idx = db.photos.findIndex((p) => p.id === id)
    if (idx === -1) return null
    const [removed] = db.photos.splice(idx, 1)
    for (const album of db.albums) {
      album.photoIds = album.photoIds.filter((pid) => pid !== id)
    }
    return removed
  })
  if (photo) deleteFiles(photo)
  return photo
}

export function emptyTrash() {
  const ids = listTrash().map((p) => p.id)
  for (const id of ids) permanentDeletePhoto(id)
  return ids.length
}

export function pruneTrash() {
  const days = readDb().settings.trashRetentionDays || 30
  const cutoff = Date.now() - days * 86400000
  const expired = listTrash().filter((p) => new Date(p.deletedAt).getTime() < cutoff)
  for (const p of expired) permanentDeletePhoto(p.id)
  return expired.length
}

export function findByHash(hash) {
  return readDb().photos.find((p) => p.hash === hash && isLive(p)) || null
}

export function findBySignature(name, size, device) {
  return readDb().photos.find((p) =>
    isLive(p) && p.originalName === name && p.size === size && p.device === device) || null
}

export function listAlbums() {
  return readDb().albums
}

export function createAlbum(name) {
  return mutate((db) => {
    const album = {
      id: crypto.randomUUID(),
      name,
      createdAt: new Date().toISOString(),
      photoIds: [],
    }
    db.albums.unshift(album)
    return album
  })
}

export function updateAlbum(id, patch) {
  return mutate((db) => {
    const album = db.albums.find((a) => a.id === id)
    if (!album) return null
    Object.assign(album, patch)
    return album
  })
}

export function removeAlbum(id) {
  return mutate((db) => {
    const album = db.albums.find((a) => a.id === id)
    if (!album) return null
    db.albums = db.albums.filter((a) => a.id !== id)
    return album
  })
}

export function getSettings() {
  return readDb().settings
}

export function setSettings(patch) {
  return mutate((db) => {
    const allowed = Object.keys(DEFAULT_SETTINGS)
    for (const key of allowed) {
      if (key in patch) {
        const value = patch[key]
        if (typeof DEFAULT_SETTINGS[key] === 'boolean') db.settings[key] = value === true || value === 'true'
        else if (typeof DEFAULT_SETTINGS[key] === 'number') db.settings[key] = Math.max(0, Number(value) || 0)
      }
    }
    return db.settings
  })
}

export function newId() {
  return crypto.randomUUID()
}

export { PHOTOS_DIR, THUMBS_DIR, UPLOADS_DIR, UPGRADES_DIR, DATA_DIR, DEFAULT_SETTINGS }
