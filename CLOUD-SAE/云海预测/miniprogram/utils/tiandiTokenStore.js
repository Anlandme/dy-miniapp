'use strict'

const config = require('../config')
const cloud = require('./cloud')

const STORAGE_KEY = 'tiandiApiTokenV1'

function validToken(token) {
  return typeof token === 'string' && token.length > 0 && !/\s/.test(token)
}

function tokenError(error) {
  const detail = String(error && (error.errMsg || error.message) || '')
  const code = error && (error.errCode ?? error.code)
  if (/permission|denied|unauthor|权限/i.test(detail) || String(code) === '-502003') {
    return new Error('云数据库无读取权限，请检查地点配置集合的权限')
  }
  if (/timeout|network|网络|超时/i.test(detail)) return new Error('读取云端地点配置失败，请检查网络')
  return new Error(/尚未配置/.test(detail) ? '读取云端地点配置失败，请先配置抖音云及天地接口' : '读取云端地点配置失败，请检查天地接口配置')
}

function createTiandiTokenStore(ttApi) {
  if (validToken(config.tiandiApiToken)) {
    const token = config.tiandiApiToken
    const get = async () => token
    return { read: () => token, refresh: get, get }
  }

  let token = null
  let serial = 0
  let pending = null
  let lastError = null
  function read() {
    if (token) return token
    try {
      const stored = ttApi.getStorageSync(STORAGE_KEY)
      if (validToken(stored)) token = stored
    } catch (_) {}
    return token
  }
  async function refresh() {
    const current = ++serial
    const work = (async () => {
      try {
        const { result } = await cloud.callFunction({ name: 'tiandiConfig', data: {} })
        if (!result.success) throw new Error(result.errMsg)
        const candidate = result && result.data && result.data.token
        if (!validToken(candidate)) throw new Error('Token 无效')
        if (current !== serial) return pending && pending !== work ? pending : read()
        token = candidate
        lastError = null
        try { ttApi.setStorageSync(STORAGE_KEY, token) } catch (_) {}
      } catch (error) {
        if (current !== serial) return pending && pending !== work ? pending : read()
        lastError = tokenError(error)
      }
      return read()
    })()
    pending = work
    try { return await work } finally { if (pending === work) pending = null }
  }
  async function get() {
    if (pending) {
      await pending
    } else if (!read()) {
      await refresh()
    }
    const current = read()
    if (!current) throw lastError || new Error('读取云端地点配置失败，请检查配置和数据库权限')
    return current
  }
  return { read, refresh, get }
}

module.exports = { STORAGE_KEY, createTiandiTokenStore }
