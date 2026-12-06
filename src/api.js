function getBase() {
  try {
    const saved = localStorage.getItem('retro-album-server')
    if (saved) return saved.replace(/\/$/, '')
  } catch {}
  return ''
}

export function setServerBase(url) {
  try {
    if (url) localStorage.setItem('retro-album-server', url.replace(/\/$/, ''))
    else localStorage.removeItem('retro-album-server')
  } catch {}
}

async function request(url, options = {}) {
  const res = await fetch(getBase() + url, options)
  if (!res.ok) {
    let msg = `${res.status}`
    try { msg = (await res.json()).error || msg } catch {}
    throw new Error(msg)
  }
  return res.json()
}

const json = (method, body) => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const api = {
  config: () => request('/api/config'),
  stats: () => request('/api/stats'),
  settings: () => request('/api/settings'),
  saveSettings: (patch) => request('/api/settings', json('PUT', patch)),
  version: () => request('/api/version'),
  checkUpdate: (platform, current, versionCode) => request(
    `/api/update/check?platform=${encodeURIComponent(platform)}&current=${encodeURIComponent(current)}${versionCode ? `&versionCode=${versionCode}` : ''}`
  ),

  photos: (params = {}) => {
    const q = new URLSearchParams(params).toString()
    return request(`/api/photos${q ? '?' + q : ''}`)
  },
  photo: (id) => request(`/api/photos/${id}`),
  updatePhoto: (id, patch) => request(`/api/photos/${id}`, json('PATCH', patch)),
  deletePhoto: (id) => request(`/api/photos/${id}`, { method: 'DELETE' }),

  trash: () => request('/api/trash'),
  restorePhoto: (id) => request(`/api/photos/${id}/restore`, { method: 'POST' }),
  permanentDelete: (id) => request(`/api/trash/${id}`, { method: 'DELETE' }),
  emptyTrash: () => request('/api/trash', { method: 'DELETE' }),

  albums: () => request('/api/albums'),
  createAlbum: (name) => request('/api/albums', json('POST', { name })),
  deleteAlbum: (id) => request(`/api/albums/${id}`, { method: 'DELETE' }),
  addToAlbum: (albumId, photoId) => request(`/api/albums/${albumId}/photos`, json('POST', { photoId })),
  removeFromAlbum: (albumId, photoId) => request(`/api/albums/${albumId}/photos/${photoId}`, { method: 'DELETE' }),

  syncCheck: (files, device) => request('/api/sync/check', json('POST', { files, device })),

  async upload(files, device, onProgress) {
    const form = new FormData()
    form.append('device', device)
    for (const f of files) form.append('photos', f, f.name)
    return xhrUpload(`${getBase()}/api/upload`, form, onProgress)
  },

  async uploadInit(meta) {
    return request('/api/upload/init', json('POST', meta))
  },
  uploadChunk(uploadId, index, blob, onProgress) {
    const form = new FormData()
    form.append('chunk', blob, `chunk-${index}`)
    return xhrUpload(`${getBase()}/api/upload/${uploadId}/chunk/${index}`, form, onProgress, 'PUT')
  },
  uploadStatus: (uploadId) => request(`/api/upload/${uploadId}/status`),
  uploadComplete: (uploadId, extra = {}) => request(`/api/upload/${uploadId}/complete`, json('POST', extra)),
  cancelUpload: (uploadId) => request(`/api/upload/${uploadId}`, { method: 'DELETE' }),
}

function xhrUpload(url, form, onProgress, method = 'POST') {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open(method, url)
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100))
    }
    xhr.onload = () => {
      try {
        const data = JSON.parse(xhr.responseText)
        if (xhr.status >= 200 && xhr.status < 300) resolve(data)
        else reject(new Error(data.error || '上传失败'))
      } catch { reject(new Error('上传失败')) }
    }
    xhr.onerror = () => reject(new Error('网络连接失败'))
    xhr.send(form)
  })
}

export const thumbUrl = (id) => `${getBase()}/api/photos/${id}/thumb`
export const originalUrl = (id) => `${getBase()}/api/photos/${id}/original`
export const downloadUrl = (id) => `${getBase()}/api/photos/${id}/original?download=1`
