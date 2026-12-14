# AceAce

AceAce 是一款支持 2～6 人的终端无限注德州扑克。每席以 1,000 虚拟筹码开赛，盲注固定为 5/10。大厅的 **Play** 用于人机对战，**Watch** 用于 AI 对战观战。每个 AI 座位可以选择内置 Local Bot 或一个玩家档案。

## 启动

安装 Bun 后，在仓库目录的交互式终端中运行：

```sh
bun install
bun run start
```

内置 Bot 支持离线对战。在大厅用 `↑`、`↓` 或 `Tab` 选字段，`←`、`→` 切换菜单和玩家档案，`Enter` 确认。AI 观战默认最多 20 手，人机默认不限。上限可填正整数或留空。只有已结算的手牌计数，比赛结束时会显示最终筹码和结束原因。

推荐使用支持 UTF-8 和 ANSI 颜色的交互式终端。看不到完整牌桌时，可先将窗口调到 120×40。若终端无法正确显示头像字符，设置 `ACEACE_ASCII_AVATARS=1`。程序退出后若终端没有恢复输入回显，可在原终端运行 `stty sane`，再运行 `reset`。

## Settings 与配置迁移

从大厅选 **Settings** 并按 `Enter`。用 `Tab` 切换 General、Models、Players、Configuration，方向键选行，`Enter` 编辑。编辑多行策略时，`Enter` 换行，`F2` 应用字段。再次按 `F2` 将档案应用到草稿，回到列表后按 `F2` 保存配置。退出有改动的草稿时，界面会提示保存、放弃或继续编辑。

统一配置默认是仓库根目录的 `aceace.json`，可通过 `ACEACE_CONFIG_FILE` 指定路径。文件存在时优先使用。文件缺失时，从 `ACEACE_MODELS_FILE` 或 `models.json` 读取模型，并从 `ACEACE_EFFECTS_FILE` 或 `effects.json` 读取特效。每个旧模型会生成一个同名玩家档案，原策略移入档案。首次保存会写入统一配置，旧文件仍可单独编辑和使用。配置发生外部改动时，在 Configuration 中重载后再保存。 [统一配置示例](aceace.example.json) · [旧模型格式](models.example.json) · [旧特效格式](effects.example.json)

字段无效时，保存前会要求确认。JSON 损坏时，可显式重建，原始字节会备份到同目录的 `aceace.json.damaged-*.bak`。备份可能包含旧文件中的任何内容，请按原文件的敏感程度保管。版本不兼容或文件无法读取时，仍可离线开赛，原文件禁止覆盖。保存使用同目录临时文件、文件同步和原子提交，并在提交前以 SHA-256 核对磁盘版本。其他进程若正好在最后一次核对后写入，仍有可能发生竞争。

`models` 保存连接和推理参数，`players` 保存显示名称、`modelId`、可选的多行 `strategyPrompt` 和记忆设置。多个档案可引用同一个模型。内置 Local Bot 随时可选，手工定义的离线档案使用 `"modelId": null`，采用固定策略。General 可调整 `game.effects` 和 `human.name`。开赛会为每个座位复制所选档案和连接设置。

### 跨手牌记忆

外部玩家档案默认回看最近 5 手，跨手记忆 JSON 的默认上限为 8,000 字符，使用序列化字符串长度。可在 Settings 的 Players 编辑 Memory、Recent hands 和 Opponent stats。把 `memory.enabled` 设为 `false` 会继续使用原有请求格式；把 `memory.recentHands` 设为 `0` 可只保留进度和启用的公开统计。`memory.maxHistoryChars` 可在 JSON 中设为 128–50,000。开赛锁定每个座位的设置，下一场重新积累历史。牌桌的 `Mem N` 表示最近一次决策带了 N 手历史，`Mem off` 表示该座位已关闭记忆。

首手沿用原有请求格式。之后记忆可包含已结算手牌的己方底牌、公开行动、公共牌、摊牌和结果。先用明确的字段生成结构化摘要，再从最早的手牌开始省略。当前观察、合法动作和完整的本手行动历史独立于这个预算。

