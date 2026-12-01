# 朝霞晚霞预报 · 抖音小程序

首页支持定位、地点搜索和地图选点，展示 GFS、IFS、蓝天等级、AOD、日出日落及摄影时段。默认开放今天和明天的点预报，以及今天的热力图。完整观看一次激励视频后，第三天点预报和明天热力图同时开放 24 小时。关闭广告时收到 `isEnded === true` 才发放权益，到期时间保存在本机。

## 运行和部署

1. 用抖音开发者工具打开本目录。`app.js` 当前选择 prod 环境。
2. 将 `cloudfunctions/sunset-forecast` 完整部署到同名抖音云函数服务，安装该目录的依赖，并在云访问控制中授权小程序调用 `POST /forecast`。
3. 在抖音开放平台的 request 合法域名中配置 `https://api.mysunset.cn`。小程序每次进入前台调用云函数的 `getForecastKey` 获取预报密钥，并在本次前台会话的内存中复用。密钥常量位于云函数的 `forecast_core/tiandiAuth.js`。地点搜索走同一云函数的 `geocode` 分支，需配置高德 Web 服务环境变量 `AMAP_KEY`。
4. 在平台配置位置权限和隐私协议。在抖音真机上验证定位、地图的 `addGroundOverlay` 和激励广告位 `xqwr7i5uly2gveccze`。

## 数据流

小程序通过带 Bearer 鉴权的 HTTPS GET 直接请求预报服务的 `/api/sunset/forecast`、`/api/sunset/sun-times`、`/api/sunset/map` 及其同源 PNG 图层。地点坐标从 GCJ02 转为 WGS84，日期按北京时间计算。预报采用接口返回的 GFS 和 IFS 结果，日出日落独立加载。热力图沿用云函数目录里的 DataV 中国轮廓和裁剪算法，客户端使用 pngjs 7.0.0 的浏览器版本处理图像。[预报接口文档](https://api.mysunset.cn/api/sunset/docs)

## 本地验证

在 Node.js 22.10 或更新版本运行 `node --test tests/*.test.js`。测试覆盖取钥、预报转换、图层鉴权与裁剪、广告完成与取消、本地恢复、到期收回以及异步请求隔离。
