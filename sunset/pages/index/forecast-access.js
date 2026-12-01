const STORAGE_KEY = 'forecastUnlockedUntil';
const AD_UNIT_ID = 'xqwr7i5uly2gveccze';
const DAY = 24 * 60 * 60 * 1000;

function readExpiry() {
  try {
    const value = tt.getStorageSync(STORAGE_KEY);
    return Number.isFinite(value) ? value : 0;
  } catch (_) { return 0; }
}

const methods = {
  hasForecastAccess() { return this._unlockedUntil > Date.now(); },
  syncForecastAccess() {
    this.applyForecastAccess(Math.max(readExpiry(), this._unlockedUntil || 0));
  },
  applyForecastAccess(until) {
    clearTimeout(this._accessTimer);
    this._unlockedUntil = until;
    const unlocked = this.hasForecastAccess();
    if (unlocked) {
      this._accessTimer = setTimeout(() => this.syncForecastAccess(), until - Date.now());
    }
    if (unlocked === this.data.unlocked) return;
    this.setData({ unlocked });
    if (!unlocked) {
      this.updateForecastRows();
      if (this.data.mapDateIndex > 0) this.selectMapDate(0);
    }
    if (this.data.point) this.fetchForecast(this.data.point, this._requestId);
  },
  unlockForecast() { this.watchForecastAd(false); },
  watchForecastAd(openTomorrow) {
    if (this.hasForecastAccess()) {
      if (openTomorrow) this.selectMapDate(1);
      return;
    }
    if (this.data.adLoading) return;
    this.setData({ adLoading: true });
    const finish = () => {
      if (this._cancelAd !== cancel) return false;
      this._cancelAd();
      this.setData({ adLoading: false });
      return true;
    };
    const onError = () => {
      if (finish()) tt.showToast({ title: '广告暂不可用，请稍后重试', icon: 'none' });
    };
    const onClose = result => {
      if (!finish()) return;
      if (!result || result.isEnded !== true) {
        tt.showToast({ title: '完整观看广告后即可解锁', icon: 'none' });
        return;
      }
      const until = Date.now() + DAY;
      let message = '已解锁 24 小时';
      try { tt.setStorageSync(STORAGE_KEY, until); }
      catch (_) { message = '已解锁，本地保存失败'; }
      this.applyForecastAccess(until);
      if (openTomorrow) this.selectMapDate(1);
      tt.showToast({ title: message, icon: 'none' });
    };
    let ad;
    const cancel = () => {
      this._cancelAd = null;
      if (ad && ad.offClose) ad.offClose(onClose);
      if (ad && ad.offError) ad.offError(onError);
    };
    this._cancelAd = cancel;
    try {
      ad = tt.createRewardedVideoAd({ adUnitId: AD_UNIT_ID });
      ad.onClose(onClose);
      ad.onError(onError);
      Promise.resolve(ad.load()).then(() => {
        if (this._cancelAd === cancel) return ad.show();
      }).catch(() => { if (this._cancelAd === cancel) onError(); });
    } catch (_) { onError(); }
  }
};
module.exports = { methods };
