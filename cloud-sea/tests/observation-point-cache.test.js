'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { setImmediate: flush } = require('node:timers/promises')
const { createObservationPointCache, STORAGE_KEY } = require('../miniprogram/utils/observationPointCache')

const day = 24 * 60 * 60 * 1000
const start = Date.UTC(2026, 11, 1)
const interval = 10000

function fixture(t, respond) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: start })
  const storage = new Map()
  const requests = []
  const tt = {
    getStorageSync: key => structuredClone(storage.get(key)),
    setStorageSync: (key, value) => storage.set(key, structuredClone(value)),
    removeStorageSync: key => storage.delete(key),
    request({ data, success }) {
      requests.push({ at: Date.now(), page: data.page })
      success(respond(data.page, requests.length))
    }
  }
  return {
    create: () => createObservationPointCache(tt, { getToken: () => 'test' }),
    async advance(ms) { t.mock.timers.tick(ms); await flush() },
    storage, requests
  }
}

function response(page, total) {
  const offset = (page - 1) * 50
  const items = Array.from({ length: Math.min(50, total - offset) }, (_, i) => ({
    point: { id: 'p' + (offset + i), name: '观测点', lat: 30, lng: 120 }
  }))
  return { statusCode: 200, data: { page, total, items } }
}

test('永久读取旧目录，每次进入都同步；相同数量也可识别新增和删除', async t => {
  const f = fixture(t, page => response(page, 2))
  const seed = { id: 'old', name: '旧点', lat: 2, lng: 3 }
  f.storage.set(STORAGE_KEY, { version: 1, updatedAt: start, points: [seed, { ...seed, id: 'p0' }] })
  await f.advance(day * 365)
  const cache = f.create()
  assert.equal(cache.read()[0].id, 'old')
  const update = cache.refresh()
  assert.equal(cache.refresh(), update)
  assert.equal(cache.read()[0].id, 'old')
  assert.deepEqual((await update).map(p => p.id), ['p0', 'p1'])
  const saved = f.storage.get(STORAGE_KEY)

  const restarted = f.create()
  const existing = restarted.read()
  const next = restarted.refresh()
  await f.advance(interval - 1)
  assert.equal(f.requests.length, 1)
  await f.advance(1)
  assert.equal(await next, existing)
  assert.equal(f.requests.length, 2)
  assert.equal(f.storage.get(STORAGE_KEY), saved)
})

test('只调整返回顺序不重写目录，服务端删空后重启也保留空目录', async t => {
  const f = fixture(t, (page, n) => {
    const res = response(page, n < 3 ? 2 : 0)
    if (n === 2) res.data.items.reverse()
    return res
  })
  const cache = f.create()
  const initial = await cache.refresh()
  const saved = f.storage.get(STORAGE_KEY)
  const reorder = cache.refresh()
  await f.advance(interval)
  assert.equal(await reorder, initial)
  assert.equal(f.storage.get(STORAGE_KEY), saved)
  const deleted = cache.refresh()
  await f.advance(interval)
  assert.deepEqual(await deleted, [])
  assert.deepEqual(f.create().read(), [])
})

test('连续 12 页含失败重试，每次请求至少间隔 10 秒', async t => {
  const f = fixture(t, (page, n) => n === 3 ? { statusCode: 503 } : response(page, 600))
  const cache = f.create()
  const update = cache.refresh()
  await flush()
  for (let i = 0; i < 12; i++) {
    assert.equal(f.storage.has(STORAGE_KEY), false)
    await f.advance(interval)
  }
  assert.equal((await update).length, 600)
  assert.deepEqual(f.requests.map(r => r.page), [1, 2, 3, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
  for (let i = 1; i < f.requests.length; i++) {
    assert.ok(f.requests[i].at - f.requests[i - 1].at >= interval)
  }
})

test('重启后从已完成的页继续，服务端要求等待的时间同样跨重启', async t => {
  const f = fixture(t, (page, n) => n === 2 ? { statusCode: 429, header: { 'Retry-After': '120' } } : response(page, 52))
  const first = f.create()
  const old = first.read()
  const rejected = assert.rejects(first.refresh(), /频繁/)
  await flush()
  await f.advance(interval)
  await rejected
  assert.equal(first.read(), old)
  const restarted = f.create()
  await assert.rejects(restarted.refresh(), /频繁/)
  assert.equal(f.requests.length, 2)
  await f.advance(120000)
  assert.equal((await restarted.refresh()).length, 52)
  assert.deepEqual(f.requests.map(r => r.page), [1, 2, 2])
  assert.equal(f.requests[2].at - f.requests[1].at, 120000)
})

test('429 缺少 Retry-After 时默认等待一分钟', async t => {
  const f = fixture(t, (page, n) => n === 1 ? { statusCode: 429 } : response(page, 1))
  const done = f.create().refresh()
  await flush()
  await f.advance(59999)
  assert.equal(f.requests.length, 1)
  await f.advance(1)
  assert.equal((await done).length, 1)
  assert.equal(f.requests[1].at - f.requests[0].at, 60000)
})

test('续传时目录总数变动，保留旧目录并在下次从第一页刷新', async t => {
  const f = fixture(t, (page, n) => response(page, n === 1 ? 52 : n === 2 ? 53 : 1))
  const cache = f.create()
  const old = cache.read()
  const rejected = assert.rejects(cache.refresh(), /分页数据不完整/)
  await flush()
  await f.advance(interval)
  await rejected
  assert.equal(cache.read(), old)
  const done = f.create().refresh()
  await f.advance(interval)
  assert.equal((await done).length, 1)
  assert.deepEqual(f.requests.map(r => r.page), [1, 2, 1])
})
