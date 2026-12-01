'use strict'

const DEFAULT_API_BASE = 'https://api.mysunset.cn/api/cloud'

function authHeaders(token) {
  if (typeof token !== 'string' || !token.trim() || /\s/.test(token)) throw new Error('天地接口 Token 不可用')
  return { Accept: 'application/json', Authorization: `Bearer ${token}` }
}

function fetchPointForecast(request, { pointId, source = 'gfs', baseUrl = DEFAULT_API_BASE, token } = {}) {
  if (typeof pointId !== 'string' || !pointId.trim()) return Promise.reject(new Error('缺少观测点 ID'))
  if (!['gfs', 'ifs'].includes(source)) return Promise.reject(new Error('不支持的气象模式'))
  let header
  try { header = authHeaders(token) } catch (error) { return Promise.reject(error) }
  const url = `${baseUrl.replace(/\/+$/, '')}/points/${encodeURIComponent(pointId)}/forecast`
  return new Promise((resolve, reject) => {
    request({
      url, method: 'GET', data: { source }, timeout: 8000,
      header,
      success(response) {
        const result = response?.data
        if (response?.statusCode !== 200) {
          const error = new Error(`云海预报接口请求失败（${response?.statusCode || '未知状态'}）`)
          error.statusCode = response?.statusCode
          reject(error)
          return
        }
        if (!result || result.point?.id !== pointId || result.source !== source ||
            !['available', 'stale'].includes(result.status) || typeof result.updated_at !== 'string' ||
            !Array.isArray(result.forecast?.days) || !Array.isArray(result.forecast?.hours)) {
          reject(new Error('云海预报接口返回数据异常'))
          return
        }
        resolve(result)
      },
      fail(error) { reject(new Error(error?.errMsg || '云海预报接口请求失败')) }
    })
  })
}


module.exports = { DEFAULT_API_BASE, authHeaders, fetchPointForecast }
