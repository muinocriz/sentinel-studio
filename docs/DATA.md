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
NDVI 与匀色依赖 Earth Search C1 的原始波段和 SCL。高清使用按需加载的 jsDelivr onnxruntime-web 1.22.0 及下述内置模型，也可指定本地 ONNX。派生 PNG 请单独保存，项目包不携带模型和推断结果。

## SEN2SRLite RGBN ×4 实验模型

- [官方权重、模型加载器和许可](https://huggingface.co/tacofoundation/SEN2SR/tree/469e9b3a049f9320ba66b3a39b9655dbd31480b3/SEN2SRLite/NonReference_RGBN_x4) 采用 CC0-1.0。转换器固定来源修订及两份文件的 SHA-256，按 sen2sr 0.8.5 的 CNNSR 和 HardConstraint 前向逻辑构图。仓库内 ONNX 是本项目转换版。
- models/sen2sr-lite-rgbn-x4.onnx 共 3888225 字节，SHA-256 为 adedaacb492c79c6c0d94cbd50296ce9bd43e2a5314a9cda71a3d7ba8342367c。输入 B04/B03/B02/B08 反射率，float32 NCHW 1×4×128×128，输出 1×4×512×512。
- Python 3.12 下安装 numpy==2.3.5、onnx==1.23.2、safetensors==0.8.0 后在项目根运行 python tools/export_sen2sr.py。可追加包含两份原始权重的目录路径。转换无需推理。重新发布时同步 Worker 摘要与应用缓存版本。
- 卷积使用融合权重。按该版上游代码，每个注意力块均读取同一初始特征，只有首尾块参与输出。保留非负截断和双三次插值。将频谱掩膜预先逆移位，对插值结果与 CNN 输出之差进行二维离散傅里叶变换、低通滤波和逆变换，再加回 CNN 输出。实数 MatMul 避免复数 FFT 算子，计算开销可能较高。尚未完成设备性能与参考模型数值对照。
- 仅用户主动预检且 Worker 取得适配器后加载模型。模型使用独立 Cache Storage，按项目路径和摘要隔离。缓存不可用时当次加载仍可继续。运行库和原始波段仍可能需要网络。
大同城区近似取景中心采用 WGS84 经度 113.3000、纬度 40.0833，参考 https://www.latlong.net/place/datong-shanxi-china-27648.html 。原城市索引不变，大同追加为 6，自定义区域使用 -1。
0.24.0 保留太原 0、大同 6，新增预设编号 7 至 15。停用的 1 至 5 仅用于兼容旧项目。城区近似取景点见需求 3.1，不能用于确定行政边界。

## AI 版本的本机存储

IndexedDB 的 cache 表使用独立 ai-v1 键，按项目、原始素材缓存键、过境与投影网格隔离。记录包含版本号、当前选择、模型摘要、选区、生成时间、原生对照和无标注的增强 PNG。相同模型和区域再次处理会复用本地结果。导出时绘制 AI 声明。失败时提示仅会话保留。原始素材、NDVI、云量、匀色采样均不读增强图。清理站点存储会丢失增强版本，项目 ZIP 不含这些版本。
高清按 384 行原生数据分段补取，每边预留 16 像素上下文。每个推理块保留中央 96 × 96 对应输出，逐行带编码 PNG，原生对照和压缩结果仍占用内存。
