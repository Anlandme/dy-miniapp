const config = require('../../config')
const trade = require('../../utils/trade')
const cloud = require('../../utils/cloud')
/**
 * @file pages/prediction/index.js
 * @description 云海主业务页面（附近、地点预测结果与我的）。
 *
 * 页面职责：
 * - 主导航只有附近观测点（nearby）和我的（more）；预测结果是选定地点后的下一级内容。
 *   默认进入 nearby：用户定位仅用于寻找真实观测点，避免在不可观测的脚下坐标上做预测。
 * - 前端直接请求天地接口获取地点、未来三天的逐日预报、逐小时天气和低云资料。
 * - 云函数用于会员、地点查看计数与地点申请等功能：
 *   · yunhaiMember —— getMembershipStatus
 *   · yunhaiAdmin —— checkAdmin（仅决定管理入口，订单接口另行鉴权）
 * - 数据流：定位/搜索 -> 点 ID -> 天地预报接口 -> 页面视图；按需查询指定时刻的周边云层。
 * - 业务流程：
 *   · 所有用户均可查看北京时间今天起的三天预报。
 *   · 普通分享：发送给朋友和朋友圈，不附带邀请奖励参数。
 *   · 接口返回 stale 时展示上次成功的预报及更新时间。
 *
 * 注意：本页包含 Canvas 2D 绘制、地图标记、请求串行化（_xxxRequestSerial）、
 * 弹窗与权益定时器等多种状态机，修改需结合下方各方法的 JSDoc 与行内 WHY 注释。
 */

// pages/prediction/index.js

const { reportEvent: reportRumEvent, reportError: reportRumError } = require('../../utils/rum');
const theme = require('../../utils/theme');
const { searchPoints, nearbyPoints } = require('../../utils/observationPointDirectory');
const { fetchPointForecast } = require('../../utils/tiandiForecastClient');
const { buildTiandiForecastView, buildForecastTrend } = require('../../utils/tiandiForecastView');
const { cloudRecordFromForecast, buildTiandiCloudChart, drawTiandiCloudChunk } = require('../../utils/tiandiCloudChart');
const { buildTrendSheetChart, drawTrendSheetChunk } = require('../../utils/trendSheetChart');
const { downloadCommunityQrCode, communityGroupFailureDetails } = require('../../utils/communityGroup');
const { buildCloudLayerProfile, selectCloudLayerHour, drawCloudLayerChunk, CLOUD_TYPES,
  COLUMN_WIDTH_PX: CLOUD_LAYER_COLUMN_WIDTH_PX } = require('../../utils/cloudLayerProfile');

const MEMBERSHIP_STATUS_TIMEOUT_MS = 8000;
// 避免月卡、年卡等长期权益的定时器超过最大延迟后立即触发。
const MAX_TIMEOUT_MS = 2147483647;
// 分批渲染长列表，全部地点仍可继续加载。
const NEARBY_POINT_BATCH = 50;
const PRESET_SEARCH_BATCH = 20;
// 连续输入时合并云端搜索请求，确认键可立即搜索。
const PRESET_SEARCH_DELAY_MS = 300;
const PRESET_SEARCH_TIMEOUT_MS = 30000;
const WEATHER_MODE_STORAGE_KEY = 'cloudseaWeatherMode';

function observationPointErrorMessage(error, fallback) {
  const message = String(error?.message || '');
  return /^(读取云端地点配置失败|云数据库无读取权限|地点接口域名未通过抖音校验|地点接口 HTTPS 证书校验失败|地点接口鉴权失败|地点接口网络请求失败)/.test(message) ? message : fallback;
}

