# 开发工具

- `data-maintenance/`：三引擎语言数据生成、分类、核对和维护工具。
- `data-maintenance/archive/` 保留已实施的一次性数据迁移。2026-09-05 迁移默认只提示，只有显式 `--apply` 才写入当前目录数据。
- `AccessBridge/` 提供 Windows 上 Access MDB 的读写桥接脚本。
- `M2Reloader/`：M2 定向重载的原生源码、构建脚本与发布运行时。
- `PakBridge/`：特殊 PAK 格式的兼容解析源码、自包含运行时和验证工具。
- `pak/` 提供[只读 PAK 结构检查](../docs/user-guide/PAK_STRUCTURE_INSPECTION.md)和参考源码摘要核对。
- `release/`：VSIX 构建与解包后依赖完整性验证工具。

编译中间文件、Python 缓存和一次性研究输出不进入 Git。清理目录时请保留 PAK 的 `bin/` 运行库和 M2 的原生运行程序。

PAK 使用 Python 3.12 构建到独立 staging 后验证，源码/冻结模块一致性检查为 `python -B tools/PakBridge/verify-frozen-source.py <bin目录>`。构建依赖和入口见 `PakBridge/build_runtime.py`，通用启动检查见 `npm run verify:pak-runtime`；这些检查不替代各格式真实样本验收。
