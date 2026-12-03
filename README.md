# AceAce

AceAce 是一款终端里的双人无限注德州扑克。每席以 1,000 虚拟筹码开赛，盲注固定为 5/10。大厅的 **Play** 用于人机对战，**Watch** 用于 AI 对战观战。每个 AI 座位可以选内置 Local Bot 或已配置的外部模型。

## 启动

安装 Bun 后，在仓库目录的交互式终端中运行：

```sh
bun install
bun run start
```

内置 Bot 支持离线对战。在大厅用 `↑`、`↓` 或 `Tab` 选字段，`←`、`→` 切换模式和模型，`Enter` 开赛。AI 观战默认最多 20 手，人机默认不限。上限可填正整数或留空。只有已结算的手牌计数，比赛结束时会显示最终筹码和结束原因。

## 外部模型配置

### Codex CLI

将 Codex 示例条目加入 `models.json` 的 `models`，然后在大厅将 **Opponent** 或观战座位切换到 **Codex Luna**。AceAce 用本机 `codex exec` 请求每个行动，使用 CLI 的现有登录。首次使用请运行 `codex login`，也可用 `codex login status` 检查登录状态。Codex 条目使用 `provider: "codex"`，配置中省略 `baseUrl` 和 `apiKeyEnv`。 [模型示例](models.example.json)

Codex 的 `requestOptions` 支持 `reasoning_effort`，默认 `"low"`。可以改为 `"none"`，可用档位取决于所选模型。

### OpenAI 兼容的 HTTP 服务

复制 [models.example.json](models.example.json) 到仓库目录下的 `models.json`，也可通过 `ACEACE_MODELS_FILE` 指向其他文件。DeepSeek 示例使用 `deepseek-flash` 并关闭思考模式。本地服务的 `your-local-model` 需替换为实际模型 ID。

```sh
cp -n models.example.json models.json
bun run start
```

| 字段 | 用途 |
| --- | --- |
| `id` | 配置的唯一 ID，允许字母、数字、下划线、连字符和点 |
| `name` | 大厅和牌桌上的显示名称 |
| `baseUrl` | 服务的 HTTPS 基址，包含服务需要的路径前缀。对 `localhost`、`127.0.0.1`、`[::1]` 也可使用 HTTP。程序会追加 `/chat/completions` |
| `allowInsecureHttp` | 可选。设为 `true` 才允许该模型使用非回环 HTTP 地址 |
| `model` | 请求中发送的实际模型 ID |
| `apiKeyEnv` | 保存 API Key 的环境变量名。无认证服务可省略。程序在选中该模型开赛时读取对应环境变量 |
| `requestOptions` | 可选。提供模型支持的 `reasoning_effort`、`temperature`、`max_tokens`、`max_completion_tokens` 或供应商扩展字段 |
| `thinking` | 兼容旧配置中的 `"disabled"` 和 `"enabled"`，同一条目的 `requestOptions.thinking` 优先 |
| `strategyPrompt` | 可选的策略偏好，HTTP 和 Codex 均可使用 |
| `timeoutMs` | 单次决策的超时毫秒数，省略时为 15,000 |

为需要认证的模型在启动游戏的 shell 中设置对应环境变量，例如 `DEEPSEEK_API_KEY`。配置文件缺失、条目无效或缺少密钥时，仍可改选 Local Bot。修改配置后重新启动 AceAce 以加载新配置。

HTTP 明文传输 API Key 和牌局数据，网络上的其他方可能读取或篡改这些内容。非回环服务请优先使用 HTTPS，只在可信环境内为确有需要的服务显式启用 `allowInsecureHttp`。AceAce 拒绝重定向。

HTTP 适配器只发送已配置的额外参数。`model`、`messages`、`stream` 由 AceAce 设置，认证使用 `apiKeyEnv`。参数受到服务拒绝时走正常失败流程，单次决策只发一次请求。给同一个模型设置不同的配置 ID 和 `strategyPrompt`，即可选择不同的策略。每次请求带上当前座位可见的整手行动历史。

