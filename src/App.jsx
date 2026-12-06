import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api, setServerBase, thumbUrl, originalUrl, downloadUrl } from './api.js'
import { BackupEngine, isNative } from './backup.js'
import { APP_VERSION, currentPlatform, isDesktop, checkUpdate, downloadAndInstall, pickInstaller, installFromFile } from './update.js'

function detectDevice() {
  const ua = navigator.userAgent
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS'
  if (/Android/i.test(ua)) return 'Android'
  return 'Windows'
}

function formatDate(iso) {
  const d = new Date(iso)
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`
}

function groupByDate(photos) {
  const groups = new Map()
  for (const p of photos) {
    const key = formatDate(p.takenAt)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(p)
  }
  return [...groups.entries()]
}

function Header({ view, setView, onUpload, stats, config, onSettings, onUpdate, hasUpdate }) {
  return (
    <header className="header">
      <div className="brand">
        <span className="brand-mark">▦</span>
        <span>Retro相册</span>
      </div>
      <nav className="tabs">
        <button className={view === 'timeline' ? 'active' : ''} onClick={() => setView('timeline')}>时间线</button>
        <button className={view === 'albums' ? 'active' : ''} onClick={() => setView('albums')}>相册</button>
        <button className={view === 'favorites' ? 'active' : ''} onClick={() => setView('favorites')}>收藏</button>
        <button className={view === 'backup' ? 'active' : ''} onClick={() => setView('backup')}>备份</button>
        <button className={view === 'trash' ? 'active' : ''} onClick={() => setView('trash')}>回收站{stats?.trash ? `(${stats.trash})` : ''}</button>
      </nav>
      <button className="upload-btn" onClick={onUpload}>＋ 上传</button>
      <button className="settings-btn" onClick={onSettings} title="服务器设置">⚙</button>
      <button className="update-btn" onClick={onUpdate} title="检查更新">
        {hasUpdate ? '有新版本 ●' : '更新'}
      </button>
      <div className="stats-hint">
        {stats && <span title="照片总数">{stats.total} 张 · {config?.localIPs?.[0] || 'localhost'}:{config?.port || 3000}</span>}
      </div>
    </header>
  )
}

function SettingsPanel({ onClose, onSaved, settings, onSaveSettings }) {
  const [url, setUrl] = useState(() => {
    try { return localStorage.getItem('retro-album-server') || '' } catch { return '' }
  })
  const [backup, setBackup] = useState(settings || {})
  const save = async () => {
    setServerBase(url.trim())
    if (onSaveSettings) await onSaveSettings(backup)
    onSaved()
    onClose()
  }
  const toggle = (key) => setBackup((s) => ({ ...s, [key]: !s[key] }))
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="picker-panel settings-panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head"><h2>设置</h2><button onClick={onClose}>✕</button></div>
        <p className="settings-desc">输入运行 Retro相册 服务的电脑地址，手机/App 会连接它。<br />留空表示与页面同源（网页版默认）。</p>
        <input
          className="settings-input"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="例如 http://192.168.31.169:3000"
        />
        {settings && (
          <div className="settings-section">
            <h3>自动备份</h3>
            <label className="switch-row">
              <span><b>启用自动备份</b><small>检测到新照片后自动上传到电脑</small></span>
              <input type="checkbox" checked={!!backup.autoBackup} onChange={() => toggle('autoBackup')} />
            </label>
            <label className="switch-row">
              <span><b>仅 WiFi 上传</b><small>避免消耗手机流量</small></span>
              <input type="checkbox" checked={!!backup.wifiOnly} onChange={() => toggle('wifiOnly')} />
            </label>
            <label className="switch-row">
              <span><b>仅充电时上传</b><small>备份更稳，不影响续航</small></span>
              <input type="checkbox" checked={!!backup.chargingOnly} onChange={() => toggle('chargingOnly')} />
            </label>
            <label className="switch-row">
              <span><b>备份后释放本地空间</b><small>确认成功后删除手机原图</small></span>
              <input type="checkbox" checked={!!backup.localDeleteAfterBackup} onChange={() => toggle('localDeleteAfterBackup')} />
            </label>
            <div className="settings-field">
              <span>扫描间隔（分钟）</span>
              <input type="number" min="1" max="1440" value={backup.scanIntervalMin || 15}
                onChange={(e) => setBackup((s) => ({ ...s, scanIntervalMin: Number(e.target.value) }))} />
            </div>
            <div className="settings-field">
              <span>回收站保留（天）</span>
              <input type="number" min="0" max="365" value={backup.trashRetentionDays ?? 30}
                onChange={(e) => setBackup((s) => ({ ...s, trashRetentionDays: Number(e.target.value) }))} />
            </div>
          </div>
        )}
        <div className="panel-actions">
          <button onClick={() => { setServerBase(''); setUrl(''); onSaved(); onClose() }}>清除地址</button>
          <button className="primary" onClick={save}>保存</button>
        </div>
      </div>
    </div>
  )
}

function UpdatePanel({ onClose, onChecked }) {
  const [state, setState] = useState({ loading: true })
  const [progress, setProgress] = useState(0)
  const [busy, setBusy] = useState(false)

  const runCheck = async () => {
    setState({ loading: true })
    try {
      const result = await checkUpdate()
      setState({ loading: false, ...result })
      onChecked?.(result.hasUpdate)
    } catch (e) {
      setState({ loading: false, error: e.message })
    }
  }
  useEffect(() => { runCheck() }, [])

  const doInstall = async () => {
    setBusy(true)
    setProgress(0)
    try {
      const res = await downloadAndInstall(state, setProgress)
      setState((s) => ({ ...s, done: true, message: res?.message || '已完成，请按提示操作' }))
    } catch (e) {
      setState((s) => ({ ...s, error: e.message }))
    } finally {
      setBusy(false)
    }
  }

  const doPickFile = async () => {
    const file = await pickInstaller()
    if (!file) return
    setBusy(true)
    try {
      await installFromFile(file)
      setState((s) => ({ ...s, done: true, message: '已选择安装包，程序即将退出并完成安装' }))
    } catch (e) {
      setState((s) => ({ ...s, error: e.message }))
    } finally {
      setBusy(false)
    }
  }

  const platform = currentPlatform()
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="picker-panel settings-panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head"><h2>检查更新</h2><button onClick={onClose}>✕</button></div>
        {state.loading && <p className="settings-desc">正在检查最新版本…</p>}
        {state.error && <div className="backup-message">{state.error}</div>}
        {state.done && <div className="backup-message ok">{state.message}</div>}
        {!state.loading && !state.error && !state.done && (
          <>
            <div className="update-info">
              <div className="update-row"><span>当前版本</span><b>{state.currentVersion || APP_VERSION}（{platform === 'win' ? 'Windows' : platform === 'android' ? 'Android' : platform === 'ios' ? 'iOS' : '网页'}）</b></div>
              <div className="update-row"><span>最新版本</span><b>{state.latestVersion || '—'}</b></div>
              {state.releasedAt && <div className="update-row"><span>发布日期</span><b>{state.releasedAt}</b></div>}
              {state.fileSize && <div className="update-row"><span>安装包大小</span><b>{(state.fileSize / 1024 / 1024).toFixed(1)} MB</b></div>}
            </div>
            {Array.isArray(state.notes) && state.notes.length > 0 && (
              <div className="update-notes">
                <h3>更新内容</h3>
                <ul>{state.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
              </div>
            )}
            <div className="update-status">
              {state.hasUpdate
                ? state.downloadUrl ? '发现新版本，可以下载安装' : '发现新版本，但服务端尚未放置安装包'
                : '您已是最新版本'}
            </div>
            <div className="panel-actions">
              <button onClick={runCheck}>重新检查</button>
              {isDesktop() && <button onClick={doPickFile} disabled={busy}>选择本地安装包</button>}
              {state.hasUpdate && state.downloadUrl && (
                <button className="primary" onClick={doInstall} disabled={busy}>
                  {busy ? `下载中 ${progress}%` : platform === 'win' ? '下载并安装' : '前往下载'}
                </button>
              )}
            </div>
            {busy && progress > 0 && <div className="update-progress"><div style={{ width: `${progress}%` }} /></div>}
            {platform === 'ios' && state.hasUpdate && (
              <p className="settings-tip">iOS 需要在 Mac 上用 Xcode 重新打包，或在 TestFlight / App Store 更新。</p>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function PhotoGrid({ photos, onOpen, favoritesOnly, onToggleFavorite, onAddToAlbum }) {
  if (!photos.length) {
    return <div className="empty"><div className="empty-icon">▧</div><p>还没有照片</p><span>点击右上角「上传」开始添加</span></div>
  }
  return (
    <div className="grid">
      {photos.map((p) => (
        <div className="tile" key={p.id} onClick={() => onOpen(p)}>
          <img src={thumbUrl(p.id)} alt={p.originalName} loading="lazy" />
          <button
            className={`fav ${p.favorite ? 'on' : ''}`}
            onClick={(e) => { e.stopPropagation(); onToggleFavorite(p) }}
            title={p.favorite ? '取消收藏' : '收藏'}
          >{p.favorite ? '★' : '☆'}</button>
          {!favoritesOnly && onAddToAlbum && (
            <button className="album-add" onClick={(e) => { e.stopPropagation(); onAddToAlbum(p) }} title="加入相册">⊞</button>
          )}
          <div className="tile-info"><span>{p.originalName}</span><span>{formatDate(p.takenAt)}</span></div>
        </div>
      ))}
    </div>
  )
}

function TimelineView({ photos, onOpen, onToggleFavorite, onAddToAlbum }) {
  const groups = useMemo(() => groupByDate(photos), [photos])
  if (!groups.length) {
    return <div className="empty"><div className="empty-icon">▧</div><p>还没有照片</p><span>点击右上角「上传」开始添加</span></div>
  }
  return (
    <>
      {groups.map(([date, items]) => (
        <section className="group" key={date}>
          <h2 className="group-title"><span>{date}</span><span className="group-count">{items.length} 张</span></h2>
          <PhotoGrid photos={items} onOpen={onOpen} onToggleFavorite={onToggleFavorite} onAddToAlbum={onAddToAlbum} />
        </section>
      ))}
    </>
  )
}

function AlbumsView({ albums, onOpen, onCreate, onDelete }) {
  const [name, setName] = useState('')
  return (
    <>
      <div className="album-create">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="新相册名称" onKeyDown={(e) => {
          if (e.key === 'Enter' && name.trim()) { onCreate(name.trim()); setName('') }
        }} />
        <button onClick={() => { if (name.trim()) { onCreate(name.trim()); setName('') } }}>创建相册</button>
      </div>
      {albums.length === 0 ? (
        <div className="empty"><div className="empty-icon">▤</div><p>还没有相册</p><span>创建一个相册来整理照片</span></div>
      ) : (
        <div className="album-grid">
          {albums.map((a) => (
            <div className="album-card" key={a.id} onClick={() => onOpen(a)}>
              <div className="album-cover">
                {a.coverId ? <img src={thumbUrl(a.coverId)} alt="" /> : <span className="cover-placeholder">▧</span>}
              </div>
              <div className="album-meta"><strong>{a.name}</strong><span>{a.count} 张</span></div>
              <button className="album-del" onClick={(e) => { e.stopPropagation(); onDelete(a) }}>删除</button>
            </div>
          ))}
        </div>
      )}
    </>
  )
}

function TrashView({ photos, onRestore, onPermanentDelete, onEmpty }) {
  if (!photos.length) {
    return <div className="empty"><div className="empty-icon">♲</div><p>回收站是空的</p><span>删除的照片会先放在这里，可恢复</span></div>
  }
  return (
    <>
      <div className="trash-bar">
        <span>回收站中有 {photos.length} 张照片，保留期结束后自动清理</span>
        <button className="danger" onClick={onEmpty}>清空回收站</button>
      </div>
      <div className="grid">
        {photos.map((p) => (
          <div className="tile trash-tile" key={p.id}>
            <img src={thumbUrl(p.id)} alt={p.originalName} loading="lazy" />
            <div className="tile-info"><span>{p.originalName}</span><span>删除于 {formatDate(p.deletedAt)}</span></div>
            <div className="trash-actions" onClick={(e) => e.stopPropagation()}>
              <button onClick={() => onRestore(p)}>恢复</button>
              <button className="danger" onClick={() => onPermanentDelete(p)}>彻底删除</button>
            </div>
          </div>
        ))}
      </div>
    </>
  )
}

function BackupView({ stats, settings, onSettings, onUpload, backup, event, native }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const startManual = async () => {
    setBusy(true)
    setMessage('')
    try { await onUpload() } catch (e) { setMessage(e.message) }
    setBusy(false)
  }
  return (
    <div className="backup-view">
      <div className="backup-hero">
        <div>
          <h2>自动备份</h2>
          <p>手机上的新照片会自动上传到这台电脑，照片只存在本地。</p>
        </div>
        <div className={`backup-status ${settings?.autoBackup ? 'on' : 'off'}`}>
          {settings?.autoBackup ? '● 已开启' : '○ 已关闭'}
        </div>
      </div>
      <div className="backup-cards">
        <div className="backup-card"><span>已备份照片</span><strong>{stats?.total || 0}</strong><small>张</small></div>
        <div className="backup-card"><span>占用空间</span><strong>{((stats?.bytes || 0) / 1024 / 1024).toFixed(1)}</strong><small>MB</small></div>
        <div className="backup-card"><span>来源设备</span><strong>{Object.keys(stats?.devices || {}).length}</strong><small>台</small></div>
        <div className="backup-card"><span>回收站</span><strong>{stats?.trash || 0}</strong><small>张</small></div>
      </div>
      <div className="backup-config">
        <h3>备份策略</h3>
        <div className="config-list">
          <div><span>扫描间隔</span><b>{settings?.scanIntervalMin || 15} 分钟</b></div>
          <div><span>仅 WiFi 上传</span><b>{settings?.wifiOnly ? '是' : '否'}</b></div>
          <div><span>仅充电时上传</span><b>{settings?.chargingOnly ? '是' : '否'}</b></div>
          <div><span>备份后释放本地空间</span><b>{settings?.localDeleteAfterBackup ? '是' : '否'}</b></div>
          <div><span>回收站保留</span><b>{settings?.trashRetentionDays ?? 30} 天</b></div>
        </div>
        <div className="config-actions">
          <button onClick={onSettings}>修改设置</button>
          <button className="primary" onClick={startManual} disabled={busy}>{busy ? '上传中…' : '立即上传照片'}</button>
        </div>
      </div>
      {backup && backup.length > 0 && (
        <div className="backup-queue">
          <h3>本次上传队列</h3>
          {backup.map((item) => (
            <div className="queue-item" key={item.key}>
              <span className="queue-name">{item.name}</span>
              <span className={`queue-status ${item.status}`}>{item.status === 'uploading' ? `${item.progress || 0}%` : item.status}</span>
            </div>
          ))}
        </div>
      )}
      {message && <div className="backup-message">{message}</div>}
      {event && (
        <div className={`backup-event ${event.type}`}>
          <span className="event-dot" />
          <span>
            {event.type === 'start' && '正在扫描相册…'}
            {event.type === 'scan' && `发现 ${event.found} 张，待上传 ${event.toUpload} 张`}
            {event.type === 'progress' && `${event.name} 上传中 ${event.percent}%`}
            {event.type === 'item' && `${event.name} · ${event.status === 'ok' ? '已备份' : '已存在'}`}
            {event.type === 'item-error' && `${event.name} 失败：${event.message}`}
            {event.type === 'done' && `本轮完成：成功 ${event.ok || 0} 张，失败 ${event.failed || 0} 张`}
            {event.type === 'skipped' && `跳过：${event.reason}`}
            {event.type === 'error' && `错误：${event.message}`}
          </span>
        </div>
      )}
      <div className="backup-tip">
        <b>{native ? '自动备份已就绪：' : '网页版说明：'}</b>
        {native
          ? 'App 会在后台按上面的策略定时扫描相册，只传新照片；中断后自动续传，失败重试 3 次。'
          : '当前为网页版，无法读取手机相册自动备份。请在 Android/iOS App 中使用自动备份，或用上面的按钮手动上传。'}
      </div>
    </div>
  )
}

function Lightbox({ photo, photos, onClose, onNavigate, onToggleFavorite, onDelete }) {
  const [showInfo, setShowInfo] = useState(false)
  const idx = photos.findIndex((p) => p.id === photo.id)

  useEffect(() => {
    const handler = (e) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && idx > 0) onNavigate(photos[idx - 1])
      if (e.key === 'ArrowRight' && idx < photos.length - 1) onNavigate(photos[idx + 1])
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [photo, idx, photos, onClose, onNavigate])

  return (
    <div className="lightbox" onClick={onClose}>
      <button className="lb-close" onClick={onClose}>✕</button>
      {idx > 0 && <button className="lb-nav prev" onClick={(e) => { e.stopPropagation(); onNavigate(photos[idx - 1]) }}>‹</button>}
      <img className="lb-image" src={originalUrl(photo.id)} alt={photo.originalName} onClick={(e) => e.stopPropagation()} />
      {idx < photos.length - 1 && <button className="lb-nav next" onClick={(e) => { e.stopPropagation(); onNavigate(photos[idx + 1]) }}>›</button>}
      <div className="lb-toolbar" onClick={(e) => e.stopPropagation()}>
        <button onClick={() => onToggleFavorite(photo)}>{photo.favorite ? '★ 已收藏' : '☆ 收藏'}</button>
        <a href={downloadUrl(photo.id)} download>↓ 下载原图</a>
        <button onClick={() => setShowInfo(!showInfo)}>ⓘ 信息</button>
        <button className="danger" onClick={() => onDelete(photo)}>移到回收站</button>
      </div>
      {showInfo && (
        <div className="lb-info" onClick={(e) => e.stopPropagation()}>
          <p><b>{photo.originalName}</b></p>
          <p>拍摄时间：{new Date(photo.takenAt).toLocaleString('zh-CN')}</p>
          <p>来源设备：{photo.device}</p>
          <p>尺寸：{photo.width} × {photo.height}</p>
          <p>大小：{(photo.size / 1024 / 1024).toFixed(2)} MB</p>
        </div>
      )}
    </div>
  )
}

function UploadPanel({ onClose, onDone, config }) {
  const [files, setFiles] = useState([])
  const [device, setDevice] = useState(detectDevice())
  const [progress, setProgress] = useState(0)
  const [uploading, setUploading] = useState(false)
  const [result, setResult] = useState(null)
  const inputRef = useRef(null)

  const pick = (e) => setFiles(Array.from(e.target.files || []))

  const start = async () => {
    if (!files.length) return
    setUploading(true)
    setProgress(0)
    setResult(null)
    try {
      const results = await api.upload(files, device, setProgress)
      setResult(results)
      onDone?.(results)
    } catch (e) {
      setResult([{ status: 'error', name: '', error: e.message }])
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={() => !uploading && onClose()}>
      <div className="upload-panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head"><h2>上传照片</h2><button onClick={onClose} disabled={uploading}>✕</button></div>
        <div className="device-row">
          <label>来源设备</label>
          <select value={device} onChange={(e) => setDevice(e.target.value)}>
            <option>Android</option><option>iOS</option><option>Windows</option><option>other</option>
          </select>
        </div>
        <div
          className="dropzone"
          onClick={() => inputRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.preventDefault(); setFiles(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/'))) }}
        >
          <div className="drop-icon">↑</div>
          <p>点击选择照片，或拖拽到此处</p>
          <span>支持批量选择，单张最大 100MB</span>
          <input ref={inputRef} type="file" accept="image/*" multiple hidden onChange={pick} />
        </div>
        {files.length > 0 && (
          <div className="file-list">
            <div className="file-list-head">已选择 {files.length} 张</div>
            <div className="file-list-body">
              {files.slice(0, 8).map((f, i) => <div key={i}>· {f.name}</div>)}
              {files.length > 8 && <div>…… 还有 {files.length - 8} 张</div>}
            </div>
          </div>
        )}
        {uploading && (
          <div className="progress-wrap">
            <div className="progress-bar"><div style={{ width: `${progress}%` }} /></div>
            <span>{progress}%</span>
          </div>
        )}
        {result && (
          <div className="upload-result">
            <p>✓ 成功 {result.filter((r) => r.status === 'ok').length} 张 · 重复跳过 {result.filter((r) => r.status === 'duplicate').length} 张 · 失败 {result.filter((r) => r.status === 'error').length} 张</p>
            {result.filter((r) => r.status === 'error').map((r, i) => <div key={i} className="err">{r.name}: {r.error}</div>)}
          </div>
        )}
        {config && (
          <div className="upload-tip">
            手机访问：<b>http://{config.localIPs?.[0] || '电脑IP'}:{config.port}</b> 即可上传
          </div>
        )}
        <div className="panel-actions">
          <button onClick={onClose} disabled={uploading}>关闭</button>
          <button className="primary" onClick={start} disabled={!files.length || uploading}>
            {uploading ? `上传中 ${progress}%` : '开始上传'}
          </button>
        </div>
      </div>
    </div>
  )
}

function AlbumPicker({ photo, albums, onClose, onDone }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="picker-panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head"><h2>加入相册</h2><button onClick={onClose}>✕</button></div>
        {albums.length === 0 && <p className="picker-empty">请先在「相册」页创建相册</p>}
        {albums.map((a) => (
          <button
            key={a.id}
            className={`picker-item ${photo.albumIds.includes(a.id) ? 'in' : ''}`}
            onClick={async () => {
              if (photo.albumIds.includes(a.id)) await api.removeFromAlbum(a.id, photo.id)
              else await api.addToAlbum(a.id, photo.id)
              onDone()
            }}
          >
            <span>{a.name}</span><span>{photo.albumIds.includes(a.id) ? '✓ 已在其中' : '＋'}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export default function App() {
  const [view, setView] = useState('timeline')
  const [photos, setPhotos] = useState([])
  const [albums, setAlbums] = useState([])
  const [stats, setStats] = useState(null)
  const [config, setConfig] = useState(null)
  const [currentAlbum, setCurrentAlbum] = useState(null)
  const [lightbox, setLightbox] = useState(null)
  const [uploadOpen, setUploadOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [updateOpen, setUpdateOpen] = useState(false)
  const [hasUpdate, setHasUpdate] = useState(false)
  const [picker, setPicker] = useState(null)
  const [trash, setTrash] = useState([])
  const [settings, setSettings] = useState(null)
  const [backupQueue, setBackupQueue] = useState([])
  const [backupEvent, setBackupEvent] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const engineRef = useRef(null)

  if (!engineRef.current) {
    engineRef.current = new BackupEngine((e) => {
      setBackupEvent(e)
      if (e.type === 'done' || e.type === 'item') load()
    })
  }

  useEffect(() => {
    if (settings) engineRef.current.setSettings(settings)
  }, [settings])

  // 启动后静默检查一次更新，有新版本在 Header 上提示
  useEffect(() => {
    const t = setTimeout(async () => {
      try {
        const r = await checkUpdate()
        setHasUpdate(!!r.hasUpdate)
      } catch { /* 离线时忽略 */ }
    }, 1500)
    return () => clearTimeout(t)
  }, [])

  const load = async () => {
    try {
      const params = {}
      if (view === 'favorites') params.favorite = 'true'
      if (currentAlbum) params.album = currentAlbum.id
      const [p, a, s, c, t, cfg] = await Promise.all([
        api.photos(params), api.albums(), api.stats(), api.config(),
        api.trash(), api.settings(),
      ])
      setPhotos(p); setAlbums(a); setStats(s); setConfig(c)
      setTrash(t); setSettings(cfg); setError(null)
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [view, currentAlbum])

  const toggleFavorite = async (p) => {
    const updated = await api.updatePhoto(p.id, { favorite: !p.favorite })
    setPhotos((list) => list.map((x) => x.id === updated.id ? updated : x))
    setLightbox((cur) => cur?.id === updated.id ? updated : cur)
    setStats((s) => s ? { ...s, favorites: s.favorites + (updated.favorite ? 1 : -1) } : s)
  }

  const deletePhoto = async (p) => {
    if (!window.confirm(`把「${p.originalName}」移到回收站？可在回收站恢复。`)) return
    await api.deletePhoto(p.id)
    setLightbox(null)
    load()
  }

  const restorePhoto = async (p) => { await api.restorePhoto(p.id); load() }
  const permanentDelete = async (p) => {
    if (!window.confirm(`彻底删除「${p.originalName}」？此操作不可恢复。`)) return
    await api.permanentDelete(p.id); load()
  }
  const emptyTrash = async () => {
    if (!window.confirm(`清空回收站？${trash.length} 张照片将被彻底删除。`)) return
    await api.emptyTrash(); load()
  }
  const saveSettings = async (patch) => { await api.saveSettings(patch); await load() }

  const manualBackup = async () => {
    setUploadOpen(true)
  }

  const createAlbum = async (name) => { await api.createAlbum(name); load() }
  const deleteAlbum = async (a) => {
    if (!window.confirm(`确定删除相册「${a.name}」？照片不会被删除。`)) return
    await api.deleteAlbum(a.id)
    if (currentAlbum?.id === a.id) setCurrentAlbum(null)
    load()
  }

  const onAddToAlbum = (p) => setPicker(p)

  return (
    <div className="app">
      <Header
        view={view}
        setView={(v) => { setView(v); setCurrentAlbum(null) }}
        onUpload={() => setUploadOpen(true)}
        onSettings={() => setSettingsOpen(true)}
        onUpdate={() => setUpdateOpen(true)}
        hasUpdate={hasUpdate}
        stats={stats}
        config={config}
      />
      {error && <div className="error-banner">连接服务失败：{error}。请确认 Retro相册 服务已启动。</div>}
      <main className="main">
        {loading ? <div className="loading">加载中…</div> : (
          <>
            {currentAlbum && (
              <div className="album-breadcrumb"><button onClick={() => setCurrentAlbum(null)}>← 所有相册</button><span>{currentAlbum.name}</span></div>
            )}
            {view === 'albums' && !currentAlbum
              ? <AlbumsView albums={albums} onOpen={setCurrentAlbum} onCreate={createAlbum} onDelete={deleteAlbum} />
              : view === 'trash'
              ? <TrashView photos={trash} onRestore={restorePhoto} onPermanentDelete={permanentDelete} onEmpty={emptyTrash} />
              : view === 'backup'
              ? <BackupView stats={stats} settings={settings} backup={backupQueue}
                  event={backupEvent} native={isNative()}
                  onSettings={() => setSettingsOpen(true)} onUpload={manualBackup} />
              : <TimelineView
                  photos={photos}
                  onOpen={setLightbox}
                  onToggleFavorite={toggleFavorite}
                  onAddToAlbum={view === 'albums' ? null : onAddToAlbum}
                />
            }
          </>
        )}
      </main>
      {lightbox && (
        <Lightbox
          photo={lightbox}
          photos={photos}
          onClose={() => setLightbox(null)}
          onNavigate={setLightbox}
          onToggleFavorite={toggleFavorite}
          onDelete={deletePhoto}
        />
      )}
      {uploadOpen && <UploadPanel onClose={() => setUploadOpen(false)} onDone={(results) => {
        if (results) setBackupQueue(results.map((r, i) => ({ key: i, name: r.name, status: r.status })))
        load()
      }} config={config} />}
      {settingsOpen && <SettingsPanel onClose={() => setSettingsOpen(false)} settings={settings} onSaveSettings={saveSettings}
        onSaved={() => { setLoading(true); load() }} />}
      {updateOpen && <UpdatePanel onClose={() => setUpdateOpen(false)} onChecked={(u) => setHasUpdate(!!u)} />}
      {picker && <AlbumPicker photo={picker} albums={albums} onClose={() => setPicker(null)} onDone={() => { setPicker(null); load() }} />}
    </div>
  )
}
