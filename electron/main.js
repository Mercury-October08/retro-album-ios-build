import { app, BrowserWindow, Menu, dialog, ipcMain, shell } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import http from 'node:http'
import https from 'node:https'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const PORT = 3000
const URL = `http://localhost:${PORT}`
// 打包后数据落在 %APPDATA%/Retro相册/data，覆盖安装升级时不会被清除
const DATA_DIR = path.join(app.getPath('userData'), 'data')

let serverProcess = null
let mainWindow = null

function isServerUp() {
  return new Promise((resolve) => {
    const req = http.get(URL + '/api/health', (res) => {
      let data = ''
      res.on('data', (c) => (data += c))
      res.on('end', () => resolve(data.includes('"ok":true')))
    })
    req.on('error', () => resolve(false))
    req.setTimeout(1500, () => { req.destroy(); resolve(false) })
  })
}

async function ensureServer() {
  if (await isServerUp()) return true
  serverProcess = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT,
    detached: false,
    stdio: 'ignore',
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      ALBUM_DATA_DIR: DATA_DIR,
    },
  })
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 300))
    if (await isServerUp()) return true
  }
  return false
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'Retro相册',
    icon: path.join(ROOT, 'public', 'icon.svg'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      preload: path.join(__dirname, 'preload.js'),
    },
  })
  Menu.setApplicationMenu(null)
  win.loadURL(URL)
  return win
}

// ---- 更新相关 ----
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http
    const req = lib.get(url, (res) => {
      let data = ''
      res.on('data', (c) => (data += c))
      res.on('end', () => {
        try { resolve(JSON.parse(data)) } catch { reject(new Error('响应解析失败')) }
      })
    })
    req.on('error', reject)
    req.setTimeout(8000, () => { req.destroy(); reject(new Error('请求超时')) })
  })
}

function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const lib = url.startsWith('https') ? https : http
    const doGet = (finalUrl, redirects = 0) => {
      const req = lib.get(finalUrl, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          if (redirects > 5) return reject(new Error('重定向过多'))
          res.resume()
          return doGet(new URL(res.headers.location, finalUrl).toString(), redirects + 1)
        }
        if (res.statusCode !== 200) {
          res.resume()
          return reject(new Error('下载失败 HTTP ' + res.statusCode))
        }
        const total = Number(res.headers['content-length'] || 0)
        let received = 0
        const tmp = dest + '.part'
        const out = fs.createWriteStream(tmp)
        res.on('data', (chunk) => {
          received += chunk.length
          if (total) onProgress?.(Math.min(99, Math.round((received / total) * 100)))
        })
        res.pipe(out)
        out.on('finish', () => { out.close(); fs.renameSync(tmp, dest); onProgress?.(100); resolve(dest) })
        out.on('error', reject)
      })
      req.on('error', reject)
      req.setTimeout(120000, () => req.destroy())
    }
    doGet(url)
  })
}

// 写入一个批处理：等本进程退出后静默安装，避免"程序正在运行"导致安装失败
function scheduleSilentInstall(installerPath) {
  // 用纯 ASCII 临时文件名，规避中文路径在 cmd 里的编码问题
  const asciiCopy = path.join(os.tmpdir(), 'retro-album-update.exe')
  try { fs.copyFileSync(installerPath, asciiCopy) } catch { /* 可能已存在 */ }
  const bat = path.join(os.tmpdir(), 'retro-album-update.bat')
  const script = [
    '@echo off',
    `:loop`,
    `tasklist /FI "PID eq ${process.pid}" | find "${process.pid}" >nul`,
    'if not errorlevel 1 (timeout /t 1 >nul & goto loop)',
    'timeout /t 1 >nul',
    `"${asciiCopy}" /S`,
    'del "%~f0" >nul 2>&1',
  ].join('\r\n')
  fs.writeFileSync(bat, script, 'ascii')
  spawn('cmd.exe', ['/c', bat], { detached: true, stdio: 'ignore' }).unref()
}

function registerIpc() {
  ipcMain.handle('desktop:info', () => ({
    version: app.getVersion(),
    platform: 'win',
    dataDir: DATA_DIR,
    isPackaged: app.isPackaged,
  }))

  ipcMain.handle('desktop:check-update', async (_e, current) => {
    try {
      return await fetchJson(`${URL}/api/update/check?platform=win&current=${encodeURIComponent(current || app.getVersion())}`)
    } catch (e) {
      return { hasUpdate: false, error: e.message }
    }
  })

  ipcMain.handle('desktop:download-install', async (_e, downloadUrl, fileName) => {
    try {
      if (!downloadUrl) throw new Error('没有可用的下载地址')
      const fullUrl = downloadUrl.startsWith('http') ? downloadUrl : URL + downloadUrl
      const dest = path.join(os.tmpdir(), 'retro-album-update.exe')
      await downloadFile(fullUrl, dest, (pct) => mainWindow?.webContents.send('update:progress', pct))
      scheduleSilentInstall(dest)
      return { ok: true, message: '安装包已下载，程序即将退出并完成安装' }
    } catch (e) {
      return { ok: false, error: e.message }
    }
  })

  ipcMain.handle('desktop:pick-installer', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: '选择安装包',
      filters: [{ name: '安装包', extensions: ['exe'] }],
      properties: ['openFile'],
    })
    return canceled ? null : filePaths[0]
  })

  ipcMain.handle('desktop:install-file', async (_e, filePath) => {
    if (!filePath || !fs.existsSync(filePath)) return { ok: false, error: '文件不存在' }
    try { scheduleSilentInstall(filePath) } catch (e) { return { ok: false, error: e.message } }
    return { ok: true }
  })
}

app.whenReady().then(async () => {
  const ok = await ensureServer()
  if (!ok) {
    dialog.showErrorBox('启动失败', '无法启动 Retro相册 服务。请在命令行运行 npm start 查看错误。')
    app.quit()
    return
  }
  registerIpc()
  mainWindow = createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow()
  })
})

function shutdown() {
  if (serverProcess && !serverProcess.killed) serverProcess.kill()
  app.quit()
}

app.on('window-all-closed', shutdown)
app.on('before-quit', () => {
  if (serverProcess && !serverProcess.killed) serverProcess.kill()
})
