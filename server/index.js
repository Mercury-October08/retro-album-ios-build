import express from 'express'
import multer from 'multer'
import sharp from 'sharp'
import exifr from 'exifr'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  listPhotos, listTrash, getPhoto, addPhoto, updatePhoto, softDeletePhoto, restorePhoto,
  permanentDeletePhoto, emptyTrash, pruneTrash, findByHash, findBySignature,
  listAlbums, createAlbum, updateAlbum, removeAlbum, getSettings, setSettings, newId,
  PHOTOS_DIR, THUMBS_DIR, UPLOADS_DIR, DATA_DIR,
} from './store.js'

function readManifest() {
  try { return JSON.parse(fs.readFileSync(MANIFEST_FILE, 'utf8')) } catch { return null }
}

function cmpVersion(a, b) {
  const pa = String(a || '0').split(/[.\-]/).map((n) => parseInt(n, 10) || 0)
  const pb = String(b || '0').split(/[.\-]/).map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const UPDATES_DIR = path.join(ROOT, 'updates')
const MANIFEST_FILE = path.join(UPDATES_DIR, 'manifest.json')
const PORT = Number(process.env.PORT || 3000)
const CHUNK_SIZE = 2 * 1024 * 1024

const app = express()
app.use(express.json({ limit: '4mb' }))

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, PHOTOS_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || '.jpg'
    cb(null, `${newId()}${ext}`)
  },
})
const upload = multer({ storage, limits: { fileSize: 100 * 1024 * 1024 } })
const chunkUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 8 * 1024 * 1024 } })

function localIPs() {
  const out = []
  for (const list of Object.values(os.networkInterfaces())) {
    for (const item of list || []) {
      if (item.family === 'IPv4' && !item.internal) out.push(item.address)
    }
  }
  return out
}

async function makeThumb(input, id) {
  const output = path.join(THUMBS_DIR, `${id}.jpg`)
  await sharp(input).rotate().resize(480, 480, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 }).toFile(output)
  return output
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('data', (d) => hash.update(d))
    stream.on('end', () => resolve(hash.digest('hex')))
    stream.on('error', reject)
  })
}

async function buildMeta(file, id, device, hash) {
  let takenAt = new Date().toISOString()
  let width = 0, height = 0, gps = null
  try {
    const exif = await exifr.parse(file, { tiff: true, exif: true, gps: true })
    if (exif?.DateTimeOriginal) takenAt = new Date(exif.DateTimeOriginal).toISOString()
    width = exif?.ExifImageWidth || exif?.ImageWidth || 0
    height = exif?.ExifImageHeight || exif?.ImageHeight || 0
    if (exif?.latitude && exif?.longitude) gps = { lat: exif.latitude, lng: exif.longitude }
  } catch {}
  if (!width || !height) {
    try {
      const m = await sharp(file).metadata()
      width = m.width || 0
      height = m.height || 0
    } catch {}
  }
  return {
    id,
    filename: path.basename(file),
    originalName: path.basename(file, path.extname(file)) === id ? (device + '_' + id) : path.basename(file),
    mime: 'image/jpeg',
    size: fs.statSync(file).size,
    width, height,
    takenAt,
    gps,
    uploadedAt: new Date().toISOString(),
    device,
    albumIds: [],
    favorite: false,
    hash,
    deletedAt: null,
  }
}

function sessionDir(uploadId) {
  return path.join(UPLOADS_DIR, uploadId.replace(/[^a-zA-Z0-9_-]/g, ''))
}

function cleanDir(dir) {
  if (!fs.existsSync(dir)) return
  for (const name of fs.readdirSync(dir)) {
    const entry = path.join(dir, name)
    try {
      if (fs.statSync(entry).isDirectory()) cleanDir(entry)
      else fs.unlinkSync(entry)
    } catch {}
  }
  try { fs.rmdirSync(dir) } catch {}
}

function readSession(uploadId) {
  const dir = sessionDir(uploadId)
  const metaFile = path.join(dir, 'meta.json')
  if (!fs.existsSync(metaFile)) return null
  try { return JSON.parse(fs.readFileSync(metaFile, 'utf8')) } catch { return null }
}

function writeSession(uploadId, meta) {
  const dir = sessionDir(uploadId)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2))
}

function chunkFile(uploadId, index) {
  return path.join(sessionDir(uploadId), `chunk-${index}.part`)
}

app.get('/api/health', (req, res) => res.json({ ok: true, time: Date.now() }))

