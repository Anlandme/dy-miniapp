const MEMBER_PLANS = Object.freeze({
  monthly: Object.freeze({
    id: 'monthly', name: '月卡', priceFen: 390, priceText: '¥3.9', durationMonths: 1,
    promoText: '约 ¥0.13/天', memberType: 'monthly'
  }),
  quarterly: Object.freeze({
    id: 'quarterly', name: '季卡', priceFen: 990, priceText: '¥9.9', durationMonths: 3,
    promoText: '约 ¥3.3/月', memberType: 'quarterly'
  }),
  yearly: Object.freeze({
    id: 'yearly', name: '年卡', priceFen: 2990, priceText: '¥29.9', durationMonths: 12,
    promoText: '约 ¥2.5/月', memberType: 'yearly'
  }),
  lifetime: Object.freeze({
    id: 'lifetime', name: '长期卡', priceFen: 9900, priceText: '¥99', lifetime: true,
    promoText: '一次购买，长期有效', memberType: 'lifetime'
  })
})

const LIFETIME_EXPIRE_AT = Date.parse('2099-12-31T15:59:59Z')
const addCalendarMonths = (timestamp, months) => {
  const date = new Date(timestamp)
  const day = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + months)
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()
  date.setUTCDate(Math.min(day, lastDay))
  return date.getTime()
}

const calculateMembershipExpiry = (currentExpireAt, plan, currentTime) => {
  if (plan.lifetime) return LIFETIME_EXPIRE_AT
  if (Number(currentExpireAt || 0) >= LIFETIME_EXPIRE_AT) return LIFETIME_EXPIRE_AT
  return addCalendarMonths(Math.max(currentTime, Number(currentExpireAt || 0)), plan.durationMonths)
}

module.exports = { MEMBER_PLANS, calculateMembershipExpiry }
