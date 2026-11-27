const cloud = require('../../utils/cloud')
const { normalizeOrder } = require('../../utils/adminOrders')
Page({
  data: { order: null, loading: false, message: '' },
  onLoad(options) { this.orderId = options.outTradeNo; this.refresh() },
  async refresh() {
    if (!this.orderId) return this.setData({ message: '缺少订单号' })
    if (this.data.loading) return
    this.setData({ loading: true, message: '' })
    try {
      const { result } = await cloud.callFunction({ name: 'yunhaiPay', data: {
        type: 'getOrderStatus', data: { outTradeNo: this.orderId }
      } })
      if (!result.success) throw new Error(result.errMsg)
      this.setData({ order: normalizeOrder(result.data) })
    } catch (error) { this.setData({ order: null, message: error.message || '订单查询失败' }) }
    finally { this.setData({ loading: false }) }
  }
})