app.get('/api/config', (req, res) => {
  res.json({ port: PORT, localIPs: localIPs(), dataDir: DATA_DIR, chunkSize: CHUNK_SIZE })
})

app.get('/api/settings', (req, res) => res.json(getSettings()))
app.put('/api/settings', (req, res) => res.json(setSettings(req.body)))

// 更新检查：?platform=win|android|ios&current=1.0.0&versionCode=1
app.get('/api/update/check', (req, res) => {
  const platform = String(req.query.platform || 'win').toLowerCase()
  const current = req.query.current || '0.0.0'
  const currentCode = Number(req.query.versionCode || 0)
  const manifest = readManifest()
  if (!manifest) return res.json({ hasUpdate: false, error: 'no manifest' })
  const info = manifest.platforms?.[platform]
  if (!info) return res.json({ hasUpdate: false, error: 'unknown platform' })

  // Android 用 versionCode 判定更可靠，其余用版本号
  let hasUpdate
  if (platform === 'android' && currentCode > 0) {
    hasUpdate = (info.versionCode || 0) > currentCode
  } else {
    hasUpdate = cmpVersion(info.version, current) > 0
  }

  const localFile = path.join(UPDATES_DIR, info.file || '')
  const hasLocalPackage = !!(info.file && fs.existsSync(localFile))
  const downloadUrl = info.url
    ? info.url
    : (hasLocalPackage ? `/api/update/download/${encodeURIComponent(info.file)}` : null)

  res.json({
    hasUpdate,
    platform,
    currentVersion: current,
    latestVersion: info.version,
    versionCode: info.versionCode || null,
    build: info.build || null,
    mandatory: !!info.mandatory,
    notes: manifest.notes || [],
    releasedAt: manifest.releasedAt,
    fileName: info.file || null,
    fileSize: hasLocalPackage ? fs.statSync(localFile).size : null,
    downloadUrl,
  })
})

// 下载安装包（本地托管）
app.get('/api/update/download/:file', (req, res) => {
  const name = path.basename(req.params.file)
  const file = path.join(UPDATES_DIR, name)
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return res.status(404).json({ error: '安装包不存在' })
  }
  res.setHeader('Content-Type', name.endsWith('.apk')
    ? 'application/vnd.android.package-archive'
    : 'application/octet-stream')
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name)}`)
  fs.createReadStream(file).pipe(res)
})

// 当前客户端版本信息（供 UI 显示）
app.get('/api/version', (req, res) => {
  const manifest = readManifest()
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  res.json({ appVersion: pkg.version, manifestVersion: manifest?.version || null })
})

app.get('/api/photos', (req, res) => {
  const { album, favorite, q, sort, device, gps } = req.query
  let photos = listPhotos()
  if (album) photos = photos.filter((p) => p.albumIds.includes(album))
  if (favorite === 'true') photos = photos.filter((p) => p.favorite)
  if (device) photos = photos.filter((p) => p.device === device)
  if (gps === 'true') photos = photos.filter((p) => p.gps)
  if (q) {
    const term = String(q).toLowerCase()
    photos = photos.filter((p) => p.originalName?.toLowerCase().includes(term))
  }
  photos.sort((a, b) => sort === 'name'
    ? a.originalName.localeCompare(b.originalName)
    : new Date(b.takenAt) - new Date(a.takenAt))
  res.json(photos)
})

app.get('/api/trash', (req, res) => res.json(listTrash()))

app.post('/api/photos/:id/restore', (req, res) => {
  const photo = restorePhoto(req.params.id)
  if (!photo) return res.status(404).json({ error: 'not found' })
  res.json(photo)
})

app.delete('/api/trash/:id', (req, res) => {
  const photo = permanentDeletePhoto(req.params.id)
  if (!photo) return res.status(404).json({ error: 'not found' })
  res.json({ ok: true })
})

app.delete('/api/trash', (req, res) => res.json({ removed: emptyTrash() }))

app.get('/api/photos/:id', (req, res) => {
  const photo = getPhoto(req.params.id)
  if (!photo) return res.status(404).json({ error: 'not found' })
  res.json(photo)
})

app.get('/api/photos/:id/original', (req, res) => {
  const photo = getPhoto(req.params.id)
  if (!photo) return res.status(404).end()
  const file = path.join(PHOTOS_DIR, photo.filename)
  if (!fs.existsSync(file)) return res.status(404).end()
  res.setHeader('Content-Type', photo.mime || 'image/jpeg')
  if (req.query.download === '1') {
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(photo.originalName)}"`)
  }
  res.sendFile(file)
})

