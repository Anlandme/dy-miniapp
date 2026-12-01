'use strict'

const { dySDK } = require('@open-dy/node-server-sdk')
const FORECAST_TOKEN = 'abcd1234@@'

module.exports = async function tiandiConfig(params, context) {
  const { openId } = dySDK.context(context).getContext() || {}
  if (typeof openId !== 'string' || !openId.trim()) {
    return { success: false, errMsg: '请先登录抖音' }
  }

  return { success: true, data: { token: FORECAST_TOKEN } }
}
