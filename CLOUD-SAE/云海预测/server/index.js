const http = require('node:http')
const payment = require('./payment')
const { database } = require('./database')
const routes = new Map([
  ['/yunhaiMember', require('./yunhaiMember').main],
  ['/yunhaiAdmin', require('./yunhaiAdmin').main],
  ['/yunhaiPointManager', require('./yunhaiPointManager').main],
  ['/yunhaiPay', async (event, context) => ({ success: true, data: await payment.dispatch(event, context) })],
  ['/tiandiConfig', async () => {
    const token = process.env.TIANDI_CLIENT_TOKEN || (await database().collection('tiandi_api_config').findOne({ _id: 'client' }))?.token
    return token ? { success: true, data: { token } } : { success: false, errMsg: '尚未配置天地客户端令牌' }
  }]
])
async function handle(req, res) {
  const path = new URL(req.url, 'http://localhost').pathname
  const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)) }
  if (req.method === 'GET' && path === '/health') return send(200, { ok: true })
  if (req.method !== 'POST' || (!routes.has(path) && path !== '/payment/notify')) return send(404, { errMsg: '路径不存在' })
  try {
    const chunks = []
    let length = 0
    for await (const chunk of req) {
      length += chunk.length
      if (length > 800 * 1024) return send(413, { errMsg: '请求过大' })
      chunks.push(chunk)
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    if (path === '/payment/notify') {
      await payment.settle(payment.verifiedMessage(req.headers, raw))
      return send(200, { err_no: 0, err_tips: 'success' })
    }
    // 此组路径只开放给抖音云 SDK 网关，由网关注入已登录用户身份。
    const openid = req.headers['x-tt-openid']
    if (typeof openid !== 'string' || !openid.trim()) return send(401, { errMsg: '请先登录抖音' })
    const event = JSON.parse(raw || '{}')
    const result = await routes.get(path)({ type: event.type, data: event.data }, { openid })
    send(200, result)
  } catch (error) {
    if (path === '/payment/notify') return send(400, { err_no: 1, err_tips: 'invalid notification or settlement failed' })
    console.warn('云海服务请求失败', path, error.name)
    send(200, { success: false, errMsg: '服务暂不可用，请检查配置或稍后重试' })
  }
}
if (require.main === module) http.createServer(handle).listen(Number(process.env.PORT || 8000),'0.0.0.0')
module.exports = { handle }
