# Design

## Context

当前仓库只有 README 和 OpenSpec 脚手架。首版从一个本地进程开始，所有牌局状态放在内存中。两席各以 1,000 虚拟筹码开赛，盲注固定为 5/10。两种比赛模式共用[牌局规则](specs/holdem-engine/spec.md)。双人盲位、行动顺序和最小加注以 Poker TDA 的规则为参考。 [Poker TDA 规则](https://www.pokertda.com/view-poker-tda-rules/)

## Goals / Non-Goals

**Goals**

- 牌局引擎可以在没有终端或网络的测试环境中运行。
- 终端界面和模型适配器都通过明确的可见视图访问牌局，所有动作经过同一套规则校验。

## Decisions

### 运行时和终端界面

用 Bun 运行 TypeScript，使用 `@opentui/core`、`@opentui/solid` 和 SolidJS。Bun 使用 `@opentui/solid/preload` 转换 TSX。Solid 通过信号更新牌桌视图，在开赛、牌桌、结算三个场景管理键盘焦点。退出和异常结束时由入口统一销毁 renderer。 [OpenTUI Solid 文档](https://opentui.com/docs/bindings/solid/) · [运行时与平台支持](https://opentui.com/docs/getting-started/runtime-support/)

### 牌桌状态与展示

引擎维护牌堆、街道、按钮位、行动座位、待响应座位、每街与整手投入、上次完整加注额和结算结果。注入随机源或固定牌序，使测试能复现特定牌局。生产洗牌和内置机器人使用独立的随机状态。合法动作及金额范围由引擎生成，由同一引擎校验。全下按投入归入跟注、下注或加注，并在结算时从较高的累计投入中退回超额。摊牌比较七张牌的最佳五张，按牌型和踢脚牌排序。

控制器按座位和牌局阶段生成明确字段的视图。人机模式给界面玩家视图，AI 对战给界面公开观战视图。AI 请求只使用当前座位的专用视图，公开历史只包括当前手已发生的动作，密钥与牌桌状态各自管理。

### 统一 AI 动作接口

控制器向代理传入当前座位的决策视图和取消信号，代理返回一个候选动作。内置机器人从合法动作中选择，使用自己的底牌、公共牌和跟注成本做简单判断。模型代理以非流式 `POST {baseUrl}/chat/completions` 接入服务，从 `choices[0].message.content` 读取 JSON。服务基址由用户配置并包含服务所需的 API 路径前缀，例如 `https://api.openai.com/v1`。请求主体使用 `model` 和 `messages`，模型通过提示词获得决策视图和动作格式。响应形如 `{"action":"raise","to":120}` 或 `{"action":"check"}`，`to` 仅用于下注、加注，表示本街投入总额。模型适配器校验结构，引擎校验实际动作。 [Chat Completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)

启动时读取可选的本地 JSON 配置，其中每个模型条目包含名称、`baseUrl`、`model` 和可选的 `apiKeyEnv`。界面按座位选择配置，激活时才解析对应凭据。地址接受 HTTP(S)，禁止内嵌凭据和自动跟随重定向。认证使用对应环境变量提供的 Bearer 密钥。公开牌局事件只记录动作、金额和结构化失败类型。

### 回合调度与取消

控制器同一时间只接纳一个决策，用比赛、本手及行动版本标识提交目标，并为每次请求生成独立令牌。模型请求从发起到解析使用 15 秒时限。超时或失败只执行一次规格定义的兜底动作。暂停或退出时取消计时器和当前请求，并清除请求令牌，避免迟到响应写入。继续和单步从当前牌局状态生成新请求。自动播放使用可取消的定时器，在动作和结算后给界面留出渲染时间。

## Risks / Trade-offs

- 模型兼容性和延迟随服务而异。首版使用非流式文本 JSON，验收覆盖可控的本地 HTTP 测试服务和可选的真实模型试跑。
- 边界下注容易出现提前结束或筹码重复结算。用固定牌序和筹码组合验证大小盲、短码全下、退回超额、平分底池和跨手余额。
- 暂停与响应可能同时发生。控制器在接纳结果前校验当前请求令牌和行动版本，测试覆盖暂停后旧请求晚到、连续单步和退出。
