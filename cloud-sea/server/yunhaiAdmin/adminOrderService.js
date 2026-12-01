'use strict'

const MEMBER_ORDER_COLLECTION = 'yunhai_member_orders'
const CHINA_TIME_OFFSET_MS = 8 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000
const MAX_SUMMARY_DAYS = 7
const DEFAULT_ORDER_LIMIT = 20
const MAX_ORDER_LIMIT = 50

class AdminError extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

const errorText = error => String(error?.errMsg || error?.message || error || '')

const isMissingCollectionError = error => {
  const code = Number(error?.errCode ?? error?.code)
  return code === -502005 || /collection.*(not exist|does not exist|不存在)|Db or Table not exist|DATABASE_COLLECTION_NOT_EXIST/i.test(errorText(error))
}

const parseAdminOpenids = env => {
  const raw = env?.ADMIN_OPENIDS !== undefined ? env.ADMIN_OPENIDS : env?.ADMIN_OPENID
  if (raw === undefined || raw === null) return new Set()
  return new Set(String(raw)
    .split(/[\s,，]+/)
    .map(value => value.trim())
    .filter(Boolean))
}

const isAdminOpenid = (openid, env = process.env) => {
  const admins = parseAdminOpenids(env)
  return Boolean(openid) && admins.has(String(openid))
}

const assertAdmin = (openid, env = process.env) => {
  if (!isAdminOpenid(openid, env)) throw new AdminError('FORBIDDEN', '无权访问管理员订单数据')
}

const toTimestamp = value => {
  if (value instanceof Date) return value.getTime()
  const numeric = Number(value)
  if (Number.isFinite(numeric)) return numeric
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : 0
}

const formatChinaDate = timestamp => {
  const date = new Date(Number(timestamp) + CHINA_TIME_OFFSET_MS)
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0')
  ].join('-')
}

const parseChinaDate = value => {
  const text = String(value || '').trim()
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) throw new AdminError('INVALID_ARGUMENT', '日期格式无效')
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utcStart = Date.UTC(year, month - 1, day) - CHINA_TIME_OFFSET_MS
  if (formatChinaDate(utcStart) !== text) throw new AdminError('INVALID_ARGUMENT', '日期不存在')
  return { date: text, start: utcStart, end: utcStart + DAY_MS }
}

const currentChinaDateStart = now => {
  const timestamp = Number(now())
  if (!Number.isFinite(timestamp)) throw new AdminError('INTERNAL_ERROR', '系统时间异常')
  const shifted = new Date(timestamp + CHINA_TIME_OFFSET_MS)
  return Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()) - CHINA_TIME_OFFSET_MS
}

const parseDays = value => {
  if (value === undefined || value === null || value === '') return MAX_SUMMARY_DAYS
  const days = Number(value)
  if (!Number.isInteger(days) || days < 1 || days > MAX_SUMMARY_DAYS) {
    throw new AdminError('INVALID_ARGUMENT', '账单天数参数无效')
  }
  return days
}

const parseLimit = value => {
  if (value === undefined || value === null || value === '') return DEFAULT_ORDER_LIMIT
  const limit = Number(value)
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ORDER_LIMIT) {
    throw new AdminError('INVALID_ARGUMENT', '分页条数参数无效')
  }
  return limit
}

const normalizeSummary = row => {
  const successAmountFen = Math.max(0, Math.trunc(Number(row?.successAmountFen) || 0))
  return {
    orderCount: Math.max(0, Math.trunc(Number(row?.orderCount) || 0)),
    successOrderCount: Math.max(0, Math.trunc(Number(row?.successOrderCount) || 0)),
    successAmountFen,
    successAmountText: formatFen(successAmountFen)
  }
}

const formatFen = fen => {
  const amount = Math.max(0, Math.trunc(Number(fen) || 0))
  return `¥${(amount / 100).toFixed(2)}`
}

