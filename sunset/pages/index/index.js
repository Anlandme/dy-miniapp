const { formatForecast } = require('./forecast-format');
const heatmap = require('./heatmap');
const forecastHelp = require('./forecast-help');

const { callForecast } = require('../../utils/forecast/client');
const access = require('./forecast-access');
const { beijingDate, addDate } = require('../../utils/forecast/dates');

Page({
  data: { locationInput: '', locationName: '', point: null, loading: false, locating: false, error: '',
    unlocked: false, adLoading: false, sunTimes: null, rows: [], helpContent: null,
    mapDates: [], mapDateIndex: 0, mapSource: 'gfs', mapScene: 'sunset', mapLoading: false, mapError: '', mapLegend: [], mapPageScrolling: false,
    useMapImage: false, mapImagePath: '',
    mapPointOpen: false, mapPointLoading: false, mapPointRows: [], mapPointError: '' },
  onLoad() {
    this.syncForecastAccess();
    this.locate();
  },
  onReady() { this.initHeatmap(); },
  onShow() {
    this._pageVisible = true;
    this.syncForecastAccess();
    this.refreshVisibleForecast();
    clearInterval(this._refreshTimer);
    this._refreshTimer = setInterval(() => this.refreshVisibleForecast(), 60000);
  },
  onHide() { this._pageVisible = false; this.resetMapPageScroll(); clearInterval(this._refreshTimer); this._refreshTimer = null; },
  onUnload() {
    this._pageVisible = false;
    clearTimeout(this._accessTimer);
    clearInterval(this._refreshTimer);
    if (this._cancelAd) this._cancelAd();
    this.resetMapPageScroll();
    this._requestId = (this._requestId || 0) + 1;
    this.destroyHeatmap();
  },
  onPageScroll() {
    if (this._pageVisible === false) return;
    clearTimeout(this._mapScrollTimer);
    this._mapPageScrolling = true;
    if (!this.data.mapPageScrolling) this.setData({ mapPageScrolling: true });
    this._mapScrollTimer = setTimeout(() => {
      this._mapScrollTimer = null;
      if (this._pageVisible !== false) {
        this._mapPageScrolling = false;
        this.setData({ mapPageScrolling: false });
      }
    }, 160);
  },
  resetMapPageScroll() {
    clearTimeout(this._mapScrollTimer);
    this._mapScrollTimer = null;
    this._mapPageScrolling = false;
    if (this.data.mapPageScrolling) this.setData({ mapPageScrolling: false });
  },
  refreshVisibleForecast() {
    const today = beijingDate(Date.now());
    if (this.data.mapDates.length && this.data.mapDates[0].value !== today) {
      this.selectMapDate(0);
    }
    if (!this._rawForecast || this.data.loading) return;
    if (this._forecastDate && this._forecastDate !== today && this.data.point) {
      const requestId = this._requestId = (this._requestId || 0) + 1;
      this.loadPoint(this.data.point, requestId);
      return;
    }
    this.updateForecastRows();
  },
  updateForecastRows() {
    if (!this._rawForecast) return;
    const start = this._forecastDate;
    const end = addDate(start, this.hasForecastAccess() ? 3 : 2);
    const rows = formatForecast(this._rawForecast).filter(row => {
      const date = row.id.slice(0, 10);
      return date >= start && date < end;
    });
    this.setData({ rows });
  },
  ...access.methods,
  ...heatmap.methods(callForecast),
  onInput(e) { this.setData({ locationInput: e.detail.value }); },
  async searchLocation() {
    const address = this.data.locationInput.trim();
    if (!address) return tt.showToast({ title: '请输入城市或地点', icon: 'none' });
    const requestId = this._requestId = (this._requestId || 0) + 1;
    if (this.data.point && address === this.data.point.name) return this.loadPoint(this.data.point, requestId);
    this._rawForecast = null;
    this.setData({ loading: true, error: '', rows: [], sunTimes: null, point: null, locationName: '' });
    try {
      const place = await callForecast({ type: 'geocode', address });
      if (requestId !== this._requestId) return;
      this.loadPoint(place, requestId);
    } catch (error) {
      if (requestId === this._requestId) this.setData({ loading: false, error: error.message || '地点搜索失败' });
    }
  },
  locate() {
    if (typeof tt.getLocation !== 'function') return tt.showToast({ title: '当前环境不支持定位', icon: 'none' });
    const requestId = this._requestId = (this._requestId || 0) + 1;
    this._rawForecast = null;
    this.setData({ locating: true, loading: false, error: '', rows: [], sunTimes: null, point: null, locationName: '' });
    tt.getLocation({ type: 'gcj02', success: result => {
      if (requestId !== this._requestId) return;
      this.loadPoint({ lat: result.latitude, lon: result.longitude, name: '当前位置', coordinateSystem: 'GCJ02' }, requestId);
    }, fail: () => {
      if (requestId === this._requestId) this.setData({ locating: false, error: '定位未成功，请检查位置权限，或搜索地点。' });
    } });
  },
  chooseLocation() {
    if (typeof tt.chooseLocation !== 'function') return tt.showToast({ title: '当前环境不支持地图选点', icon: 'none' });
    tt.chooseLocation({ success: result => {
      const requestId = this._requestId = (this._requestId || 0) + 1;
      this.loadPoint({ lat: result.latitude, lon: result.longitude, name: result.name || result.address || '选点位置', coordinateSystem: 'GCJ02' }, requestId);
    }, fail: () => tt.showToast({ title: '未选择地点，请检查地图权限', icon: 'none' }) });
  },
  async loadPoint(point, requestId) {
    if (!point || point.lat == null || point.lon == null || !Number.isFinite(Number(point.lat)) || !Number.isFinite(Number(point.lon)) || Math.abs(Number(point.lat)) > 90 || Math.abs(Number(point.lon)) > 180) {
      return this.setData({ loading: false, locating: false, error: '地点坐标无效，请重新选择' });
    }
    this._rawForecast = null;
    this.setData({ point, locationName: point.name, locationInput: point.name, loading: true, locating: false,
      rows: [], sunTimes: null, error: '' });
    this.fetchSunTimes(point, requestId);
    await this.fetchForecast(point, requestId);
  },
  async fetchSunTimes(point, requestId) {
    try {
      const sunTimes = await callForecast({ type: 'getSunTimes', lat: point.lat, lon: point.lon, coordinateSystem: point.coordinateSystem });
      if (requestId === this._requestId) this.setData({ sunTimes });
    } catch (_) { /* 日出日落获取失败不影响预报。 */ }
  },
  async fetchForecast(point, requestId) {
    const sequence = this._forecastSequence = (this._forecastSequence || 0) + 1;
    const isCurrent = () => requestId === this._requestId && sequence === this._forecastSequence;
    try {
      const result = await callForecast({ type: 'combinedForecast', lat: point.lat, lon: point.lon, coordinateSystem: point.coordinateSystem, days: this.hasForecastAccess() ? 3 : 2 });
      if (!isCurrent()) return;
      this._rawForecast = result;
      this._forecastDate = (result.algorithm && result.algorithm.startDate) || (result.professional && result.professional.start_date) || '';
      this.updateForecastRows();
      this.setData({ loading: false, error: this.data.rows.length ? '' : '暂无可用预报，请稍后再试' });
    } catch (error) {
      if (isCurrent()) this.setData({ loading: false, error: error.message || '预报暂不可用，请稍后重试' });
    }
  },
  showHelp() { this.setData({ helpContent: forecastHelp.forecast }); },
  showBlueHelp() { this.setData({ helpContent: forecastHelp.blue }); },
  showAodHelp() { this.setData({ helpContent: forecastHelp.aod }); },
  closeHelp() { this.setData({ helpContent: null }); },
  preventHelpClose() {}
});
