'use strict'

const { DEFAULT_API_BASE, authHeaders } = require('./tiandiForecastClient')
const STORAGE_KEY = 'tiandiObservationPointsV1'
const PAGE_SIZE = 50
const MAX_PAGES = 1000

const PROGRESS_TTL_MS = 24 * 60 * 60 * 1000
const PAGE_INTERVAL_MS = 10000
const PROGRESS_KEY = STORAGE_KEY + ':progress'
const NEXT_REQUEST_KEY = STORAGE_KEY + ':nextRequestAt'

function readStorage(ttApi, key) {
  try { return ttApi.getStorageSync(key) } catch (_) { return null }
}

function writeStorage(ttApi, key, value) {
  try {
    ttApi.setStorageSync(key, value)
    return true
  } catch (_) {
    console.warn('观测点缓存写入失败', key)
    return false
  }
}

function canResume(timestamp) {
  const age = Date.now() - timestamp
  return Number.isFinite(timestamp) && timestamp > 0 && age >= 0 && age < PROGRESS_TTL_MS
}

function retryAfterMs(header) {
  const value = header?.['retry-after'] ?? header?.['Retry-After']
  if (value != null && /^\d+$/.test(String(value))) return Number(value) * 1000
  const until = Date.parse(value)
  return Number.isFinite(until) ? Math.max(0, until - Date.now()) : 60000
}

// 一个目录同时只有一个同步任务。每次真正发请求前记录下一次可发送时间，重启后沿用。
function createPageRequester(ttApi, baseUrl, getToken) {
  const stored = readStorage(ttApi, NEXT_REQUEST_KEY)
  let nextRequestAt = Number.isFinite(stored) ? stored : 0

  function reserveUntil(timestamp) {
    nextRequestAt = Math.max(nextRequestAt, timestamp)
    writeStorage(ttApi, NEXT_REQUEST_KEY, nextRequestAt)
  }

  return async function requestPage(page) {
    for (let attempt = 1; ; attempt++) {
      const delay = nextRequestAt - Date.now()
      if (delay > 60000) throw new Error('地点接口请求频繁，请稍后重试')
      if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay))
      const header = authHeaders(await getToken())
      reserveUntil(Date.now() + PAGE_INTERVAL_MS)
      let response
      try {
        response = await new Promise((resolve, reject) => ttApi.request({
          url: baseUrl.replace(/\/+$/, '') + '/points', method: 'GET',
          data: { page }, timeout: 8000, header, success: resolve, fail: reject
        }))
      } catch (error) {
        const message = String(error?.errMsg || '')
        if (/domain|合法域名/i.test(message)) throw new Error('地点接口域名未通过抖音校验，请检查 request 合法域名')
        if (/ssl|certificate|证书/i.test(message)) throw new Error('地点接口 HTTPS 证书校验失败')
        if (attempt < 3) continue
        throw new Error('地点接口网络请求失败，请检查网络后重试')
      }
      if (response.statusCode === 429) {
        reserveUntil(Date.now() + retryAfterMs(response.header))
        if (attempt < 3) continue
        throw new Error('地点接口请求频繁，请稍后重试')
      }
      if (response.statusCode >= 500 && attempt < 3) continue
      if (response.statusCode === 401 || response.statusCode === 403) {
        throw new Error('地点接口鉴权失败，请检查云函数配置的令牌')
      }
      const data = response.data
      if (response.statusCode !== 200 || data?.page !== page || !Number.isSafeInteger(data.total) ||
          data.total < 0 || data.total > PAGE_SIZE * MAX_PAGES || !Array.isArray(data.items)) {
        throw new Error('观测点列表返回异常')
      }
      return data
    }
  }
}

