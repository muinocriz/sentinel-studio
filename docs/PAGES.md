# GitHub Pages 交付与旧版排查

仓库 [muinocriz/sentinel-studio](https://github.com/muinocriz/sentinel-studio) 使用静态资源，预期入口为 [Sentinel Studio](https://muinocriz.github.io/sentinel-studio/)。推送 master 仅说明源码已更新，实际部署状态另查 Pages 记录。

## 发布清单

1. 确认 Pages 发布源对应 master 根目录或等效发布工作流。保留根目录 index.html、sw.js、.nojekyll（如有）、cdse-callback.html，以及 js、vendor、assets、models 和依赖许可。tools 中的模型转换脚本不参与网页运行。
2. 资源按仓库子路径解析。默认 ONNX 位于 models/sen2sr-lite-rgbn-x4.onnx，随站发布，按需下载。模型更新需同步 js/hd-worker.js 中的 SHA-256、文件字节数及 [来源说明](DATA.md)。运行库按需从 jsDelivr 获取。
3. 应用资源变动时同步 index.html 的版本号和 sw.js 的应用外壳版本（`shellVersion`）及资源清单；第三方库（`vendor` 桶）或样片/基础资源（`assets` 桶）升级时单独递增对应桶版本，普通应用更新不再重复下载未变动的第三方库与样片。Leaflet、GeoTIFF、fflate 与 Mediabunny 首屏不阻塞加载，按需触发并由 Service Worker 离线缓存。单纯补文档不改变应用版本。静态缓存使用批量写入，清单中的文件缺失可能导致新 Service Worker 安装失败。
4. 使用 CDSE 时，公开客户端的回调地址需与页面显示的完整 HTTPS 路径一致，包括仓库子目录和 cdse-callback.html。不得在静态资源内加入密码或客户端密钥。

## 按功能定位发布遗漏

- **匀色**。核对 `js/balance.js`、`js/balance-worker.js` 和 `js/balance-gpu.js`。能用 CPU 完成处理不能证明 GPU 路径已加载。
- **哨兵高清**。除推理 Worker 外，检查 `js/hd-png-worker.js`。后台编码不可用时可回退同步编码。
- **JAXA ALOS 本地追加**。核对 `js/alos-worker.js` 与 `js/projects.js` 随静态站点发布。该入口处理本地 ORI 文件，不依赖 JAXA 在线目录 API；实景对齐与归档往返见 [QA](QA.md)。
- **Landsat**。静态清单包含 `models/landsat.json`，还需发布其引用的三个 ONNX 文件。核对[模型清单](../models/landsat.json)中的文件名和摘要。外壳缓存成功并不代表权重已下载。

## 页面仍显示旧版

1. 对照右上角版本、[更新日志](../CHANGELOG.md)和 Pages 实际部署提交。文档提交可能比应用版本新。先确认正在访问正确域名及仓库路径。
2. 打开工坊自动检查更新，点击版本号可手动检查。新版就绪后可稍后更新，保存项目并完成任务后再确认刷新。其他窗口只提示，不自动刷新。 从 0.79.0 及更早版本迁移时，保存后关闭全部工坊标签页和独立窗口再打开。
3. 仍未更新时查看开发者工具中的 Service Worker 状态和静态请求，关注安装失败、等待激活、路径错误及资源 404。仅模型加载失败时检查模型响应和摘要、运行库网络、WebGPU 及设备能力。
4. **不要直接清除站点数据**。清理前导出项目并单独保存增强 PNG。IndexedDB 与应用缓存用途不同，同域其他项目也可能受到影响。

## 离线范围

应用外壳按项目路径隔离，默认模型另行缓存。已加载的工作台与已存素材可用于离线浏览。目录、在线底图、缺失波段、CDSE 以及首次运行库加载仍依赖网络。部署验收见 [QA](QA.md)。

[GitHub Pages 发布源参考](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
