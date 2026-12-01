const cloud = require('../../utils/cloud')
/** 我的订单：只读本人购买记录，独立处理分页、刷新和失败重试。 */
Page({
  data: {
    membershipOrders: [],
    membershipOrdersLoaded: false,
    membershipOrdersLoading: false,
    membershipOrdersError: '',
    membershipOrdersHasMore: false,
    membershipOrdersNextOffset: 0,
  },

  onLoad() {
    this._unloaded = false;
    return this.loadMembershipOrders();
  },

  onUnload() {
    this._unloaded = true;
    this._membershipOrdersRequestSerial = (this._membershipOrdersRequestSerial || 0) + 1;
  },

  async onPullDownRefresh() {
    try {
      await this.refreshMembershipOrders();
    } finally {
      if (!this._unloaded) tt.stopPullDownRefresh();
    }
  },

  onReachBottom() {
    return this.loadMoreMembershipOrders();
  },

  safeSetData(update) {
    if (!this._unloaded) this.setData(update);
  },

  refreshMembershipOrders() {
    return this.loadMembershipOrders();
  },

  loadMoreMembershipOrders() {
    if (!this.data.membershipOrdersHasMore) return;
    return this.loadMembershipOrders({ append: true });
  },

  /** 将支付与权益到账分别展示；客户端支付回调不等于服务端确认收款。 */
  buildMembershipOrderView(order) {
    const states = {
      PREPAY: ['待支付', 'pending'],
      PENDING: ['支付确认中', 'pending'],
      CLIENT_PAID: ['支付确认中', 'pending'],
      SUCCESS: ['支付成功', 'success'],
      CLOSED: ['已关闭', 'muted'],
      EXPIRED: ['已过期', 'muted'],
      REVOKED: ['已撤销', 'muted'],
      PAYERROR: ['支付失败', 'error'],
      FAILED: ['支付失败', 'error'],
      REFUND: ['退款处理中', 'pending'],
      REFUNDING: ['退款处理中', 'pending'],
      REFUNDED: ['已退款', 'muted'],
      REFUND_FAILED: ['退款失败', 'error']
    };
    const [statusLabel, statusTone] = states[order.status] || ['状态待确认', 'pending'];
    const refunded = ['REFUND', 'REFUNDING', 'REFUNDED'].includes(order.status);
    const benefitLabel = refunded ? '以退款处理结果为准'
      : order.benefitApplied ? '权益已到账'
        : order.status === 'SUCCESS' ? '权益同步中' : '权益尚未到账';
    const formatTime = value => {
      const timestamp = Number(value);
      if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
      // 订单时间统一使用北京时间，不受手机时区影响。
      return new Date(timestamp + 8 * 3600000).toISOString().slice(0, 19).replace('T', ' ');
    };
    const amount = Number(order.amountFen);
    return {
      ...order,
      statusLabel, statusTone, benefitLabel,
      amountLabel: order.currency === 'DIAMOND' ? order.currencyAmount + ' 钻石' : Number.isFinite(amount) && amount >= 0 ? `¥${(amount / 100).toFixed(2)}` : '金额待确认',
      createdAtLabel: formatTime(order.createdAt),
      paidAtLabel: formatTime(order.paidAt),
      benefitExpireAtLabel: order.benefitApplied && !refunded ? formatTime(order.benefitExpireAt) : ''
    };
  },

  async loadMembershipOrders({ append = false } = {}) {
    if (this.data.membershipOrdersLoading) return;
    const requestSerial = (this._membershipOrdersRequestSerial || 0) + 1;
    this._membershipOrdersRequestSerial = requestSerial;
    const offset = append ? this.data.membershipOrdersNextOffset : 0;
    this.safeSetData({ membershipOrdersLoading: true, membershipOrdersError: '' });
    let timeoutId;
    try {
      if (!cloud?.callFunction) throw new Error('订单服务暂不可用');
      const response = await Promise.race([
        cloud.callFunction({ name: 'yunhaiPay', data: { type: 'listMyOrders', data: { offset, limit: 10 } } }),
        new Promise((resolve, reject) => {
          timeoutId = setTimeout(() => reject(new Error('订单查询超时')), 10000);
        })
      ]);
      if (requestSerial !== this._membershipOrdersRequestSerial) return;
      if (!response?.result?.success || !Array.isArray(response.result.data?.orders)) {
        throw new Error('订单查询失败');
      }
      const result = response.result.data;
      const orders = result.orders.map(order => this.buildMembershipOrderView(order));
      const previous = append ? this.data.membershipOrders : [];
      const existing = new Set(previous.map(order => order.outTradeNo));
      this.safeSetData({
        membershipOrders: previous.concat(orders.filter(order => !existing.has(order.outTradeNo))),
        membershipOrdersLoaded: true,
        membershipOrdersHasMore: result.hasMore === true,
        membershipOrdersNextOffset: Number(result.nextOffset) || 0
      });
    } catch (error) {
      if (requestSerial !== this._membershipOrdersRequestSerial) return;
      console.warn('查询我的订单失败:', error?.message || error);
      this.safeSetData({ membershipOrdersError: '订单暂时无法获取，请重试。已有记录可能不是最新状态。' });
    } finally {
      clearTimeout(timeoutId);
      if (requestSerial === this._membershipOrdersRequestSerial) this.safeSetData({ membershipOrdersLoading: false });
    }
  },

});
