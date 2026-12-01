'use strict'

const cloud = require('./cloud')
const config = require('../config')

function tokenError(error) {
  const detail = String(error?.errMsg || error?.message || '')
  const status = Number(error?.statusCode)
  const gatewayCode = error?.gatewayCode
  let reason = '云服务调用失败，请稍后重试'
  if (gatewayCode === '10001') {
    reason = '抖音云网关内部错误，请稍后重新加载'
  } else if (gatewayCode === '13005') {
    reason = '抖音云未找到目标服务，请核对线上 forecast-auth 的服务 ID 和发布状态'
  } else if (gatewayCode === '13010') {
    reason = '抖音云拒绝访问，请检查账号、小程序和线上服务的访问配置'
  } else if (gatewayCode === '10030' || gatewayCode === '11010') {
    reason = '抖音云身份认证异常，请重新登录后重试'
  } else if (status === 404 || /route info not found|route not found/i.test(detail)) {
    reason = '找不到云函数 /tiandiConfig，请检查线上版本和调用路径'
  } else if (status === 401 || /请先登录抖音|not log(?:ged )?in|login:fail/i.test(detail)) {
    reason = '抖音登录状态无效，请登录后重试'
  } else if (status === 403 || /permission|forbidden|access denied/i.test(detail)) {
    reason = '没有云函数访问权限，请检查服务对本小程序的授权'
  } else if (/尚未配置抖音云环境和服务|service not found|env not found/i.test(detail)) {
    reason = '请检查抖音云环境 ID 和取钥服务 ID'
  } else if (/timeout|timed out|超时/i.test(detail)) {
    reason = '云函数请求超时，请重新加载'
  } else if (/网络|network|offline/i.test(detail)) {
    reason = '云函数连接失败，请检查网络后重新加载'
  } else if (/返回格式异常/.test(detail)) {
    reason = '云函数返回格式异常，请检查已发布的 tiandiConfig 版本'
  } else if (status >= 500) {
    reason = '云函数服务暂时异常，请检查线上运行日志'
  }
  const codes = []
  if (Number.isInteger(status) && status > 0) codes.push('HTTP ' + status)
  if (/^-?\d+$/.test(String(error?.errNo))) codes.push('errNo ' + error.errNo)
  if (gatewayCode) codes.push('网关码 ' + gatewayCode)
  if (error?.logId) console.warn('抖音云 /tiandiConfig 调用失败，logid=' + error.logId)
  return new Error('获取预报令牌失败：' + reason + (codes.length ? '（' + codes.join('，') + '）' : ''))
}

function createTiandiTokenStore() {
  let entryToken = null

  function refresh() {
    const request = cloud.callFunction({
      name: 'tiandiConfig', data: {}, serviceID: config.forecastAuthServiceID
    }).then(({ result }) => {
      if (result?.success !== true) throw new Error(result?.errMsg || result?.message || '云函数返回格式异常')
      const value = result.data?.token
      if (typeof value !== 'string' || !value || /\s/.test(value)) throw new Error('云函数返回格式异常')
      return value
    }).catch(error => {
      if (entryToken === request) entryToken = null
      throw tokenError(error)
    })
    entryToken = request
    return request
  }

  function get() {
    return entryToken || refresh()
  }

  return { get, refresh }
}

module.exports = { createTiandiTokenStore }
