function platform() {
  return String(tt.getSystemInfoSync().platform || '').toLowerCase() === 'ios' ? 'ios' : 'android'
}

function checkout(payment) {
  if (!payment?.data || !payment?.byteAuthorization) return Promise.reject(new Error('缺少签名订单'))
  return new Promise((resolve, reject) => {
    tt.requestOrder({ ...payment, success({ orderId }) {
      if (!orderId) return reject(new Error('平台未返回订单号'))
      tt.getOrderPayment({ orderId, success: resolve, fail(error) {
        if (Number(error.errNo) === 9) return resolve({ orderId, pending: true })
        reject(Number(error.errNo) === 4 ? new Error('用户取消支付') : error)
      } })
    }, fail: reject })
  })
}
module.exports = { platform, checkout }
