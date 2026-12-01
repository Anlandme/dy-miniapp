const crypto = require('node:crypto')
const { database, transaction } = require('./database')
const { MEMBER_PLANS, calculateMembershipExpiry } = require('./plans')
const orders = () => database().collection('yunhai_member_orders')

function sku(plan, platform) {
  const id = plan.id.toUpperCase()
  const ios = platform === 'ios'
  const currencyAmount = ios ? Number(process.env['PAY_DIAMONDS_' + id]) : plan.priceFen
  if (!Number.isSafeInteger(currencyAmount) || currencyAmount <= 0) return null
  return { ...plan, currency: ios ? 'DIAMOND' : 'CNY', currencyAmount,
    priceText: ios ? currencyAmount + ' 钻石' : plan.priceText, promoText: ios ? '' : plan.promoText }
}

function signOrder(data, env = process.env) {
  const timestamp = String(Math.floor(Date.now() / 1000))
  const nonce = crypto.randomBytes(16).toString('hex')
  if (!env.DY_PRIVATE_KEY || !env.DY_KEY_VERSION || !env.DY_APP_ID) throw new Error('支付签名配置缺失')
  const signature = crypto.sign('RSA-SHA256', Buffer.from(['POST','/requestOrder',timestamp,nonce,data,''].join('\n')),
    env.DY_PRIVATE_KEY.replace(/\\n/g, '\n')).toString('base64')
  return { data, byteAuthorization: 'SHA256-RSA2048 appid=' + env.DY_APP_ID + ',nonce_str=' + nonce +
    ',timestamp=' + timestamp + ',key_version=' + env.DY_KEY_VERSION + ',signature=' + signature }
}

async function createOrder(openid, input) {
  if (!Object.hasOwn(MEMBER_PLANS, input.planId)) throw new Error('无效的会员套餐')
  const plan = sku(MEMBER_PLANS[input.planId], input.platform)
  const image = process.env['PAY_IMAGE_' + input.planId.toUpperCase()]
  if (!plan || !process.env.PAY_TAG_GROUP_ID || !/^https:\/\//.test(image || '') ||
      !process.env.DY_PLATFORM_PUBLIC_KEY || !process.env.DY_APP_SECRET) throw new Error('支付配置缺失')
  const outTradeNo = crypto.randomUUID().replace(/-/g,'')
  const benefitTime = { num_of_year: plan.lifetime ? 0 : Math.floor(plan.durationMonths / 12),
    num_of_month: plan.lifetime ? 0 : plan.durationMonths % 12, num_of_day: 0, num_of_hour: 0,
    num_of_minute: plan.lifetime ? Math.ceil((calculateMembershipExpiry(0, plan, Date.now()) - Date.now()) / 60000) : 0 }
  const payment = signOrder(JSON.stringify({ outOrderNo: outTradeNo, totalAmount: plan.currencyAmount, currency: plan.currency,
    skuList: [{ skuId: plan.id, price: plan.currencyAmount, quantity: 1, title: '云海预测' + plan.name,
      imageList: [image], type: 402, tagGroupId: process.env.PAY_TAG_GROUP_ID,
      skuAttr: JSON.stringify({ member_type: 'VIP', member_name: plan.name, benefit_time: benefitTime }) }],
    orderEntrySchema: { path: 'pages/order/index', params: JSON.stringify({ outTradeNo }) } }))
  await orders().insertOne({ _id: outTradeNo, outTradeNo, openid, planId: plan.id, planName: plan.name,
    currency: plan.currency, currencyAmount: plan.currencyAmount, amountFen: plan.currency === 'CNY' ? plan.priceFen : 0,
    createdAt: new Date(), status: 'PREPAY', virtualPayEnv: 0, benefitApplied: false })
  return { outTradeNo, payment }
}

async function settle(receipt) {
  return transaction(async session => {
    const opts = { session }
    const order = await orders().findOne({ _id: receipt.out_order_no }, opts)
    if (!order || !receipt.order_id || order.currency !== (receipt.currency || 'CNY') ||
        order.currencyAmount !== Number(receipt.total_amount) ||
        (order.transactionId && order.transactionId !== receipt.order_id)) throw new Error('订单校验失败')
    if (order.benefitApplied) return
    if (receipt.status === 'CANCEL') {
      await orders().updateOne({ _id: order._id }, { $set: { status: 'CLOSED', transactionId: receipt.order_id } }, opts)
      return
    }
    if (receipt.status !== 'SUCCESS') throw new Error('订单状态待确认')
    const members = database().collection('yunhai_memberships')
    const member = await members.findOne({ _id: order.openid }, opts)
    const timestamp = Number(receipt.event_time)
    const paidAt = timestamp > 0 ? (timestamp < 1e12 ? timestamp * 1000 : timestamp) : Date.now()
    const expiry = calculateMembershipExpiry(member?.memberExpireAt, MEMBER_PLANS[order.planId], paidAt)
    await members.updateOne({ _id: order.openid }, { $set: { openid: order.openid, memberSource: 'purchase',
      isMember: true, memberExpireAt: new Date(expiry), memberUpdatedAt: new Date() } }, { ...opts, upsert: true })
    await orders().updateOne({ _id: order._id }, { $set: { status: 'SUCCESS', tradeState: 'SUCCESS', paidAt: new Date(paidAt),
      transactionId: receipt.order_id, benefitApplied: true, benefitExpireAt: new Date(expiry), syncedAt: new Date() } }, opts)
  })
}

