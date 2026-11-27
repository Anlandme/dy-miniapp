const { database, close } = require('./database')
const { queryOrder } = require('./payment')
async function reconcile() {
  const records = database().collection('yunhai_member_orders')
  const pending = records.find({ status: { $in: ['PENDING','PREPAY'] }, benefitApplied: false }).sort({ createdAt: 1 })
  let failures = 0
  for await (const order of pending) {
    try { await queryOrder(order) } catch (_) { failures++ }
  }
  if (failures) throw new Error('部分订单查单失败，下次运行会重试')
}
if (require.main === module) reconcile().catch(error => { console.error(error.message); process.exitCode = 1 }).finally(close)
module.exports = { reconcile }