app.get('/api/photos/:id/thumb', (req, res) => {
  const file = path.join(THUMBS_DIR, `${req.params.id}.jpg`)
  if (!fs.existsSync(file)) return res.status(404).end()
  res.setHeader('Content-Type', 'image/jpeg')
  res.setHeader('Cache-Control', 'public, max-age=86400')
  res.sendFile(file)
})

app.post('/api/upload', upload.array('photos', 200), async (req, res) => {
  const files = req.files || []
  const device = String(req.body.device || 'unknown')
  const results = []
  for (const file of files) {
    try {
      const hash = await sha256File(file.path)
      const dup = findByHash(hash)
      if (dup) {
        fs.unlinkSync(file.path)
        results.push({ status: 'duplicate', id: dup.id, name: file.originalname })
        continue
      }
      const id = newId()
      const meta = await buildMeta(file.path, id, device, hash)
      meta.originalName = file.originalname
      meta.mime = file.mimetype
      meta.filename = file.filename
      await makeThumb(file.path, id)
      addPhoto(meta)
      results.push({ status: 'ok', id, name: file.originalname })
    } catch (err) {
      results.push({ status: 'error', name: file.originalname, error: err.message })
    }
  }
  res.json({ results })
})

app.post('/api/sync/check', (req, res) => {
  const device = String(req.body.device || 'unknown')
  const files = Array.isArray(req.body.files) ? req.body.files : []
  const results = files.map((f) => {
    if (f.hash && findByHash(f.hash)) return { key: f.key, status: 'duplicate' }
    if (findBySignature(f.name, f.size, device)) return { key: f.key, status: 'duplicate' }
    const session = f.hash ? readSession(f.hash) : null
    return { key: f.key, status: session ? 'partial' : 'new', uploadId: session ? f.hash : undefined, chunks: session?.chunks || [] }
  })
  res.json({ results, serverTime: Date.now() })
})

app.post('/api/upload/init', (req, res) => {
  const { name, size, mime, device, hash, chunks: totalChunks } = req.body
  if (!hash) return res.status(400).json({ error: 'hash required' })
  if (findByHash(hash)) return res.json({ status: 'duplicate', uploadId: null })
  const session = readSession(hash) || { hash, name, size, mime, device, totalChunks, chunks: [], createdAt: Date.now() }
  if (!fs.existsSync(sessionDir(hash))) writeSession(hash, session)
  res.json({ status: 'partial', uploadId: hash, chunks: session.chunks, chunkSize: CHUNK_SIZE })
})

app.put('/api/upload/:uploadId/chunk/:index', chunkUpload.single('chunk'), (req, res) => {
  const { uploadId, index } = req.params
  const session = readSession(uploadId)
  if (!session) return res.status(404).json({ error: 'session not found' })
  if (!req.file) return res.status(400).json({ error: 'chunk missing' })
  fs.writeFileSync(chunkFile(uploadId, index), req.file.buffer)
  const i = Number(index)
  if (!session.chunks.includes(i)) session.chunks.push(i)
  session.chunks.sort((a, b) => a - b)
  writeSession(uploadId, session)
  res.json({ ok: true, received: i, chunks: session.chunks })
})

app.get('/api/upload/:uploadId/status', (req, res) => {
  const session = readSession(req.params.uploadId)
  if (!session) return res.status(404).json({ error: 'session not found' })
  res.json({ chunks: session.chunks, totalChunks: session.totalChunks, name: session.name, size: session.size })
})

app.post('/api/upload/:uploadId/complete', async (req, res) => {
  const { uploadId } = req.params
  const session = readSession(uploadId)
  if (!session) return res.status(404).json({ error: 'session not found' })
  const dir = sessionDir(uploadId)
  const parts = []
  try {
    for (let i = 0; i < session.totalChunks; i++) {
      const part = chunkFile(uploadId, i)
      if (!fs.existsSync(part)) return res.status(400).json({ error: `missing chunk ${i}`, chunks: session.chunks })
      parts.push(fs.readFileSync(part))
    }
    const merged = Buffer.concat(parts)
    const hash = crypto.createHash('sha256').update(merged).digest('hex')
    const dup = findByHash(hash)
    if (dup) {
      cleanDir(dir)
      return res.json({ status: 'duplicate', id: dup.id })
    }
    const id = newId()
    const tmpFile = path.join(dir, 'merged')
    fs.writeFileSync(tmpFile, merged)
    const ext = path.extname(session.name || '').toLowerCase() || '.jpg'
    const finalName = `${id}${ext}`
    const finalPath = path.join(PHOTOS_DIR, finalName)
    fs.copyFileSync(tmpFile, finalPath)
    const meta = await buildMeta(finalPath, id, session.device || 'unknown', hash)
    meta.originalName = session.name || id
    meta.mime = session.mime || 'image/jpeg'
    meta.filename = finalName
    if (req.body.takenAt) meta.takenAt = req.body.takenAt
    if (req.body.gps) meta.gps = req.body.gps
    await makeThumb(finalPath, id)
    addPhoto(meta)
    cleanDir(dir)
    res.json({ status: 'ok', id })
  } catch (err) {
    res.status(500).json({ error: err.message })
  }
})

