const {
  callAdminOperations,
  getErrorCode
} = require('../../utils/adminOperations')

Page({
  data: {
    authLoading: true,
    isAdmin: false,
    authError: '',
    openingRoute: ''
  },

  onLoad() {
    this._unloaded = false
    return this.checkAdmin()
  },

  onShow() {
    if (this._shownOnce) return this.checkAdmin()
    this._shownOnce = true
  },

  onUnload() {
    this._unloaded = true
    this._authSerial = (this._authSerial || 0) + 1
  },

  safeSetData(update) {
    if (!this._unloaded) this.setData(update)
  },

  checkAdmin() {
    if (this._unloaded) return Promise.resolve(false)
    if (this._authPromise) return this._authPromise
    const serial = (this._authSerial || 0) + 1
    this._authSerial = serial
    this.safeSetData({ authLoading: true, authError: '', isAdmin: false })
    this._authPromise = callAdminOperations('checkAdmin')
      .then(data => {
        if (serial !== this._authSerial) return false
        const isAdmin = data && data.isAdmin === true
        this.safeSetData({
          authLoading: false,
          isAdmin,
          authError: isAdmin ? '' : '当前抖音账号没有运营管理权限。'
        })
        return isAdmin
      })
      .catch(error => {
        if (serial !== this._authSerial) return false
        const forbidden = getErrorCode(error) === 'FORBIDDEN'
        this.safeSetData({
          authLoading: false,
          isAdmin: false,
          authError: forbidden ? '当前抖音账号没有运营管理权限。' : '管理员身份暂时无法确认，请稍后重试。'
        })
        return false
      })
      .finally(() => {
        if (serial === this._authSerial) this._authPromise = null
      })
    return this._authPromise
  },

  retryAdminCheck() {
    return this.checkAdmin()
  },

  openAdminCommunityGroup() {
    return this.openAdminRoute('/pages/admin-community-group/index', 'group', '交流群管理暂时无法打开，请重试')
  },

  openAdminBills() {
    return this.openAdminRoute('/pages/admin-bills/index', 'bills', '订单管理暂时无法打开，请重试')
  },

  openAdminRoute(url, key, failTitle) {
    if (this._unloaded || this.data.authLoading || !this.data.isAdmin || this.data.openingRoute) return
    this.safeSetData({ openingRoute: key })
    tt.navigateTo({
      url,
      fail: () => {
        if (!this._unloaded) tt.showToast({ title: failTitle, icon: 'none' })
      },
      complete: () => this.safeSetData({ openingRoute: '' })
    })
  }
})
