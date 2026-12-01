const config = require('../config')
const clients = new Map()
let session

function cloudClient(serviceID = config.serviceID) {
  if (!config.envID || !serviceID) throw new Error('尚未配置抖音云环境和服务')
  if (!clients.has(serviceID)) clients.set(serviceID, tt.createCloud({ envID: config.envID, serviceID }))
  return clients.get(serviceID)
}

function ensureLogin() {
  if (!session) {
    session = new Promise((resolve, reject) => {
      function login() {
        tt.login({
          force: false,
          success: result => result.isLogin === false || !result.code
            ? reject(new Error('请先登录抖音'))
            : resolve(),
          fail: reject
        })
      }
      tt.checkSession({ success: result => result?.isLogin === false ? login() : resolve(), fail: login })
    }).finally(() => { session = null })
  }
  return session
}

async function callFunction({ name, data, serviceID }) {
  const cloud = cloudClient(serviceID)
  await ensureLogin()
  return new Promise((resolve, reject) => cloud.callContainer({
    path: '/' + name,
    init: { method: 'POST', header: { 'content-type': 'application/json' }, body: data, timeout: 20000 },
    success({ statusCode, data: body }) {
      try {
        if (statusCode !== 200) {
          const error = new Error('抖音云服务调用失败')
          error.statusCode = statusCode
          throw error
        }
        let result
        try { result = typeof body === 'string' ? JSON.parse(body) : body }
        catch (_) { throw new Error('云服务返回格式异常') }
        if (!result) throw new Error('云服务返回格式异常')
        resolve({ result })
      } catch (error) { reject(error) }
    },
    fail(error) {
      const failure = new Error(error.errMsg || '云服务连接失败')
      failure.errNo = error.errNo
      failure.statusCode = error.statusCode
      // 抖音云在 errMsg 末尾附带网关 code 和 logid，errNo 单独用于标识 SDK 错误。
      const code = failure.message.match(/(?:^|[,\s])code\s*=\s*(\d{1,8})(?=[,\s]|$)/i)
      const logId = failure.message.match(/(?:^|[,\s])logid\s*=\s*([a-z\d-]{8,64})(?=[,\s]|$)/i)
      if (code) failure.gatewayCode = code[1]
      if (logId) failure.logId = logId[1]
      reject(failure)
    }
  }))
}

function downloadFile({ fileID, success, fail }) {
  Promise.resolve().then(async () => {
    const cloud = cloudClient()
    await ensureLogin()
    cloud.downloadFile({ cloudPath: fileID.replace(/^cloud:\/\//, ''), success, fail })
  }).catch(fail)
}

module.exports = { callFunction, downloadFile, configured: Boolean(config.envID && config.serviceID) }