const toUrlSafeBase64 = text => Buffer.from(text, 'utf8')
  .toString('base64')
  .replace(/\+/g, '-')
  .replace(/\//g, '_')
  .replace(/=+$/g, '')

const fromUrlSafeBase64 = text => {
  const normalized = String(text || '').replace(/-/g, '+').replace(/_/g, '/')
  return Buffer.from(normalized + '='.repeat((4 - normalized.length % 4) % 4), 'base64').toString('utf8')
}

const encodeCursor = (order, date, env) => {
  if (!order) return ''
  const id = String(order._id || order.outTradeNo || '')
  const createdAt = toTimestamp(order.createdAt)
  if (!id || !Number.isFinite(createdAt) || createdAt <= 0) return ''
  return toUrlSafeBase64(JSON.stringify({ createdAt, id, date, env }))
}

const parseCursor = (cursor, dateRange, env) => {
  const text = String(cursor || '').trim()
  if (!text) return null
  if (text.length > 512 || !/^[A-Za-z0-9_-]+$/.test(text)) {
    throw new AdminError('INVALID_ARGUMENT', '分页游标无效')
  }
  let parsed
  try {
    parsed = JSON.parse(fromUrlSafeBase64(text))
  } catch (error) {
    throw new AdminError('INVALID_ARGUMENT', '分页游标无效')
  }
  const createdAt = Number(parsed?.createdAt)
  const id = String(parsed?.id || '').trim()
  if (!Number.isFinite(createdAt) || createdAt < dateRange.start || createdAt >= dateRange.end) {
    throw new AdminError('INVALID_ARGUMENT', '分页游标时间无效')
  }
  if (!id || id.length > 128 || !/^[A-Za-z0-9_.:-]+$/.test(id)) {
    throw new AdminError('INVALID_ARGUMENT', '分页游标订单号无效')
  }
  if (parsed.date !== undefined && parsed.date !== dateRange.date) {
    throw new AdminError('INVALID_ARGUMENT', '分页游标日期不匹配')
  }
  if (parsed.env !== undefined && Number(parsed.env) !== env) {
    throw new AdminError('INVALID_ARGUMENT', '分页游标环境不匹配')
  }
  return { createdAt, id }
}

const publicOrder = order => ({
  outTradeNo: String(order?.outTradeNo || order?._id || ''),
  openid: String(order?.openid || ''),
  planName: String(order?.planName || ''),
  amountFen: Number(order?.amountFen) || 0,
  currency: order.currency || 'CNY',
  currencyAmount: order.currencyAmount,
  status: String(order?.status || ''),
  tradeState: String(order?.tradeState || ''),
  benefitApplied: order?.benefitApplied === true,
  benefitExpireAt: toTimestamp(order?.benefitExpireAt),
  createdAt: toTimestamp(order?.createdAt),
  paidAt: toTimestamp(order?.paidAt),
  transactionId: String(order?.transactionId || ''),
  deliveryAckStatus: String(order?.deliveryAckStatus || ''),
  syncedAt: toTimestamp(order?.syncedAt),
  virtualPayEnv: Number(order?.virtualPayEnv)
})

const dateFilter = ({ start, end }, env) => ({ virtualPayEnv: env, createdAt: { $gte: new Date(start), $lt: new Date(end) } })

const createAdminOrderService = ({ database, now = () => Date.now() }) => {
  const orders = () => database().collection(MEMBER_ORDER_COLLECTION)
  async function runDayAggregation(range, env) {
    const paid = { $eq: ['$status', 'SUCCESS'] }
    const [summary] = await orders().aggregate([
      { $match: dateFilter(range, env) },
      { $group: { _id: null, orderCount: { $sum: 1 }, successOrderCount: { $sum: { $cond: [paid, 1, 0] } },
        successAmountFen: { $sum: { $cond: [paid, '$amountFen', 0] } } } }
    ]).toArray()
    return normalizeSummary(summary)
  }

  const getBillSummary = async (data = {}) => {
    const days = parseDays(data?.days)
    const env = 0 // 管理员账单仅查询正式订单，不接受客户端切换支付环境。
    const todayStart = currentChinaDateStart(now)
    const ranges = Array.from({ length: days }, (_, index) => {
      const start = todayStart - index * DAY_MS
      return { date: formatChinaDate(start), start, end: start + DAY_MS }
    })
    const summaries = await Promise.all(ranges.map(range => runDayAggregation(range, env)))
    const bills = []
    const total = normalizeSummary(null)
    ranges.forEach((range, index) => {
      const summary = summaries[index]
      bills.push({ date: range.date, ...summary })
      total.orderCount += summary.orderCount
      total.successOrderCount += summary.successOrderCount
      total.successAmountFen += summary.successAmountFen
    })
    total.successAmountText = formatFen(total.successAmountFen)
    return { days, env, bills, total }
  }

  const getBillOrders = async (data = {}) => {
    const env = 0
    const dateRange = parseChinaDate(data?.date)
    const limit = parseLimit(data?.limit)
    const cursor = parseCursor(data?.cursor, dateRange, env)
    const summary = await runDayAggregation(dateRange, env)
    const filter = dateFilter(dateRange, env)
    if (cursor) filter.$or = [{ createdAt: { $lt: new Date(cursor.createdAt) } },
      { createdAt: new Date(cursor.createdAt), _id: { $lt: cursor.id } }]
    const rows = await orders().find(filter).sort({ createdAt: -1, _id: -1 }).limit(limit + 1).toArray()
    const pageRows = rows.slice(0, limit)
    const nextCursor = rows.length > limit ? encodeCursor(pageRows[pageRows.length - 1], dateRange.date, env) : ''
    return {
      date: dateRange.date,
      env,
      orders: pageRows.map(publicOrder),
      summary,
      nextCursor
    }
  }

  return {
    getBillSummary,
    getBillOrders
  }
}

module.exports = {
  AdminError,
  MAX_ORDER_LIMIT,
  MAX_SUMMARY_DAYS,
  MEMBER_ORDER_COLLECTION,
  assertAdmin,
  createAdminOrderService,
  formatChinaDate,
  isAdminOpenid,
  parseAdminOpenids,
  parseChinaDate
}
