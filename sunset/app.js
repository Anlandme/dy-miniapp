const { createKeySession } = require('./utils/forecast/cloud');
// 小程序当前连接 prod；开发测试时可切换为 dev。
const CLOUD_ENVIRONMENT = 'prod';
const CLOUD_CONFIG = {
  dev: { envID: 'env-sZD6LYfFFB', serviceID: '1mk1mmuwoiayx' },
  prod: { envID: 'env-0dnZyyZzFE', serviceID: '1mk1mmuwoiayx' }
};

App({
  onLaunch() {
    this.globalData = { cloud: tt.createCloud(CLOUD_CONFIG[CLOUD_ENVIRONMENT]) };
  },
  onShow() {
    this.getForecastKey = createKeySession(this.globalData.cloud);
    this.getForecastKey().catch(() => {}); // 页面请求会重试并显示错误。
  }
});
