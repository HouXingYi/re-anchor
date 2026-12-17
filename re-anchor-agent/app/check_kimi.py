"""Kimi 开放平台连通性检测的命令行薄入口模块。

职责说明：
- 保持仓库根目录 `package.json` 中的 `pnpm check:kimi`（执行 `python -m app.check_kimi`）完全向后兼容；
- 具体只读 `/v1/models` 校验实现已收敛到 `app.cli.kimi_check`，本文件仅做薄委派与符号透出。
"""

from app.cli.kimi_check import main, verify

__all__ = ["main", "verify"]


if __name__ == "__main__":
    main()
