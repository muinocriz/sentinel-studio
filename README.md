# 观时 · Sentinel-2 兴趣区域工坊

面向 GitHub Pages 的静态交互原型，工作名“观时”。双击 index.html 即可体验。随包提供三张太原实拍样例，无 CDN、无密钥、无运行时安装步骤。正式使用请通过 Pages 或 localhost 打开，以获得稳定的浏览器存储和安全上下文。

推荐路径：切换三张日期 → 排除并恢复 → 进入双图拖动分界 → 打开一键高清检查局部参数 → 预览延时 → 查看项目归档选项。查询将访问 Earth Search，取图读取公开切片。项目保存在本浏览器，清理站点前请导出 ZIP。

- AI 接手先读 [AGENTS.md](AGENTS.md)
- [产品设计 v0.3](docs/REQUIREMENTS.md)
- [技术边界](docs/ARCHITECTURE.md) · [交互约定](docs/INTERACTIONS.md)
- [Pages 发布](docs/PAGES.md) · [验收表](docs/QA.md) · [待办](docs/ROADMAP.md)
- [样例来源](docs/DATA.md) · [更新日志](CHANGELOG.md)

目录根直接对应 Pages 发布根。目标仓库 muinocriz/sentinel-studio，Pages 尚未核实。没有 package.json，当前不需要 npm build。
检索依赖 proj4 2.15.0，保留于 vendor。公开目录可实时查询，样片为离线入口。
