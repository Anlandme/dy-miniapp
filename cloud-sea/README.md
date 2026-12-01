# 云海预测 · 抖音小程序

在抖音开发者工具中导入本目录（含 project.config.json）。项目沿用抖音模板的 AppID，业务代码根目录为 miniprogram，启动页为 pages/prediction/index。

## 本地体验

首页支持搜索已收录的地点（如牛背山）、按定位找附近点、列表和地图切换。首次安装使用微信源工程的 1,139 条地点快照，沿用地点审核和准入过滤；进入小程序时优先读取本地完整目录。完整目录永久保存在本地。每次进入或回到前台时，后台同步一轮，每页 50 个地点；已有同步任务时继续该任务。单设备的地点列表请求至少间隔 10 秒，包括分页、重试和重启续传。收到 HTTP 429 时遵循 Retry-After，缺省等待 60 秒。中断的分页进度保留 24 小时。全部分页校验通过后，按地点 ID 对比新增和删除；首次同步或地点集合有变化时才写入完整目录。

选点后，所有用户均可查看北京时间今天、明天和后天的云海预报。逐小时天气和低云趋势从当前小时显示到后天结束，可切换 GFS 或 IFS。小程序在首次进入和从后台回到前台时各调用一次云函数获取令牌。地点目录与单点预报共用本次进入的内存令牌，由前端携带 Bearer 请求头直连。

## 云服务

1. 在抖音云创建 Node 容器服务，用 server 作为 Docker 构建上下文。容器监听 PORT，默认 8000。配置支持事务的 MongoDB 副本集连接 MONGODB_URI 和独立数据库 MONGODB_DB（默认 cloudsea）。会员到账和订单发货在同一事务内提交。
2. 将云控制台的 envID、serviceID 填到 miniprogram/config.js。容器业务路由 /yunhaiPointManager、/yunhaiMember、/yunhaiPay、/yunhaiAdmin 只向本应用的抖音小程序 SDK 网关开放，以网关注入的 X-TT-OPENID 识别用户。禁止在公共 HTTP 入口直接转发这些路径或接纳客户端自填身份头。平台支付消息单独开放 /payment/notify。
3. 在抖音云部署 Node.js 云函数工程 `cloudfunctions/forecast-auth`，通过本应用的 SDK 网关开放 `POST /tiandiConfig`。预报接口密钥写在该工程的 `tiandiConfig.js` 中。将云环境 ID 和该函数服务 ID 分别填入 `miniprogram/config.js` 的 `envID`、`forecastAuthServiceID`。函数使用抖音 SDK 上下文确认用户身份后返回令牌。
4. 在抖音小程序后台登记 request 合法域名 `https://api.mysunset.cn`。客户端直接请求 `GET /api/cloud/points?page=1` 和 `GET /api/cloud/points/{id}/forecast?source=gfs`（也支持 `ifs`），请求头使用 `Authorization: Bearer <token>`。声明定位与管理员选图所需的隐私用途。
5. ADMIN_OPENIDS 使用本抖音小程序的 OpenID，多个以英文逗号分隔。上传群二维码需配置同一抖音云环境的 TOS_BUCKET、TOS_REGION、TOS_ENDPOINT、TOS_ACCESS_KEY_ID 和 TOS_SECRET_ACCESS_KEY。服务端只接收经管理员授权和图片格式校验的上传。
6. 如需运营账单与订单分页，建立 yunhai_member_orders 的两个组合索引，分别为 (virtualPayEnv 升序, createdAt 降序, _id 降序) 和 (openid 升序, createdAt 降序, _id 降序)。

## 广告与交易

当前首页只提供地点选择与云海预报。miniprogram/config.js 中的 forecastBannerId 对应预报页的 Banner 广告位，留空时不加载广告。有效会员可免看预报广告。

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
