const { formatForecast } = require('./forecast-format');
const { beijingDate, addDate } = require('../../utils/forecast/dates');
function dates() {
  const today = beijingDate(Date.now());
  return [{ value: today, label: '今天' }, { value: addDate(today, 1), label: '明天' }];
}
function invoke(map, method, args) {
  let timer;
  return new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error('地图组件响应超时')), 5000);
    map[method]({ ...args, success: resolve, fail: reject });
  }).finally(() => clearTimeout(timer));
}
function methods(callForecast) { return {
  initHeatmap() {
    // A process killed by the host can leave the last displayed image on disk.
    try {
      const fs = tt.getFileSystemManager();
      const dir = tt.env.USER_DATA_PATH;
      for (const name of fs.readdirSync(dir)) {
        if (/^forecast-china-\d+-\d+\.png$/.test(name)) fs.unlinkSync(dir + '/' + name);
      }
    } catch (_) {}
    const system = tt.getSystemInfoSync && tt.getSystemInfoSync();
    if (system?.platform !== 'devtools' && typeof tt.createMapContext === 'function') {
      this._map = tt.createMapContext('forecastMap');
    }
    this.setData({ mapDates: dates(), useMapImage: typeof this._map?.addGroundOverlay !== 'function' });
    return this.loadHeatmap();
  },
  clearMapImage() {
    if (!this._imageFile) return;
    try { tt.getFileSystemManager().unlinkSync(this._imageFile); } catch (_) {}
    this._imageFile = null;
  },
  previewMapImage() {
    const path = this.data.mapImagePath;
    if (path) tt.previewImage({ urls: [path], current: path });
  },
  mapImageFailed(e) {
    if (e.currentTarget.dataset.path !== this.data.mapImagePath) return;
    this.setData({ mapImagePath: '', mapError: '全国预报图显示失败' });
    this.clearMapImage();
  },
  chooseMapPoint() {
    if (!tt.chooseLocation) return tt.showToast({ title: '当前环境不支持地图选点', icon: 'none' });
    tt.chooseLocation({ success: result => this.onMapTap({ detail: result }) });
  },
  async loadHeatmap() {
    const id = this._mapRequestId = (this._mapRequestId || 0) + 1;
    const currentDates = dates();
    let selected = this.data.mapDateIndex;
    if (!Number.isInteger(selected) || selected < 0 || selected > 1 || (selected === 1 && !this.hasForecastAccess())) selected = 0;
    this.setData({ mapDates: currentDates, mapDateIndex: selected, mapLoading: true, mapError: '', mapLegend: [], mapImagePath: '' });
    this.clearMapImage();
    const clear = (this._mapRender || Promise.resolve()).catch(() => {}).then(async () => {
      const fs = tt.getFileSystemManager && tt.getFileSystemManager();
      for (const old of this._mapLayers || []) {
        try { await invoke(this._map, 'removeGroundOverlay', { id: old.id }); } catch (_) {}
        if (fs) try { fs.unlinkSync(old.path); } catch (_) {}
      }
      this._mapLayers = [];
    });
    this._mapRender = clear;
    let stage = '获取图层';
    const query = { source: this.data.mapSource, scene: this.data.mapScene, date: currentDates[selected].value };
    try {
      if (this.data.useMapImage) {
        stage = '加载全国预报图';
        const bytes = await callForecast({ type: 'getChinaForecastImage', ...query });
        if (id !== this._mapRequestId) return;
        const path = tt.env.USER_DATA_PATH + '/forecast-china-' + Date.now() + '-' + id + '.png';
        tt.getFileSystemManager().writeFileSync(path, bytes);
        this._imageFile = path;
        this.setData({ mapLoading: false, mapImagePath: path });
        return;
      }
      const layer = await callForecast({ type: 'getForecastMap', ...query });
      if (id !== this._mapRequestId) return;
      stage = '检查图层数据';
      if (!layer.images || !layer.images.length || !layer.overlayBounds) throw new Error('图层正在生成，请稍后刷新');
      if (!tt.getFileSystemManager || !tt.env || !tt.env.USER_DATA_PATH) throw new Error('当前环境不支持热力图图片');
      const previous = this._mapRender || Promise.resolve();
      const rendering = previous.catch(() => {}).then(async () => {
        if (id !== this._mapRequestId) return;
        const fs = tt.getFileSystemManager();
        const files = [];
        try {
          stage = '保存图层图片';
          for (const image of layer.images) {
            const path = `${tt.env.USER_DATA_PATH}/forecast-map-${id}-${image.name}.png`;
            fs.writeFileSync(path, image.bytes);
            files.push({ name: image.name, path, id: `forecast-${id}-${image.name}` });
          }
          for (const old of this._mapLayers || []) {
            try { await invoke(this._map, 'removeGroundOverlay', { id: old.id }); } catch (_) {}
            try { fs.unlinkSync(old.path); } catch (_) {}
          }
          this._mapLayers = [];
          stage = '地图叠加图层';
          for (const file of files) {
            if (id !== this._mapRequestId) break;
            await invoke(this._map, 'addGroundOverlay', { id: file.id, src: file.path, bounds: layer.overlayBounds,
              visible: true, zIndex: file.name === 'partial' ? 2 : 1, opacity: file.name === 'partial' ? 0.55 : 0.6 });
            this._mapLayers.push(file);
          }
        } finally {
          for (const file of files) {
            if (!(this._mapLayers || []).includes(file)) try { fs.unlinkSync(file.path); } catch (_) {}
          }
        }
      });
      this._mapRender = rendering;
      await rendering;
      if (id === this._mapRequestId) this.setData({ mapLoading: false, mapLegend: layer.legend || [], mapError: '' });
    } catch (error) {
      if (id === this._mapRequestId) {
        console.warn('热力图加载失败', { stage, message: error && (error.errMsg || error.message) || '未知错误' });
        if (stage === '地图叠加图层') {
          this.setData({ useMapImage: true });
          return this.loadHeatmap();
        }
        const message = error.statusCode === 404 && this.data.useMapImage ? '所选全国预报图尚未发布' : error.message;
        this.setData({ mapLoading: false, mapError: message ? '热力图暂不可用（' + message + '）' : '热力图暂不可用' });
      }
    }
  },
  changeMapSource(e) { const source = e.currentTarget.dataset.value; if (source !== this.data.mapSource) { this.setData({ mapSource: source }); this.loadHeatmap(); } },
  changeMapScene(e) { const scene = e.currentTarget.dataset.value; if (scene !== this.data.mapScene) { this.setData({ mapScene: scene }); this.loadHeatmap(); } },
  changeMapDate(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (index !== 0 && index !== 1) return;
    if (index === 1 && !this.hasForecastAccess()) return this.watchForecastAd(true);
    if (index !== this.data.mapDateIndex) this.selectMapDate(index);
  },
  selectMapDate(index) {
    this.closeMapPoint();
    this.setData({ mapDateIndex: index });
    if (this._map || this.data.useMapImage) this.loadHeatmap();
  },
  async onMapTap(e) {
    if (this._mapPageScrolling || this.data.mapPageScrolling) return;
    const { latitude, longitude } = e.detail || {};
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    if (this.data.mapDateIndex === 1 && !this.hasForecastAccess()) return this.selectMapDate(0);
    const id = this._mapPointId = (this._mapPointId || 0) + 1;
    const date = this.data.mapDates[this.data.mapDateIndex] && this.data.mapDates[this.data.mapDateIndex].value;
    this.setData({ mapPointOpen: true, mapPointLoading: true, mapPointRows: [], mapPointError: '' });
    try {
      const data = await callForecast({ type: 'combinedForecast', lat: latitude, lon: longitude, coordinateSystem: 'GCJ02', days: this.data.mapDateIndex + 1 });
      if (id !== this._mapPointId) return;
      const rows = formatForecast(data).filter(row => row.id.indexOf(date + '-') === 0);
      this.setData({ mapPointLoading: false, mapPointRows: rows, mapPointError: rows.length ? '' : '暂无该点位预报' });
    } catch (error) { if (id === this._mapPointId) this.setData({ mapPointLoading: false, mapPointError: error.message || '点位预报暂不可用，请重试' }); }
  },
  closeMapPoint() { this._mapPointId = (this._mapPointId || 0) + 1; this.setData({ mapPointOpen: false }); },
  destroyHeatmap() {
    this.clearMapImage();
    this._mapRequestId = (this._mapRequestId || 0) + 1;
    this._mapPointId = (this._mapPointId || 0) + 1;
    const cleanup = () => {
      const fs = tt.getFileSystemManager && tt.getFileSystemManager();
      (this._mapLayers || []).forEach(file => { if (fs) try { fs.unlinkSync(file.path); } catch (_) {} });
      this._mapLayers = [];
    };
    (this._mapRender || Promise.resolve()).then(cleanup, cleanup);
  }
}; }
module.exports = { methods, dates };
