# 云海预测 · 抖音小程序

在抖音开发者工具中导入本目录（含 project.config.json）。项目沿用抖音模板的 AppID，业务代码根目录为 miniprogram，启动页为 pages/prediction/index。

## 本地体验

首页支持搜索已收录的地点（如牛背山）、按定位找附近点、列表和地图切换。首次安装使用微信源工程的 1,139 条地点快照，沿用地点审核和准入过滤；天地目录同步成功后替换快照。地点接口失败时保留上一次有效目录。

选点后，所有用户均可查看北京时间今天、明天和后天的云海预报。逐小时天气和低云趋势从当前小时显示到后天结束，可切换 GFS 或 IFS。地点目录与预报共用 miniprogram/config.js 中的 tiandiApiToken，由小程序直接请求天地接口。

## 云服务

1. 在抖音云创建 Node 容器服务，用 server 作为 Docker 构建上下文。容器监听 PORT，默认 8000。配置支持事务的 MongoDB 副本集连接 MONGODB_URI 和独立数据库 MONGODB_DB（默认 cloudsea）。会员到账和订单发货在同一事务内提交。
2. 将云控制台的 envID、serviceID 填到 miniprogram/config.js。容器业务路由 /tiandiConfig、/yunhaiPointManager、/yunhaiMember、/yunhaiPay、/yunhaiAdmin 只向本应用的抖音小程序 SDK 网关开放，以网关注入的 X-TT-OPENID 识别用户。禁止在公共 HTTP 入口直接转发这些路径或接纳客户端自填身份头。平台支付消息单独开放 /payment/notify。
3. 在小程序后台登记 request 域名 https://tiandi.space:8081，同时声明定位与管理员选图所需的隐私用途。天地接口 Token 随小程序包分发，更新时修改 miniprogram/config.js 并重新发布。若将 tiandiApiToken 留空，客户端会沿用缓存与 /tiandiConfig 云端配置，可通过 TIANDI_CLIENT_TOKEN 或 tiandi_api_config 集合中 _id 为 client 的文档提供令牌。
4. ADMIN_OPENIDS 使用本抖音小程序的 OpenID，多个以英文逗号分隔。上传群二维码需配置同一抖音云环境的 TOS_BUCKET、TOS_REGION、TOS_ENDPOINT、TOS_ACCESS_KEY_ID 和 TOS_SECRET_ACCESS_KEY。服务端只接收经管理员授权和图片格式校验的上传。
5. 如需运营账单与订单分页，建立 yunhai_member_orders 的两个组合索引，分别为 (virtualPayEnv 升序, createdAt 降序, _id 降序) 和 (openid 升序, createdAt 降序, _id 降序)。

## 广告与交易

miniprogram/config.js 中的 forecastBannerId 和 profileBannerId 分别对应预报页和“我的”页的 Banner 广告位。有效会员可免看这两处广告。fireCloudAppId 可填写关联的抖音火烧云小程序 AppID。留空时不向平台发送无效标识。

交易服务使用 tt.requestOrder 与 tt.getOrderPayment。人民币套餐沿用源工程价格。iOS 钻石数量由 PAY_DIAMONDS_MONTHLY、PAY_DIAMONDS_QUARTERLY、PAY_DIAMONDS_YEARLY、PAY_DIAMONDS_LIFETIME 分别配置，缺少定价的套餐不在 iOS 展示。

在交易控制台开通对应商品类型和支付能力，配置支付消息回调 HTTPS 地址并发布解决方案。在容器设置以下值：

- DY_APP_ID、DY_APP_SECRET、DY_PRIVATE_KEY、DY_KEY_VERSION、DY_PLATFORM_PUBLIC_KEY。两个密钥分别用于签发订单和校验平台支付消息，使用 PEM 格式。
- PAY_TAG_GROUP_ID，填写获准会员商品的标签组。PAY_IMAGE_MONTHLY、PAY_IMAGE_QUARTERLY、PAY_IMAGE_YEARLY、PAY_IMAGE_LIFETIME 为四个套餐的 HTTPS 图片地址。
- 在容器的定时任务中执行 npm run reconcile，补查尚未确认的订单。付款通知须通过平台验签，商户订单号、币种与金额匹配后才发放权益。平台订单中心可通过 pages/order/index 打开该笔订单。

平台接入细节见[通用交易系统接入指引](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/open-capacity/business-monetization/guaranteed-payment/general/basicapi/)、[订单签名](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/develop/server/payment/trade-system/general/order/request-order-data-sign)和[钻石兑换指南](https://developer.open-douyin.com/docs/resource/zh-CN/mini-app/open-capacity/business-monetization/guaranteed-payment/general/diamond-payment/diamond-exchange-guide)。

## 验证

从本目录运行：

```powershell
npm --prefix server ci
node --test tests/*.test.js
```

从 server 目录运行 npm start 可启动 HTTP 服务，GET /health 检查进程存活。联调需要实际云环境、天气源、广告位或商户账号。
