# Landsat 高清模型

工坊提供通用 ×3 ONNX 接口。当前没有内置 FENet、OmniSR 或 RDN 权重。内置 SEN2SRLite 属于 ×4 跨传感器实验。请勿根据视觉锐度推断地物存在或消失。

## 浏览器中如何选模型

| 入口 | 适用条件 | 输出网格 |
|---|---|---|
| 内置轻量 ×3 | 按 L5、L7、L8/9 匹配自训权重，自动跳过 L4 | 30 m → 10 m |
| B8 融合后 ×3 | L7–9 需要匹配的全色数据，选区单边最多 37.5 km | 15 m → 5 m |
| 本地 RGBN ×3 | 自备 float32 NCHW ONNX，支持 128 → 384 或 160 → 480 | 常规输入为 30 m → 10 m |

取图阶段的 B8 锐化缺失时可保留普通彩色。高清阶段显式选择融合模型时需要有效 B8，无法取得时可更换选区或改用常规模式。近红外仅重采样，融合输入未专项训练。模型文件与摘要见[模型清单](../models/landsat.json)。

## 权重与转换

[Land2Sent](https://github.com/RSandAI/Land2Sent) 公开对比结果及下载入口。仓库未附模型定义和再分发条款。当前环境访问两个 Drive 目录均跳转到登录页。未核实作者的逐通道归一化参数、具体网络构造和权重键。文件名相同不足以判断兼容性。

离线工具依赖 Python 3.11、PyTorch 2.7、NumPy、ONNX。Python 只在转换和训练时使用。模型代码和配置会执行本地 Python，只使用可信来源。新建独立输出目录，勿提交私有权重与训练数据。

1. 根据训练方配置复制 tools/rgbn.json，把 factory 设为本地模型模块和构造函数，例如 my_models:make_fenet。模块应在 Python 搜索路径中。kwargs 填写实际构造参数。OmniSR、RDN 同理，需原训练代码及对应四通道 ×3 检查点。
2. state_path 为嵌套键数组，prefix 为统一参数名前缀。默认顶层权重、无前缀。加载要求参数完全一致。模型输入输出均须红、绿、蓝、近红外顺序，其他顺序需在模型定义中调整。
3. 输入按物理反射率乘 input_scale 加 input_bias，输出按模型结果乘 output_scale 加 output_bias 还原。四项均按通道设置。未确认归一化时不要猜测。
4. 在仓库根目录执行下列命令。导出固定 128 到 384 像素的 float32 NCHW 图。浏览器在本地模型入口选择生成的 ONNX。导出完成不代表 WebGPU 支持其中全部算子。

```sh
python tools/landsat_sr.py model.json out/l8 --checkpoint weights.pt --sensor L8
```

## L5 与 L7 分开微调

按地点和过境分离训练与留出场景。每个训练文件为一个 NPZ，sensor 是 L5 或 L7 标量字符串，lr 为 4×128×128、hr 为 4×384×384 的 RGBN 物理反射率数组，valid 为 384×384 布尔有效区。使用同区域、同期、共注册、光谱一致化后的有授权参考资料。剔除云影、雪、饱和、条带缺失和真实变化。L5 无同期 Sentinel-2 数据，不能用后来的城市面貌监督早期场景。缺少高分辨率真值时可用原图模拟 90→30 米退化进行尺度迁移研究，必须单独标记，不可称为 10 米实测监督。

```sh
python tools/landsat_sr.py model.json out/l5 --checkpoint weights.pt --sensor L5 --pairs data/L5
python tools/landsat_sr.py model.json out/l7 --checkpoint weights.pt --sensor L7 --pairs data/L7
```

每轮更新 latest.pt，配合输出目录的 config.json 可以从已保存参数重新启动，优化器重新初始化。仅有配对数据时，可用 tools/rgbn.json 并去掉 --checkpoint 训练小型残差基线。该基线独立于上述三种模型。未提供配对数据，未执行训练、转换或精度验证。

## 工坊自训的轻量 RGBN ×3 实验模型

[训练数据](https://huggingface.co/datasets/lopmaybay/HP-Landsat5789-Sentinel2/tree/6c89565fcb42f05655e39eb6f36bae90fca38dff)由 lopmaybay 发布，数据卡标注 MIT。原始观测来自 USGS Landsat Collection 2。仅使用 WRS 126/046 同一区域的四份 LANDSAT_*_C02_T1_L2_*.tif，未再分发原始数据。L5 为 1986-10-30，L7 为 2001-11-16，L8 为 2013-10-08，L9 为 2025-01-02。文件摘要见 tools/train_land_lite.py。

按传感器选 RGBN，排除 QA_PIXEL 低六位标记、饱和和无效反射率。以 3×3 面积均值构造 90 米输入，监督目标为同景 30 米观测。训练时随机裁切、旋转，四景共用 600 步，随后 L5、L7、L8/9 各微调 160 步。三层卷积和像素重排预测双线性插值残差，单通道修正上限为 0.035 反射率。每个模型 34486 字节，SHA-256 见 models/landsat.json。L4 无对应训练样本。

**限制**：仅有单一区域四景，缺少独立验证集与真实 10 米标签。应用至 30→10 米属于跨尺度实验，未评估城市、矿山、雪地等场景的泛化能力。禁止用来确认地物变化或计算定量指数。未做浏览器、算子或精度测试。以上权重独立于 Land2Sent。

复现环境为 Python 3.12、PyTorch 2.7.1 CPU、NumPy、tifffile、imagecodecs 和 ONNX。将四个原名文件放在同一目录，指定一个尚不存在的输出目录。

```sh
python tools/train_land_lite.py /path/to/scenes /path/to/output
```
