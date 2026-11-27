'use strict'

// 会员状态与广告开通的唯一入口；购买权益由 yunhaiPay 发放。
const { db } = require('../database')
const { createMembershipService } = require('./membershipService')


const membershipService = createMembershipService(db)

exports.main = async (event, { openid }) => {
  try {
    switch (event?.type) {
      case 'getMembershipStatus':
        return { success: true, data: await membershipService.getMembershipStatus(openid) }
      case 'unlockThirdDay':
        return { success: true, data: await membershipService.unlockThirdDay(openid) }
      // 兼容仍会查询解锁配置的旧版页面。
      case 'getForecastUnlockConfig':
        return { success: true, data: { mode: 'membership', updatedAt: 0 } }
      case 'activateMembership':
        return { success: false, code: 'MEMBERSHIP_REQUIRED', errMsg: '请更新小程序，三天预报已免费开放' }
      default:
        return { success: false, errMsg: '未知的会员接口类型' }
    }
  } catch (error) {
    console.error('yunhaiMember error:', error)
    return { success: false, errMsg: error.message || '会员服务调用失败' }
  }
}
