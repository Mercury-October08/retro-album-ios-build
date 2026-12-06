import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('retroDesktop', {
  // 当前桌面端信息
  info: () => ipcRenderer.invoke('desktop:info'),
  // 检查更新（返回检查结果）
  checkUpdate: (current) => ipcRenderer.invoke('desktop:check-update', current),
  // 下载并安装更新，onProgress 收到 0-100
  downloadAndInstall: (downloadUrl, fileName, onProgress) => {
    if (typeof onProgress === 'function') {
      const listener = (_e, pct) => onProgress(pct)
      ipcRenderer.on('update:progress', listener)
      ipcRenderer.invoke('desktop:download-install', downloadUrl, fileName)
        .finally(() => ipcRenderer.removeListener('update:progress', listener))
    } else {
      return ipcRenderer.invoke('desktop:download-install', downloadUrl, fileName)
    }
  },
  // 选择并回填安装包（离线升级用）
  pickInstaller: () => ipcRenderer.invoke('desktop:pick-installer'),
  // 用选定的安装包安装
  installFromFile: (filePath) => ipcRenderer.invoke('desktop:install-file', filePath),
})
