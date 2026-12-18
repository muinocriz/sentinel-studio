# 样例来源

Contains modified Copernicus Sentinel data (2025). 通过 AWS Earth Search C1 L2A 公开目录取得太原 T49SFB、T49SFC 真彩色，裁剪至 EPSG:32649 范围 620000、4168500、650000、4208500 米。2025-04-14 S2B、04-19 S2C、04-29 S2C，同轨 R118。样例 JPEG 为 720 × 960 展示帧，已含文字，不能用作原生四波段模型输入或云量真值。页面未内置私人数据、模型或第三方底图。正式使用前核查各数据及权重许可。

https://registry.opendata.aws/sentinel-2-l2a-cogs/
COG 解码使用 geotiff.js 2.1.3，许可证见 vendor。SCL 质量为输出预览网格采样估计。
归档使用 fflate 0.8.2，见 vendor/fflate.LICENSE。当前仅支持本应用的 STORE 归档（素材总量 ≤256 MiB）。
视频封装使用 Mediabunny 1.24.0，未修改的浏览器构建见 vendor。MPL 2.0，源代码 https://github.com/Vanilagy/mediabunny/tree/v1.24.0
用户展开地图时请求 OpenStreetMap 标准底图，不预取或打包底图。Leaflet 1.9.4 许可证见 vendor。


快速模式按约 100 米目标选择不超过目标容差的 SCL 金字塔层，源文件缺少合适层时会读取更细层。统计仍按输出像素加权，粗层也会影响无效像素掩膜及覆盖判断。原精度按输出间距选层。仅目录模式只按 RGB 判断有效覆盖，不下载 SCL，图幅最大云量不参与区域质量筛选。缺失图幅云量显示未知。