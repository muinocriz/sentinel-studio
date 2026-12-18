# 样例来源

Contains modified Copernicus Sentinel data (2025). 通过 AWS Earth Search C1 L2A 公开目录取得太原 T49SFB、T49SFC 真彩色，裁剪至 EPSG:32649 范围 620000、4168500、650000、4208500 米。2025-04-14 S2B、04-19 S2C、04-29 S2C，同轨 R118。样例 JPEG 为 720 × 960 展示帧，已含文字，不能用作原生四波段模型输入或云量真值。页面未内置私人数据、模型或第三方底图。正式使用前核查各数据及权重许可。

https://registry.opendata.aws/sentinel-2-l2a-cogs/
COG 解码使用 geotiff.js 2.1.3，许可证见 vendor。SCL 质量为输出预览网格采样估计。
归档使用 fflate 0.8.2，见 vendor/fflate.LICENSE。当前仅支持本应用的 STORE 归档（素材总量 ≤256 MiB）。
视频封装使用 Mediabunny 1.24.0，未修改的浏览器构建见 vendor。MPL 2.0，源代码 https://github.com/Vanilagy/mediabunny/tree/v1.24.0
用户展开地图时请求 OpenStreetMap 标准底图，不预取或打包底图。Leaflet 1.9.4 许可证见 vendor。


快速模式按约 100 米目标选择不超过目标容差的 SCL 金字塔层，源文件缺少合适层时会读取更细层。统计仍按输出像素加权，粗层也会影响无效像素掩膜及覆盖判断。原精度按输出间距选层。仅目录模式只按 RGB 判断有效覆盖，不下载 SCL，图幅最大云量不参与区域质量筛选。缺失图幅云量显示未知。

## 站内下载和派生图

CDSE 站内流程依赖运营方为当前站点批准授权码公开客户端，允许 S256、精确的站点子路径 cdse-callback.html、页面来源及 OData 下载权限。令牌交换、目录和下载链路均需允许浏览器跨域请求。只输入公开 Client ID，不填写密钥。断开会清除本页令牌，不退出官网会话。可继续使用官网手动下载。目录按 AWS 产品全名关联，原产品 ZIP 独立保存。
NDVI 与匀色依赖 Earth Search C1 的原始波段和 SCL。高清使用按需加载的 jsDelivr onnxruntime-web 1.22.0 和用户本地 ONNX，未附模型。派生 PNG 请单独保存，项目包不携带模型和推断结果。
