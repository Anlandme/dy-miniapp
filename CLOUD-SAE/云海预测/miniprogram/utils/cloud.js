const config = require('../config')
let client
let session

function cloudClient() {
  if (!config.envID || !config.serviceID) throw new Error('尚未配置抖音云环境和服务')
  if (!client) client = tt.createCloud({ envID: config.envID, serviceID: config.serviceID })
  return client
}

function ensureLogin() {
  if (!session) {
    session = new Promise((resolve, reject) => {
      tt.checkSession({ success: resolve, fail: () => tt.login({ force: false, success: resolve, fail: reject }) })
    }).catch(error => { session = null; throw error })
  }
  return session
}

async function callFunction({ name, data }) {
  const cloud = cloudClient()
  await ensureLogin()
  return new Promise((resolve, reject) => cloud.callContainer({
    path: '/' + name,
    init: { method: 'POST', header: { 'content-type': 'application/json' }, body: data, timeout: 20000 },
    success({ statusCode, data: body }) {
      if (statusCode === 401) session = null
      try {
        const result = typeof body === 'string' ? JSON.parse(body) : body
        if (statusCode !== 200 || !result) throw new Error(result?.errMsg || '抖音云服务暂时无法访问')
        resolve({ result })
      } catch (error) { reject(error) }
    },
    fail(error) { session = null; reject(new Error(error.errMsg || '云服务连接失败')) }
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
