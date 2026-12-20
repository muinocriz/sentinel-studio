# 自动化单元测试与静态页冒烟测试

## Node 零依赖单元测试（0.113.0+）

在仓库根目录使用 Node.js 20+ 运行（无需安装任何依赖）：

```bash
node --test tests/unit.test.mjs
```

覆盖内容：
- `js/project-zip.js`：8 路查表 CRC32 测试向量、ZIP32 STORE 往返与篡改拒绝。
- `js/projects.js`：PNG IHDR / JPEG SOF0 宽高文件头解析与魔数校验。
- `js/balance-worker.js`：256 桶计数直方图均值方差与直方图映射、强度缩放、[-18, 18] 钳位及样本不足/低方差保护。
- `js/studio.js`：`escapeHTML` 特殊字符转义。
- `js/catalog.js`：`selectMonthly` 每月优选优先级（月份数 > 条带风险 > Sentinel-2 优先 > 云量）。
- 静态一致性：内置 SEN2SRLite ONNX、`models/landsat.json` 摘要校验，以及 `js/*.js` 与 `sw.js`、`index.html` 版本同步校验。

## 浏览器冒烟测试

从仓库外的父目录启动静态服务并打开项目子路径。浏览器控制台加载 `tests/smoke.js` 的内容即可检查坐标、配对及选片；使用新打开的演示项目。线上 COG 验证单独进行，检查网络为 HTTP 206，断网时有可恢复错误。