模型服务需要支持非流式 Chat Completions 和单个 JSON 动作。遇到超时、HTTP 错误、解析错误或非法动作时，系统能过牌就过牌，否则弃牌。历史中用 `!` 标记兜底动作。牌桌显示最近决策的耗时及供应商返回的用量。`in`、`out`、`think`、`total` 分别表示输入、输出、推理和总 Token，缺失的指标会省略。

## 牌桌特效

默认开启移动、动作反馈和获胜庆祝。复制示例到仓库根目录的 `effects.json` 后，可分别调整三个开关和初始速度，也可用 `ACEACE_EFFECTS_FILE` 指向其他路径。重新启动后加载配置。 [特效示例](effects.example.json)

```json
{
  "effects": {
    "motion": false,
    "actionFeedback": true,
    "celebration": true,
    "speed": "fast"
  }
}
```

`motion` 控制发牌、翻牌和筹码移动，`actionFeedback` 控制动作标签及座位高亮，`celebration` 控制净收益提示和获胜特效。`speed` 可设为 `"normal"`、`"fast"` 或 `"off"`。关闭动态特效后，行动历史和结算仍可见。运行中按 `M` 切换速度。

获胜等级按手牌结算后相对开局的净收益计算。达到 5、15、40 个大盲分别显示 Win、Big Win 和 Huge Win。低于 5 个大盲的正收益显示 Small Win。平局和未匹配下注退回按各自的结算事件展示。

## 牌桌操作

| 按键 | 操作 |
| --- | --- |
| `F` / `C` | 弃牌，或执行当前合法的过牌 / 跟注。耗尽筹码的跟注会先进入全下确认 |
| `R` | 打开下注或加注预设。用数字键或方向键选择金额，再按 `Enter` |
| `A` | 预览全下的实际投入，按 `Enter` 确认，`Esc` 取消 |
| `←` / `→` | 选择合法动作，默认选中过牌或跟注 |
| `Tab` | 在金额预设与自定义金额之间切换，也可从行动区直接打开金额输入 |
| `Enter` | 确认当前选择。选择下注或加注时先打开金额预设 |
| `Enter` / `Space` | 跳过当前动画，牌桌刷新后可另行确认动作 |
| `Enter` | 在人机模式开始下一手，或在比赛结束后返回大厅 |
| `P` / `S` | AI 观战时暂停或继续，或在暂停时执行一次动作或开启下一手 |
| `H` / `PgUp` / `PgDn` | 展开或关闭行动历史，或在可见的历史面板中翻页 |
| `M` | 循环切换 Normal、Fast、Off。切换时跳过当前动画，新速度用于下一批事件 |
| `B` | 返回大厅。比赛进行中会询问确认，`Enter` 确认，`Esc` 取消 |
| `Esc` / `Ctrl+C` | 退出游戏。在金额、全下确认或历史面板里，`Esc` 先返回行动区 |

金额预设包括 Min、½ Pot、Pot、All-in 和 Custom，以当前合法范围为准。`Add` 表示本次追加筹码，`Total` 表示本街累计投入。面对已有下注时，先将跟注额计入底池，再计算半池和满池加注，半池的小数部分向下取整。自定义金额填写本街累计投入，输入时字母快捷键不会触发牌局或全局操作。

调整窗口大小会保留同一行动的金额输入。宽度达到 94 列时，行动历史显示在右侧。模型等待提示显示已用时间和请求时限，兜底动作在座位和历史中用 `!` 标记。最后一手的 Hand result 和整场 Match result 分开显示。达到最大手数时，按最终筹码显示领先者或平局。

观战窗口小于 42 列或 18 行时会暂停并取消待决策的请求。放大后按 `P` 继续。`B` 返回大厅和 `Esc` 退出在小窗口中仍然可用。

## 开发验证

```sh
bun run typecheck
bun test
```