Page({
  // 页面初始数据。所有 setData 字段都从这里开始，便于在 TTML 中安全访问。
  data: {
    forecastBannerId: config.forecastBannerId,
    profileBannerId: config.profileBannerId,
    fireCloudAppId: config.fireCloudAppId,
    activeFeature: 'nearby',  // 默认先推荐真实观测点，不预测用户脚下坐标
    showPointPrediction: false, // 仅从列表、搜索或地图选定地点后展示预测结果
    showTrendSheet: false,
    trendSheet: null,
    trendSheetError: '',
    moreServicesExpanded: false, // “我的”常用服务默认收起
    // 已加载选定地点的预报后展示结果页。
    prediction: null,
    tiandiView: null,
    tiandiLayerIndex: 0,
    tiandiLayer: null,
    tiandiLayerLoading: false,
    tiandiLayerError: '',
    tiandiCloudChart: null,
    tiandiCloudChartLoading: false,
    tiandiCloudChartError: '',
    tiandiCloudChartCount: 0,
    tiandiCloudChartFailed: 0,
    weatherMode: 'gfs', // GFS / IFS 共用评分算法，仅切换气象数据源
    forecastUnlocked: false,   // 会员有效时免看页面广告
    showMembershipPurchaseModal: false,
    membershipStatusLoaded: false, // 只有确认非会员后才挂载展示广告
    // 权益到期时间戳（ms）；0 表示未解锁或异常兜底尚未确认到期时间。
    forecastUnlockExpiresAt: 0,
    // 权益到期时间的短标签（MM-DD HH:mm），用于卡片右上角展示。
    forecastUnlockExpiryLabel: '',
    // 权益到期时间的完整标签（YYYY-MM-DD HH:mm:ss），用于详情说明。
    forecastUnlockExpiryFullLabel: '',
    // 统一控制购买区展示、套餐加载和购买入口。
    membershipPurchaseEnabled: true,
    membershipPlans: [],
    selectedMembershipPlanId: '',
    membershipPlansLoading: false,
    membershipPaymentLoading: false,
    membershipPaymentPending: false,
    isAdmin: false, // 只由管理员云函数确认；失败默认不展示管理入口
    communityGroupAvailable: false, // 只在云端确认开放入群且二维码有效时展示
    communityGroupQrCodePath: '', // 下载后的本地二维码，直接显示在“我的”
    communityGroupExpiresAt: 0,
    loading: true,  // 初始为加载状态，避免显示空白或提示
    errorMessage: '',
    forecastExpanded: false,   // 三天预报在当前判断页内原地展开
    showKnowledgeModal: false,    // 云海百科说明弹窗
    lastUpdateTime: '',        // 最后更新时间
    // 逐小时天气与低云图数据
    hourlyTableData: [],       // 近3天逐小时天气数据（表格格式）
    weatherUpdateTime: '',     // 天气数据更新时间
    tableWidth: 0,             // 右侧逐小时数据宽度，左侧指标列独立固定
    cloudChartCanvasWidth: 340, // 云量图表Canvas宽度
    cloudLayerView: null,      // 时间×海拔云层剖面的展示数据
    selectedCloudLayer: null,
    cloudLayerSelectedIndex: 0,
    cloudLayerCursorLeft: CLOUD_LAYER_COLUMN_WIDTH_PX / 2,
    cloudLayerRenderError: false,
    cloudLayerSelection: 'low',
    // 实时云海页面专用数据
    locating: false,           // 是否正在定位
    realtimeSearchText: '',    // 实时云海搜索输入
    showPresetSearch: false,
    presetSearchResults: [],
    presetSearchLoading: false,
    presetSearchError: '',
    presetSearchQuery: '',
    presetSearchTotal: 0,
    showLocationRequestModal: false,
    locationRequestProvinceCity: '',
    locationRequestPlaceName: '',
    locationRequestSource: '',
    locationRequestSubmitting: false,
    locationRequestError: '',
    realtimeLocation: null,    // 实时云海当前位置
    hourlyPredictionData: [],  // 小时预测数据（用于趋势图）
    realtimeLat: null,         // 实时云海纬度
    realtimeLon: null,         // 实时云海经度
    realtimePositionMeta: null, // 当前设备定位返回的高度与精度
    nearbyObservationPoints: [], // 附近云海观测点
    nearbyPointTotal: 0,
    nearbySourceLocationName: '', // 附近观测点计算基准
    nearbyOriginLat: null,
    nearbyOriginLon: null,
    nearbyOriginCoordSys: 'GCJ-02',
    nearbyViewMode: 'list',       // list | map
    nearbyMapMarkers: [],
    nearbyMapIncludePoints: [],
    nearbyMapLatitude: 35,
    nearbyMapLongitude: 105,
    nearbyMapScale: 4,
    selectedNearbyMapPoint: null,
    nearbyMapLoading: false,
    nearbyPointError: '',
    nearbyPointLoading: false
  },

  /**
   * 安全封装 setData：在测试或非 Page 上下文（无 setData）时回退为对象合并。
   * @param {Object} patch - 需要更新的 data 片段。
   * @param {Function} [callback] - setData 完成后的回调。
   */
  safeSetData(patch, callback) {
    if (typeof this.setData === 'function') {
      this.setData(patch, callback);
      return;
    }
    this.data = { ...this.data, ...patch };
    if (typeof callback === 'function') callback();
  },

  openCloudseaTrend() {
    if (this.data.showTrendSheet || !this.data.showPointPrediction || !this.data.prediction || this.data.loading) return;
    const chart = buildForecastTrend(this.data.hourlyPredictionData || []);
    if (!chart.trendData.some(point => point.probability != null)) {
      tt.showToast({ title: '暂无逐小时概率数据', icon: 'none' });
      return;
    }
    const model = buildTrendSheetChart(chart.trendData);
    this._trendSheetModel = model;
    clearTimeout(this._tiandiCloudDrawTimer);
    this.safeSetData({ showTrendSheet: true, trendSheet: model.view, trendSheetError: '' }, () => this.drawTrendSheet(model));
  },

  closeCloudseaTrend() {
    clearTimeout(this._trendSheetRetryTimer);
    this._trendSheetModel = null;
    this.safeSetData({ showTrendSheet: false, trendSheet: null, trendSheetError: '' }, () => {
      if (this._tiandiCloudCanvasModel) this.scheduleTiandiCloudDraw(this._tiandiCloudCanvasModel);
    });
  },

  onTrendSheetHourTap(event) {
    const index = Number(event.currentTarget.dataset.index);
    const current = this._trendSheetModel;
    if (!current || !Number.isInteger(index) || index < 0 || index >= current.data.length) return;
    const model = buildTrendSheetChart(current.data, index);
    this._trendSheetModel = model;
    this.safeSetData({ trendSheet: model.view }, () => this.drawTrendSheet(model));
  },

  retryTrendSheet() {
    if (this._trendSheetModel) {
      this.safeSetData({ trendSheetError: '' }, () => this.drawTrendSheet(this._trendSheetModel));
    }
  },

  drawTrendSheet(model, retry = 0) {
    clearTimeout(this._trendSheetRetryTimer);
    if (!tt.createSelectorQuery || model !== this._trendSheetModel || !this.data.showTrendSheet) return;
    this._trendSheetRetryTimer = setTimeout(() => {
      if (model !== this._trendSheetModel || !this.data.showTrendSheet) return;
      const query = tt.createSelectorQuery();
      const scoped = typeof query.in === 'function' ? query.in(this) : query;
      scoped.selectAll('.trend-sheet-canvas').fields({ node: true, size: true }).exec(result => {
        if (model !== this._trendSheetModel || !this.data.showTrendSheet) return;
        const canvases = result?.[0] || [];
        if (canvases.length !== model.chunks.length || canvases.some(item => !item.node)) {
          if (retry < 3) this.drawTrendSheet(model, retry + 1);
          else this.safeSetData({ trendSheetError: '图表暂时无法显示' });
          return;
        }
        try {
          const info = tt.getWindowInfo?.() || tt.getSystemInfoSync();
          canvases.forEach((item, index) => drawTrendSheetChunk(item.node, model, model.chunks[index], info.pixelRatio));
        } catch (error) {
          console.warn('趋势图绘制失败:', error?.message || 'unknown');
          this.safeSetData({ trendSheetError: '图表暂时无法显示' });
        }
      });
    }, retry ? 100 : 80);
  },

  restoreWeatherMode() {
    try {
      const mode = tt.getStorageSync?.(WEATHER_MODE_STORAGE_KEY);
      if (mode === 'gfs' || mode === 'ifs') this.safeSetData({ weatherMode: mode });
    } catch (error) {
      // 本地偏好不可读时使用默认 GFS，预测仍正常工作。
    }
  },

  onWeatherModeChange(e) {
    const mode = e.currentTarget.dataset.mode;
    if (!['gfs', 'ifs'].includes(mode) || mode === this.data.weatherMode) return;
    this._cloudLayerModel = null;
    clearTimeout(this._cloudLayerRetryTimer);
    this.safeSetData({
      weatherMode: mode, prediction: null, forecastExpanded: false,
      hourlyPredictionData: [], hourlyTableData: [], cloudLayerView: null, selectedCloudLayer: null,
      weatherUpdateTime: '', lastUpdateTime: ''
    });
    try { tt.setStorageSync?.(WEATHER_MODE_STORAGE_KEY, mode); } catch (error) {
      // 偏好保存失败不阻断本次切换。
    }
    this.retryRealtimeLocation();
  },

  toggleMoreServices() {
    this.safeSetData({ moreServicesExpanded: !this.data.moreServicesExpanded });
  },

  /**
   * 清理权益到期定时器（_forecastUnlockTimer）。
   * 在 onUnload、权益失效、或重新激活前调用，避免重复句柄累积。
   */
  clearForecastUnlockTimer() {
    if (this._forecastUnlockTimer) {
      clearTimeout(this._forecastUnlockTimer);
      this._forecastUnlockTimer = null;
    }
  },

  /**
   * 在指定到期时间点自动收回会员权益。
   * 用 setTimeout 实现“到点失效”，到期后立即重置 forecastUnlocked 等字段。
   * @param {number} expiresAt - 权益到期毫秒时间戳；为 0 / falsy 时仅清理旧定时器。
   */
  scheduleForecastUnlockExpiry(expiresAt) {
    this.clearForecastUnlockTimer();
    if (!expiresAt) return;

    const delay = Math.max(0, Number(expiresAt) - Date.now());
    this._forecastUnlockTimer = setTimeout(() => {
      if (Date.now() < expiresAt) {
        this.scheduleForecastUnlockExpiry(expiresAt);
        return;
      }
      this.applyForecastMembershipStatus({
        isMember: this.data.forecastUnlocked,
        memberExpireAt: this.data.forecastUnlockExpiresAt
      }, Date.now(), this.data.membershipStatusLoaded);
    }, Math.min(delay, MAX_TIMEOUT_MS));
  },

  /**
   * 切换底部主功能：nearby / more。地点预测结果不提供独立导航入口。
   * - 切换到 nearby 时优先复用已有定位，否则触发 getCurrentLocation。
   * - 切换到 more 时复用已有会员状态，按需加载购买套餐并独立检查管理权限。
   * 修改 data.activeFeature，并可能触发附近定位或我的信息请求。
   * @param {Object} e - 事件对象，e.currentTarget.dataset.feature 取目标页标识。
   */
  // 切换功能页
  switchFeature(e) {
    const feature = e.currentTarget.dataset.feature;
    if (!['nearby', 'more'].includes(feature)) return;
    if (feature === 'nearby' && this.data.showPointPrediction) {
      this.returnToNearby();
      return;
    }
    this.resetPresetSearch();
    this._cloudLayerModel = null;
    clearTimeout(this._cloudLayerRetryTimer);
    this.setData({ activeFeature: feature, showPointPrediction: false });

    if (feature === 'nearby') {
      if (!this.data.nearbyOriginLat || !this.data.nearbyOriginLon) {
        this.getCurrentLocation();
      } else {
        this.updateNearbyObservationPoints(
          this.data.nearbyOriginLat,
          this.data.nearbyOriginLon,
          this.data.nearbySourceLocationName,
          this.data.nearbyOriginCoordSys
        );
      }
    } else if (feature === 'more') {
      this.loadMembershipPlans();
      this.loadAdminStatus();
      this.loadCommunityGroupStatus();
    }
  },

  /**
   * 页面加载生命周期：恢复模式、初始化分享菜单并获取定位。
   */
  onLoad() {
    this.restoreWeatherMode();

    if (tt.showShareMenu) tt.showShareMenu({});

    // 默认进入附近点位，定位只用于寻找真实观测点。
    this.getCurrentLocation();
  },

  refreshTodayHeadline() {
    clearTimeout(this._todayHeadlineTimer);
    if (!this._pointForecast) return;
    this.renderPointForecast();
    if (this._cloudLayerVisible) {
      const untilMidnight = 86400000 - ((Date.now() + 8 * 3600000) % 86400000);
      this._todayHeadlineTimer = setTimeout(() => this.refreshTodayHeadline(), untilMidnight + 100);
    }
  },

  /**
   * 页面显示生命周期（含热启动回前台）：
   * - 进入小程序或回到前台时查询会员状态；购买处理中由完成回调同步。
   * - 若当前查看地点预测结果且已有位置，刷新小时天气；处于附近列表或地图则刷新附近点。
   */
  onShow() {
    this._cloudLayerVisible = true;
    this.refreshTodayHeadline();
    if (this._tiandiCloudCanvasModel) this.scheduleTiandiCloudDraw(this._tiandiCloudCanvasModel);
    const app = typeof getApp === 'function' ? getApp() : null;
    const entryId = app?.foregroundEntryId;
    const enteredApp = !Number.isFinite(entryId) || this._membershipForegroundEntryId !== entryId;
    this._membershipForegroundEntryId = entryId;
    if (enteredApp && app?.observationPointRefresh) {
      const refresh = app.observationPointRefresh;
      refresh.then(points => {
        if (!points || this._membershipForegroundEntryId !== entryId || !this._cloudLayerVisible) return;
        if (this.data.showPresetSearch && this.data.realtimeSearchText.trim()) this.searchPresetObservationPoints();
        if (this.data.activeFeature === 'nearby' && !this.data.showPointPrediction && this.data.nearbyOriginLat && this.data.nearbyOriginLon) {
          this.updateNearbyObservationPoints(this.data.nearbyOriginLat, this.data.nearbyOriginLon,
            this.data.nearbySourceLocationName, this.data.nearbyOriginCoordSys, this.data.nearbyViewMode !== 'map');
        }
      });
    }
    if (enteredApp && !this.data.membershipPaymentLoading && !this._membershipRefreshPromise) {
      this.refreshForecastMembership();
    }
    if (this.data.activeFeature === 'more') {
      this.loadMembershipPlans();
      this.loadAdminStatus();
      this.loadCommunityGroupStatus();
    }
    if (this.data.activeFeature === 'nearby' && !this.data.showPointPrediction && this.data.nearbyOriginLat && this.data.nearbyOriginLon) {
      this.updateNearbyObservationPoints(
        this.data.nearbyOriginLat,
        this.data.nearbyOriginLon,
        this.data.nearbySourceLocationName,
        this.data.nearbyOriginCoordSys
      );
    }
  },

  onHide() {
    this._cloudLayerVisible = false;
    clearTimeout(this._todayHeadlineTimer);
    clearTimeout(this._cloudLayerRetryTimer);
    this.resetPresetSearch();
    this._membershipModalSerial = (this._membershipModalSerial || 0) + 1;
    this._communityStatusRequestSerial = (this._communityStatusRequestSerial || 0) + 1;
    this._communityStatusPromise = null;
    this.safeSetData({ communityGroupAvailable: false, communityGroupQrCodePath: '', communityGroupExpiresAt: 0 });
  },

  /**
   * 页面卸载生命周期：清理定时器、串行号自增使在途请求作废。
   * 串行号自增是关键：让尚未返回的云函数回调在比对 requestSerial 时失败而直接 return，
   * 避免页面销毁后再 setData 触发不必要的渲染与潜在报错。
   */
  onUnload() {
    this._cloudLayerVisible = false;
    clearTimeout(this._todayHeadlineTimer);
    this._trendSheetModel = null;
    clearTimeout(this._trendSheetRetryTimer);
    this._tiandiCloudChartSerial = (this._tiandiCloudChartSerial || 0) + 1;
    clearTimeout(this._tiandiCloudDrawTimer);
    this._realtimePredictionRequestSerial = (this._realtimePredictionRequestSerial || 0) + 1;
    this._tiandiLayerSerial = (this._tiandiLayerSerial || 0) + 1;
    this._cloudLayerModel = null;
    clearTimeout(this._cloudLayerRetryTimer);
    this._membershipModalSerial = (this._membershipModalSerial || 0) + 1;
    this.clearForecastUnlockTimer();
    clearTimeout(this._presetSearchTimer);
    clearTimeout(this._nearbyMapSearchTimer);
    this._presetSearchRequestSerial = (this._presetSearchRequestSerial || 0) + 1;
    this._locationRequestSerial = (this._locationRequestSerial || 0) + 1;
    this._membershipPaymentSerial = (this._membershipPaymentSerial || 0) + 1;
    this._membershipRequestSerial = (this._membershipRequestSerial || 0) + 1;
    this._membershipRefreshPromise = null;
    this._adminStatusRequestSerial = (this._adminStatusRequestSerial || 0) + 1;
    this._adminStatusPromise = null;
    this._communityStatusRequestSerial = (this._communityStatusRequestSerial || 0) + 1;
    this._communityStatusPromise = null;
  },

  /**
   * 格式化权益到期时间为短标签（MM-DD HH:mm），用于卡片右上角简洁展示。
   * @param {number} expiresAt - 毫秒时间戳。
   * @returns {string} 为空入参时返回空字符串。
   */
  formatForecastUnlockExpiry(expiresAt) {
    if (!expiresAt) return '';
    const date = new Date(expiresAt);
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hour = String(date.getHours()).padStart(2, '0');
    const minute = String(date.getMinutes()).padStart(2, '0');
    return `${month}-${day} ${hour}:${minute}`;
  },

  /**
   * 格式化权益到期时间为完整标签（YYYY-MM-DD HH:mm:ss），用于详情说明与权益记录。
   * @param {number} expiresAt - 毫秒时间戳。
   * @returns {string} 为空入参时返回空字符串。
   */
  formatForecastAccessExpiry(expiresAt) {
    if (!expiresAt) return '';
    const date = new Date(expiresAt);
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hour = String(date.getHours()).padStart(2, '0');
    const minute = String(date.getMinutes()).padStart(2, '0');
    const second = String(date.getSeconds()).padStart(2, '0');
    return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
  },

  /**
   * 将云端返回的会员状态写入页面 data 并启动 / 清理到期定时器。
   * 关键判断：unlocked 必须 isMember===true 且 expiresAt>now，避免时差 / 类型异常导致误解锁。
   * @param {Object} status - yunhaiMember 返回的会员状态对象。
   * @param {number} [now=Date.now()] - 当前时间戳，可由测试注入。
   * @returns {boolean} 会员是否有效。
   */
  applyForecastMembershipStatus(status = {}, now = Date.now(), loaded = true) {
    const numericExpiry = Number(status.memberExpireAt);
    const parsedExpiry = Number.isFinite(numericExpiry) ? numericExpiry : Date.parse(status.memberExpireAt);
    const expiresAt = Number.isFinite(parsedExpiry) ? parsedExpiry : 0;
    const unlocked = status.isMember === true && expiresAt > now;
    this.safeSetData({
      forecastUnlocked: unlocked,
      membershipStatusLoaded: loaded,
      forecastUnlockExpiresAt: unlocked ? expiresAt : 0,
      forecastUnlockExpiryLabel: unlocked ? this.formatForecastUnlockExpiry(expiresAt) : '',
      forecastUnlockExpiryFullLabel: unlocked
        ? (status.memberExpireAtText || this.formatForecastAccessExpiry(expiresAt))
        : '',
      membershipPaymentPending: unlocked ? false : this.data.membershipPaymentPending
    });
    if (unlocked) this.safeSetData({ showMembershipPurchaseModal: false });
    this.scheduleForecastUnlockExpiry(unlocked ? expiresAt : 0);
    return unlocked;
  },

  reportMembershipFallback(reason = 'unknown') {
    const payload = { reason: String(reason || 'unknown').slice(0, 32) };
    try {
      if (typeof tt !== 'undefined' && typeof tt.reportAnalytics === 'function') {
        tt.reportEvent('membership_status_fallback', payload);
      }
    } catch (error) {
      console.warn('会员状态兜底埋点失败:', error);
    }
    console.warn('会员状态查询异常，沿用已确认且仍有效的权益:', payload);
  },

  /** 同步失败时仅保留已确认且尚未过期的权益。 */
  useMembershipFallback(reason = 'unknown') {
    this.reportMembershipFallback(reason);
    return this.applyForecastMembershipStatus({
      isMember: this.data.forecastUnlocked,
      memberExpireAt: this.data.forecastUnlockExpiresAt
    }, Date.now(), false);
  },

  /**
   * 进入小程序、购买到账后查询会员状态。
   * 购买入口等待当前查询；超时或失败保留尚未过期的已知权益，下次允许的场景再同步。
   */
  refreshForecastMembership() {
    if (!cloud?.callFunction) return Promise.resolve(this.useMembershipFallback('api_unavailable'));
    const requestSerial = (this._membershipRequestSerial || 0) + 1;
    this._membershipRequestSerial = requestSerial;
    this.safeSetData({ membershipStatusLoaded: false });
    let timeoutId;
    const timeout = new Promise((resolve, reject) => {
      timeoutId = setTimeout(() => reject(new Error('会员状态查询超时')), MEMBERSHIP_STATUS_TIMEOUT_MS);
    });
    const request = Promise.race([
      Promise.resolve().then(() => cloud.callFunction({
        name: 'yunhaiMember',
        data: { type: 'getMembershipStatus' }
      })),
      timeout
    ]).then(response => {
      if (requestSerial !== this._membershipRequestSerial) return this.data.forecastUnlocked;
      if (!response.result?.success) throw new Error(response.result?.errMsg || '会员权益查询失败');
      const status = response.result.data;
      const numericExpiry = Number(status?.memberExpireAt);
      const expiry = Number.isFinite(numericExpiry) ? numericExpiry : Date.parse(status?.memberExpireAt);
      if (typeof status?.isMember !== 'boolean' || (status.isMember && !(expiry > 0 && Number.isFinite(expiry)))) {
        throw new Error('会员状态响应无效');
      }
      return this.applyForecastMembershipStatus(status);
    }).catch(error => {
      if (requestSerial !== this._membershipRequestSerial) return this.data.forecastUnlocked;
      console.error('查询会员状态失败:', error);
      const message = String(error?.message || error || '');
      const reason = message.includes('超时')
        ? 'timeout'
        : (message.includes('响应无效') ? 'invalid_response' : 'query_failed');
      return this.useMembershipFallback(reason);
    }).finally(() => {
      clearTimeout(timeoutId);
      if (this._membershipRefreshPromise === request) this._membershipRefreshPromise = null;
    });
    this._membershipRefreshPromise = request;
    return request;
  },

  /** 加载由支付云函数定义的权益套餐，价格不由客户端自行维护。 */
  async loadMembershipPlans({ force = false } = {}) {
    if (!this.data.membershipPurchaseEnabled) return [];
    if (!cloud?.callFunction) return [];
    if (!force && this.data.membershipPlans.length) return this.data.membershipPlans;
    if (this._membershipPlansPromise) return this._membershipPlansPromise;
    this.safeSetData({ membershipPlansLoading: true });
    this._membershipPlansPromise = cloud.callFunction({
      name: 'yunhaiPay',
      data: { type: 'getPlans', data: { platform: trade.platform() } }
    }).then(response => {
      if (!response.result?.success) throw new Error(response.result?.errMsg || '权益套餐加载失败');
      const plans = Array.isArray(response.result.data?.plans) ? response.result.data.plans : [];
      this.safeSetData({
        membershipPlans: plans,
        selectedMembershipPlanId: plans.some(plan => plan.id === this.data.selectedMembershipPlanId)
          ? this.data.selectedMembershipPlanId : (plans[0]?.id || ''),
        membershipPlansLoading: false
      });
      return plans;
    }).catch(error => {
      console.error('加载权益套餐失败:', error);
      this.safeSetData({ membershipPlansLoading: false });
      return [];
    }).finally(() => {
      this._membershipPlansPromise = null;
    });
    return this._membershipPlansPromise;
  },

  retryMembershipPlans() {
    return this.loadMembershipPlans({ force: true });
  },

  async openMembershipPurchaseModal() {
    if (this.data.membershipPaymentLoading) return;
    const serial = this._membershipModalSerial || 0;
    if (!this.data.membershipStatusLoaded) {
      await this.refreshForecastMembership();
      if (serial !== (this._membershipModalSerial || 0)) return;
      if (!this.data.membershipStatusLoaded) {
        tt.showToast({ title: '权益暂未同步，请重试', icon: 'none' });
        return;
      }
    }
    if (this.data.forecastUnlocked) return;
    if (!this.data.membershipPurchaseEnabled) {
      tt.showToast({ title: '会员购买暂不可用，请稍后重试', icon: 'none' });
      return;
    }
    this.safeSetData({ showMembershipPurchaseModal: true });
    return this.loadMembershipPlans();
  },

  closeMembershipPurchaseModal() {
    if (!this.data.membershipPaymentLoading) this.safeSetData({ showMembershipPurchaseModal: false });
  },

  /** 管理权限独立查询，绝不沿用会员失败时的开放兜底。 */
  loadAdminStatus() {
    if (this._adminStatusPromise) return this._adminStatusPromise;
    this.safeSetData({ isAdmin: false });
    if (typeof tt === 'undefined' || !cloud?.callFunction) return Promise.resolve(false);
    const serial = (this._adminStatusRequestSerial || 0) + 1;
    this._adminStatusRequestSerial = serial;
    let timeoutId;
    const request = Promise.race([
      Promise.resolve().then(() => cloud.callFunction({
        name: 'yunhaiAdmin', data: { type: 'checkAdmin' }
      })),
      new Promise((resolve, reject) => {
        timeoutId = setTimeout(() => reject(new Error('管理员身份查询超时')), 8000);
      })
    ]).then(response => {
      const isAdmin = response?.result?.success === true && response.result.data?.isAdmin === true;
      if (serial !== this._adminStatusRequestSerial) return false;
      this.safeSetData({ isAdmin });
      return isAdmin;
    }).catch(() => {
      if (serial === this._adminStatusRequestSerial) this.safeSetData({ isAdmin: false });
      return false;
    }).finally(() => {
      clearTimeout(timeoutId);
      if (this._adminStatusPromise === request) this._adminStatusPromise = null;
    });
    this._adminStatusPromise = request;
    return request;
  },

  openOperations() {
    if (!this.data.isAdmin || this._openingOperations) return;
    this._openingOperations = true;
    tt.navigateTo({
      url: '/pages/operations/index',
      fail: () => tt.showToast({ title: '运营管理暂时无法打开，请重试', icon: 'none' }),
      complete: () => { this._openingOperations = false; }
    });
  },

  /** 与会员身份无关；读取开放状态并下载群码，确认可用后在“我的”直接展示。 */
  loadCommunityGroupStatus() {
    if (this._communityStatusPromise) return this._communityStatusPromise;
    this.safeSetData({ communityGroupAvailable: false, communityGroupQrCodePath: '', communityGroupExpiresAt: 0 });
    if (typeof tt === 'undefined' || !cloud?.callFunction) return Promise.resolve(false);
    const serial = (this._communityStatusRequestSerial || 0) + 1;
    this._communityStatusRequestSerial = serial;
    this._communityGroupDiagnostics = { status: 'loading', stage: 'config' };
    let stage = 'config';
    let timedOut = false;
    const getImage = async () => {
      const response = await cloud.callFunction({
        name: 'yunhaiPointManager', data: { type: 'getCommunityGroup' }
      });
      if (serial !== this._communityStatusRequestSerial || timedOut) return null;
      const result = response?.result;
      const data = result?.data;
      const expiresAt = data?.expiresAt ?? 0;
      if (result?.success !== true || typeof data?.available !== 'boolean') {
        throw Object.assign(new Error('入群配置获取失败'), { code: 'CONFIG_READ_FAILED' });
      }
      if (!data.available) {
        this._communityGroupDiagnostics = { status: 'unavailable', stage: 'config', reason: 'config_unavailable' };
        console.info('入群二维码当前不可用:', this._communityGroupDiagnostics);
        return null;
      }
      const available = result?.success === true && data?.available === true &&
        typeof data.qrCodeUrl === 'string' && /^(cloud:\/\/|https:\/\/).+/.test(data.qrCodeUrl) &&
        Number.isSafeInteger(expiresAt) && expiresAt >= 0 && (expiresAt === 0 || expiresAt > Date.now());
      if (!available) throw Object.assign(new Error('入群配置无效或已过期'), { code: 'INVALID_GROUP_CONFIG' });
      stage = 'download';
      const path = await downloadCommunityQrCode(data.qrCodeUrl, tt);
      return { path, expiresAt };
    };
    let timeoutId;
    const request = Promise.race([
      Promise.resolve().then(getImage),
      new Promise((resolve, reject) => {
        timeoutId = setTimeout(() => {
          timedOut = true;
          reject(new Error('入群二维码加载超时'));
        }, 15000);
      })
    ]).then(image => {
      if (serial !== this._communityStatusRequestSerial) return false;
      const available = Boolean(image && (image.expiresAt === 0 || image.expiresAt > Date.now()));
      if (available) this._communityGroupDiagnostics = { status: 'ready', stage: 'image' };
      this.safeSetData({
        communityGroupAvailable: available,
        communityGroupQrCodePath: available ? image.path : '',
        communityGroupExpiresAt: available ? image.expiresAt : 0
      });
      return available;
    }).catch(error => {
      if (serial === this._communityStatusRequestSerial) {
        this._communityGroupDiagnostics = { status: 'error', ...communityGroupFailureDetails(stage, error) };
        console.warn('入群二维码加载失败:', this._communityGroupDiagnostics);
        reportRumError(`community_group_${stage}`, error);
        this.safeSetData({ communityGroupAvailable: false, communityGroupQrCodePath: '', communityGroupExpiresAt: 0 });
      }
      return false;
    }).finally(() => {
      clearTimeout(timeoutId);
      if (this._communityStatusPromise === request) this._communityStatusPromise = null;
    });
    this._communityStatusPromise = request;
    return request;
  },

  /** 群码已直接展示；点击仅打开原生大图，供长按保存。 */
  previewCommunityGroupQrCode() {
    const { communityGroupAvailable, communityGroupQrCodePath, communityGroupExpiresAt } = this.data;
    if (!communityGroupAvailable || !communityGroupQrCodePath) return;
    if (communityGroupExpiresAt > 0 && communityGroupExpiresAt <= Date.now()) {
      this.safeSetData({ communityGroupAvailable: false, communityGroupQrCodePath: '', communityGroupExpiresAt: 0 });
      return;
    }
    tt.previewImage({
      current: communityGroupQrCodePath,
      urls: [communityGroupQrCodePath],
      showmenu: true,
      fail: () => tt.showToast({ title: '二维码暂时无法打开，请重试', icon: 'none' })
    });
  },

  onCommunityGroupQrCodeError(e) {
    if (e?.currentTarget?.dataset?.path !== this.data.communityGroupQrCodePath) return;
    this._communityGroupDiagnostics = { status: 'error', ...communityGroupFailureDetails('image', e?.detail) };
    console.warn('入群二维码图片显示失败:', this._communityGroupDiagnostics);
    reportRumError('community_group_image', e?.detail);
    this.safeSetData({ communityGroupAvailable: false, communityGroupQrCodePath: '', communityGroupExpiresAt: 0 });
  },

  /** 打开独立订单页；列表查询在目标页面加载时触发。 */
  openMembershipOrders() {
    if (this._openingMembershipOrders) return;
    this._openingMembershipOrders = true;
    tt.navigateTo({
      url: '/pages/membership-orders/index',
      fail: () => tt.showToast({ title: '订单页面暂时无法打开，请重试', icon: 'none' }),
      complete: () => { this._openingMembershipOrders = false; }
    });
  },

  /** 选择待购买套餐。 */
  selectMembershipPlan(e) {
    if (this.data.membershipPaymentLoading) return;
    const planId = String(e.currentTarget.dataset.planId || '');
    if (this.data.membershipPlans.some(plan => plan.id === planId)) {
      this.safeSetData({ selectedMembershipPlanId: planId });
      reportRumEvent('payment_plan_selected');
    }
  },

  /** 获取一次性登录 code，用于服务端换取虚拟支付用户态签名所需 session_key。 */
  /** 支付客户端成功后短轮询订单，只有服务端发货完成才刷新并展示会员权益。 */
  async waitForMembershipBenefit(outTradeNo, requestSerial, attempts = 6) {
    for (let index = 0; index < attempts; index += 1) {
      if (requestSerial !== this._membershipPaymentSerial) return false;
      try {
        const response = await cloud.callFunction({
          name: 'yunhaiPay',
          data: { type: 'getOrderStatus', data: { outTradeNo } }
        });
        if (requestSerial !== this._membershipPaymentSerial) return false;
        if (response.result?.success && response.result.data?.benefitApplied) {
          const unlocked = await this.refreshForecastMembership();
          if (requestSerial !== this._membershipPaymentSerial) return false;
          // 服务端已确认发货；只有真实同步到会员状态才结束支付等待，查询异常时继续等待同步。
          return unlocked === true && this.data.membershipStatusLoaded === true;
        }
      } catch (error) {
        console.warn('查询虚拟支付发货状态失败:', error);
      }
      if (index < attempts - 1) {
        await new Promise(resolve => setTimeout(resolve, 800));
      }
    }
    return false;
  },

  /** 创建订单、拉起虚拟支付并等待微信发货通知落库。 */
  async purchaseMembershipPlan() {
    if (!this.data.membershipPurchaseEnabled) return;
    if (this.data.membershipPaymentLoading) return;
    const planId = this.data.selectedMembershipPlanId;
    if (!planId) {
      tt.showToast({ title: '请先选择权益时长', icon: 'none' });
      return;
    }
    const apiAvailable = typeof tt.requestOrder === 'function' && typeof tt.getOrderPayment === 'function';
    if (!apiAvailable) {
      tt.showToast({ title: '当前抖音版本不支持虚拟支付', icon: 'none' });
      return;
    }

    const requestSerial = (this._membershipPaymentSerial || 0) + 1;
    this._membershipPaymentSerial = requestSerial;
    this.safeSetData({ membershipPaymentLoading: true, membershipPaymentPending: false });
    let paymentStep = 'login';
    reportRumEvent('payment_started');
    try {
      const platform = trade.platform();
      paymentStep = 'create_order';
      const createResponse = await cloud.callFunction({
        name: 'yunhaiPay',
        data: { type: 'createPayment', data: { planId, platform } }
      });
      if (!createResponse.result?.success) {
        throw new Error(createResponse.result?.errMsg || '创建权益订单失败');
      }
      const { outTradeNo, payment } = createResponse.result.data;
      reportRumEvent('payment_order_created');
      paymentStep = 'request_virtual_payment';
      await trade.checkout(payment);
      reportRumEvent('payment_client_paid');

      // confirmPayment 只标记客户端支付完成，不负责发放权益。
      paymentStep = 'confirm_payment';
      await cloud.callFunction({
        name: 'yunhaiPay',
        data: { type: 'confirmPayment', data: { outTradeNo } }
      }).catch(error => console.warn('标记客户端支付完成失败:', error));

      paymentStep = 'wait_for_benefit';
      const applied = await this.waitForMembershipBenefit(outTradeNo, requestSerial);
      if (requestSerial !== this._membershipPaymentSerial) return;
      reportRumEvent(applied ? 'payment_benefit_applied' : 'payment_benefit_pending');
      this.safeSetData({ membershipPaymentPending: !applied });
      tt.showToast({
        title: applied ? '完整权益已生效' : '支付成功，权益同步中',
        icon: applied ? 'success' : 'none',
        duration: applied ? 1800 : 2600
      });
    } catch (error) {
      if (requestSerial !== this._membershipPaymentSerial) return;
      const message = String(
        error?.isVirtualPaymentError
          ? error.message
          : (error?.errMsg || error?.message || error || '')
      );
      if (error?.errCode === -2 || error?.errCode === 1 || /cancel|取消/i.test(message)) {
        reportRumEvent('payment_user_cancelled');
        tt.showToast({ title: '已取消支付', icon: 'none' });
      } else {
        reportRumError(`payment_${paymentStep}_failed`, error);
        console.error('购买完整权益失败:', error);
        tt.showToast({
          title: message.includes('配置缺失') ? '支付暂未配置' : message.slice(0, 36),
          icon: 'none',
          duration: 3200
        });
      }
    } finally {
      if (requestSerial === this._membershipPaymentSerial) {
        this.safeSetData({ membershipPaymentLoading: false });
      }
    }
  },

  /**
   * 切换三天预报在判断页内的原地展开 / 收起状态。
   * 修改 data.forecastExpanded。
   */
  toggleForecastExpanded() {
    this.safeSetData({ forecastExpanded: !this.data.forecastExpanded });
  },

  async getCachedObservationPoints() {
    const app = typeof getApp === 'function' ? getApp() : null;
    const cache = app?.observationPointCache;
    if (!cache) throw new Error('地点缓存不可用');
    const existing = cache.read();
    if (existing?.length) return existing;
    const points = await (cache.pending() || cache.refresh());
    if (!points?.length) throw new Error('地点列表暂不可用');
    return points;
  },

  retryNearbyPoints() {
    if (this.data.nearbyOriginLat && this.data.nearbyOriginLon) {
      return this.updateNearbyObservationPoints(this.data.nearbyOriginLat, this.data.nearbyOriginLon,
        this.data.nearbySourceLocationName, this.data.nearbyOriginCoordSys);
    }
    return this.getCurrentLocation();
  },

  /**
   * 根据当前位置计算附近云海观测点
   * 数据源：前端缓存的接口观测点列表
   *
   * 业务流程：
   * - 入参缺失时清空附近点与地图状态，避免渲染无效标记。
   * - 通过 _nearbyRequestSerial 串行号过滤过期响应（用户拖动地图时可能连发多次请求）。
   * - fitMapPoints=false（地图拖动触发）时不重置 includePoints，避免地图被强制缩回；
   *   fitMapPoints=true（首次进入或切回列表）才计算 includePoints 自动适配视野。
   * - 失败时按 fitMapPoints 分支降级：地图分支仅关 loading + toast；列表分支清空数据。
   * - origin 必须为 GCJ-02，否则地图绘制会偏移，这里硬性抛错走 catch。
   * 修改的 data 字段：nearbyObservationPoints / nearbyMapMarkers / nearbyMapIncludePoints /
   * nearbyOriginLat / nearbyOriginLon / nearbyOriginCoordSys / nearbyMapLoading 等。
   * @param {number} [lat] - 纬度，缺省时取 nearbyOriginLat 或 realtimeLat。
   * @param {number} [lon] - 经度，缺省时取 nearbyOriginLon 或 realtimeLon。
   * @param {string} [sourceName] - 用于 UI 显示的位置名称。
   * @param {string} [coordSys='GCJ-02'] - 入参坐标系。
   * @param {boolean} [fitMapPoints=true] - 是否重新计算地图 includePoints 自动适配视野。
   */
  async updateNearbyObservationPoints(
    lat = this.data.nearbyOriginLat || this.data.realtimeLat,
    lon = this.data.nearbyOriginLon || this.data.realtimeLon,
    sourceName = this.data.nearbySourceLocationName || this.data.realtimeLocation?.name,
    coordSys = this.data.nearbyOriginCoordSys || this.data.realtimeLocation?.coordSys || 'GCJ-02',
    fitMapPoints = true
  ) {
    if (!lat || !lon) {
      this._nearbyRequestSerial = (this._nearbyRequestSerial || 0) + 1;
      this._allNearbyPoints = [];
      this.setData({
        nearbyObservationPoints: [],
        nearbyPointTotal: 0,
        nearbySourceLocationName: sourceName || '',
        nearbyMapMarkers: [],
        nearbyMapIncludePoints: [],
        selectedNearbyMapPoint: null,
        nearbyMapLoading: false,
        nearbyPointLoading: false,
        nearbyPointError: ''
      });
      return;
    }

    const requestSerial = (this._nearbyRequestSerial || 0) + 1;
    this._nearbyRequestSerial = requestSerial;
    this.setData({ nearbyPointError: '', nearbyPointLoading: true, ...(!fitMapPoints ? { nearbyMapLoading: true } : {}) });

    try {
      const allPoints = await this.getCachedObservationPoints();

      if (requestSerial !== this._nearbyRequestSerial) return;

      const { nearby: points, origin } = nearbyPoints(allPoints, Number(lat), Number(lon), coordSys, allPoints.length);
      if (!origin || origin.coordSys !== 'GCJ-02') throw new Error('附近接口未返回有效的 GCJ-02 地图中心');
      this._allNearbyPoints = points;
      const visibleCount = Math.max(NEARBY_POINT_BATCH, this.data.nearbyObservationPoints.length);
      this.setData({
        nearbyObservationPoints: points.slice(0, visibleCount),
        nearbyPointTotal: points.length,
        nearbySourceLocationName: sourceName || '当前位置',
        nearbyOriginLat: origin.latitude,
        nearbyOriginLon: origin.longitude,
        nearbyOriginCoordSys: origin.coordSys,
        nearbyPointError: '',
        nearbyPointLoading: false,
        nearbyMapLoading: false,
        ...this.buildNearbyMapState(points.slice(0, NEARBY_POINT_BATCH), origin.latitude, origin.longitude, fitMapPoints)
      });
    } catch (e) {
      if (requestSerial !== this._nearbyRequestSerial) return;
      console.error('加载附近观测点失败:', e);
      if (!fitMapPoints) {
        this.setData({ nearbyMapLoading: false, nearbyPointLoading: false });
        tt.showToast({ title: '附近地点更新失败', icon: 'none' });
        return;
      }
      this._allNearbyPoints = [];
      this.setData({
        nearbyObservationPoints: [],
        nearbyPointTotal: 0,
        nearbySourceLocationName: sourceName || '当前位置',
        nearbyMapMarkers: [],
        nearbyMapIncludePoints: [],
        selectedNearbyMapPoint: null,
        nearbyMapLoading: false,
        nearbyPointError: observationPointErrorMessage(e, '地点加载失败，请重试'),
        nearbyPointLoading: false
      });
    }
  },

  loadMoreNearbyPoints() {
    const points = this._allNearbyPoints || [];
    if (this.data.nearbyObservationPoints.length >= points.length) return;
    this.setData({ nearbyObservationPoints: points.slice(0, this.data.nearbyObservationPoints.length + NEARBY_POINT_BATCH) });
  },

  /**
   * 由附近观测点列表构造地图标记与 includePoints 视野范围。
   * 关键策略：
   * - 只接受 mapCoordSys==='GCJ-02' 的点：地图组件按 GCJ-02 渲染，WGS84 点直接跳过避免位置偏移。
   * - 用坐标 6 位小数去重，避免同一坐标点出现多个 marker（yunhaiPointManager 数据可能存在近似重复）。
   * - includePoints=中心点 + 所有 marker，配合 fitMapPoints 让地图自动缩放到合适视野；
   *   fitMapPoints=false 时返回空数组，保留当前视野（用户主动拖动后的场景）。
   * @param {Array<Object>} points - yunhaiPointManager 返回的附近点数组。
   * @param {number} latitude - 地图中心纬度。
   * @param {number} longitude - 地图中心经度。
   * @param {boolean} [fitMapPoints=true] - 是否计算 includePoints 自动适配视野。
   * @returns {Object} 用于 setData 的地图状态片段。
   */
  buildNearbyMapState(points, latitude, longitude, fitMapPoints = true) {
    const seenCoordinates = new Set();
    const markers = [];
    (points || []).forEach((point, index) => {
      const markerLatitude = Number(point.mapLatitude);
      const markerLongitude = Number(point.mapLongitude);
      if (point.mapCoordSys !== 'GCJ-02' || !Number.isFinite(markerLatitude) || !Number.isFinite(markerLongitude)) return;
      const coordinateKey = `${markerLatitude.toFixed(6)},${markerLongitude.toFixed(6)}`;
      if (seenCoordinates.has(coordinateKey)) return;
      seenCoordinates.add(coordinateKey);
      markers.push({
        id: index + 1,
        latitude: markerLatitude,
        longitude: markerLongitude,
        width: 30,
        height: 36,
        title: point.name,
        callout: {
          content: `${point.name}\n${point.distanceText || ''}`,
          display: 'BYCLICK',
          padding: 8,
          borderRadius: 8,
          bgColor: theme.surface,
          color: theme.text,
          fontSize: 12
        }
      });
    });
    const center = { latitude: Number(latitude), longitude: Number(longitude) };
    const includePoints = Number.isFinite(center.latitude) && Number.isFinite(center.longitude)
      ? [center, ...markers.map(({ latitude: markerLatitude, longitude: markerLongitude }) => ({
        latitude: markerLatitude,
        longitude: markerLongitude
      }))]
      : markers;

    return {
      nearbyMapMarkers: markers,
      nearbyMapIncludePoints: fitMapPoints ? includePoints : [],
      nearbyMapLatitude: center.latitude,
      nearbyMapLongitude: center.longitude,
      selectedNearbyMapPoint: null
    };
  },

  /**
   * 切换附近观测点的列表 / 地图视图模式，并清空当前选中标记。
   * 修改 data.nearbyViewMode 与 data.selectedNearbyMapPoint。
   */
  toggleNearbyView() {
    this.setData({
      nearbyViewMode: this.data.nearbyViewMode === 'list' ? 'map' : 'list',
      selectedNearbyMapPoint: null
    });
  },

  /**
   * 地图标记点击：展示对应附近点的浮层信息卡。
   * markerId 从 1 开始（buildNearbyMapState 中 id=index+1），故 index=markerId-1。
   * 修改 data.selectedNearbyMapPoint。
   * @param {Object} e - 地图 markertap 事件，e.detail.markerId 为标记 id。
   */
  onNearbyMarkerTap(e) {
    const index = Number(e.detail.markerId) - 1;
    const point = this.data.nearbyObservationPoints[index];
    if (!point) return;
    this.setData({ selectedNearbyMapPoint: { ...point, index } });
  },

  /**
   * 地图视野变化：用户拖动或缩放后，以地图中心为基准重新拉取附近点。
   * 关键 WHY：
   * - 只在 map 模式 + end 事件 + drag/scale 触发时响应，避免手势过程中频繁请求。
   * - 450ms 防抖：拖动时连续触发 regionchange，避免每次都打云端。
   * - fitMapPoints=false：拖动后保留用户当前视野，不强制 includePoints 缩回。
   * - 优先使用事件自带的 centerLocation；缺失时回退到 createMapContext.getCenterLocation。
   */
  onNearbyMapRegionChange(e) {
    const eventType = e.type === 'regionchange' ? e.detail?.type : e.type;
    const causedBy = e.causedBy || e.detail?.causedBy;
    if (this.data.nearbyViewMode !== 'map' || eventType !== 'end' || !['drag', 'scale'].includes(causedBy)) return;
    clearTimeout(this._nearbyMapSearchTimer);
    this._nearbyMapSearchTimer = setTimeout(() => {
      const centerLocation = e.detail?.centerLocation;
      if (Number.isFinite(Number(centerLocation?.latitude)) && Number.isFinite(Number(centerLocation?.longitude))) {
        this.updateNearbyObservationPoints(centerLocation.latitude, centerLocation.longitude, '地图中心', 'GCJ-02', false);
        return;
      }
      const mapContext = tt.createMapContext('nearbyMap', this);
      mapContext.getCenterLocation({
        success: ({ latitude, longitude }) => {
          if (!Number.isFinite(Number(latitude)) || !Number.isFinite(Number(longitude))) return;
          this.updateNearbyObservationPoints(latitude, longitude, '地图中心', 'GCJ-02', false);
        },
        fail: error => console.error('获取地图中心位置失败:', error)
      });
    }, 450);
  },

  /**
   * 点击附近观测点后，切换为该点并查询实时云海预测
   */
  onNearbyPointTap(e) {
    const index = e.currentTarget.dataset.index;
    const point = this.data.nearbyObservationPoints[index];
    if (!point) return;

    this.openNearbyPoint(point);
  },

  /**
   * 地图浮层中“去这里”按钮：与 onNearbyPointTap 等价，但 index 来自 dataset 且可能为字符串，需 Number 转换。
   */
  onNearbyMapPointOpen(e) {
    const index = Number(e.currentTarget.dataset.index);
    const point = this.data.nearbyObservationPoints[index];
    if (!point) return;
    this.openNearbyPoint(point);
  },

  /** 新接口只提供已收录观测点的预报。 */
  onNearbyMapCenterSelect() {
    tt.showToast({ title: '请点击地图上的观测点', icon: 'none' });
  },

  /** 选定地点后展示其预测结果，保留附近输入和滚动位置供返回时恢复。 */
  openPointPredictionView(locationPatch) {
    this._nearbySearchText = this.data.realtimeSearchText;
    clearTimeout(this._nearbyMapSearchTimer);
    this.resetPresetSearch();
    if (typeof tt !== 'undefined' && tt.hideKeyboard) tt.hideKeyboard();
    this.setData({
      ...locationPatch,
      activeFeature: 'nearby',
      showPointPrediction: true,
      locating: false,
      loading: true,
      prediction: null,
      errorMessage: '',
      forecastExpanded: false
    }, () => this.scrollPageToTop());
  },

  /** 只记录附近列表 / 地图的阅读位置，结果内滚动不覆盖返回位置。 */
  onPageScroll(e) {
    if (this.data.activeFeature === 'nearby' && !this.data.showPointPrediction) {
      this._nearbyScrollTop = e.scrollTop;
    }
  },

  /** 返回原来的附近列表 / 地图，不重新定位；丢弃已离开的地点的迟到预测响应。 */
  returnToNearby() {
    this._pointForecast = null;
    clearTimeout(this._todayHeadlineTimer);
    this._cloudLayerModel = null;
    this._trendSheetModel = null;
    clearTimeout(this._trendSheetRetryTimer);
    this._tiandiCloudChartSerial = (this._tiandiCloudChartSerial || 0) + 1;
    clearTimeout(this._tiandiCloudDrawTimer);
    clearTimeout(this._cloudLayerRetryTimer);
    const scrollTop = this._nearbyScrollTop || 0;
    this._realtimePredictionRequestSerial = (this._realtimePredictionRequestSerial || 0) + 1;
    this._tiandiLayerSerial = (this._tiandiLayerSerial || 0) + 1;
    this._realtimeHourlyRequestSerial = (this._realtimeHourlyRequestSerial || 0) + 1;
    this.resetPresetSearch();
    this.setData({
      activeFeature: 'nearby',
      showPointPrediction: false,
      realtimeSearchText: this._nearbySearchText || '',
      forecastExpanded: false,
      showKnowledgeModal: false,
      showTrendSheet: false, trendSheet: null,
      prediction: null,
      loading: false,
      errorMessage: ''
    }, () => {
      if (typeof tt !== 'undefined' && typeof tt.pageScrollTo === 'function') {
        tt.pageScrollTo({ scrollTop, duration: 0 });
      }
    });
  },

  /**
   * 将页面滚动到顶部。在切换观测点后调用，让用户从判断页顶部开始浏览。
   * 兼容低版本无 pageScrollTo 的环境。
   */
  scrollPageToTop() {
    if (typeof tt === 'undefined' || typeof tt.pageScrollTo !== 'function') return;
    tt.pageScrollTo({ scrollTop: 0, duration: 0 });
  },

  /**
   * 上报观测点查看计数（incrementObservationPointView）。
   * 失败仅打 warn 不抛错，避免影响主预测流程；pointId 缺失或无云函数时直接 resolve。
   * @param {Object} point - 观测点对象，必须含 pointId。
   * @returns {Promise<void>}
   */
  trackNearbyPointView(point) {
    if (!cloud.configured || !point?.pointId || typeof tt === 'undefined' || !cloud?.callFunction) return Promise.resolve()
    return cloud.callFunction({
      name: 'yunhaiPointManager',
      data: {
        type: 'incrementObservationPointView',
        data: { pointId: point.pointId }
      }
    }).then(res => {
      if (!res.result?.success) throw new Error(res.result?.errMsg || '地点查看计数失败')
    }).catch(error => {
      console.warn('地点查看计数失败:', error)
    })
  },

  /**
   * 切换到所选附近观测点：重置搜索状态、自增 _locationRequestSerial 使在途定位作废、
   * 上报查看计数、把点位信息写入 realtimeLocation 并触发主预测。
   * 关键 WHY：
   * - coordSys 缺失时沿用预设点默认坐标系 WGS84。
   * - curatedAltitude=point.altitude：人工标定的海拔，用于展示观景高度。
   * - realtimePositionMeta=null：切换到预设点时没有设备 GPS 数据，主预测用 curatedAltitude 即可。
   * - positionMeta=null 同时 _locationRequestSerial 自增：让此前 getCurrentLocation 的回调失效，
   *   避免定位回来后又把当前点覆盖回“当前位置”。
   * 修改 data.activeFeature / realtimeLat / realtimeLon / realtimeLocation / realtimeSearchText 等。
   * @param {Object} point - 选中的附近观测点。
   */
  openNearbyPoint(point) {
    const coordSys = point.coordSys || 'WGS84';
    this._locationRequestSerial = (this._locationRequestSerial || 0) + 1;

    this.trackNearbyPointView(point);

    this.openPointPredictionView({
      realtimeLat: point.latitude,
      realtimeLon: point.longitude,
      realtimePositionMeta: null,
      realtimeLocation: {
        pointId: point.pointId,
        name: point.name,
        latitude: point.latitude,
        longitude: point.longitude,
        altitude: point.altitude,
        curatedAltitude: point.altitude,
        coordSys,
        ...(point.accessNotice ? { accessNotice: point.accessNotice } : {})
      },
      realtimeSearchText: point.name
    });

    this.fetchRealtimePredictionByCoords(point.latitude, point.longitude, point.altitude || null, point.name, null, coordSys, point.pointId);
  },

  onCloudLayerHourTap(e) {
    const index = Number(e.currentTarget.dataset.index);
    if (!Number.isInteger(index) || !this._cloudLayerModel) return;
    const selection = selectCloudLayerHour(this._cloudLayerModel, index);
    if (!selection) return;
    this.setData({ selectedCloudLayer: selection, cloudLayerSelectedIndex: index,
      cloudLayerCursorLeft: (index + 0.5) * CLOUD_LAYER_COLUMN_WIDTH_PX });
  },

  onCloudLayerScroll(e) {
    this._cloudLayerScrollLeft = e.detail.scrollLeft;
  },

  onCloudTypeChange(e) {
    const key = e.currentTarget.dataset.key;
    if (!CLOUD_TYPES.some(type => type.key === key) || key === this.data.cloudLayerSelection) return;
    const previous = this._cloudLayerModel;
    if (!previous) return;
    const model = buildCloudLayerProfile(this.data.hourlyTableData, {
      weatherMode: this.data.weatherMode, selectedLayers: [key],
      viewpointElevationM: previous.viewpointElevationM,
      selectedTime: previous.profiles[this.data.cloudLayerSelectedIndex]?.time
    });
    model.view.scrollLeft = this._cloudLayerScrollLeft ?? previous.view.scrollLeft;
    this._cloudLayerModel = model;
    clearTimeout(this._cloudLayerRetryTimer);
    this.setData({ cloudLayerSelection: key, cloudLayerView: model.view,
      selectedCloudLayer: model.view.selection, cloudLayerSelectedIndex: model.view.selectedIndex,
      cloudLayerCursorLeft: model.view.cursorLeft, cloudLayerRenderError: false
    }, () => this.drawCloudLayerChart(0, model));
  },

  drawCloudLayerChart(retryCount = 0, model = this._cloudLayerModel) {
    if (!model?.hasData || model !== this._cloudLayerModel || this._cloudLayerVisible === false || !tt.createSelectorQuery) return;
    const query = tt.createSelectorQuery();
    const scoped = typeof query.in === 'function' ? query.in(this) : query;
    scoped.selectAll('.cloud-layer-chunk').fields({ node: true, size: true }).exec(result => {
      if (model !== this._cloudLayerModel || this._cloudLayerVisible === false) return;
      const canvases = result[0] || [];
      if (canvases.length !== model.chunks.length || canvases.some(item => !item.node)) {
        if (retryCount < 3) {
          clearTimeout(this._cloudLayerRetryTimer);
          this._cloudLayerRetryTimer = setTimeout(() => this.drawCloudLayerChart(retryCount + 1, model), 100);
        } else this.setData({ cloudLayerRenderError: true });
        return;
      }
      const info = tt.getWindowInfo?.() || tt.getSystemInfoSync();
      try {
        canvases.forEach((item, index) => drawCloudLayerChunk(item.node, model, model.chunks[index], info.pixelRatio));
      } catch (error) {
        this.setData({ cloudLayerRenderError: true });
        console.warn('云层剖面绘制暂不可用:', error);
      }
    });
  },

  // 显示云海百科
  /** 打开云海百科弹窗（云海形成原理科普）。修改 data.showKnowledgeModal=true。 */
  showKnowledgeInfo() {
    this.setData({ showKnowledgeModal: true });
  },

  // 阻止事件冒泡（用于弹窗内容区域）
  /** 空函数占位，绑定在弹窗内容区域 catchtap 上以阻止事件冒泡到遮罩层关闭。 */
  stopPropagation() {
    // 空函数，仅用于阻止事件冒泡
  },

  /**
   * 打开地点申请表。搜索无结果入口会自动带入当前关键词，“我的”入口保持空表单。
   * @param {Object} e - e.currentTarget.dataset.source 为 search 或 more。
   */
  openLocationRequest(e = {}) {
    const source = e.currentTarget?.dataset?.source === 'search' ? 'search' : 'more';
    const placeName = source === 'search'
      ? String(this.data.presetSearchQuery || this.data.realtimeSearchText || '').trim()
      : '';
    this.safeSetData({
      showLocationRequestModal: true,
      locationRequestProvinceCity: '',
      locationRequestPlaceName: placeName,
      locationRequestSource: source,
      locationRequestSubmitting: false,
      locationRequestError: ''
    });
  },

  /** 提交过程中禁止关闭，避免用户误以为正在写入的申请已取消。 */
  hideLocationRequestModal() {
    if (this.data.locationRequestSubmitting) return;
    this.safeSetData({
      showLocationRequestModal: false,
      locationRequestProvinceCity: '',
      locationRequestPlaceName: '',
      locationRequestSource: '',
      locationRequestError: ''
    });
  },

  onLocationRequestProvinceCityInput(e) {
    this.safeSetData({ locationRequestProvinceCity: e.detail.value, locationRequestError: '' });
  },

  onLocationRequestPlaceNameInput(e) {
    this.safeSetData({ locationRequestPlaceName: e.detail.value, locationRequestError: '' });
  },

  /**
   * 将地点申请交给 yunhaiPointManager。客户端校验用于即时反馈，服务端仍会再次校验并负责幂等落库。
   */
  async submitLocationRequest() {
    if (this._locationRequestSubmitting || this.data.locationRequestSubmitting) return;
    const provinceCity = String(this.data.locationRequestProvinceCity || '').trim();
    const placeName = String(this.data.locationRequestPlaceName || '').trim();
    if (!provinceCity || !placeName) {
      this.safeSetData({ locationRequestError: '请填写省市和地点/景区名' });
      return;
    }
    if (provinceCity.length > 40 || placeName.length > 60) {
      this.safeSetData({ locationRequestError: '省市或地点名称过长，请精简后再提交' });
      return;
    }

    this._locationRequestSubmitting = true;
    const requestSerial = (this._locationRequestSerial || 0) + 1;
    this._locationRequestSerial = requestSerial;
    this.safeSetData({ locationRequestSubmitting: true, locationRequestError: '' });
    try {
      const response = await cloud.callFunction({
        name: 'yunhaiPointManager',
        data: {
          type: 'submitLocationRequest',
          data: {
            provinceCity,
            placeName,
            source: this.data.locationRequestSource || 'unknown'
          }
        }
      });
      if (requestSerial !== this._locationRequestSerial) return;
      if (!response.result?.success) throw new Error(response.result?.errMsg || '提交失败');
      const duplicate = response.result.data?.duplicate === true;
      this.safeSetData({
        showLocationRequestModal: false,
        locationRequestProvinceCity: '',
        locationRequestPlaceName: '',
        locationRequestSource: '',
        locationRequestSubmitting: false,
        locationRequestError: ''
      });
      tt.showToast({ title: duplicate ? '该地点已申请过' : '申请已提交', icon: 'success' });
    } catch (error) {
      if (requestSerial !== this._locationRequestSerial) return;
      console.error('提交地点申请失败:', error);
      this.safeSetData({
        locationRequestSubmitting: false,
        locationRequestError: error.message || '提交失败，请稍后重试'
      });
    } finally {
      if (requestSerial === this._locationRequestSerial) this._locationRequestSubmitting = false;
    }
  },

  // 页面分享
  /**
   * 生成分享标题：若已有观测点与预测，则展示“点位名 云海概率X%”，否则用通用标题。
   * 让分享卡片在朋友圈 / 群里更吸引人点击。
   * @returns {string} 分享标题。
   */
  getShareTitle() {
    const location = this.data.realtimeLocation;
    const prediction = this.data.prediction;
    return location && prediction
      ? `${location.name}云海概率${prediction.probability}%`
      : '云海预测小程序';
  },

  /** 分享给朋友，仅携带普通页面路径，不依赖会员状态查询。 */
  onShareAppMessage() {
    return {
      title: this.getShareTitle(),
      path: '/pages/prediction/index'
    };
  },



  // =============================================
  // 更多应用页面方法
  // =============================================

  // 跳转到火烧云预报小程序
  /**
   * 跳转到火烧云预报小程序。
   * 失败时仅 toast 提示，不阻塞当前页面流程。
   */
  openFireCloudApp() {
    tt.navigateToMiniProgram({
      appId: config.fireCloudAppId,
      path: '',
      success: (res) => {
        console.log('跳转火烧云预报小程序成功');
      },
      fail: (err) => {
        console.error('跳转火烧云预报小程序失败:', err);
        tt.showToast({
          title: '跳转失败，请稍后重试',
          icon: 'none'
        });
      }
    });
  },

  // 广告事件监听
  /** 原生模板广告加载成功回调，仅记录日志。 */
  adLoad() {
    console.log('原生模板广告加载成功');
  },

  /** 原生模板广告加载失败回调，记录错误日志便于排查广告位配置。 */
  adError(err) {
    console.error('原生模板广告加载失败', err);
  },

  /** 原生模板广告关闭回调。 */
  adClose() {
    console.log('原生模板广告关闭');
  },

  // =============================================
  // 实时云海页面方法
  // =============================================

  // =============================================
  // 实时云海页面位置获取方法
  // =============================================

  /**
   * 获取当前位置
   *
   * 业务流程：
   * - 自增 _locationRequestSerial 让历史在途请求作废，避免定位回调覆盖新切换的点位。
   * - 调用 tt.getLocation 拿到 GCJ-02 经纬度与 GPS 海拔 / 精度，写入 realtimePositionMeta 与 nearby 原点。
   * - 固定显示“当前位置”，触发 updateNearbyObservationPoints 找附近真实观测点。
   * - 失败时按 errMsg 区分授权拒绝（弹窗引导去设置）与其他错误（toast），保证用户能手动输入。
   * 修改 data.activeFeature='nearby' / locating / realtimeLat / realtimeLon / realtimePositionMeta /
   * realtimeLocation / nearbyOriginLat / nearbyOriginLon / nearbyOriginCoordSys。
   */
  /**
   * 获取当前位置
   */
  getCurrentLocation(event = {}) {
    const userInitiated = Boolean(event.currentTarget);
    this.resetPresetSearch();
    const requestSerial = (this._locationRequestSerial || 0) + 1;
    this._locationRequestSerial = requestSerial;
    this.setData({ activeFeature: 'nearby', showPointPrediction: false, locating: true, errorMessage: '' });

    tt.getLocation({
      type: 'gcj02',
      success: (res) => {
        if (requestSerial !== this._locationRequestSerial) return;
        const { latitude, longitude, altitude, verticalAccuracy, horizontalAccuracy = res.accuracy } = res;
        const positionMeta = {
          gpsAltitude: Number.isFinite(Number(altitude)) ? Number(altitude) : null,
          gpsVerticalAccuracy: Number(verticalAccuracy) > 0 ? Number(verticalAccuracy) : null,
          horizontalAccuracy: Number(horizontalAccuracy) > 0 ? Number(horizontalAccuracy) : null
        };
        this.setData({
          realtimeLat: latitude,
          realtimeLon: longitude,
          realtimePositionMeta: positionMeta,
          realtimeLocation: { name: '当前位置', latitude, longitude, coordSys: 'GCJ-02' },
          ...(this.data.showPresetSearch ? {} : { realtimeSearchText: '当前位置' }),
          nearbyOriginLat: latitude,
          nearbyOriginLon: longitude,
          nearbyOriginCoordSys: 'GCJ-02',
          nearbySourceLocationName: '当前位置',
          locating: false
        });
        this.updateNearbyObservationPoints(latitude, longitude, '当前位置');
      },
      fail: (err) => {
        if (requestSerial !== this._locationRequestSerial) return;
        console.error('获取位置失败:', err);
        this.setData({ locating: false, loading: false });
        const locationErrorMessage = String(err?.errMsg || '');
        // 自动定位失败时保留页面内的搜索/重试入口，不用弹层或 Toast 打断用户。
        // 只有用户主动点击定位按钮后，才展示权限引导或失败提示。
        if (userInitiated && (locationErrorMessage.includes('auth deny') || locationErrorMessage.includes('authorize'))) {
          tt.showModal({
            title: '位置权限提示',
            content: '需要获取您的位置才能提供云海预测服务，请在设置中开启位置权限，或手动输入地点',
            confirmText: '去设置',
            confirmColor: theme.primary,
            cancelText: '手动输入',
            success: (modalRes) => {
              if (modalRes.confirm) {
                tt.openSetting();
              }
            }
          });
        } else if (userInitiated) {
          tt.showToast({ title: '获取位置失败，请手动输入', icon: 'none' });
        }
      }
    });
  },

  /**
   * 后台补充设备 GPS 高度；只用于后续刷新，不阻塞首次预测。
   *
   * 关键 WHY：
   * - 在 originLat/originLon 与当前 realtimeLat/Lon 偏差 > 0.0001 时直接返回，
   *   避免用户已切换到其他点时旧定位回来把 GPS 海拔错配到新点上。
   * - 仅在 altitude 有效且 verticalAccuracy>0 时写入，过滤掉无效 GPS 数据。
   */
  captureDeviceAltitude(originLat, originLon) {
    tt.getLocation({
      type: 'gcj02',
      altitude: true,
      success: (res) => {
        if (Math.abs(Number(this.data.realtimeLat) - Number(originLat)) > 0.0001 ||
            Math.abs(Number(this.data.realtimeLon) - Number(originLon)) > 0.0001) return;
        const gpsAltitude = Number(res.altitude);
        const gpsVerticalAccuracy = Number(res.verticalAccuracy);
        if (!Number.isFinite(gpsAltitude) || gpsVerticalAccuracy <= 0) return;
        this.setData({
          realtimePositionMeta: {
            gpsAltitude,
            gpsVerticalAccuracy,
            horizontalAccuracy: Number(res.horizontalAccuracy) > 0 ? Number(res.horizontalAccuracy) : null
          }
        });
      },
      fail: () => {}
    });
  },

  /** 观测点预报由小程序直接请求天地接口。 */
  async fetchRealtimePredictionByCoords(lat, lon, altitude = null, locationName = '当前位置', positionMeta = null, coordSys = null, pointId = null) {
    const requestSerial = (this._realtimePredictionRequestSerial || 0) + 1;
    this._realtimePredictionRequestSerial = requestSerial;
    this._tiandiLayerSerial = (this._tiandiLayerSerial || 0) + 1;
    this._tiandiCloudChartSerial = (this._tiandiCloudChartSerial || 0) + 1;
    clearTimeout(this._tiandiCloudDrawTimer);
    this._tiandiCloudCanvasModel = null;
    this._tiandiCloudRecords = [];
    this._pointForecast = null;
    const source = this.data.weatherMode || 'gfs';
    this.setData({ loading: true, errorMessage: '', prediction: null, tiandiView: null, forecastExpanded: false,
      tiandiLayer: null, tiandiLayerError: '', tiandiLayerLoading: false, tiandiLayerIndex: 0,
      tiandiCloudChart: null, tiandiCloudChartLoading: false, tiandiCloudChartError: '', tiandiCloudChartCount: 0, tiandiCloudChartFailed: 0,
      hourlyPredictionData: [], hourlyTableData: [] });
    let stage = 'token';
    try {
      if (!pointId) throw new Error('该接口仅支持已收录的观测点，请在列表或地图选择地点');
      const app = typeof getApp === 'function' ? getApp() : null;
      const token = await app?.tiandiTokenStore?.get();
      stage = 'request';
      const result = await fetchPointForecast(options => tt.request(options), { pointId, source, token });
      if (requestSerial !== this._realtimePredictionRequestSerial) return;
      stage = 'parse';
      this._pointForecast = result;
      this._pointForecastElevation = typeof altitude === 'number' && Number.isFinite(altitude)
        ? altitude : this.data.realtimeLocation?.altitude;
      this.refreshTodayHeadline();
    } catch (error) {
      if (requestSerial !== this._realtimePredictionRequestSerial) return;
      const detail = String(error?.message || error?.errMsg || '');
      const status = detail.match(/接口请求失败（(\d{3})）/)?.[1];
      const message = /仅支持已收录/.test(detail) ? detail
        : /读取云端地点配置失败|云数据库无读取权限/.test(detail) ? detail
        : /Token 不可用/.test(detail) ? '预报接口令牌不可用，请检查天地接口 Token'
        : status === '401' || status === '403' ? `预报接口鉴权失败（HTTP ${status}）`
        : status === '404' ? '该地点或数据源暂无预报（HTTP 404）'
        : status ? `预报服务返回 HTTP ${status}，请稍后重试`
        : /domain|合法域名/i.test(detail) ? '预报接口域名未通过抖音校验，请检查 request 合法域名'
        : /ssl|certificate|证书/i.test(detail) ? '预报接口 HTTPS 证书校验失败'
        : /timeout|超时/i.test(detail) ? '预报请求超时，请稍后重试'
        : /返回数据异常/.test(detail) ? '预报接口返回格式异常'
        : stage === 'parse' ? '预报数据解析失败，请反馈地点和数据源'
        : stage === 'token' ? '读取预报接口配置失败，请稍后重试'
        : '预报网络请求失败，请检查网络后重试';
      console.warn('预报请求失败:', { stage, status: status || '', category: message });
      reportRumError('tiandi_forecast_failure', { code: status ? `http_${status}` : stage });
      this.setData({ errorMessage: message, loading: false });
    }
  },

  renderPointForecast() {
    const result = this._pointForecast;
    const view = buildTiandiForecastView(result);
    this._tiandiCloudRecords = view.hours.map(hour => cloudRecordFromForecast(hour, this._pointForecastElevation));
    const hourlyPredictionData = view.hours.map(hour => ({
      dataTime: hour.time, dataDate: hour.date, hour: Number(hour.hour.slice(0, 2)), probability: hour.cloudsea
    }));
    this._trendSheetModel = null;
    this._tiandiCloudCanvasModel = null;
    this.safeSetData({
      prediction: { isTiandi: true }, tiandiView: view, hourlyPredictionData,
      tiandiCloudChart: null, tiandiCloudChartCount: 0, showTrendSheet: false, trendSheet: null,
      lastUpdateTime: view.updatedAt, loading: false
    }, () => {
      if (result === this._pointForecast) this.loadTiandiCloudChart();
    });
  },

  /** 低云数据已随预报一次返回，直接生成全部逐小时曲线。 */
  loadTiandiCloudChart() {
    const hours = this.data.tiandiView?.hours || [];
    if (!hours.length) return;
    const model = buildTiandiCloudChart(hours, this._tiandiCloudRecords || []);
    this._tiandiCloudCanvasModel = model;
    this.setData({ tiandiCloudChart: model.view, tiandiCloudChartCount: hours.length,
      tiandiCloudChartLoading: false, tiandiCloudChartFailed: 0, tiandiCloudChartError: ''
    }, () => this.scheduleTiandiCloudDraw(model));
  },

  retryTiandiCloudChart() { this.loadTiandiCloudChart(); },
  onTiandiCloudHourTap(event) {
    const index = Number(event.currentTarget.dataset.index);
    const count = this.data.tiandiCloudChartCount;
    if (!Number.isInteger(index) || index < 0 || index >= count) return;
    const model = buildTiandiCloudChart(this.data.tiandiView.hours.slice(0, count), this._tiandiCloudRecords || [], index);
    this._tiandiCloudCanvasModel = model;
    this.setData({ tiandiCloudChart: model.view }, () => this.scheduleTiandiCloudDraw(model));
  },

  scheduleTiandiCloudDraw(model, retry = 0) {
    clearTimeout(this._tiandiCloudDrawTimer);
    if (!tt.createSelectorQuery || model !== this._tiandiCloudCanvasModel || this._cloudLayerVisible === false || this.data.showTrendSheet) return;
    this._tiandiCloudDrawTimer = setTimeout(() => {
      if (model !== this._tiandiCloudCanvasModel || this._cloudLayerVisible === false || this.data.showTrendSheet) return;
      const query = tt.createSelectorQuery();
      const scoped = typeof query.in === 'function' ? query.in(this) : query;
      scoped.selectAll('.tiandi-cloud-canvas').fields({ node: true, size: true }).exec(result => {
        if (model !== this._tiandiCloudCanvasModel || this._cloudLayerVisible === false || this.data.showTrendSheet) return;
        const canvases = result[0] || [];
        if (canvases.length !== model.chunks.length || canvases.some(canvas => !canvas.node)) {
          if (retry < 3) this.scheduleTiandiCloudDraw(model, retry + 1);
          else this.setData({ tiandiCloudChartError: '云层图暂时无法显示，请重试' });
          return;
        }
        try {
          const info = tt.getWindowInfo?.() || tt.getSystemInfoSync();
          canvases.forEach((canvas, index) => drawTiandiCloudChunk(canvas.node, model, model.chunks[index], info.pixelRatio));
        } catch (error) {
          console.warn('云层图绘制失败:', error?.message || 'unknown');
          this.setData({ tiandiCloudChartError: '云层图暂时无法显示，请重试' });
        }
      });
    }, retry ? 100 : 80);
  },

  /**
   * 实时云海搜索输入
   *
   * 关键 WHY：
   * - resetPresetSearch 先清空旧结果与 loading，避免显示历史数据。
   * - PRESET_SEARCH_DELAY_MS=300ms 防抖：用户连续输入时合并云端请求。
   * - 空查询只重置状态不发请求。
   * 修改 data.realtimeSearchText / showPresetSearch / presetSearchLoading。
   */
  onRealtimeSearchInput(e) {
    const text = e.detail.value;
    const query = text.trim();
    this.cancelPendingLocationForManualSearch();
    this.resetPresetSearch();
    this.setData({ realtimeSearchText: text, showPresetSearch: true, presetSearchLoading: Boolean(query) });
    if (query) {
      this._presetSearchTimer = setTimeout(() => this.searchPresetObservationPoints(), PRESET_SEARCH_DELAY_MS);
    }
  },

  /**
   * 实时云海搜索框聚焦（清空内容）
   * 已在搜索状态时不重复触发，避免清掉用户正在输入的文本。
   */
  onRealtimeSearchFocus() {
    if (this.data.showPresetSearch) return;
    this.cancelPendingLocationForManualSearch();
    this.resetPresetSearch();
    this.setData({ realtimeSearchText: '', showPresetSearch: true });
  },

  /**
   * 手动搜索不依赖定位。用户开始搜索后让在途定位回调失效，并收起可能仍在显示的定位 Toast。
   */
  cancelPendingLocationForManualSearch() {
    if (this.data.locating) {
      this._locationRequestSerial = (this._locationRequestSerial || 0) + 1;
      this.safeSetData({ locating: false, loading: false });
    }
    if (tt.hideToast) tt.hideToast();
  },

  /**
   * 清空实时云海搜索
   * 重置搜索状态并保留搜索面板打开，让用户能继续输入新关键词。
   */
  onClearRealtimeSearch() {
    this.resetPresetSearch();
    this.setData({ realtimeSearchText: '', showPresetSearch: true });
  },

  /**
   * 重置预设搜索状态：清防抖定时器、自增 _presetSearchRequestSerial 使在途请求作废、
   * 清空结果与 loading / error / query / total。
   * 关键 WHY：自增串行号让已排队的旧关键词搜索在新输入后失效。
   */
  resetPresetSearch() {
    this._allPresetSearchResults = [];
    clearTimeout(this._presetSearchTimer);
    this._presetSearchTimer = null;
    this._presetSearchRequestSerial = (this._presetSearchRequestSerial || 0) + 1;
    this.safeSetData({
      showPresetSearch: false,
      presetSearchResults: [],
      presetSearchLoading: false,
      presetSearchError: '',
      presetSearchQuery: '',
      presetSearchTotal: 0
    });
  },

  /** 关闭预设搜索面板：重置状态、把搜索框还原为当前点位名、收起键盘。 */
  onClosePresetSearch() {
    this.resetPresetSearch();
    this.setData({ realtimeSearchText: this.data.realtimeLocation?.name || '' });
    if (tt.hideKeyboard) tt.hideKeyboard();
  },

  /** 软键盘确认按钮：等价于立即触发一次搜索（不做防抖）。 */
  onRealtimeSearchConfirm() {
    return this.searchPresetObservationPoints();
  },

  /**
   * 从当前前台入口刷新过的本地缓存中搜索预设观测点。
   * 关键 WHY：
   * - 自增 _presetSearchRequestSerial 过滤过期响应，避免快速输入时旧结果覆盖新结果。
   * - 空查询直接返回，不发请求（避免空字符串触发全量搜索）。
   * 修改 data.presetSearchResults / presetSearchTotal / presetSearchLoading / presetSearchError。
   */
  async searchPresetObservationPoints() {
    clearTimeout(this._presetSearchTimer);
    this._presetSearchTimer = null;
    const query = this.data.realtimeSearchText.trim();
    const requestSerial = (this._presetSearchRequestSerial || 0) + 1;
    this._presetSearchRequestSerial = requestSerial;
    this._allPresetSearchResults = [];
    this.setData({
      showPresetSearch: true,
      presetSearchQuery: query,
      presetSearchLoading: Boolean(query),
      presetSearchResults: [],
      presetSearchTotal: 0,
      presetSearchError: ''
    });
    if (!query) return;
    let timeoutTimer;
    let timedOut = false;
    try {
      const allPoints = await Promise.race([
        this.getCachedObservationPoints(),
        new Promise((resolve, reject) => {
          timeoutTimer = setTimeout(() => {
            timedOut = true;
            reject(new Error('PRESET_SEARCH_TIMEOUT'));
          }, PRESET_SEARCH_TIMEOUT_MS);
        })
      ]);
      if (requestSerial !== this._presetSearchRequestSerial) return;
      const { points, total } = searchPoints(allPoints, query, allPoints.length);
      this._allPresetSearchResults = points;
      this.setData({ presetSearchResults: points.slice(0, PRESET_SEARCH_BATCH), presetSearchTotal: total, presetSearchLoading: false });
    } catch (error) {
      if (requestSerial !== this._presetSearchRequestSerial) return;
      this.setData({
        presetSearchResults: [],
        presetSearchTotal: 0,
        presetSearchLoading: false,
        presetSearchError: timedOut ? '搜索超时，请重试' : observationPointErrorMessage(error, '地点搜索失败，请重试')
      });
    } finally {
      clearTimeout(timeoutTimer);
    }
  },

  loadMorePresetSearchResults() {
    const points = this._allPresetSearchResults || [];
    if (this.data.presetSearchResults.length >= points.length) return;
    this.setData({ presetSearchResults: points.slice(0, this.data.presetSearchResults.length + PRESET_SEARCH_BATCH) });
  },

  /** 搜索结果点击：按 pointId 找到对应点并走 openNearbyPoint 流程切换为主预测。 */
  onPresetSearchResultTap(e) {
    const point = this.data.presetSearchResults.find(item => item.pointId === e.currentTarget.dataset.pointId);
    if (point) this.openNearbyPoint(point);
  },

  /**
   * 重试实时云海定位
   * - 若已有位置：直接重新发起主预测（fetchRealtimePredictionByCoords），保留 curatedAltitude / pointId 等上下文。
   * - 无位置：走 getCurrentLocation 完整流程。
   * 用于网络异常或服务暂不可用后的用户主动重试。
   */
  retryRealtimeLocation() {
    if (this.data.realtimeLat && this.data.realtimeLon) {
      this.fetchRealtimePredictionByCoords(
        this.data.realtimeLat,
        this.data.realtimeLon,
        this.data.realtimeLocation?.pointId ? this.data.realtimeLocation?.curatedAltitude || null : null,
        this.data.realtimeLocation?.name || '当前位置',
        this.data.realtimePositionMeta,
        this.data.realtimeLocation?.coordSys || 'GCJ-02',
        this.data.realtimeLocation?.pointId || null
      );
    } else {
      this.getCurrentLocation();
    }
  }
});
