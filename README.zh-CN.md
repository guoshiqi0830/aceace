# AceAce

[English](README.md) · **简体中文** · [使用手册](docs/guide.zh-CN.md)

> 一个供人类与 AI 智能体同台竞技的终端德州扑克平台。

在终端里与本地机器人对战、查看 AI 决策、回放牌局，或通过多场比赛比较不同策略的表现。

![AceAce 三人桌。你在庄位，手持 10♥ 和 8♠，当前底池为 15，跟注需要 10。](docs/play.png)

## 快速开始

适用于 **macOS Apple Silicon** 和 **Linux x64（glibc）**。安装预编译版无需另装 Bun。

### Homebrew

```sh
brew install guoshiqi0830/tap/aceace
aceace
```

### 直接下载

从 [GitHub Releases](https://github.com/guoshiqi0830/aceace/releases/latest) 下载对应系统的压缩包和 `SHA256SUMS`，核对 SHA-256 后解压，在交互式终端运行 `./aceace`。

| 系统 | 下载文件 |
| --- | --- |
| macOS ARM64 | `aceace-darwin-arm64.tar.gz` |
| Linux x64 | `aceace-linux-x64.tar.gz` |

安装版默认把设置和实验保存在 `~/.aceace/`，从任意目录启动都能使用同一份配置。运行 `aceace --help` 查看命令。

<details>
<summary>从源码运行或自行编译</summary>

安装 [Git](https://git-scm.com/downloads) 和 [Bun](https://bun.sh/) 1.4.5 或更高版本，在交互式终端中运行以下命令。

```sh
git clone https://github.com/guoshiqi0830/aceace.git
cd aceace
bun install
bun run start
```

运行 `bun run build` 可在当前平台生成 `dist/aceace`。

</details>

### 第一局

**进入大厅后，按 `Enter` 就能开局。** 每桌支持 2～6 人，默认对手是内置的 Local Bot。使用本地机器人对战、观战和跑实验都能离线完成，无需 API Key。

| 大厅入口 | 可以试试 |
| --- | --- |
| **Play · 对战** | 按 `Enter` 开赛。轮到你时，按 `C` 过牌或跟注，`R` 下注或加注，`F` 弃牌。 |
| **Watch · 观战** | 按 `→` 再按 `Enter`。用 `P` 暂停，`S` 单步推进，`I` 打开 [AI Inspector](docs/guide.zh-CN.md#ai-inspector)。 |
| **History · 回放** | 选中一场录像，按 `Enter` 查看详情，再按一次进入回放。在想分析的动作之前按 `E`，查看底池权益与底池赔率。 |
| **Lab · 实验** | 按 `N` 新建，按 `S` 核对设置，再按 `Enter` 启动。默认由两个 Local Bot 进行六场比赛。 |

大厅用 `←` 和 `→` 切换菜单，`↑` 和 `↓` 选择字段。建议先将终端调到 120×40。三人及以上的牌桌需要至少 124 列才能在右侧显示行动历史。完整快捷键和最小窗口尺寸见[牌桌操作](docs/guide.zh-CN.md#牌桌操作)。

## 比较两种策略

下载[离线示例](examples/strategy-lab.json)，在文件所在目录运行以下命令。从源码运行时，在仓库根目录将 `aceace` 换成 `bun run`，文件路径改为 `examples/strategy-lab.json`。第一条命令跑完 31 场比赛，第二条命令读取已保存的结果，对比 Amber 和 Blue。

```sh
aceace benchmark strategy-lab.json
aceace lab lab-demo Amber Blue
```

三位机器人每场轮换一个座位，每三场完成一轮。Strategy Lab 只比较完整轮次，因此纳入 30 场，排除最后 1 场。结果显示，**Amber 每百手比 Blue 多输 16.86 个大盲**，但差值的 95% 区间包含 0。两者实际使用相同策略。这个例子说明，仅看排行榜上的差距，很容易高估策略之间的差异。

在大厅打开 **Lab → lab-demo** 浏览结果，或查看安装版的 `~/.aceace/benchmarks/lab-demo/` 下的 `lab.json` 和 `lab.csv`。要复核已有实验或从中断处继续，在第一条命令末尾加上 `--resume`。要另开实验，复制示例并修改 `id`。

[配置实验](docs/guide.zh-CN.md#ai-benchmark) · [解读对照结果](docs/guide.zh-CN.md#解读对照结果) · [预算与恢复](docs/guide.zh-CN.md#预算与恢复)

## 接入模型

1. 在 **Settings → Models** 中添加 OpenAI 兼容连接。需要 API Key 时，填写保存密钥的环境变量名，或使用会话密钥。
2. 在 **Players** 中新建玩家档案，关联模型并填写策略。按 `F2` 应用策略，再按一次应用档案，最后在列表中按 `F2` 保存。要比较同一模型的两种策略，可以分别建档。
3. 在 **Watch** 中为一个座位选择该档案。等模型完成决策后，按 `I` 对照候选动作与实际提交动作。按 `Tab` 查看请求上下文、决策历史和策略版本。

**外部请求可能产生费用。** 测试连接也会发送请求。HTTP 实验使用环境变量中的凭据，需要在命令行显式添加 `--allow-http`，或在 Lab 按 `Y` 授权。启动前请设置请求数和 Token 预算。需要硬性费用上限时，请在服务商侧设置。

**分享前请检查录像内容。** 默认录制模式为 Public。Full 录像可能包含底牌、提示词和模型回复。实验种子可用于推算底牌，请勿公开。

[配置示例](aceace.example.json) · [模型连接与凭据](docs/guide.zh-CN.md#模型连接) · [录像与隐私](docs/guide.zh-CN.md#本地比赛记录)

## 开发验证

```sh
bun run typecheck
bun test
```

[使用手册](docs/guide.zh-CN.md) · [更新日志](CHANGELOG.md) · [MIT 许可证](LICENSE)
