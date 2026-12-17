# GitHub Pages 交付

当前交付为静态源码，使用 HTTPS 或 localhost。推送代码并不自动启用 Pages。发布前确认样例和文档均允许公开。

1. 将解压后的目录内容放入目标仓库发布根，确保 index.html 与 .nojekyll 在同一层，避免多套一层文件夹。若不希望公开开发文档，可发布入口及全部运行资源（含 assets、vendor、js、sw.js 与对应许可证）。
2. 在仓库 Settings → Pages 选择从分支发布，选择实际分支与 /(root)。切勿覆盖已有站点。站点访问地址通常为 https://<owner>.github.io/<repo>/。
3. 在部署结果检查入口、刷新、移动端、浏览器控制台及下载请求。仅回退相应版本，不清空用户缓存。

正式构建建议使用 Vite 相对 base、哈希路由或页内状态。按 import.meta.url 解析 Worker、WASM 与模型资源。禁止从域名根绝对定位文件。离线缓存以项目路径限制作用域，按版本更新应用外壳，不主动清理其他项目。GitHub Pages 同一用户域下多个仓库可能共享同源存储，键名和数据库按项目命名，敏感信息不放同源存储。运行时检查隔离与多线程可用性，提供单线程方案。

参考 https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site
所有应用资源在 sw.js 里按白名单缓存。每次改动应用文件同步更新版本，测试断网刷新。私有仓库可用的 Pages 权限与可见性应在发布前单独确认。