function verifiedMessage(headers, raw, env = process.env) {
  const stamp = headers['byte-timestamp'], nonce = headers['byte-nonce-str'], signature = headers['byte-signature']
  if (!env.DY_PLATFORM_PUBLIC_KEY || !stamp || !nonce || !signature || !/^\d+$/.test(stamp) ||
      Math.abs(Date.now() / 1000 - Number(stamp)) > 300) throw new Error('无效通知')
  const valid = crypto.verify('RSA-SHA256', Buffer.from([stamp,nonce,raw,''].join('\n')),
    env.DY_PLATFORM_PUBLIC_KEY.replace(/\\n/g,'\n'), Buffer.from(signature, 'base64'))
  if (!valid) throw new Error('通知签名不符')
  const envelope = JSON.parse(raw), receipt = JSON.parse(envelope.msg)
  if (envelope.type !== 'payment' || receipt.app_id !== env.DY_APP_ID) throw new Error('通知类型或应用不符')
  return receipt
}

function view(order) {
  return { outTradeNo: order._id, planName: order.planName, amountFen: order.amountFen, currency: order.currency,
    currencyAmount: order.currencyAmount, status: order.status, tradeState: order.tradeState, benefitApplied: order.benefitApplied,
    createdAt: Number(order.createdAt), paidAt: Number(order.paidAt || 0), benefitExpireAt: Number(order.benefitExpireAt || 0) }
}

let accessToken, tokenUntil = 0
async function queryOrder(order) {
  if (!accessToken || Date.now() >= tokenUntil) {
    const body = new URLSearchParams({ client_key: process.env.DY_APP_ID, client_secret: process.env.DY_APP_SECRET,
      grant_type: 'client_credential' })
    const response = await fetch('https://open.douyin.com/oauth/client_token/', { method: 'POST', body, signal: AbortSignal.timeout(5000) })
    const { data } = await response.json()
    if (!response.ok || !data?.access_token) throw new Error('平台交易凭据不可用')
    accessToken = data.access_token
    tokenUntil = Date.now() + Math.max(0, Number(data.expires_in) - 120) * 1000
  }
  const response = await fetch('https://open.douyin.com/api/trade_basic/v1/developer/order_query/', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'access-token': accessToken },
    body: JSON.stringify({ out_order_no: order._id }), signal: AbortSignal.timeout(5000) })
  const { data, err_no } = await response.json()
  if (!response.ok || (err_no && Number(err_no) !== 0)) throw new Error('平台查单失败')
  if (data?.out_order_no !== order._id || (data.app_id && data.app_id !== process.env.DY_APP_ID)) return
  if (['CANCEL','CLOSED','TIMEOUT','FAIL'].includes(data.pay_status || data.order_status)) {
    await orders().updateOne({ _id: order._id, status: { $in: ['PREPAY','PENDING'] } }, { $set: { status: 'CLOSED' } })
    return
  }
  if (data.order_status === 'SUCCESS' || data.pay_status === 'SUCCESS') {
    await settle({ ...data, total_amount: data.currency === 'DIAMOND' ? data.total_currency_amount : data.total_amount,
      status: 'SUCCESS', event_time: Number(data.pay_time || data.trade_time) || undefined })
  }
}

async function dispatch(event, { openid }) {
  const input = event.data || {}
  switch (event.type) {
    case 'getPlans': return { plans: Object.values(MEMBER_PLANS).map(plan => sku(plan, input.platform)).filter(Boolean) }
    case 'createPayment': return createOrder(openid, input)
    case 'getOrderStatus':
    case 'confirmPayment': {
      if (typeof input.outTradeNo !== 'string') throw new Error('订单号无效')
      const order = await orders().findOne({ _id: input.outTradeNo, openid })
      if (!order) throw new Error('订单不存在')
      if (event.type === 'confirmPayment') {
        await orders().updateOne({ _id: order._id, status: 'PREPAY' }, { $set: { status: 'PENDING' } })
      } else if (!order.benefitApplied && ['PREPAY','PENDING'].includes(order.status)) {
        await queryOrder(order).catch(() => {})
      }
      return view(await orders().findOne({ _id: order._id, openid }))
    }
    case 'listMyOrders': {
      const offset = Number.isSafeInteger(input.offset) ? Math.max(0,input.offset) : 0
      const rows = await orders().find({ openid }).sort({ createdAt: -1, _id: -1 }).skip(offset).limit(11).toArray()
      return { orders: rows.slice(0,10).map(view), nextOffset: offset + Math.min(10, rows.length), hasMore: rows.length > 10 }
    }
    default: throw new Error('订单操作无效')
  }
}
module.exports = { dispatch, settle, verifiedMessage, signOrder, queryOrder, sku }