公开统计累计所有已结算手牌。VPIP 和 PFR 分母为该座位实际参与的手数，分别统计翻牌前主动投入和加注，强制盲注不计入 VPIP。Fold to Raise 按座位对同街最新一次加注的首次回应计一次机会，其他人的跟注不影响机会，无样本时省略。Showdown Count 只统计该座位公开摊牌的手数。All-in Count 统计通过动作或盲注用尽筹码的手数。

### 多人比赛

在 **Play** 或 **Watch** 中选中 Players，用 `←` / `→` 设置 2～6 人，再逐席选择 AI 档案。Play 固定一个人类座位。 `L` 将当前比赛的 AI 座位填为 Local Bot，`R` 从可用档案中随机填入，缺少凭据或登录不可用的模型会跳过。同一档案可分配给多个座位，每个座位使用独立 Agent。大厅会记住本次程序运行中的选择。

多人牌桌在 94×29 及以上使用环形布局。紧凑布局最小宽度为 52 列，3～4 人需要 19 行，5～6 人需要 20 行。底池区域显示实际投入，按 `D` 查看分层金额、暂定资格和假设跟注后的投入。结算后同一面板显示主池、边池、各席分配及净结果。人类淘汰后按 `Enter` 进入暂停的观战，或按 `B` 结束比赛。

头像和颜色在 Settings 的 General 与 Players 中设置。JSON 中用 `avatarId` 和 `accentColor` 选预设。旧配置会使用默认身份。终端图案显示异常时可用 `ACEACE_ASCII_AVATARS=1 bun run start`。比赛开始后，各席保留开赛时的头像、配色和名称。 [配置示例](aceace.example.json)

多人比赛支持 Public、Full 和 Off，可从大厅 History 打开记录。内存历史、模型记忆和实时 Inspector 独立于磁盘录制。

### AI Inspector

在 Watch 牌桌按 `I` 打开 Inspector。正在等待的请求会取消，已提交的行动继续保留。界面默认选中最近完成的决策。按 `Esc` 返回，牌桌保持暂停，按 `P` 继续或 `S` 单步。Play 界面没有私有决策入口。

| 界面 | 操作 |
| --- | --- |
| Analysis | 查看候选动作、实际提交动作、耗时、Token、失败状态和模型已返回的解释 |
| Context | 查看该次请求的底牌、公共牌、行动历史、记忆、实际策略和模型参数。按 `V` 切换结构化或原始文本，按 `C` 复制记录的协议与输入 |
| History | 用 `↑↓` 或 `PgUp/PgDn` 浏览该座位的决策，包括取消和兜底。按 `Enter` 查看选中决策 |
| Prompt | 查看当前策略和所选请求的版本。按 `E` 编辑当前多行策略，`F2` 应用，`Esc` 放弃草稿。用 `[` / `]` 浏览版本，按 `R` 确认恢复旧策略 |

`Tab` 切换界面，`←/→` 切换座位，长文本可用方向键或翻页键滚动。复制使用终端的 OSC 52，需要终端许可。Inspector 可切换每个 AI 座位并查看私有上下文，淘汰座位的决策和策略版本可读，参赛模型继续只接收自己座位的观察和记忆。

策略为每场比赛的每个座位从 v1 起独立编号。应用编辑或恢复旧策略都会追加版本，只影响该座位的后续请求。本场已提交的动作及原玩家档案保持原样。Local Bot 使用固定策略。Inspector 展示已收到的模型理由及供应商可用的摘要，等待中显示请求编号与耗时。

策略按确认的文本发送，已知认证凭据出现在策略中时会拒绝开赛或应用。脱敏副本用于记录和展示，恢复策略时使用本场保留的原文。若当前策略的展示副本经过脱敏，`E` 打开完整替换编辑器。

### 历史比赛与回放

从大厅选 **History**，用方向键或翻页键浏览，按 `R` 刷新。列表按开始时间排序，从元数据展示人数、模式、结果和录制状态。详情显示版本、座位身份及已确认结果。按 `Enter` 查看详情并校验事件，再按一次进入回放。损坏记录只展示可验证的前缀，未知版本显示原因。仍标记 Running 的记录可能正在写入，可按 `R` 重新校验。

| 回放按键 | 行为 |
| --- | --- |
| `P` / 空格 | 播放或暂停 |
| `S` / `→`、`←` | 前进一步、后退一步 |
| `[` / `]` | 上一手、下一手 |
| `R`、`M` | 回到开始、切换动画速度 |
| `I`、`H`、`D` | 只读 Inspector、行动日志、V2 底池详情。底池详情用方向键或翻页键滚动 |
| `O` | Full 记录在正常视角和全知视角之间切换 |
| `Esc` | 从回放返回列表，也可关闭当前详情面板 |

