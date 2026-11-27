'use strict'

const { db, database } = require('../database')
const cloud = require('../storage')
const {
  AdminError,
  assertAdmin,
  createAdminOrderService,
  isAdminOpenid
} = require('./adminOrderService')
const { createCommunityGroupAdminService } = require('./communityGroupAdminService')


const adminOrderService = createAdminOrderService({ database })
const communityGroupAdminService = createCommunityGroupAdminService({ db, cloud })

const OPERATIONS_CONFIG_TYPES = new Set([
  'getCommunityGroupConfig',
  'uploadCommunityGroupQr',
  'setCommunityGroupEnabled'
])

const errorResponse = (error, type) => {
  const code = error instanceof AdminError ? error.code : 'INTERNAL_ERROR'
  const isConfigType = OPERATIONS_CONFIG_TYPES.has(type)
  const message = code === 'FORBIDDEN'
    ? isConfigType ? '无权访问运营配置' : '无权访问管理员订单数据'
    : code === 'INVALID_ARGUMENT'
      ? error.message
      : isConfigType ? '运营配置服务异常' : '管理员订单服务异常'
  return { success: false, code, errMsg: message }
}

exports.main = async (event, { openid }) => {
  const type = event?.type
  try {
    if (type === 'checkAdmin') {
      return { success: true, data: { isAdmin: isAdminOpenid(openid, process.env) } }
    }
    switch (type) {
      case 'getBillSummary':
        assertAdmin(openid, process.env)
        return { success: true, data: await adminOrderService.getBillSummary(event.data || {}) }
      case 'getBillOrders':
        assertAdmin(openid, process.env)
        return { success: true, data: await adminOrderService.getBillOrders(event.data || {}) }
      case 'getCommunityGroupConfig':
        assertAdmin(openid, process.env)
        return { success: true, data: await communityGroupAdminService.getCommunityGroupConfig() }
      case 'uploadCommunityGroupQr':
        assertAdmin(openid, process.env)
        return { success: true, data: await communityGroupAdminService.uploadCommunityGroupQr(event.data || {}) }
      case 'setCommunityGroupEnabled':
        assertAdmin(openid, process.env)
        return { success: true, data: await communityGroupAdminService.setCommunityGroupEnabled(event.data || {}) }
      default:
        throw new AdminError('INVALID_ARGUMENT', '未知的管理员接口类型')
    }
  } catch (error) {
    console.error(`yunhaiAdmin ${type || 'unknown'} failed:`, error?.code || error?.message || error)
    return errorResponse(error, type)
  }
}
