'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const { createTiandiTokenStore } = require('../miniprogram/utils/tiandiTokenStore')
const { createObservationPointCache } = require('../miniprogram/utils/observationPointCache')
const { createRequire } = require('node:module')
const cloud = require('../miniprogram/utils/cloud')
const config = require('../miniprogram/config')

test('云函数只向 SDK 确认的用户返回内置令牌', async () => {
  const sandbox = {
    require: () => ({ dySDK: { context: ctx => ({ getContext: () => ctx }) } }),
    module: { exports: null }
  }
  vm.runInNewContext(fs.readFileSync(require.resolve('../cloudfunctions/forecast-auth/tiandiConfig'), 'utf8'), sandbox)
  const issue = sandbox.module.exports
  const denied = await issue({ openId: 'user' }, {})
  assert.equal(denied.success, false)
  assert.equal(denied.data, undefined)
  const issued = await issue({}, { openId: 'user' })
  assert.equal(issued.success, true)
  assert.match(issued.data.token, /^\S+$/)
})

test('首次进入和回前台各取一次令牌，本次所有读取共享同一结果', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1) })
  let calls = 0
  t.mock.method(cloud, 'callFunction', async options => {
    assert.deepEqual(options, { name: 'tiandiConfig', data: {}, serviceID: config.forecastAuthServiceID })
    return { result: { success: true, data: { token: 'entry-' + ++calls } } }
  })

  const filename = require.resolve('../miniprogram/app')
  let app
  const headers = []
  const storedKeys = []
  const tt = {
    getStorageSync() {},
    setStorageSync(key) { storedKeys.push(key) },
    request({ url, header, success }) {
      assert.equal(url, 'https://api.mysunset.cn/api/cloud/points')
      headers.push(header.Authorization)
      success({ statusCode: 200, data: { page: 1, total: 1, items: [{ point: { id: 'p', name: '云海', lat: 30, lng: 120 } }] } })
    }
  }
  const localRequire = createRequire(filename)
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    require: id => id === './utils/rum' ? { reportEvent() {} } : localRequire(id),
    tt, App: definition => { app = definition }
  }, { filename })

  app.onLaunch()
  for (const entry of [1, 2]) {
    t.mock.timers.tick(10000)
    app.onShow()
    assert.equal(calls, entry)
    const [one, two] = await Promise.all([app.tiandiTokenStore.get(), app.tiandiTokenStore.get()])
    assert.equal(one, 'entry-' + entry)
    assert.equal(two, one)
    await app.observationPointRefresh
    assert.equal(await app.tiandiTokenStore.get(), one)
    assert.equal(calls, entry)
  }
  assert.deepEqual(headers, ['Bearer entry-1', 'Bearer entry-2'])
  assert.deepEqual(storedKeys, ['tiandiObservationPointsV1:nextRequestAt', 'tiandiObservationPointsV1', 'tiandiObservationPointsV1:nextRequestAt'])
})

test('首次取钥失败后，同一页面重试能恢复；并发读取只重试一次', async t => {
  let calls = 0
  t.mock.method(cloud, 'callFunction', async () => {
    if (++calls === 1) throw new Error('offline')
    return { result: { success: true, data: { token: 'second' } } }
  })
  const store = createTiandiTokenStore()
  await assert.rejects(store.refresh(), /云函数连接失败/)
  assert.equal(calls, 1)
  assert.deepEqual(await Promise.all([store.get(), store.get()]), ['second', 'second'])
  assert.equal(await store.get(), 'second')
  assert.equal(calls, 2)
})

test('真实调用封装区分路由、权限和登录错误，忽略响应体中的敏感内容', async t => {
  const oldTT = global.tt
  t.after(() => { global.tt = oldTT })
  let loggedIn = false
  const warn = t.mock.method(console, 'warn', () => {})
  const responses = [
    { statusCode: 404, data: '<html>unrelated-content</html>' },
    { statusCode: 403, data: '' },
    { errMsg: 'Cloud.callContainer:fail route info not found', errNo: 100 },
    { errMsg: 'Cloud.callContainer:fail request fail: upstream detail, code=13005, logid=20261201ABC12345', errNo: 21102 },
    { errMsg: 'Cloud.callContainer:fail request fail: upstream detail, code=13010', errNo: 21102 },
    { errMsg: 'Cloud.callContainer:fail request fail: internal error, code=10001', errNo: 21102 },
    { errMsg: 'Cloud.callContainer:fail request fail: upstream detail', errNo: 21102 },
    { statusCode: 200, data: '{"success":true,"data":{"token":"test-value"}}' }
  ]
  global.tt = {
    checkSession({ success }) { success({ isLogin: loggedIn }) },
    login({ success }) { success({ isLogin: false, anonymousCode: 'test' }) },
    createCloud({ envID, serviceID }) {
      assert.equal(envID, 'env-P7BmhO9lao')
      assert.equal(serviceID, '1mlxt9j3nusqx')
      return { callContainer({ path, init, success, fail }) {
        assert.equal(path, '/tiandiConfig')
        assert.equal(init.method, 'POST')
        const reply = responses.shift()
        if (reply.errMsg) fail(reply)
        else success(reply)
      } }
    }
  }
  const store = createTiandiTokenStore()
  await assert.rejects(store.refresh(), /登录状态无效/)
  loggedIn = true
  await assert.rejects(store.get(), /找不到云函数.*HTTP 404/)
  await assert.rejects(store.get(), /访问权限.*403/)
  await assert.rejects(store.get(), /找不到云函数.*errNo 100/)
  await assert.rejects(store.get(), /未找到目标服务.*errNo 21102，网关码 13005/)
  assert.deepEqual(warn.mock.calls[0].arguments, ['抖音云 /tiandiConfig 调用失败，logid=20261201ABC12345'])
  await assert.rejects(store.get(), /抖音云拒绝访问.*网关码 13010/)
  await assert.rejects(store.get(), /抖音云网关内部错误.*网关码 10001/)
  await assert.rejects(store.get(), /云服务调用失败，请稍后重试（errNo 21102）/)
  assert.equal(await store.get(), 'test-value')
  assert.equal(responses.length, 0)
})

test('地点目录直连新地址，鉴权失败保留已有目录', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 1) })
  let statusCode = 403
  let token = 'old'
  const cache = createObservationPointCache({
    getStorageSync() {}, setStorageSync() {},
    request({ url, header, data, success }) {
      assert.equal(url, 'https://api.mysunset.cn/api/cloud/points')
      assert.equal(data.page, 1)
      assert.equal(header.Authorization, 'Bearer ' + token)
      success({ statusCode, data: { page: 1, total: 1, items: [{ point: { id: 'p', name: '云海', lat: 30, lng: 120 } }] } })
    }
  }, { getToken: () => token })
  const before = cache.read()
  await assert.rejects(cache.refresh(), /鉴权/)
  assert.equal(cache.read(), before)
  statusCode = 200
  t.mock.timers.tick(10000)
  token = 'new'
  assert.equal((await cache.refresh())[0].id, 'p')
})
