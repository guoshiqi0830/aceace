# Design

## Context

当前仓库只有 README 和 OpenSpec 脚手架。首版在一个本地进程内运行，所有牌局状态放在内存中。两席各以 1,000 虚拟筹码开赛，盲注固定为 5/10。两种比赛模式共用牌局规则。双人盲位、行动顺序和最小加注以 Poker TDA 的规则为参考。 [牌局规则](specs/holdem-engine/spec.md) · [Poker TDA 规则](https://www.pokertda.com/view-poker-tda-rules/)

## Goals / Non-Goals

**Goals**

- 牌局引擎可以在没有终端或网络的测试环境中运行。
- 终端界面和模型适配器都通过明确的可见视图访问牌局，所有动作经过同一套规则校验。
- 在引擎开发前，用可运行的牌桌原型验证观感、键盘路径、动画和终端适配。

## Decisions

### 运行时和终端界面

用 Bun 运行 TypeScript，使用 `@opentui/core`、`@opentui/solid` 和 SolidJS。Bun 使用 `@opentui/solid/preload` 转换 TSX。Solid 通过信号更新牌桌视图，在开赛、牌桌、结算三个场景管理键盘焦点。退出和异常结束时由入口统一销毁 renderer。 [OpenTUI Solid 文档](https://opentui.com/docs/bindings/solid/) · [运行时与平台支持](https://opentui.com/docs/getting-started/runtime-support/)

静态原型使用样例牌面和事件验证牌桌布局、卡牌辨识度、筹码移动和最短键盘操作路径。以牌面、筹码和行动座位为视觉焦点，形成终端牌桌的游戏感。宽屏采用顶部牌局信息、中央牌桌、右侧历史和模型状态、底部操作区。窄窗将右侧内容折叠为可通过键盘查看的区域，并保留中央牌面和底部操作。布局断点、牌面样式和动画节奏由原型在普通终端中的表现决定。优先验证方向键、Tab、Enter 和 Esc 的行为，以及缩放后的输入焦点。 [终端规格](specs/terminal-poker/spec.md) · [OpenTUI Renderer](https://opentui.com/docs/core-concepts/renderer/)

### 牌桌状态与动作

状态使用以 `seatId` 标识的 `players`，以 `actingSeat`、`dealerSeat` 表示位置，按座位维护每轮及整手的 `contributions`，用 `winners` 表示结算的获胜座位。开局校验两席，行动调度和单一底池结算直接使用双人规则。牌堆、下注轮、待响应座位和最近完整加注增量由引擎维护。注入随机源或固定牌序以复现牌局，洗牌和内置机器人使用独立的随机状态。

引擎生成并校验合法动作及金额范围，输入边界把 All-in 快捷操作按当前牌局转换为底层动作。合法转换提交状态和已发生的游戏事件，非法输入只返回拒绝结果。引擎本身可同步执行，牌局规则层不依赖 UI、动画、帧率或定时器。 [牌局规则](specs/holdem-engine/spec.md)

### 事件与视觉状态

`Game Engine → Game Events → Presentation → OpenTUI`。引擎输出发牌、公共牌揭示、动作与筹码投入、行动座位变更、摊牌和结算等已提交的事实。控制器在事件进入界面或动画队列前，按事件发生时的可见性投影字段。发牌事件对隐藏座位只传座位与牌张数，摊牌事件只携带此时已公开的底牌，弃牌结算沿用覆盖状态。人机模式用玩家视角，AI 观战用公开视角。AI 决策使用当前座位的观察数据，公开行动历史仅包括本手已发生的动作。

Presentation 维护临时视觉状态，依序播放当前事件批次。优先用 OpenTUI Timeline 插值移动位置、翻牌进度和筹码偏移，用自定义 Renderable 绘制基于实际牌位的牌面和筹码效果。当前行动和获胜高亮来自可见视图，AI 等待提示按控制器的当前请求刷新。正常播放按事件顺序展示揭牌，结束或跳过时向最新可见快照对齐。整个视觉层只写展示数据。 [OpenTUI Timeline](https://opentui.com/docs/application-apis/animation/) · [自定义 Renderable](https://opentui.com/docs/extend/custom-renderables/)

动画默认使用正常速度，用户可切换到快速或关闭。切换速度、暂停和缩放时取消当前 Timeline 并对齐最新可见快照，下一批事件使用新的速度和渲染位置。动画完成或跳过后，终端确认新的一帧已展示最新行动版本，再开放玩家操作或请求 AI 决策。用于跳过动画的按键在该次输入中只触发跳过。单步提交一次动作后只播放该动作产生的事件。退出时清理待播事件、动画句柄和等待计时，再销毁 renderer。

### 统一 AI 动作接口

内置机器人和模型适配器共用 `PlayerAgent`。控制器按行动座位调用 `decide(observation: PlayerObservation, signal: AbortSignal)` 获得候选动作与可用的 Token Usage。观察数据和合法动作的范围见 AI 规格与牌局规则。内置机器人用自己的底牌、公共牌和跟注成本做简单判断。供应商、网络请求和响应解析封装在适配器内。 [AI 规格](specs/poker-ai/spec.md) · [牌局规则](specs/holdem-engine/spec.md)

首版适配器用 `fetch` 发送无状态的非流式 `POST {baseUrl}/chat/completions`，使用 `model` 和 `messages` 传入观察数据和动作格式，从 `choices[0].message.content` 读取 JSON。响应形如 `{"action":"raise","to":120}` 或 `{"action":"check"}`，也可包在单个 Markdown JSON 代码块中。模型适配器校验响应结构，引擎校验动作在本轮是否可用。 [Chat Completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)

启动时读取可选的本地 `models.json`，也可通过 `ACEACE_MODELS_FILE` 指定。每个模型条目包含唯一的 `id`、`name`、`baseUrl`、`model`、可选的 `apiKeyEnv` 和可选的 `timeoutMs`。界面按座位选择配置，激活时才解析对应凭据。`baseUrl` 包含服务所需的 API 路径前缀，例如 `https://api.openai.com/v1`。地址接受 HTTP(S)，禁止内嵌凭据和自动跟随重定向。认证使用对应环境变量提供的 Bearer 密钥。`timeoutMs` 是独立的正整数毫秒配置，省略时使用 15,000 毫秒默认值。

控制器在动作提交成功时记录来源。正常模型响应记为模型决策，失败分为非法动作、响应解析失败、请求超时和服务异常。失败记录与实际提交的系统兜底动作通过同一回合关联，便于从行动历史区分模型主动弃牌和系统兜底弃牌。控制器记录结构化分类，模型原文和凭据留在适配器边界内。

HTTP 适配器按模型传递可选请求参数，认证和核心协议字段仍由程序设置。Codex 适配器通过本机 CLI 接入同一座位接口，从完成事件读取结构化动作和用量。两种适配器共享 Prompt 构建逻辑，将固定规则、可选策略和当前行动者的观察数据分开组织。

### 回合调度与取消

控制器同一时间只接纳一个决策，用比赛、本手及行动版本标识提交目标，并为每次请求生成独立令牌。模型时限按当前座位配置，从发起请求计到响应解析结束。独立的截止定时器负责超时结算，应对 Agent 忽略取消信号的情况。超时或失败只执行一次规格定义的兜底动作。暂停、退出或返回大厅确认时取消计时器和当前请求，并清除请求令牌，避免迟到响应写入。继续和单步从当前牌局状态生成新请求。控制器在展示批次确认后启动可取消的自动播放定时器。暂停后保留已提交的规则结果，单步独立于自动播放。

AI 对战的最大手数由开赛设置传入控制器。每手完成筹码结算后累加计数，达到上限便保留最后一手的结果，并结束后续调度。模型调用次数和比赛时长可在后续作为额外终止条件评估。

## Risks / Trade-offs

- 模型兼容性和延迟随服务而异。首版使用非流式文本 JSON，验收覆盖可控的本地 HTTP 测试服务和可选的真实模型试跑。
- 边界下注容易出现提前结束或筹码重复结算。用固定牌序和筹码组合验证大小盲、短码全下、退回超额、平分底池和跨手余额。
- 暂停与响应可能同时发生。控制器在接纳结果前校验当前请求令牌和行动版本，测试覆盖暂停后旧请求晚到、连续单步和退出。
- 终端尺寸变化可能影响牌面、焦点和动画。先用静态原型实测，动画中断后用可见快照恢复视图。
