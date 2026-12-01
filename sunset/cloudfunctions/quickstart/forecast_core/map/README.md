# 中国区域热力图裁剪

`china-boundary.gcj02.json` 是阿里云 DataV 全国边界快照，下载于 2026-10-27：

- 来源：https://geo.datav.aliyun.com/areas_v3/bound/100000.json
- 提供方说明：https://help.aliyun.com/zh/datav/datav-7-0/user-guide/map-data-format-1
- 覆盖全国外轮廓及岛屿，保留源文件全部 277 个多边形，包括台湾、海南、港澳和南海相关轮廓；不手绘或用矩形替代国界。
- 数据用于天气图像的显示遮罩；腾讯原生底图保持原有边界和标注。

`chinaMask.js` 把 GCJ02 轮廓近似转为 WGS84，再按预报 PNG 的 Web 墨卡托投影栅格化。边缘使用 2× 采样；原有颜色和透明度保持，境外像素透明。主热力图和部分数据条纹层共用遮罩，图像尺寸与定位范围不变，不重算预报。按图像尺寸和边界缓存遮罩。

PNG 编解码使用纯 JavaScript 依赖 `pngjs@7.0.0`。部署 `predictionFunction` 时选择云端安装依赖。调整轮廓或裁剪规则后递增 `CLIP_VERSION`，避免客户端复用旧显示版本。