回放全程离线，从已校验的历史事件重建牌桌。每一步是一手的开始或一个行动及其直接引发的事件，模型等待时间只作为决策数据展示。Full 默认按当时的公开视角播放，按 `O` 只显示当前手已发出的底牌。Public 始终遵循公开视角。回放 Inspector 默认查看当前位置的决策，History 可查看截至此处存档的尝试和取消记录。Full 可看实际请求、对手记忆、投入层、策略版本、耗时及可用 Token 用量。Public 牌桌保留行动来源和 fallback 标识。

### 本地比赛记录

在 Settings 的 General 将 Recording 设为 Off、Public 或 Full，按 `F2` 保存。切换到 Full 时需按 `F` 确认，配置文件也可显式设置 `game.recording`。比赛使用开赛时的设置。牌桌显示 `REC Public`、`REC Full`、`REC Off` 或 `REC Error`，保存成功后在比赛结果区显示目录。

| 模式 | 文件内容 |
| --- | --- |
| Off | 仅内存历史、座位记忆与 Inspector |
| Public（默认） | 公开牌局及结果，发牌事件中的底牌留空，只有摊牌会公开底牌。动作保留 Human、Agent 或 Fallback 来源 |
| Full | 加上各席底牌、模型配置及策略版本历史、每次请求尝试、实际发送的应用层 Prompt、用量、候选动作和最终提交动作 |

默认目录为 `~/.aceace/matches/<match-uuid>/`。用 `ACEACE_MATCHES_DIR` 可指定其他位置。目录下的 `metadata.json` 保存版本、开赛配置、结果及完整性状态，`events.jsonl` 按全局序号追加游戏和决策事件。新录制的 2～6 人比赛统一写入 V2。V2 保留开赛头像和颜色、盲位、参与座位、发牌顺序、分池、淘汰和引擎排名。既有 V1 双人日志可直接读取和回放，缺少的身份字段使用稳定默认头像，原始文件保持原样。Public 省略私有决策事件，序号允许有间隔。终局类型有筹码归零、手数上限领先、手数上限平局、主动中止和异常中断。

Public 在比赛中异步分批写入。Full 在结束或正常退出时才将私有内容写入磁盘。最终写入会同步日志并原子替换元数据。进程被强制终止时，Public 可能损失未完成的批次或未同步的尾部，Full 可能没有产生任何文件。写入失败会停止该场的录制，牌局可以继续。`readMatch` 校验字段白名单、比赛身份、事件顺序、座位、牌面、筹码转移和结算，以及 Full 的请求与策略版本关联。遇到坏事件时保留此前的有效前缀。相同 Schema 版本的旧记录缺少可选字段时按未知处理。分池和奇数筹码分配依据记录的实际投入核对，完整公开牌面的最佳五张由程序重新计算。校验覆盖格式和已记录状态的一致性，无法认证文件来源，也无法证明所有下注都符合完整的扑克规则。以下命令只打印状态和事件数。

```sh
bun -e 'import { readMatch } from "./src/game/match-reader"; const m = await readMatch(process.argv[1]); console.log(m.status, m.records.length, m.issues)' -- "$HOME/.aceace/matches/<match-uuid>"
```

实时 Inspector 从内存读取请求和响应，Off、Public 或写入失败时仍可查看。Full 的 `decision-sent` 表示 AceAce 已构建应用层请求并尝试发送，供应商是否已收到仍未知。收到的模型响应随 `decision-finished` 保存，提交事实以关联的 `action-taken` 为准。`strategy-updated` 保存该座位追加的策略版本。请求的 `input` 包含该座位的策略、观察及已启用的记忆。