function compactPoint(item) {
  const point = item?.point
  if (!point || typeof point.id !== 'string' || !point.id || typeof point.name !== 'string' || !point.name ||
      typeof point.lat !== 'number' || !Number.isFinite(point.lat) || Math.abs(point.lat) > 90 ||
      typeof point.lng !== 'number' || !Number.isFinite(point.lng) || Math.abs(point.lng) > 180 ||
      (point.catalog_elevation_m != null && (typeof point.catalog_elevation_m !== 'number' || !Number.isFinite(point.catalog_elevation_m)))) {
    throw new Error('观测点数据无效')
  }
  return {
    id: point.id, name: point.name, lat: point.lat, lng: point.lng,
    province: typeof point.province === 'string' ? point.province : '',
    city: typeof point.city === 'string' ? point.city : '',
    district: typeof point.district === 'string' ? point.district : '',
    catalog_elevation_m: point.catalog_elevation_m ?? null,
    description: typeof point.description === 'string' ? point.description : ''
  }
}

function createObservationPointCache(ttApi, { baseUrl = DEFAULT_API_BASE, getToken = () => null } = {}) {
  let points = null
  let inFlight = null
  let savedAt = null
  const requestPage = createPageRequester(ttApi, baseUrl, getToken)
  function read() {
    if (points) return points
    try {
      const cache = readStorage(ttApi, STORAGE_KEY)
      if (cache?.version === 1 && Array.isArray(cache.points)) {
        points = cache.points.map(point => compactPoint({ point }))
        savedAt = Number.isFinite(cache.updatedAt) ? cache.updatedAt : 0
      }
    } catch (error) { points = null }
    if (!points) points = require('../data/observationPoints').map(row => ({
      id: row[0], name: row[1], lat: row[2], lng: row[3], catalog_elevation_m: row[4],
      province: row[5], city: row[6], district: row[7], description: row[8]
    }))
    return points
  }

  function readProgress() {
    const saved = readStorage(ttApi, PROGRESS_KEY)
    if (canResume(saved?.startedAt) && saved.startedAt >= (savedAt || 0) &&
        Number.isSafeInteger(saved.total) && saved.total <= PAGE_SIZE * MAX_PAGES &&
        Array.isArray(saved.points) && saved.points.length > 0 &&
        saved.points.length < saved.total && saved.points.length % PAGE_SIZE === 0) {
      try {
        const rows = saved.points.map(point => compactPoint({ point }))
        if (new Set(rows.map(point => point.id)).size === rows.length) {
          return { startedAt: saved.startedAt, total: saved.total, points: rows }
        }
      } catch (_) { /* 进度损坏时从第一页重新取。 */ }
    }
    return { startedAt: Date.now(), total: 0, points: [] }
  }

  function clearProgress() {
    try { ttApi.removeStorageSync(PROGRESS_KEY) } catch (_) {}
  }

  async function sync() {
    const progress = readProgress()
    const rows = progress.points
    const seen = new Set(rows.map(point => point.id))
    let page = 1 + rows.length / PAGE_SIZE
    do {
      const data = await requestPage(page)
      try {
        if ((progress.total && data.total !== progress.total) ||
            data.items.length !== Math.min(PAGE_SIZE, data.total - rows.length)) {
          throw new Error('观测点分页数据不完整')
        }
        progress.total = data.total
        for (const item of data.items) {
          const point = compactPoint(item)
          if (seen.has(point.id)) throw new Error('观测点分页存在重复')
          seen.add(point.id)
          rows.push(point)
        }
      } catch (error) {
        clearProgress()
        throw error
      }
      if (rows.length < progress.total) writeStorage(ttApi, PROGRESS_KEY, progress)
      page++
    } while (rows.length < progress.total)

    const changed = points.length !== rows.length || points.some(point => !seen.has(point.id))
    if (savedAt === null || changed) {
      points = rows
      const updatedAt = Date.now()
      savedAt = writeStorage(ttApi, STORAGE_KEY, { version: 1, updatedAt, points }) ? updatedAt : null
    }
    clearProgress()
    return points
  }

  function refresh() {
    if (inFlight) return inFlight
    read()
    inFlight = sync().finally(() => { inFlight = null })
    return inFlight
  }
  return { read, refresh, pending: () => inFlight }
}

module.exports = { STORAGE_KEY, createObservationPointCache }
