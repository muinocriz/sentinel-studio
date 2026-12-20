# 数据、依赖和缓存

## 样例来源

Contains modified Copernicus Sentinel data (2025). 通过 AWS Earth Search C1 L2A 公开目录取得太原 T49SFB、T49SFC 真彩色，裁剪至 EPSG:32649 范围 620000、4168500、650000、4208500 米。2025-04-14 S2B、04-19 S2C、04-29 S2C，同轨 R118。样例 JPEG 为 720 × 960 展示帧，已含文字，不能用作原生四波段模型输入或云量真值。应用随站提供实验模型，普通浏览不会预加载权重。未内置私人数据或第三方底图。正式使用前核查各数据及权重许可。

https://registry.opendata.aws/sentinel-2-l2a-cogs/
COG 解码使用 geotiff.js 2.1.3，许可证见 vendor。SCL 质量为输出预览网格采样估计。
归档使用 fflate 0.8.2，见 vendor/fflate.LICENSE。当前仅支持本应用的 STORE 归档（素材总量 ≤256 MiB）。
视频封装使用 Mediabunny 1.24.0，未修改的浏览器构建见 vendor。MPL 2.0，源代码 https://github.com/Vanilagy/mediabunny/tree/v1.24.0
用户展开地图时请求 OpenStreetMap 标准底图，不预取或打包底图。Leaflet 1.9.4 许可证见 vendor。


快速模式按约 100 米目标选择不超过目标容差的 SCL 金字塔层，源文件缺少合适层时会读取更细层。统计仍按输出像素加权，粗层也会影响无效像素掩膜及覆盖判断。原精度按输出间距选层。仅目录模式只按 RGB 判断有效覆盖，不下载 SCL，图幅最大云量不参与区域质量筛选。仅目录帧详情在图幅云量缺失时显示未知。目录列表使用最大值，缺项按 100 参与显示与筛选。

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

IndexedDB 的 cache 表使用独立 ai-v1 键，按项目、原始素材缓存键、过境与投影网格隔离。记录包含版本号、当前选择、模型摘要、选区、生成时间、原生对照和无标注的增强 PNG。相同模型和区域再次处理会复用本地结果。直接保存无水印的增强 PNG，文件名按项目地区与产品 ID 中的 UTC 过境时间换算为北京时间，格式为 地区_YYYYMMDD_HHmmss.png。失败时提示仅会话保留。原始素材、NDVI、云量、匀色采样均不读增强图。清理站点存储会丢失增强版本，项目 ZIP 不含这些版本。

## 分块处理与 PNG

高清按 384 行原生数据分段补取，每边预留 16 像素上下文。每个推理块保留中央 96 × 96 对应输出，逐行带编码 PNG，原生对照和压缩结果仍占用内存。

原生取数按 10 m 网格对齐。局部结果以裁剪后的地理宽高入库。原生对照图包含末尾不足一个原生像素的余量。下载量提示使用条带及上下文内的四波段 UInt16 原始字节估计，不预测压缩率、缓存或 HTTP 分块。工作缓冲估算包含浮点波段、原生对照与输出行带，不代表浏览器或显存峰值。

## SCL 缓存

SCL 解码窗口独立保存在项目路径隔离的 IndexedDB，按图幅、处理版本、资产、坐标系、覆盖范围和实际金字塔层复用。有效期七天，数据预算 128 MiB、最多 512 条、单窗最多 32 MiB，写入时优先淘汰旧窗口。存储不可用时回退直读。目录及其他波段仍可能需要网络。

## 压缩策略

新增强结果编码时逐行比较 None、Sub 和 Up 残差，跨条带保留上行数据，使用 zlib 6 级无损压缩。已有版本直接保存原始 Blob，不自动重编码。

## 可选导出资源

仅在开启地图叠加时按需向 overpass-api.de、overpass.private.coffee、maps.vk.com 提交当前项目地理边界，查询 OpenStreetMap 现况道路与命名地标。路网优先德国节点，地标优先 Private.coffee，按可用情况换源。无影像上传。样片使用上述固定网格，下载项目使用自身 UTM 网格，无坐标不启用。大范围简化为主干路和主要居民点，地标避让；数据并非历史快照。按投影、范围和图层缓存七天，内存最多六项，IndexedDB（sentinel-studio-osm-v1）最多 24 项，按写入时间淘汰。存储不可用时仅用内存，过期需联网。来源与 ODbL 说明 https://www.openstreetmap.org/copyright 。

导出文字使用 Adobe 思源黑体简体中文可变字体（SIL OFL 1.1），从 jsDelivr 或 Adobe GitHub 加载，网络不可用且无缓存时将提示重试。字体来源 https://github.com/adobe-fonts/source-han-sans 。

## 0.55.0 大幅高清影像分级预览

ai-v1 的 items 可选增加 preview 和 thumb 两个 PNG Blob。保留 blob 为完整成果。旧记录打开时按需补浏览图，无须迁移。随版本一起删除。


## 0.59.0 取图与归档

JPEG 延用原缓存键，PNG 增加格式标识。项目 ZIP v2 按文件头确定 jpg 或 png，保留图片字节与逐帧校验。

项目包保留有序 itemIds，旧包按过境和图幅重新匹配。临时帧未写入缓存时不提交缺帧项目快照。

### Landsat
js/landsat.js 处理 Microsoft Planetary Computer landsat-c2-l2。按卫星、北京时间日期和 WRS 路径分组，保留场景 ID。QA_PIXEL 映射到复核使用的分类子集。匿名签名仅驻留内存，原始波段按区域读取，项目保存展示帧。

Landsat 反射率采用 DN × 0.0000275 − 0.2。多景回读使用项目 itemIds 校验完整场景，NDVI 排除云、影、雪与填充。跨传感器匀色匹配同位置晴空陆地，仅用于展示。

### 全色锐化
js/pan.js 在本地读取同次过境原名 B8，按 UTM 坐标采样，用 3×3 邻域均值提取亮度细节，增益限制在 0.6–1.4。Level-1 与 Level-2 辐射处理不同，结果只用于展示。无效区域透明。

### 0.78 实验模型分发
models/landsat.json 随应用外壳缓存。高清 Worker 先核对清单摘要，再按需获取所选传感器的 ONNX。模型缓存与外壳分开，以相对路径和权重摘要区分。同一批切换传感器时释放旧 Worker，L8 与 L9 共用 OLI。更换权重必须同步更新清单、Worker 中的清单摘要和外壳版本。数据来源与限制见 [LANDSAT](LANDSAT.md)。
