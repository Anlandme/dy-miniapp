const { reportEvent, reportError } = require('./utils/rum');
const theme = require('./utils/theme');
const { createObservationPointCache } = require('./utils/observationPointCache');
const { createTiandiTokenStore } = require('./utils/tiandiTokenStore');

App({
  updateManager: null,
  updateListenerBound: false,
  foregroundEntryId: 0,
  observationPointCache: null,
  tiandiTokenStore: null,

  /**
   * 小程序冷启动生命周期：完成云开发初始化与更新管理器监听绑定。
   * 低版本微信无 tt.getUpdateManager / tt.cloud 时做兼容性降级，不抛错。
   */
  onLaunch() {
    this.tiandiTokenStore = createTiandiTokenStore(tt);
    this.tiandiTokenStore.read();
    this.observationPointCache = createObservationPointCache(tt, { getToken: () => this.tiandiTokenStore.get() });
    this.observationPointCache.read();
    reportEvent('app_launch');
    if (!tt.getUpdateManager) return;

    // 初始化更新管理器并绑定监听（只绑定一次）
    this.updateManager = tt.getUpdateManager();
    this.bindUpdateListeners();
  },

  /**
   * 记录小程序进入前台的次数，区分应用进入与页面栈返回。
   * 抖音在冷启动时已自动检查更新，更新监听器在 onLaunch 中绑定一次即可持续生效。
   */
  onShow() {
    this.foregroundEntryId += 1;
    if (this.tiandiTokenStore) this.tiandiTokenStore.refresh();
    if (this.observationPointCache) {
      this.observationPointRefresh = this.observationPointCache.refresh().catch(error => {
        console.warn('观测点刷新失败，保留已有缓存:', error.message);
        return null;
      });
    }
  },

  onError(error) {
    reportError('frontend_script_error', error);
  },

  onUnhandledRejection(event) {
    reportError('frontend_unhandled_rejection', event && event.reason);
  },

  onPageNotFound() {
    reportEvent('frontend_page_not_found', 'failure');
  },

  /**
   * 绑定小程序更新管理器的三类监听（检查结果 / 下载完成 / 下载失败）。
   * 通过 updateListenerBound 标志保证仅绑定一次，避免重复回调导致重复弹窗。
   */
  // 绑定更新监听（只执行一次）
  bindUpdateListeners() {
    if (this.updateListenerBound) return;

    // 监听检查结果
    this.updateManager.onCheckForUpdate((res) => {
      if (res.hasUpdate) {
        console.log('检测到新版本，正在后台下载');
      }
    });

    // 新版本下载完成，提示用户重启
    this.updateManager.onUpdateReady(() => {
      tt.showModal({
        title: '更新提示',
        content: '新版本已准备好，是否立即重启应用？',
        showCancel: true,
        confirmText: '立即重启',
        confirmColor: theme.primary,
        cancelText: '稍后再说',
        success: (res) => {
          if (res.confirm) {
            this.updateManager.applyUpdate();
          }
        }
      });
    });

    // 新版本下载失败
    this.updateManager.onUpdateFailed(() => {
      console.log('新版本下载失败');
    });

    this.updateListenerBound = true;
  }
});
