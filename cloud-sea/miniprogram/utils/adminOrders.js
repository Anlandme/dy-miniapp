const cloud = require('./cloud')
const ADMIN_FUNCTION_NAME = 'yunhaiAdmin'
const REQUEST_TIMEOUT_MS = 10000
const BILL_DAYS = 7
const PAGE_LIMIT = 20

const DEFAULT_TOTAL = {
  orderCount: 0,
  successOrderCount: 0,
  successAmountFen: 0,
  successAmountText: '¥0.00'
}

function toNumber(value, fallback = 0) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function formatAmountFen(value) {
  const amount = toNumber(value, NaN)
  return Number.isFinite(amount) && amount >= 0 ? `¥${(amount / 100).toFixed(2)}` : '金额待确认'
}

function formatBjtTime(value) {
  const timestamp = toNumber(value, 0)
  if (timestamp <= 0) return ''
  const date = new Date(timestamp + 8 * 3600000)
  if (Number.isNaN(date.getTime())) return ''
  return date.toISOString().slice(0, 19).replace('T', ' ')
}

function getErrorCode(error) {
  return error && (error.code || error.errCode || error.errMsgCode)
}

function normalizeAdminResponse(response) {
  const result = response && response.result
  if (result && result.success === true) return result.data || {}
  const error = new Error(result && result.errMsg ? result.errMsg : '管理员订单服务暂不可用')
  error.code = result && result.code
  throw error
}

function callAdminOrders(type, data = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  if (typeof tt === 'undefined' || !cloud || typeof cloud.callFunction !== 'function') {
    return Promise.reject(new Error('管理员订单服务暂不可用'))
  }
  const callFunction = cloud.callFunction
  let timeoutId
  return Promise.race([
    Promise.resolve().then(() => callFunction({
      name: ADMIN_FUNCTION_NAME,
      data: { type, data }
    })).then(normalizeAdminResponse),
    new Promise((resolve, reject) => {
      timeoutId = setTimeout(() => reject(new Error('管理员订单查询超时')), timeoutMs)
    })
  ]).finally(() => clearTimeout(timeoutId))
}

function normalizeSummary(summary = {}) {
  const total = { ...DEFAULT_TOTAL, ...summary }
  if (!Object.prototype.hasOwnProperty.call(summary, 'successAmountText') || !total.successAmountText) {
    total.successAmountText = formatAmountFen(total.successAmountFen)
  }
  total.orderCount = toNumber(total.orderCount)
  total.successOrderCount = toNumber(total.successOrderCount)
  total.successAmountFen = toNumber(total.successAmountFen)
  return total
}

function normalizeBill(row = {}) {
  return {
    date: row.date || '',
    orderCount: toNumber(row.orderCount),
    successOrderCount: toNumber(row.successOrderCount),
    successAmountFen: toNumber(row.successAmountFen),
    successAmountText: row.successAmountText || formatAmountFen(row.successAmountFen)
  }
}

function assertArrayData(data = {}, field, message) {
  if (!Array.isArray(data[field])) throw new Error(message)
}

function getOrderStatus(order = {}) {
  const status = order.status || order.tradeState || ''
  const map = {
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
  }
  return map[status] || ['状态待确认', 'pending']
}

function getTradeStateText(value) {
  const map = {
    SUCCESS: '抖音支付成功',
    CLIENT_PAID: '客户端已支付，等待服务端确认',
    PREPAY: '预支付订单',
    NOTPAY: '未支付',
    USERPAYING: '支付处理中',
    CLOSED: '已关闭',
    REVOKED: '已撤销',
    PAYERROR: '支付失败',
    REFUND: '退款处理中',
    REFUNDING: '退款处理中',
    REFUNDED: '已退款',
    REFUND_FAILED: '退款失败',
    EXPIRED: '已过期',
    PENDING: '处理中'
  }
  return map[value] || value || '未知状态'
}

function getBenefitText(order = {}) {
  if (['REFUND', 'REFUNDING', 'REFUNDED'].includes(order.status)) return '以退款处理结果为准'
  if (order.benefitApplied) return '权益已到账'
  if (order.status === 'SUCCESS') return '权益同步中'
  return '权益尚未到账'
}

function getDeliveryAckText(value) {
  const map = {
    ACKED: '已确认',
    CONFIRMED: '已确认',
    SUCCESS: '已确认',
    PENDING: '待确认',
    PROCESSING: '待确认',
    NOT_ACKED: '待确认',
    FAILED: '确认失败'
  }
  return map[value] || (value ? '未知状态' : '待同步')
}

function normalizeOrder(order = {}) {
  const [statusLabel, statusTone] = getOrderStatus(order)
  return {
    ...order,
    statusLabel,
    statusTone,
    tradeStateLabel: getTradeStateText(order.tradeState || order.status),
    benefitLabel: getBenefitText(order),
    deliveryAckLabel: getDeliveryAckText(order.deliveryAckStatus),
    amountLabel: order.currency === 'DIAMOND' ? order.currencyAmount + ' 钻石' : (order.amountText || formatAmountFen(order.amountFen)),
    createdAtLabel: formatBjtTime(order.createdAt),
    paidAtLabel: formatBjtTime(order.paidAt),
    benefitExpireAtLabel: order.benefitApplied && !['REFUND', 'REFUNDING', 'REFUNDED'].includes(order.status)
      ? formatBjtTime(order.benefitExpireAt) : '',
    syncedAtLabel: formatBjtTime(order.syncedAt)
  }
}

module.exports = {
  BILL_DAYS,
  PAGE_LIMIT,
  DEFAULT_TOTAL,
  REQUEST_TIMEOUT_MS,
  callAdminOrders,
  formatAmountFen,
  formatBjtTime,
  getErrorCode,
  normalizeBill,
  normalizeOrder,
  normalizeSummary,
  assertArrayData,
  getDeliveryAckText
}
