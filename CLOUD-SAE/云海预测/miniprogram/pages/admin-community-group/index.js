const {
  MAX_QR_IMAGE_BYTES,
  callAdminOperations,
  formatBjtTime,
  formatFileSize,
  getErrorCode,
  getImageFileSize,
  isSupportedQrImage,
  normalizeCommunityGroupConfig
} = require('../../utils/adminOperations')

const CONFIG_EMPTY = normalizeCommunityGroupConfig()
const { downloadCommunityQrCode, communityGroupFailureDetails } = require('../../utils/communityGroup')

Page({
  data: {
    authLoading: true,
    isAdmin: false,
    authError: '',
    configLoading: false,
    configLoaded: false,
    configError: '',
    configStale: false,
    config: CONFIG_EMPTY,
    enabledText: '暂停入群',
    updatedAtText: '',
    expiresAtText: '',
    pauseChecked: true,
    serverPreviewPath: '',
    serverPreviewError: '',
    syncUnconfirmed: false,
    choosing: false,
    hasDraft: false,
    draftQrPath: '',
    draftSizeText: '',
    draftError: '',
    uploadError: '',
    uploading: false,
    savingEnabled: false
  },

  onLoad() {
    this._unloaded = false
    return this.checkAdminAndLoadConfig()
  },

  onShow() {
    if (this._shownOnce) return this.checkAdminAndLoadConfig({ preserveDraft: true })
    this._shownOnce = true
  },

  onUnload() {
    this._unloaded = true
    this._authSerial = (this._authSerial || 0) + 1
    this._configSerial = (this._configSerial || 0) + 1
    this._previewSerial = (this._previewSerial || 0) + 1
  },

  async onPullDownRefresh() {
    try {
      await this.checkAdminAndLoadConfig({ preserveDraft: true, refresh: true })
    } finally {
      if (!this._unloaded && tt.stopPullDownRefresh) tt.stopPullDownRefresh()
    }
  },

  safeSetData(update) {
    if (!this._unloaded) this.setData(update)
  },

  getConfigViewData(config) {
    return {
      config,
      enabledText: config.enabled ? '开放入群' : '暂停入群',
      pauseChecked: !config.enabled,
      updatedAtText: config.updatedAt ? formatBjtTime(config.updatedAt) : '尚未更新',
      expiresAtText: config.expiresAt ? formatBjtTime(config.expiresAt) : '未设置到期时间，以微信提示为准'
    }
  },

  checkAdminAndLoadConfig(options = {}) {
    if (this.data.uploading || this.data.savingEnabled) return Promise.resolve(this.data.isAdmin === true)
    if (this._unloaded) return Promise.resolve(false)
    if (this._authPromise) return this._authPromise
    const serial = (this._authSerial || 0) + 1
    this._authSerial = serial
    this.safeSetData({ authLoading: true, authError: '', isAdmin: false })
    this._authPromise = callAdminOperations('checkAdmin')
      .then(async data => {
        if (serial !== this._authSerial) return false
        const isAdmin = data && data.isAdmin === true
        this.safeSetData({
          authLoading: false,
          isAdmin,
          authError: isAdmin ? '' : '当前抖音账号没有交流群管理权限。'
        })
        if (!isAdmin) return false
        await this.loadConfig(options)
        return true
      })
      .catch(error => {
        if (serial !== this._authSerial) return false
        const forbidden = getErrorCode(error) === 'FORBIDDEN'
        this.safeSetData({
          authLoading: false,
          isAdmin: false,
          configLoading: false,
          authError: forbidden ? '当前抖音账号没有交流群管理权限。' : '管理员身份暂时无法确认，请稍后重试。'
        })
        return false
      })
      .finally(() => {
        if (serial === this._authSerial) this._authPromise = null
      })
    return this._authPromise
  },

  retryAdminCheck() {
    return this.checkAdminAndLoadConfig({ preserveDraft: true, refresh: true })
  },

  loadConfig({ refresh = false, force = false } = {}) {
    if (this._unloaded || !this.data.isAdmin) return Promise.resolve(null)
    if (!force && (this.data.uploading || this.data.savingEnabled)) return Promise.resolve(null)
    if (this._configPromise) return this._configPromise
    const serial = (this._configSerial || 0) + 1
    this._configSerial = serial
    this.safeSetData({
      configLoading: true,
      configError: '',
      configStale: false,
      serverPreviewError: refresh ? '' : this.data.serverPreviewError
    })
    this._configPromise = callAdminOperations('getCommunityGroupConfig')
      .then(data => {
        if (serial !== this._configSerial) return null
        const config = normalizeCommunityGroupConfig(data)
        this.safeSetData({
          ...this.getConfigViewData(config),
          configLoading: false,
          configLoaded: true,
          configError: '',
          configStale: false,
          syncUnconfirmed: false
        })
        this.loadServerPreview(config.qrCodeUrl)
        return config
      })
      .catch(error => {
        if (serial !== this._configSerial) return null
        const forbidden = getErrorCode(error) === 'FORBIDDEN'
        this.safeSetData(forbidden ? {
          isAdmin: false,
          configLoading: false,
          configError: '',
          authError: '当前抖音账号没有交流群管理权限。'
        } : {
          configLoading: false,
          configError: '交流群配置暂时无法刷新，请稍后重试。',
          configStale: this.data.configLoaded
        })
        return null
      })
      .finally(() => {
        if (serial === this._configSerial) this._configPromise = null
      })
    return this._configPromise
  },

  refreshConfig() {
    return this.loadConfig({ refresh: true })
  },

  loadServerPreview(source) {
    const serial = (this._previewSerial || 0) + 1
    this._previewSerial = serial
    if (!source) {
      this.safeSetData({ serverPreviewPath: '', serverPreviewError: '' })
      return Promise.resolve('')
    }
    this.safeSetData({ serverPreviewPath: '', serverPreviewError: '' })
    return this.downloadQrCode(source)
      .then(path => {
        if (serial !== this._previewSerial) return ''
        this._serverQrDiagnostics = { status: 'ready', stage: 'image' }
        this.safeSetData({ serverPreviewPath: path, serverPreviewError: '' })
        return path
      })
      .catch(error => {
        if (serial !== this._previewSerial) return ''
        const details = communityGroupFailureDetails('download', error)
        this._serverQrDiagnostics = details
        console.warn('管理页二维码加载失败:', details)
        const messages = {
          permission_denied: '二维码文件读取被拒绝，请检查云文件读取权限。',
          file_not_found: '云端二维码文件不存在，请重新上传原图。',
          download_domain: '二维码下载域名不可用，请检查下载域名配置。',
          image_decode_failed: '二维码文件无法识别为图片，请重新上传 PNG、JPEG 或 WEBP 原图。'
        }
        this.safeSetData({
          serverPreviewPath: '',
          serverPreviewError: `${messages[details.reason] || '当前二维码预览加载失败，可刷新重试。'}不影响选择新二维码。`
        })
        return ''
      })
  },

  downloadQrCode(source) {
    return downloadCommunityQrCode(source, tt)
  },

  chooseQrImage() {
    if (this._unloaded || this.data.authLoading || this.data.configLoading || this.data.configStale || this.data.syncUnconfirmed ||
        !this.data.isAdmin || this.data.choosing || this.data.uploading || this.data.savingEnabled) {
      return Promise.resolve(null)
    }
    this.safeSetData({ choosing: true, draftError: '', uploadError: '' })
    return this.pickImageFromAlbum()
      .then(file => this.prepareDraftImage(file))
      .catch(error => {
        const message = error && error.message
        if (message !== 'cancel') this.safeSetData({ draftError: message || '图片选择失败，请重试。' })
        return null
      })
      .finally(() => this.safeSetData({ choosing: false }))
  },

  pickImageFromAlbum() {
    return new Promise((resolve, reject) => {
      const success = result => {
        const file = result && result.tempFiles && result.tempFiles[0]
        if (!file || !file.tempFilePath) {
          reject(new Error('没有选择图片'))
          return
        }
        resolve(file)
      }
      const fail = error => {
        const errMsg = String(error && error.errMsg || '')
        reject(new Error(/cancel/i.test(errMsg) ? 'cancel' : '图片选择失败，请重试。'))
      }
      if (typeof tt.chooseMedia === 'function') {
        tt.chooseMedia({
          count: 1,
          mediaType: ['image'],
          sourceType: ['album'],
          sizeType: ['original'],
          success,
          fail
        })
        return
      }
      tt.chooseImage({
        count: 1,
        sourceType: ['album'],
        sizeType: ['original'],
        success: result => success({
          tempFiles: (result.tempFiles || []).map((item, index) => typeof item === 'string'
            ? { tempFilePath: item, size: 0 }
            : { ...item, tempFilePath: item.tempFilePath || (result.tempFilePaths && result.tempFilePaths[index]) })
        }),
        fail
      })
    })
  },

  getImageInfo(path) {
    return new Promise((resolve, reject) => {
      if (!tt.getImageInfo) {
        resolve({})
        return
      }
      tt.getImageInfo({ src: path, success: resolve, fail: () => reject(new Error('图片无法识别，请选择 PNG、JPEG 或 WEBP 二维码。')) })
    })
  },

  async prepareDraftImage(file) {
    const size = getImageFileSize(file)
    if (size > MAX_QR_IMAGE_BYTES) {
      throw new Error(`图片不能超过 ${formatFileSize(MAX_QR_IMAGE_BYTES)}。`)
    }
    const imageInfo = await this.getImageInfo(file.tempFilePath)
    if (!isSupportedQrImage(file, imageInfo)) {
      throw new Error('仅支持 PNG、JPEG 或 WEBP 二维码。')
    }
    this.safeSetData({
      hasDraft: true,
      draftQrPath: file.tempFilePath,
      draftSizeText: size ? formatFileSize(size) : '',
      draftError: '',
      uploadError: ''
    })
    return file
  },

  clearDraft() {
    if (this.data.uploading) return
    this.safeSetData({
      hasDraft: false,
      draftQrPath: '',
      draftSizeText: '',
      draftError: '',
      uploadError: ''
    })
  },

  readDraftBase64(path) {
    return new Promise((resolve, reject) => {
      const manager = tt.getFileSystemManager && tt.getFileSystemManager()
      if (!manager || typeof manager.readFile !== 'function') {
        reject(new Error('当前抖音版本无法读取图片，请升级后重试。'))
        return
      }
      manager.readFile({
        filePath: path,
        encoding: 'base64',
        success: result => {
          if (!result || typeof result.data !== 'string' || !result.data) {
            reject(new Error('图片读取失败，请重新选择。'))
            return
          }
          if (result.data.length > Math.ceil(MAX_QR_IMAGE_BYTES / 3) * 4) {
            reject(new Error('图片不能超过 512KB，请重新选择。'))
            return
          }
          resolve(result.data)
        },
        fail: () => reject(new Error('图片读取失败，请重新选择。'))
      })
    })
  },

  async confirmUploadQrCode() {
    if (this._unloaded || this.data.authLoading || this.data.configLoading || this.data.configStale || this.data.syncUnconfirmed ||
        this._authPromise || this._configPromise || !this.data.isAdmin || !this.data.hasDraft || this.data.choosing || this.data.draftError || this.data.uploading || this.data.savingEnabled) {
      return null
    }
    this.safeSetData({ uploading: true, uploadError: '' })
    try {
      const imageBase64 = await this.readDraftBase64(this.data.draftQrPath)
      if (this._unloaded || !this.data.isAdmin) return null
      this._configSerial = (this._configSerial || 0) + 1
      this._previewSerial = (this._previewSerial || 0) + 1
      const data = await callAdminOperations('uploadCommunityGroupQr', { imageBase64 })
      if (this._unloaded) return null
      const config = normalizeCommunityGroupConfig(data)
      this.safeSetData({
        ...this.getConfigViewData(config),
        configLoaded: true,
        configError: '',
        configStale: false,
        syncUnconfirmed: false,
        uploading: false,
        hasDraft: false,
        draftQrPath: '',
        draftSizeText: '',
        draftError: '',
        uploadError: ''
      })
      this.loadServerPreview(config.qrCodeUrl)
      tt.showToast({ title: '二维码已更新', icon: 'success' })
      return config
    } catch (error) {
      if (this._unloaded) return null
      const confirmed = await this.loadConfig({ refresh: true, force: true })
      this.safeSetData({
        uploading: false,
        syncUnconfirmed: !confirmed,
        configStale: !confirmed,
        uploadError: confirmed
          ? '更新请求未成功确认，已刷新当前二维码，请核对后重试。'
          : '更新结果未确认，当前配置也无法获取。请刷新配置后再操作。'
      })
      return null
    }
  },

  async onPauseSwitchChange(event) {
    if (this._unloaded || this.data.authLoading || this.data.configLoading || this.data.configStale || this.data.syncUnconfirmed ||
        this._authPromise || this._configPromise || !this.data.isAdmin || this.data.choosing || this.data.uploading || this.data.savingEnabled) {
      this.safeSetData({ pauseChecked: !this.data.config.enabled })
      return
    }
    const pauseChecked = event && event.detail && event.detail.value === true
    const nextEnabled = !pauseChecked
    if (nextEnabled && !this.data.config.qrCodeUrl) {
      tt.showToast({ title: '请先上传入群二维码', icon: 'none' })
      this.safeSetData({ pauseChecked: true })
      return
    }
    const previousConfig = this.data.config
    this.safeSetData({ pauseChecked, savingEnabled: true, uploadError: '' })
    try {
      this._configSerial = (this._configSerial || 0) + 1
      this._previewSerial = (this._previewSerial || 0) + 1
      const data = await callAdminOperations('setCommunityGroupEnabled', { enabled: nextEnabled })
      if (this._unloaded) return
      const config = normalizeCommunityGroupConfig(data)
      this.safeSetData({
        ...this.getConfigViewData(config),
        savingEnabled: false,
        configLoaded: true,
        configError: '',
        configStale: false,
        syncUnconfirmed: false
      })
      this.loadServerPreview(config.qrCodeUrl)
    } catch (error) {
      if (this._unloaded) return
      const confirmed = await this.loadConfig({ refresh: true, force: true })
      if (!confirmed) {
        this.safeSetData(this.getConfigViewData(previousConfig))
      }
      this.safeSetData({
        savingEnabled: false,
        syncUnconfirmed: !confirmed,
        configStale: !confirmed || this.data.configStale,
        uploadError: confirmed
          ? '入群状态保存失败，已重新读取当前配置，请确认后重试。'
          : '入群状态保存失败，重新读取当前状态也失败，结果未确认。请刷新配置后再操作。'
      })
    }
  },

  onServerQrError(event) {
    if (event?.currentTarget?.dataset?.path !== this.data.serverPreviewPath) return
    this._serverQrDiagnostics = communityGroupFailureDetails('image', event?.detail)
    console.warn('管理页二维码图片显示失败:', this._serverQrDiagnostics)
    this.safeSetData({
      serverPreviewPath: '',
      serverPreviewError: '当前二维码图片无法显示，可刷新重试；不影响选择新二维码。'
    })
  },

  onDraftQrError() {
    this.safeSetData({ draftError: '待更新二维码图片无法显示，请重新选择。' })
  },

  previewServerQrCode() {
    if (!this.data.serverPreviewPath) return
    tt.previewImage({
      current: this.data.serverPreviewPath,
      urls: [this.data.serverPreviewPath],
      showmenu: true
    })
  },

  previewDraftQrCode() {
    if (!this.data.draftQrPath) return
    tt.previewImage({
      current: this.data.draftQrPath,
      urls: [this.data.draftQrPath],
      showmenu: true
    })
  }
})
