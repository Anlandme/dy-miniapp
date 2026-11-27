const {
  DEFAULT_TOTAL,
  PAGE_LIMIT,
  callAdminOrders,
  getErrorCode,
  assertArrayData,
  normalizeOrder,
  normalizeSummary
} = require('../../utils/adminOrders')

Page({
  data: {
    date: '',
    orders: [],
    summary: DEFAULT_TOTAL,
    cursor: '',
    hasMore: false,
    ordersLoaded: false,
    ordersLoading: false,
    ordersLoadingMore: false,
    ordersError: '',
    ordersForbidden: false,
    ordersStale: false
  },

  onLoad(options = {}) {
    this._unloaded = false
    let date = ''
    try {
      date = decodeURIComponent(options.date || '').trim()
    } catch (error) {
      date = ''
    }
    this.safeSetData({ date })
    if (typeof tt !== 'undefined' && tt.setNavigationBarTitle) tt.setNavigationBarTitle({ title: `${date || '订单'}明细` })
    return this.loadBillOrders({ reset: true })
  },

  onUnload() {
    this._unloaded = true
    this._billOrdersSerial = (this._billOrdersSerial || 0) + 1
  },

  async onPullDownRefresh() {
    try {
      await this.refreshBillOrders()
    } finally {
      if (!this._unloaded && tt && tt.stopPullDownRefresh) tt.stopPullDownRefresh()
    }
  },

  onReachBottom() {
    return this.loadMoreBillOrders()
  },

  safeSetData(update) {
    if (!this._unloaded) this.setData(update)
  },

  refreshBillOrders() {
    return this.loadBillOrders({ reset: true })
  },

  loadMoreBillOrders() {
    if (!this.data.hasMore || this.data.ordersLoadingMore) return
    return this.loadBillOrders({ append: true })
  },

  async loadBillOrders({ reset = false, append = false } = {}) {
    if (this.data.ordersLoading || this.data.ordersLoadingMore) {
      if (this._billOrdersPromise) return this._billOrdersPromise
      return
    }
    if (!this.data.date) {
      this._lastBillOrdersFailure = { append: false }
      this.safeSetData({
        ordersLoaded: true,
        ordersLoading: false,
        ordersLoadingMore: false,
        ordersError: '缺少或无法识别账单日期。'
      })
      return
    }
    const requestSerial = (this._billOrdersSerial || 0) + 1
    this._billOrdersSerial = requestSerial
    const cursor = append ? this.data.cursor : ''
    this.safeSetData({
      ordersLoading: !append,
      ordersLoadingMore: append,
      ordersError: '',
      ordersForbidden: false,
      ordersStale: false
    })
    this._billOrdersPromise = callAdminOrders('getBillOrders', {
      date: this.data.date,
      cursor,
      limit: PAGE_LIMIT
    })
      .then(data => {
        if (requestSerial !== this._billOrdersSerial) return null
        assertArrayData(data, 'orders', '订单明细响应异常')
        const incoming = data.orders.map(normalizeOrder)
        const previous = append ? this.data.orders : []
        const existing = new Set(previous.map(order => order.outTradeNo))
        this._lastBillOrdersFailure = null
        this.safeSetData({
          orders: previous.concat(incoming.filter(order => !existing.has(order.outTradeNo))),
          summary: normalizeSummary(data.summary),
          cursor: data.nextCursor || '',
          hasMore: !!data.nextCursor,
          ordersLoaded: true,
          ordersLoading: false,
          ordersLoadingMore: false,
          ordersError: '',
          ordersForbidden: false,
          ordersStale: false
        })
        return data
      })
      .catch(error => {
        if (requestSerial !== this._billOrdersSerial) return null
        const forbidden = getErrorCode(error) === 'FORBIDDEN'
        this._lastBillOrdersFailure = forbidden ? null : { append }
        console.warn('查询管理员订单明细失败:', error && (error.message || error))
        this.safeSetData(forbidden ? {
          orders: [],
          summary: DEFAULT_TOTAL,
          cursor: '',
          hasMore: false,
          ordersLoaded: true,
          ordersLoading: false,
          ordersLoadingMore: false,
          ordersError: '当前抖音账号没有订单管理权限。',
          ordersForbidden: true,
          ordersStale: false
        } : {
          ordersLoading: false,
          ordersLoadingMore: false,
          ordersError: '订单明细暂时无法刷新，当前结果可能不是最新。请稍后重试。',
          ordersForbidden: false,
          ordersStale: this.data.orders.length > 0 || this.data.ordersLoaded
        })
        return null
      })
      .finally(() => {
        if (requestSerial === this._billOrdersSerial) this._billOrdersPromise = null
      })
    return this._billOrdersPromise
  },

  retryBillOrders() {
    if (this._lastBillOrdersFailure && this._lastBillOrdersFailure.append) {
      return this.loadBillOrders({ append: true })
    }
    return this.loadBillOrders({ reset: true })
  }
})