可在外部玩家档案开启 Decision rationale，或设置 `decisionRationale: true`。模型可随动作附上不超过 320 字符的理由。HTTP 适配器会分别保留兼容服务显式返回的推理摘要与公开接口中的 reasoning 信息。缺失的字段省略。解释只供复盘，录制前清理控制字符、脱敏并限制长度。DeepSeek 的接口通过 `reasoning_content` 暴露相关文本。 [DeepSeek Chat Completions 文档](https://api-docs.deepseek.com/api/create-chat-completion/)

Full 文件可能包含私有底牌、策略及模型输出。采用私有文件权限，认证 Header、凭据存储及原始 HTTP 错误体不进入记录。脱敏保留固定字段与枚举的游戏含义。与已知凭据冲突的座位标识会在保存时统一换成别名，便于继续关联行动、结算及决策。短凭据依赖精确匹配或明确的认证语境，任意用户文本中尚未识别的秘密仍可能被记录。若要分享，优先使用 Public 文件，并检查你填写的玩家名称等公开内容。

macOS 上用默认记忆、每手八次 Mock 决策测得，20、200 和 1,000 手对局的存活 JavaScript 堆分别增加约 1.4、13.5 和 59.1 MiB。测量在强制垃圾回收后读取 Bun JSC 堆大小，模型与牌局流程会影响内存占用。当前比赛保留完整 Trace。

### Codex CLI（实验性）

在 Models 里选择 Codex Provider，填写本机 CLI 支持的模型 ID，并在 Players 建立关联档案。首次使用可在终端运行 `codex login`，用 `codex login status` 查看状态。Codex 通过临时目录执行单次 `codex exec`，只继承运行和定位本机登录所需的一组环境变量。游戏不会读取登录凭据内容。CLI 仍可访问其用户权限和只读沙箱允许访问的内容，完整信息隔离尚未验证。

Codex 的 `requestOptions` 支持 `reasoning_effort`，默认 `"low"`。可以改为 `"none"`，可用档位取决于所选模型。Inspector 可在内存显示 CLI 返回的摘要和可用用量。含 Codex 的比赛会把 Full 降为 Public。相同系统用户权限下的 CLI 仍可能读取以前的 HTTP 对局私有文件，文件权限和只读沙箱无法提供严格隔离。需要严格隔离时，可用 `ACEACE_DISABLE_CODEX=1 bun run start` 禁用该 Provider，或在有独立文件访问边界的环境中运行。 [Codex JSONL 事件文档](https://learn.chatgpt.com/docs/non-interactive-mode#make-output-machine-readable)

### OpenAI 兼容的 HTTP 服务

在 Models 中配置服务，并选择 Credential source。

- **Environment** 使用 `apiKeyEnv`，在启动 AceAce 的 shell 中设置该名称对应的环境变量。在 Settings 修改服务地址时，沿用的旧引用会被清除。如要为新地址使用环境变量，可在应用地址后再选择变量。手工 JSON 中的地址与引用按所填写的组合使用。
- **Session** 使用 `"credentialSource": "session"`。应用模型条目后，在 Models 选中它，按 `K` 打开 Credential，再按 `K` 输入或粘贴。屏幕始终显示固定掩码，`Enter` 确认，`Esc` 取消。已有密钥可用 `K` 替换，用 `D` 确认清除。
- **None** 用于无认证服务。配置省略两个凭据字段。

会话密钥仅存在于进程内。已保存连接上的密钥可以直接更新。为配置草稿输入的密钥随配置保存后才用于新比赛。密钥绑定模型条目 ID、Provider、凭据来源和规范化后的连接地址。修改连接地址、复制模型或重新启动后，需要重新输入。文件和开赛快照只保存凭据来源或引用。清除会移除应用持有的引用，JavaScript 字符串无法保证立即安全擦除。

| 字段 | 用途 |
| --- | --- |
| `id` | 配置的唯一 ID，允许字母、数字、下划线、连字符和点 |
| `name` | 模型的显示名称。大厅和牌桌以玩家档案名称为主 |
| `baseUrl` | 服务的 HTTPS 基址，包含服务需要的路径前缀。对 `localhost`、`127.0.0.1`、`[::1]` 也可使用 HTTP。程序会追加 `/chat/completions` |
| `allowInsecureHttp` | 可选。设为 `true` 才允许该模型使用非回环 HTTP 地址 |
| `model` | 请求中发送的实际模型 ID |
| `apiKeyEnv` | 保存 API Key 的环境变量名。无认证服务可省略。程序在选中该模型开赛时读取对应环境变量 |
| `credentialSource` | 设为 `"session"` 使用进程内密钥，并省略 `apiKeyEnv` |
| `requestOptions` | 可选。提供模型支持的 `reasoning_effort`、`temperature`、`max_tokens`、`max_completion_tokens` 或供应商扩展字段 |
| `thinking` | 兼容旧配置中的 `"disabled"` 和 `"enabled"`，同一条目的 `requestOptions.thinking` 优先 |
| `timeoutMs` | 单次决策的超时毫秒数，省略时为 15,000 |

配置文件缺失、条目无效或缺少密钥时，仍可改选 Local Bot。

HTTP 明文传输 API Key 和牌局数据，网络上的其他方可能读取或篡改这些内容。非回环服务请优先使用 HTTPS，只在可信环境内为确有需要的服务显式启用 `allowInsecureHttp`。AceAce 拒绝重定向。

HTTP 适配器只发送已配置的额外参数。`model`、`messages`、`stream` 由 AceAce 设置，认证使用 `apiKeyEnv`。参数受到服务拒绝时走正常失败流程，单次决策只发一次请求。给同一个模型建立不同的玩家档案和 `strategyPrompt`，即可选择不同的策略。每次请求带上当前座位可见的整手行动历史。

模型服务需要支持非流式 Chat Completions 和单个 JSON 动作。遇到超时、HTTP 错误、解析错误或非法动作时，系统能过牌就过牌，否则弃牌。历史中用 `!` 标记兜底动作。牌桌显示最近决策的耗时及供应商返回的用量。`in`、`out`、`think`、`total` 分别表示输入、输出、推理和总 Token，缺失的指标会省略。

### 测试模型连接

在 Models 选择模型后按 `T`，再按 `Enter` 确认测试已保存连接或当前配置草稿。一次测试发送一手虚构牌局的单次决策请求，可能产生 API 消耗。测试复用开赛使用的 Agent，动作须通过引擎校验，页面显示脱敏结果和供应商返回的用量。测试中按 `Esc` 取消。结果页按 `R` 重新打开测试确认。Codex 会先检查 CLI 登录，`First event to decision` 包含 CLI 和服务端等待。

Settings 最低支持 34×12，可通过方向键查看当前页中的条目。牌桌的最小尺寸见下文。

## 牌桌特效

默认开启移动、动作反馈和获胜庆祝。可在 Settings 的 General 配置，也可编辑统一配置中的 `game.effects`。以下为 `game` 部分的示例。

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

`motion` 控制发牌、翻牌和筹码移动，`actionFeedback` 控制动作标签及座位高亮，`celebration` 控制净收益提示和获胜特效。`speed` 可设为 `"normal"`、`"fast"` 或 `"off"`。Motion、Action Feedback 和 Celebration 可分别切换。Speed Off 跳过全部事件动效，静态行动信息、结算及排名仍可见。运行中按 `M` 切换速度。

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
| `D` | 多人牌桌查看投入分层或本手分池结果。观战会暂停以便浏览 |
| `M` | 循环切换 Normal、Fast、Off。切换时跳过当前动画，新速度用于下一批事件 |
| `B` | 返回大厅。比赛进行中会询问确认，`Enter` 确认，`Esc` 取消 |
| `Esc` / `Ctrl+C` | 退出游戏。在金额、全下确认或历史面板里，`Esc` 先返回行动区 |

金额预设包括 Min、½ Pot、Pot、All-in 和 Custom，以当前合法范围为准。`Add` 表示本次追加筹码，`Total` 表示本街累计投入。面对已有下注时，先将跟注额计入底池，再计算半池和满池加注，半池的小数部分向下取整。自定义金额填写本街累计投入，输入时字母快捷键不会触发牌局或全局操作。

调整窗口大小会保留同一行动的金额输入。宽度达到 94 列时，行动历史显示在右侧。模型等待提示显示已用时间和请求时限，兜底动作在座位和历史中用 `!` 标记。最后一手的 Hand result 和整场 Match result 分开显示。达到最大手数时，按最终筹码显示领先者或平局。

观战窗口低于当前人数所需的最小尺寸时会暂停并取消待决策的请求。双人为 42×18，3～4 人为 52×19，5～6 人为 52×20。放大后按 `P` 继续。`B` 返回大厅和 `Esc` 退出在小窗口中仍然可用。

## 开发验证

```sh
bun run typecheck
bun test
```
