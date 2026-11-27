'use strict'

const { DEFAULT_API_BASE, authHeaders } = require('./tiandiForecastClient')
const STORAGE_KEY = 'tiandiObservationPointsV1'
const PAGE_SIZE = 50
const MAX_PAGES = 1000
const CONCURRENCY = 5

function requestPage(ttApi, baseUrl, page, header) {
  return new Promise((resolve, reject) => {
    let attempt = 0
    function request() {
      attempt++
      ttApi.request({
        url: `${baseUrl.replace(/\/+$/, '')}/v1/points`, method: 'GET',
        data: { page }, timeout: 8000, header,
        success(response) {
          const data = response?.data
          if ((response.statusCode >= 500 || response.statusCode === 429) && attempt < 3) return request()
          if (response.statusCode === 401 || response.statusCode === 403) {
            reject(new Error('地点接口鉴权失败，请检查天地接口 Token'))
          } else if (response.statusCode !== 200 || !data || data.page !== page ||
              !Number.isInteger(data.total) || data.total < 0 || !Array.isArray(data.items) ||
              data.items.length > PAGE_SIZE) {
            reject(new Error('观测点列表返回异常'))
          } else resolve(data)
        },
        fail(error) {
          const message = String(error?.errMsg || '')
          if (/domain|合法域名/i.test(message)) return reject(new Error('地点接口域名未通过抖音校验，请检查 request 合法域名'))
          if (/ssl|certificate|证书/i.test(message)) return reject(new Error('地点接口 HTTPS 证书校验失败'))
          if (attempt < 3) return request()
          reject(new Error('地点接口网络请求失败，请检查网络后重试'))
        }
      })
    }
    request()
  })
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
  let refreshSerial = 0
  let inFlight = null
  function read() {
    if (points) return points
    try {
      const cache = ttApi.getStorageSync(STORAGE_KEY)
      if (cache?.version === 1 && Array.isArray(cache.points) && cache.points.length) {
        points = cache.points.map(point => compactPoint({ point }))
      }
    } catch (error) { points = null }
    if (!points) points = require('../data/observationPoints').map(row => ({
      id: row[0], name: row[1], lat: row[2], lng: row[3], catalog_elevation_m: row[4],
      province: row[5], city: row[6], district: row[7], description: row[8]
    }))
    return points
  }
  async function refresh() {
    const serial = ++refreshSerial
    const work = (async () => {
      const header = authHeaders(await getToken())
      const first = await requestPage(ttApi, baseUrl, 1, header)
      const pageCount = Math.ceil(first.total / PAGE_SIZE)
      if (pageCount > MAX_PAGES || first.total === 0 || first.items.length !== Math.min(PAGE_SIZE, first.total)) {
        throw new Error('观测点列表不完整')
      }
      const pages = [first]
      for (let start = 2; start <= pageCount; start += CONCURRENCY) {
        const numbers = Array.from({ length: Math.min(CONCURRENCY, pageCount - start + 1) }, (_, i) => start + i)
        const batch = await Promise.all(numbers.map(page => requestPage(ttApi, baseUrl, page, header)))
        pages.push(...batch)
      }
      const next = []
      const seen = new Set()
      for (const page of pages) {
        const expected = Math.min(PAGE_SIZE, first.total - (page.page - 1) * PAGE_SIZE)
        if (page.total !== first.total || page.items.length !== expected) throw new Error('观测点分页数据不完整')
        for (const item of page.items) {
          const point = compactPoint(item)
          if (seen.has(point.id)) throw new Error('观测点分页存在重复')
          seen.add(point.id)
          next.push(point)
        }
      }
      if (serial !== refreshSerial) return inFlight && inFlight !== work ? inFlight : points
      if (serial === refreshSerial) {
        points = next
        try { ttApi.setStorageSync(STORAGE_KEY, { version: 1, updatedAt: Date.now(), points: next }) } catch (error) {
          console.warn('观测点缓存写入失败', error)
        }
      }
      return next
    })()
    inFlight = work
    try { return await work } finally { if (inFlight === work) inFlight = null }
  }
  return { read, refresh, pending: () => inFlight }
}

module.exports = { STORAGE_KEY, createObservationPointCache }