app.delete('/api/upload/:uploadId', (req, res) => {
  cleanDir(sessionDir(req.params.uploadId))
  res.json({ ok: true })
})

app.patch('/api/photos/:id', (req, res) => {
  const allowed = ['favorite', 'albumIds', 'originalName', 'takenAt', 'gps']
  const patch = {}
  for (const key of allowed) if (key in req.body) patch[key] = req.body[key]
  const photo = updatePhoto(req.params.id, patch)
  if (!photo) return res.status(404).json({ error: 'not found' })
  res.json(photo)
})

app.delete('/api/photos/:id', (req, res) => {
  const photo = softDeletePhoto(req.params.id)
  if (!photo) return res.status(404).json({ error: 'not found' })
  res.json({ ok: true, movedToTrash: true })
})

app.get('/api/albums', (req, res) => {
  const albums = listAlbums()
  const photos = listPhotos()
  res.json(albums.map((a) => ({
    ...a,
    count: photos.filter((p) => p.albumIds.includes(a.id)).length,
    coverId: photos.find((p) => p.albumIds.includes(a.id))?.id || null,
  })))
})

app.post('/api/albums', (req, res) => {
  const name = String(req.body.name || '').trim()
  if (!name) return res.status(400).json({ error: 'name required' })
  res.status(201).json(createAlbum(name))
})

app.patch('/api/albums/:id', (req, res) => {
  const patch = {}
  if ('name' in req.body) patch.name = String(req.body.name).trim()
  const album = updateAlbum(req.params.id, patch)
  if (!album) return res.status(404).json({ error: 'not found' })
  res.json(album)
})

app.delete('/api/albums/:id', (req, res) => {
  const album = removeAlbum(req.params.id)
  if (!album) return res.status(404).json({ error: 'not found' })
  res.json({ ok: true })
})

app.post('/api/albums/:id/photos', (req, res) => {
  const { photoId } = req.body
  const album = listAlbums().find((a) => a.id === req.params.id)
  if (!album) return res.status(404).json({ error: 'album not found' })
  const photo = getPhoto(photoId)
  if (!photo) return res.status(404).json({ error: 'photo not found' })
  const albumIds = Array.from(new Set([...photo.albumIds, album.id]))
  res.json(updatePhoto(photoId, { albumIds }))
})

app.delete('/api/albums/:id/photos/:photoId', (req, res) => {
  const photo = getPhoto(req.params.photoId)
  if (!photo) return res.status(404).json({ error: 'not found' })
  const albumIds = photo.albumIds.filter((id) => id !== req.params.id)
  res.json(updatePhoto(photo.id, { albumIds }))
})

app.get('/api/stats', (req, res) => {
  const photos = listPhotos()
  res.json({
    total: photos.length,
    favorites: photos.filter((p) => p.favorite).length,
    albums: listAlbums().length,
    trash: listTrash().length,
    bytes: photos.reduce((s, p) => s + (p.size || 0), 0),
    devices: photos.reduce((acc, p) => { acc[p.device] = (acc[p.device] || 0) + 1; return acc }, {}),
    withGps: photos.filter((p) => p.gps).length,
  })
})

const dist = path.join(ROOT, 'dist')
if (fs.existsSync(dist)) {
  app.use(express.static(dist))
  app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(dist, 'index.html')))
}

pruneTrash()

app.listen(PORT, '0.0.0.0', () => {
  console.log(`\n  Retro相册 服务已启动`)
  console.log(`  本机访问: http://localhost:${PORT}`)
  for (const ip of localIPs()) console.log(`  局域网访问: http://${ip}:${PORT}`)
  console.log(`  数据目录: ${DATA_DIR}\n`)
})
