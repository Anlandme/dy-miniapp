const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const http = require('node:http')
const { signOrder, verifiedMessage, sku } = require('../server/payment')
const { MEMBER_PLANS } = require('../server/plans')
const { handle } = require('../server')
const { createObservationPointCache } = require('../miniprogram/utils/observationPointCache')
const { searchPoints } = require('../miniprogram/utils/observationPointDirectory')
const { createTiandiTokenStore } = require('../miniprogram/utils/tiandiTokenStore')
const config = require('../miniprogram/config')
const cloud = require('../miniprogram/utils/cloud')

test('内置天地令牌优先于旧缓存，启动和回前台均无需查询云端', async t => {
  const previous = config.tiandiApiToken
  t.after(() => { config.tiandiApiToken = previous })
  config.tiandiApiToken = 'configured-token'
  const remote = t.mock.method(cloud, 'callFunction', async () => ({ result: { success: true, data: { token: 'remote-token' } } }))
  const readCache = t.mock.fn(() => 'old-token')
  const store = createTiandiTokenStore({ getStorageSync: readCache })
  assert.equal(store.read(), 'configured-token')
  assert.equal(await store.refresh(), 'configured-token')
  assert.equal(await store.get(), 'configured-token')
  assert.equal(readCache.mock.callCount(), 0)
  assert.equal(remote.mock.callCount(), 0)
})

test('冷启动可离线搜索牛背山，拉取失败保留目录', async () => {
  const cache = createObservationPointCache({ getStorageSync() {} })
  const before = cache.read()
  const matches = searchPoints(before, '牛背山')
  assert.ok(matches.points.some(point => point.name.includes('牛背山') && Number.isFinite(point.latitude)))
  await assert.rejects(cache.refresh())
  assert.equal(cache.read(), before)
})

test('SDK 网关使用受信身份，拒绝从请求体指定账户；HTTPS 回调须验签', async () => {
  const server = http.createServer(handle)
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = 'http://127.0.0.1:' + server.address().port
  try {
    assert.deepEqual(await (await fetch(url + '/health')).json(), { ok: true })
    const sent = { method: 'POST', body: JSON.stringify({ openid: 'any', type: 'checkAdmin' }) }
    assert.equal((await fetch(url + '/yunhaiAdmin', sent)).status, 401)
    assert.equal((await fetch(url + '/payment/notify', sent)).status, 400)
    const result = await fetch(url + '/yunhaiAdmin', { ...sent, headers: { 'x-tt-openid': 'ordinary-test-account' } })
    assert.deepEqual(await result.json(), { success: true, data: { isAdmin: false } })
  } finally { await new Promise(resolve => server.close(resolve)) }
})

test('订单签名覆盖传给抖音收银台的原始字节，通知验签覆盖原始请求体', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const env = { DY_APP_ID: 'ttTest', DY_KEY_VERSION: '1',
    DY_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    DY_PLATFORM_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }).toString() }
  const signed = signOrder('{"outOrderNo":"test1"}', env)
  const header = signed.byteAuthorization.match(/nonce_str=(\w+),timestamp=(\d+),key_version=1,signature=(.+)$/)
  assert.ok(crypto.verify('RSA-SHA256', Buffer.from(['POST','/requestOrder',header[2],header[1],signed.data,''].join('\n')), publicKey, Buffer.from(header[3], 'base64')))
  const raw = JSON.stringify({ type: 'payment', msg: JSON.stringify({ app_id: env.DY_APP_ID, out_order_no: 'test1' }) })
  const body = [header[2],header[1],raw,''].join('\n')
  const headers = { 'byte-timestamp': header[2], 'byte-nonce-str': header[1], 'byte-signature': crypto.sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64') }
  assert.equal(verifiedMessage(headers, raw, env).out_order_no, 'test1')
  assert.throws(() => verifiedMessage(headers, raw + ' ', env))
  assert.throws(() => verifiedMessage(headers, raw, { ...env, DY_APP_ID: 'anotherApp' }))
})

test('人民币与钻石分别定价', () => {
  const old = process.env.PAY_DIAMONDS_MONTHLY
  try {
    delete process.env.PAY_DIAMONDS_MONTHLY
    assert.equal(sku(MEMBER_PLANS.monthly, 'ios'), null)
    process.env.PAY_DIAMONDS_MONTHLY = '45'
    assert.equal(sku(MEMBER_PLANS.monthly, 'ios').priceText, '45 钻石')
    assert.equal(sku(MEMBER_PLANS.monthly, 'android').currencyAmount, 390)
  } finally {
    if (old == null) delete process.env.PAY_DIAMONDS_MONTHLY
    else process.env.PAY_DIAMONDS_MONTHLY = old
  }
})
