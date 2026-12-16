# 更新日志

## 0.1.1（2026-12-16）

- 新增 macOS ARM64 与 Linux x64（glibc）独立可执行文件，内置 Bun、Solid 和 OpenTUI 原生库。支持 `aceace`、`aceace benchmark`、`aceace lab`。
- 安装版默认将配置、盲注偏好和实验保存在 `~/.aceace/`，不自动加载工作目录的 `.env` 和 `bunfig.toml`。
- GitHub Actions 在两个平台构建并验证归档，版本标签触发 Release，附 SHA-256 校验值与 Homebrew 配方。
- HTTP 实验新增独立预算校验文件，拦截状态与汇总同时回退的情况。恢复旧实验时，从已完成的比赛反查最低请求数和 Token 用量。

## 0.1.0（2026-12-16）

- 支持 2～6 人终端牌桌、本地机器人、模型玩家、对局回放和单场报告。
- Benchmark 支持换座实验、请求与 Token 预算及中断恢复。Strategy Lab 可按完整换座组比较策略。
- 供应商返回的 Token 总量与已知分项冲突时，实验保留预留额度并停止。
- 恢复实验前核对已提交的结果、汇总和录像，避免因结果文件丢失而重复请求。当预算检查点中任一参赛项的累计用量低于汇总时拒绝恢复，允许汇总滞后。
- 先保存比赛结果，再将旧对照报告改名为 `lab.stale.json` 和 `lab.stale.csv`。归档失败后可用 `--resume` 重试，无需重赛。
- 要求 Bun 1.4.5 或更高版本。GitHub Actions 在推送和拉取请求时执行类型检查与测试。
