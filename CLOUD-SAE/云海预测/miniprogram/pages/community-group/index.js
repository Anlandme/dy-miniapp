const cloud = require('../../utils/cloud')
/** 公开交流群：每次进入读取云端配置，下载后以本地图片展示和预览。 */
const LOAD_TIMEOUT_MS = 15000;
const { downloadCommunityQrCode } = require('../../utils/communityGroup');

Page({
  data: {
    status: 'loading', // loading | ready | unavailable | error
    qrCodePath: '',
    expiresAt: 0,
    errorMessage: ''
  },

  onLoad() {
    this._unloaded = false;
    return this.loadCommunityGroup();
  },

  onShow() {
    // 首次由 onLoad 请求；从后台或图片预览返回时重新获取，及时切换新群码。
    if (this._shownOnce) return this.loadCommunityGroup();
    this._shownOnce = true;
  },

  onUnload() {
    this._unloaded = true;
  },

  async onPullDownRefresh() {
    try {
      await this.loadCommunityGroup();
    } finally {
      if (!this._unloaded) tt.stopPullDownRefresh();
    }
  },

  safeSetData(update) {
    if (!this._unloaded) this.setData(update);
  },

  loadCommunityGroup() {
    if (this._unloaded) return Promise.resolve();
    if (this._loadingPromise) return this._loadingPromise;
    this._loadingPromise = this.fetchCommunityGroup().finally(() => {
      this._loadingPromise = null;
    });
    return this._loadingPromise;
  },

  async fetchCommunityGroup() {
    this.safeSetData({ status: 'loading', qrCodePath: '', expiresAt: 0, errorMessage: '' });
    let timeoutId;
    try {
      const result = await Promise.race([
        this.getCommunityGroupImage(),
        new Promise((resolve, reject) => {
          timeoutId = setTimeout(() => reject(new Error('加载超时')), LOAD_TIMEOUT_MS);
        })
      ]);
      if (this._unloaded) return;
      // 下载期间也可能跨过配置的有效期，不展示已经到期的图片。
      if (!result || (result.expiresAt > 0 && result.expiresAt <= Date.now())) {
        this.safeSetData({ status: 'unavailable' });
        return;
      }
      this.safeSetData({ status: 'ready', qrCodePath: result.path, expiresAt: result.expiresAt });
    } catch (error) {
      this.safeSetData({ status: 'error', errorMessage: '入群二维码暂时无法加载，请检查网络后重试。' });
    } finally {
      clearTimeout(timeoutId);
    }
  },

  async getCommunityGroupImage() {
    if (!cloud?.callFunction) throw new Error('云服务暂不可用');
    const response = await cloud.callFunction({
      name: 'yunhaiPointManager', data: { type: 'getCommunityGroup' }
    });
    if (this._unloaded) return null;
    const result = response?.result;
    if (!result?.success || typeof result.data?.available !== 'boolean') {
      throw new Error('入群配置获取失败');
    }
    if (!result.data.available) return null;
    const { qrCodeUrl, expiresAt = 0 } = result.data;
    if (typeof qrCodeUrl !== 'string' || !/^(cloud:\/\/|https:\/\/)/.test(qrCodeUrl) ||
        !Number.isSafeInteger(expiresAt) || expiresAt < 0) {
      throw new Error('入群配置无效');
    }
    if (expiresAt > 0 && expiresAt <= Date.now()) return null;
    const path = await this.downloadQrCode(qrCodeUrl);
    return { path, expiresAt };
  },

  downloadQrCode(source) {
    return downloadCommunityQrCode(source, tt);
  },

  onQrCodeError(event) {
    if (this.data.status !== 'ready' || event?.currentTarget?.dataset?.path !== this.data.qrCodePath) return;
    this.safeSetData({
      status: 'error', qrCodePath: '', expiresAt: 0,
      errorMessage: '二维码图片无法显示，请重试。'
    });
  },

  previewQrCode() {
    if (this._unloaded || this.data.status !== 'ready' || !this.data.qrCodePath) return;
    if (this.data.expiresAt > 0 && this.data.expiresAt <= Date.now()) {
      this.safeSetData({ status: 'unavailable', qrCodePath: '', expiresAt: 0 });
      return;
    }
    // 通过抖音原生图片预览菜单保存，避免额外申请相册写入权限。
    tt.previewImage({
      current: this.data.qrCodePath,
      urls: [this.data.qrCodePath],
      showmenu: true,
      fail: () => {
        if (!this._unloaded) tt.showToast({ title: '图片暂时无法打开，请重试', icon: 'none' });
      }
    });
  }
});
