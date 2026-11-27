const {
  BILL_DAYS,
  DEFAULT_TOTAL,
  callAdminOrders,
  getErrorCode,
  assertArrayData,
  normalizeBill,
  normalizeSummary
} = require('../../utils/adminOrders')

Page({
  data: {
    bills: [],
    total: DEFAULT_TOTAL,
    days: BILL_DAYS,
    billsLoaded: false,
    billsLoading: false,
    billsRefreshing: false,
    billsError: '',
    billsForbidden: false,
    billsStale: false
  },

  onLoad() {
    this._unloaded = false
    return this.loadBillSummary()
  },

  onUnload() {
    this._unloaded = true
    this._billSummarySerial = (this._billSummarySerial || 0) + 1
  },

  async onPullDownRefresh() {
    try {
      await this.refreshBillSummary()
    } finally {
      if (!this._unloaded && tt && tt.stopPullDownRefresh) tt.stopPullDownRefresh()
    }
  },

  safeSetData(update) {
    if (!this._unloaded) this.setData(update)
  },

  refreshBillSummary() {
    return this.loadBillSummary({ refresh: true })
  },

  async loadBillSummary({ refresh = false } = {}) {
    if (this.data.billsLoading && this._billSummaryPromise) return this._billSummaryPromise
    const requestSerial = (this._billSummarySerial || 0) + 1
    this._billSummarySerial = requestSerial
    this.safeSetData({
      billsLoading: true,
      billsRefreshing: refresh,
      billsError: '',
      billsForbidden: false,
      billsStale: false
    })
    this._billSummaryPromise = callAdminOrders('getBillSummary', { days: BILL_DAYS })
      .then(data => {
        if (requestSerial !== this._billSummarySerial) return null
        assertArrayData(data, 'bills', '账单统计响应异常')
        const bills = data.bills.map(normalizeBill)
        this.safeSetData({
          bills,
          total: normalizeSummary(data.total),
          days: Number(data.days) || BILL_DAYS,
          billsLoaded: true,
          billsLoading: false,
          billsRefreshing: false,
          billsError: '',
          billsForbidden: false,
          billsStale: false
        })
        return data
      })
      .catch(error => {
        if (requestSerial !== this._billSummarySerial) return null
        const forbidden = getErrorCode(error) === 'FORBIDDEN'
        console.warn('查询管理员账单统计失败:', error && (error.message || error))
        this.safeSetData(forbidden ? {
          bills: [],
          total: DEFAULT_TOTAL,
          billsLoaded: true,
          billsLoading: false,
          billsRefreshing: false,
          billsError: '当前抖音账号没有订单管理权限。',
          billsForbidden: true,
          billsStale: false
        } : {
          billsLoading: false,
          billsRefreshing: false,
          billsError: '账单暂时无法刷新，当前结果可能不是最新。请稍后重试。',
          billsForbidden: false,
          billsStale: this.data.bills.length > 0 || this.data.billsLoaded
        })
        return null
      })
      .finally(() => {
        if (requestSerial === this._billSummarySerial) this._billSummaryPromise = null
      })
    return this._billSummaryPromise
  },

  retryBillSummary() {
    return this.loadBillSummary({ refresh: true })
  },

  openBillDetail(event) {
    const date = String(event && event.currentTarget && event.currentTarget.dataset && event.currentTarget.dataset.date || '').trim()
    if (!date || this.data.billsForbidden) return
    tt.navigateTo({
      url: `/pages/admin-bill-detail/index?date=${encodeURIComponent(date)}`
    })
  }
})
