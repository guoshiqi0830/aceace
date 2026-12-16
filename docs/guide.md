# AceAce user guide

[Back to README](../README.md) · **English** · [简体中文](guide.zh-CN.md)

This guide uses source commands from the repository root. With an installed binary, replace `bun start`, `bun run benchmark`, and `bun run lab` with `aceace`, `aceace benchmark`, and `aceace lab`. The binary keeps configuration and stakes under `~/.aceace/` and experiments in `~/.aceace/benchmarks/`. Experiment file arguments are relative to your working directory. Export environment variables in your shell. The binary ignores local `.env` and `bunfig.toml` files.

- **At the table**  [Lobby controls](#lobby-controls) · [Multiplayer tables](#multiplayer-tables) · [Table controls](#table-controls) · [Table effects](#table-effects) · [AI Inspector](#ai-inspector)
- **Review**  [History and replays](#history-and-replays) · [Match reports](#match-reports) · [Local match recordings](#local-match-recordings)
- **Setup**  [Settings and configuration](#settings-and-configuration) · [Model connections](#model-connections)
- **Experiments**  [AI Benchmark](#ai-benchmark) · [Strategy Lab](#strategy-lab)

## Lobby controls

Each seat starts with 1,000 virtual chips by default. The blinds are 5/10.

Use `↑`, `↓`, or `Tab` to move between fields, `←` and `→` to switch menus or profiles, and `Enter` to confirm. Press `Esc` to return from match options to the menu, then again to quit. Watch defaults to 20 hands. Play has no default limit. Enter a positive integer or leave the field blank for unlimited play. Only settled hands count. At the end, the table shows final stacks and the reason the match ended.

Select **Blinds** or **Stack each** and use `←` and `→` for presets or `E` for a custom value. Enter blinds as small/big, such as `10/25`, and stacks as an integer, such as `2500`. Values must be positive integers and the small blind must be lower than the big blind. Press `Enter` to apply or `Esc` to cancel. Press `Enter` again to start. BB shows the starting stack in big blinds. Play and Watch share the last successful settings in `.aceace/stakes.json`. If the directory is unwritable, settings last for the current session.

Use a terminal with UTF-8 and ANSI color support. Try 120×40 if the table looks cramped. Set `ACEACE_ASCII_AVATARS=1` if avatar characters display incorrectly. If your terminal stops echoing input after exit, run `stty sane` followed by `reset` in that terminal.

## Multiplayer tables

In **Play** or **Watch**, select Players, use `←` or `→` to choose 2–6 seats, and assign AI profiles. Play reserves one seat for you. Press `L` to fill AI seats with Local Bots or `R` for random available profiles. Random selection skips models with missing credentials or unavailable logins. Seats sharing a profile use independent agents. The lobby remembers selections for the session.

Tables with three or more players use a ring layout at 94×29 or larger. Press `D` to see contributions by pot, provisional eligibility, and the effect of calling. After settlement, the same panel shows main and side pots, payouts, and net results. If you bust out, press `Enter` to watch from a paused table or `B` to end the match.

Set avatars and colors in General and Players or use `avatarId` and `accentColor` in [JSON](../aceace.example.json). Older configurations get defaults. Names, avatars, and colors stay fixed throughout the match. For ASCII avatars, run `ACEACE_ASCII_AVATARS=1 bun run start`.

Multiplayer supports Public, Full, and Off recording modes. Open saved matches from History. In-memory history, seat memory, and live inspection work independently of disk recording.

## Table controls

| Key | Action |
| --- | --- |
| `F` / `C` | Fold or check/call. A call that uses the entire stack opens all-in confirmation. |
| `R` | Open bet or raise presets. Choose an amount with number keys or arrows and press `Enter`. |
| `A` | Preview an all-in. Press `Enter` to confirm or `Esc` to cancel. |
| `←` / `→` | Select a legal action. Check or call is selected by default. |
| `Tab` | Toggle presets and custom amounts or open amount entry from the action area. |
| `Enter` | Confirm the selection. Bet and raise open presets first. |
| `Enter` / `Space` | Skip the current animation. Confirm an action separately after the table refreshes. |
| `Enter` | Start the next hand in Play or return to the lobby after the match. |
| `P` / `S` | Pause or resume Watch, or advance one action or hand start while paused. |
| `I` | Open AI Inspector in Watch. |
| `H` / `PgUp` / `PgDn` | Toggle action history or page through the open panel. |
| `D` | View multiplayer pot contributions or payouts. Watch pauses while you browse. |
| `M` | Cycle Normal, Fast, and Off. Skip the current animation and use the new speed for the next batch. |
| `B` | Return to the lobby. During a match, press `Enter` to confirm or `Esc` to cancel. |
| `Esc` / `Ctrl+C` | Quit. In amount entry, all-in confirmation, or history, `Esc` returns to the action area first. |

Legal presets include Min, ½ Pot, Pot, All-in, and Custom. **Add** is the extra amount to put in now. **Total** is your total contribution on this street. Facing a bet, AceAce adds the call to the pot before calculating half-pot and pot-sized raises. Half-pot amounts round down. Enter custom amounts as street totals. Letter shortcuts are inactive while typing an amount.

Letters on action buttons show shortcuts. Resizing preserves input for the same action. Closing pot details keeps the chosen bet preset. Between hands, Play shows your net result and remaining chips. History appears on the right at 94 columns for heads-up and 124 for larger tables. Pending model decisions show elapsed time and timeout. Fallbacks carry `!` on the seat and in history. The last **Hand result** is separate from the **Match result**. At the hand limit, final stacks determine the leader or tie.

| Players | Minimum terminal size |
| --- | --- |
| 2 | 42×18 |
| 3–4 | 52×19 |
| 5–6 | 52×20 |

The lobby blocks starts below the minimum size. Shrinking below it during a match cancels pending decisions and suspends new requests. Enlarge the terminal to resume Play automatically or press `P` to resume Watch. `B` and `Esc` still work in a small window.

## Table effects

Motion, action feedback, and celebrations are on by default. Configure them in Settings → General or edit `game.effects`. This example shows the contents of `game`.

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

Toggle each effect independently. `motion` controls dealing, reveals, and chip movement. `actionFeedback` controls action labels and seat highlights. `celebration` controls net-win messages and winner effects. Set `speed` to `"normal"`, `"fast"`, or `"off"`. Off skips animations while keeping static actions, settlements, and rankings visible. Press `M` during a match to change speed.

Celebrations use the net gain since the start of the hand. Positive gains below 5 BB show Small Win. Gains of 5, 15, and 40 BB unlock Win, Big Win, and Huge Win respectively. Ties and returns of uncalled bets have separate settlement events.

## AI Inspector

Press `I` in Watch to pause and inspect the latest completed decision. Opening Inspector cancels pending requests and preserves committed actions. Press `Esc` to return to the paused table, `P` to resume, or `S` to step. Private inspection is unavailable in Play.

| Tab | What you can do |
| --- | --- |
| Analysis | Compare candidate and committed actions. Check latency, token usage, failures, and explanations returned by the model. |
| Context | Inspect hole cards, the board, actions, memory, strategy, and model parameters for this request. Press `V` for structured or raw text and `C` to copy the recorded protocol and input. |
| History | Browse attempts, cancellations, and fallbacks with `↑↓` or `PgUp/PgDn`. Press `Enter` to inspect a decision. |
| Prompt | Compare the current strategy with the selected request’s version. Press `E` to edit, `F2` to apply, or `Esc` to discard. Browse versions with `[` and `]`. Press `R` to confirm a restore. |

Use `Tab` to switch tabs, `←/→` to switch seats, and arrows or page keys to scroll. Copying requires terminal permission for OSC 52. You can inspect private context for every AI seat, including decisions and strategy versions for eliminated players. Each model receives only its own observations and memory.

Strategies start at v1 for each seat in each match. Editing or restoring adds a version that affects future requests for that seat only. Earlier actions and the saved profile stay unchanged. Local Bot uses a fixed strategy. Inspector shows available rationales and provider summaries, or a request number and elapsed time while waiting.

AceAce sends the strategy as confirmed and rejects known credentials in a strategy at match start or when applying edits. Display and recording use redacted copies. Restoring uses the original held in memory for this match. If the display copy was redacted, `E` opens a full replacement editor.

## History and replays

Select **History** in the lobby. Use the arrow or page keys to browse matches by start time and `R` to refresh. The list shows player count, mode, result, and recording status. Press `Enter` to view the format version, seat identities, and confirmed results while AceAce validates events. Press it again to replay. Damaged recordings show the verified prefix only. Unsupported versions show an explanation. A Running match may still be writing events. Press `R` to recheck.

| Key | Replay action |
| --- | --- |
| `P` / `Space` | Play or pause |
| `S` / `→`, `←` | Step forward or back |
| `[` / `]` | Previous or next hand |
| `R`, `M` | Restart or cycle animation speed |
| `I`, `H`, `D` | Open read-only Inspector, the action log, or V2 pot details. Scroll with arrows or page keys. |
| `E` | Pause for equity and pot odds. Close with `E` or `Esc`. |
| `O` | Toggle the omniscient view in Full recordings |
| `Esc` | Close the panel or return to the match list |

Replays reconstruct the table offline from validated events. Each step covers a hand start or one action and its immediate consequences. Model wait times appear as decision data. Full starts in the original public view. Press `O` to reveal only cards already dealt in the current hand. Public always respects the public view.

Replay Inspector opens at the current decision. History shows attempts and cancellations recorded up to that point. Full can show requests, opponent stats in memory, pot layers, strategy versions, latency, and available token usage. Public retains action sources and fallback markers.

### Replay equity and pot odds

Pause **before** the action you want to study and press `E`. The panel estimates each seat’s share of the pot at showdown from information visible in the current view. Scroll with arrows or page keys. Step with `S` or `→` and resume with `P` or `Space`. Changing hands, stepping, playing, switching views, or closing the panel cancels the calculation.

- **Assumptions.** Everyone still contesting the pot reaches showdown without further folds or raises. Unknown hole cards and remaining board cards are drawn uniformly without replacement from unseen cards. Betting does not inform ranges. Visible folded cards stay out of the deck. Ties split evenly, ignoring odd-chip priority.
- **Sampling.** With all hole cards hidden, symmetry gives each contender an equal share with zero samples. With all hole cards and the river known, one comparison suffices. Otherwise, AceAce runs 1,000 simulations with a separate fixed seed. Results are reproducible and subject to sampling error. The calculation cannot see future board cards, cards hidden in this view, or the benchmark seed. In Full, press `O` and reopen `E` to include visible hole cards.
- **Pot odds.** Break-even equity is the call amount divided by the pot after calling. Calling 5 into 15 requires 25%. This ignores future bets, rake, and later contributions by others. There is no threshold when checking is free. The panel explains limitations for possible side pots, short stacks, hands decided by folds, and incomplete data.

## Match reports

Press `T` after a match to open its report, even with recording off. The live report lasts until you leave the match. For a saved match, open its details in History, wait for validation, and press `T`. Reports require at least one settled hand. For unfinished, damaged, or interrupted matches, **Settled hands only** covers verified settled hands through the last settlement.

| Tab | Contents and controls |
| --- | --- |
| `1` Overview | Rankings, stacks, net winnings, BB/100, VPIP, and PFR. Press `P` to replay the largest pot or `W` for the largest single-seat net win. Ties go to the earliest hand. |
| `2` Players | Hands played and behavior by seat. Scroll with `↑↓` or `PgUp/PgDn`. |
| `3` Graph | Cumulative results from the start through each settlement. Use `←/→` for all seats or one player and `U` for net BB or remaining chips. Max DD measures the largest peak-to-trough loss in the displayed units. |
| `4` AI | Response times, errors, fallbacks, and token usage per AI seat. A dash means missing data or no opportunities. |
| `5` Replay | Settled hands by descending pot size. Press `Enter` to replay from a hand and `Esc` to return. |

Switch tabs with `Tab` or `Shift+Tab` and exit with `Esc`. Live report replays use the public view. Historical replays follow the recording’s permissions. Press `X` to export one CSV row per seat under `~/.aceace/reports/` with mode `0600`. Rates range from 0 to 1, missing values are blank, and times are in milliseconds. Exports exclude hole cards, request text, strategies, and credentials.

### How metrics are calculated

- **Hands and winnings.** Only hands the seat played count. Its graph stays flat after elimination. Net BB equals net chips divided by the big blind. BB/100 equals Net BB × 100 ÷ hands played. The largest pot excludes returned uncalled bets. Net wins compare starting and ending stacks for one hand.
- **VPIP, PFR, and all-ins.** Voluntary preflop contributions and preflop raises each count at most once per hand played. Forced blinds are excluded from VPIP. All-ins count hands where the player ran out of chips, including forced blinds.
- **Raises and aggression.** Fold to raise counts decisions facing a raise on any street. Opening bets do not qualify. 3Bet counts preflop opportunities to reraise the first raise, including legal short-stack reraises. AF divides postflop bets plus raises by calls. With no calls, it shows ∞ if there was aggression and — otherwise.
- **Showdowns.** WTSD measures how often players who saw the flop reached showdown, including preflop all-ins with a full runout. W$SD counts showdowns with any positive payout from a main, side, or split pot, once per seat per hand, even on a net loss. Returned uncalled chips do not qualify.
- **Decisions and usage.** Decisions counts all actions. AI counts committed AI actions, so cancelled attempts and retries do not inflate it. Errors include timeouts, provider errors, parse failures, and illegal actions. P50 and P95 use nearest rank. Token counts use the provider total when present, otherwise input plus output. Incomplete metrics omit partial totals. Per-100-hand figures use hands played by that seat.
- **Availability.** Live reports can use in-memory decision data. Public recordings retain decision and fallback counts and fallback rates. Latency, precise errors, and token counts require recorded data. Full also shows only available values.

## Local match recordings

Choose Recording in Settings → General and save with `F2`. Switching to Full requires `F` to confirm. You can also set `game.recording` in JSON. Each match keeps its starting mode. The table shows `REC Public`, `REC Full`, `REC Off`, or `REC Error`. Successful saves show the directory in the match result.

| Mode | Contents |
| --- | --- |
| Off | In-memory history, seat memory, and Inspector only |
| Public (default) | Public game events and results. Deal events omit hole cards. Showdowns reveal exposed cards. Actions retain Human, Agent, or Fallback as their source. |
| Full | Also includes hole cards, model settings, strategy versions, request attempts, application-level prompts, usage, and candidate and committed actions. |

### Public profile IDs

Enable **Public stats ID** in Settings → Players and save to let others link a profile’s results across matches. This is off by default. Enabling it generates a random UUID in `statsId` and includes it in future Public and Full seat data. Public still excludes model IDs, profile IDs, and strategies.

Renaming a profile, editing its strategy, or changing models preserves the ID. Use separate profiles to track different strategies. Copies start with the option off. Disable and save before enabling again to generate a new ID. Existing recordings stay unchanged.

### Storage and verification

The default location is `~/.aceace/matches/<match-uuid>/`. Override it with `ACEACE_MATCHES_DIR`. Each directory contains `metadata.json` for version, starting configuration, results, and integrity, plus `events.jsonl` for game and decision events in global sequence order.

New recordings use V2 for 2–6 players. V2 preserves avatars, colors, blind positions, participating seats, deal order, pot splits, eliminations, and engine rankings. V1 heads-up logs replay directly with stable defaults for missing identities. Original files stay unchanged. Public skips private decision events, so sequence numbers may have gaps. End states include elimination, a chip lead or tie at the hand limit, abandonment, and interruption.

Public writes asynchronous batches during play. Full writes private data at match end or normal exit. Finalization syncs the journal and atomically replaces metadata. A forced exit can lose pending or unsynced Public events, or leave no Full files. A write failure stops recording that match while play can continue.

`readMatch` validates allowed fields, match identity, event order, seats, cards, chip movements, settlements, and Full request-to-strategy links. V2 shares the engine’s raise-range calculation for minimum raises, short all-ins, and reopening action after cumulative raises. Bad events leave the preceding valid prefix available. Missing optional fields in older recordings of the same schema are treated as unknown.

Validation checks split pots and odd chips against contributions and recomputes the best five cards when enough cards are public. It checks internal consistency but cannot authenticate files or prove every bet followed all poker rules. Replace `<match-uuid>` to print status, event count, and issues.

```sh
bun -e 'import { readMatch } from "./src/game/match-reader"; const m = await readMatch(process.argv[1]); console.log(m.status, m.records.length, m.issues)' -- "$HOME/.aceace/matches/<match-uuid>"
```

### Private data and decision traces

Live Inspector reads requests and responses from memory, including with recording off, in Public mode, or after a write error. In Full, `decision-sent` means AceAce built a request and attempted delivery. Provider receipt remains unknown. `decision-finished` stores the response. The linked `action-taken` establishes what was committed. `strategy-updated` records new seat strategy versions. Request `input` includes the seat’s strategy, observation, and enabled memory.

Enable **Decision rationale** on an external profile or set `decisionRationale: true`. A model may attach a reason of up to 320 characters. The HTTP adapter stores explicit provider summaries separately from reasoning information exposed through the public API, omitting missing fields. Explanations are for review. AceAce removes control characters, redacts, and limits length before recording. DeepSeek exposes text through `reasoning_content`. See [DeepSeek Chat Completions](https://api-docs.deepseek.com/api/create-chat-completion/).

**Full recordings may contain private cards, strategies, and model output.** Files have private permissions and exclude authentication headers, credential stores, and raw HTTP error bodies. Redaction preserves fixed game fields and enumerations. Seat identifiers that collide with known credentials receive consistent aliases so actions, payouts, and decisions remain linked. Short credentials rely on exact matches or clear authentication context. Unrecognized secrets in free text may survive. Prefer Public when sharing and review player names and other public fields first.

The current match keeps its complete trace. On macOS with default memory and eight mock decisions per hand, live JavaScript heap grew by about 1.4, 13.5, and 59.1 MiB over 20, 200, and 1,000 hands respectively. These measurements used Bun’s JSC heap after forced garbage collection. Models and game flow affect memory use.

## Settings and configuration

Open **Settings** from the lobby with `Enter`. Use `Tab` to cycle through General, Models, Players, and Configuration. Select a row with the arrow keys and press `Enter` to edit. In a multiline strategy, `Enter` inserts a newline. Press `F2` to apply the field, `F2` again to apply the profile to the draft, and `F2` from the list to save. Leaving a modified draft prompts you to save, discard, or keep editing.

[Unified configuration](../aceace.example.json) · [Legacy models](../models.example.json) · [Legacy effects](../effects.example.json)

AceAce looks for `aceace.json` in the repository root, or at `ACEACE_CONFIG_FILE`. If that file is missing, it loads models from `ACEACE_MODELS_FILE` or `models.json` and effects from `ACEACE_EFFECTS_FILE` or `effects.json`. Each legacy model becomes a profile with the same name and its original strategy. The first save creates the unified file. The legacy files remain available. If another process edits the configuration, reload it under Configuration before saving.

AceAce asks for confirmation before saving invalid fields. Rebuilding damaged JSON backs up the original bytes to `aceace.json.damaged-*.bak` in the same directory. Protect that backup like the original. If the version is incompatible or the file is unreadable, offline play remains available and AceAce blocks overwrites. Saves use a temporary file in the same directory, a file sync, and an atomic rename. A SHA-256 check catches external changes up to the final check. A concurrent write after that check can still race with the save.

- `models` stores connections and inference settings. Multiple profiles can share one connection.
- `players` stores names, `modelId`, optional multiline `strategyPrompt` text, and memory settings. Use `"modelId": null` for an offline profile with a fixed strategy. Local Bot is always available.
- General controls `game.effects` and `human.name`. Each seat gets its own copy of its profile and connection settings at match start.

### Memory across hands

External profiles default to the last five hands and a limit of 8,000 characters of serialized history JSON. Edit Memory, Recent hands, and Opponent stats under Settings → Players. Set `memory.enabled` to `false` for the original request format. Set `memory.recentHands` to `0` to keep only progress and enabled public stats. In JSON, `memory.maxHistoryChars` accepts 128–50,000. Settings stay fixed for the match and history resets each match. `Mem N` shows how many hands the last decision received. `Mem off` means memory is disabled.

The first hand uses the original request format. Later requests may include the seat’s own previous hole cards, public actions, board cards, showdowns, and results. AceAce summarizes settled hands and drops the oldest first. The current observation, legal actions, and full action history for the current hand sit outside this limit.

Public stats accumulate across settled hands. VPIP and PFR count voluntary preflop contributions and preflop raises per hand played. Forced blinds do not count toward VPIP. Fold to Raise counts the seat’s first response to the latest raise on a street, even if other players call in between. It is omitted without opportunities. Showdown Count covers hands where the seat showed its cards publicly. All-in Count includes stacks exhausted by forced blinds.

## Model connections

### Codex CLI (experimental)

Choose the Codex provider in Models, enter a model ID supported by your local CLI, and link it to a profile in Players. Run `codex login` to sign in and `codex login status` to check the session. AceAce runs one `codex exec` in a temporary directory per decision and passes a limited set of environment variables needed to run the CLI and locate its login. AceAce does not read the login credentials. The CLI can access resources permitted by its user account and read-only sandbox. Full isolation has not been verified.

Codex `requestOptions` supports `reasoning_effort`, defaulting to `"low"`. You can try `"none"` if your model supports it. Inspector can display CLI summaries and available usage in memory. Matches with Codex downgrade Full recording to Public.

A CLI running as the same OS user may still read private files from earlier HTTP matches. For strict isolation, run `ACEACE_DISABLE_CODEX=1 bun run start` or use an environment with separate file access controls. See [Codex JSONL events](https://learn.chatgpt.com/docs/non-interactive-mode#make-output-machine-readable).

### OpenAI-compatible HTTP services

Configure the service in Models and select a **Credential source**.

- **Environment** uses `apiKeyEnv`. Set the named variable in the shell that launches AceAce. Changing the endpoint in Settings clears the old reference. Apply the new endpoint before selecting the variable again. Handwritten JSON uses the endpoint and reference as supplied.
- **Session** uses `"credentialSource": "session"`. Apply the model entry, select it in Models, press `K` to open Credential, then `K` again to type or paste the key. The screen displays a fixed mask. Press `Enter` to confirm or `Esc` to cancel. Use `K` to replace a key or `D` to confirm removal.
- **None** is for services without authentication. Omit both credential fields.

Session keys live in process memory. You can update keys on saved connections directly. Keys entered for a draft become available to new matches after saving. Keys bind to the model entry ID, provider, credential source, and normalized endpoint. Re-enter them after changing the endpoint, duplicating a model, or restarting. Files and match snapshots retain only the credential source or reference. Clearing removes application references. JavaScript strings cannot guarantee immediate secure erasure.

| Field | Meaning |
| --- | --- |
| `id` | Unique configuration ID using letters, digits, underscores, hyphens, or periods |
| `name` | Model display name. The lobby and table primarily show the player profile name. |
| `baseUrl` | HTTPS base URL including any path prefix. HTTP also works for `localhost`, `127.0.0.1`, and `[::1]`. AceAce appends `/chat/completions`. |
| `allowInsecureHttp` | Set to `true` to allow non-loopback HTTP for this connection. |
| `model` | Model ID sent to the service |
| `apiKeyEnv` | Name of the environment variable containing the API key, read at match start for the selected model. Omit for unauthenticated services. |
| `credentialSource` | Set to `"session"` for an in-memory key and omit `apiKeyEnv`. |
| `requestOptions` | Optional supported fields such as `reasoning_effort`, `temperature`, `max_tokens`, `max_completion_tokens`, or provider extensions |
| `thinking` | Legacy `"disabled"` and `"enabled"` values. `requestOptions.thinking` takes precedence. |
| `timeoutMs` | Decision timeout in milliseconds. Defaults to 15,000. |

Local Bot remains available if configuration is missing, an entry is invalid, or a key is unavailable.

**Plain HTTP exposes API keys and game data to interception and modification.** Prefer HTTPS for remote services. Enable `allowInsecureHttp` only when necessary in a trusted environment. AceAce rejects redirects.

The adapter sends only configured extra parameters. AceAce sets `model`, `messages`, and `stream`. Unsupported options follow the normal failure path. Each decision sends one request. To compare strategies on the same model, create multiple profiles with different `strategyPrompt` values. Requests include the full current-hand action history visible to that seat.

The service must support non-streaming Chat Completions and return a single JSON action. After a timeout, HTTP error, parse failure, or illegal action, AceAce chooses check when available and folds otherwise. History marks fallbacks with `!`. The table shows the latest latency and available provider usage. `in`, `out`, `think`, and `total` represent input, output, reasoning, and total tokens. Missing values are omitted.

### Test a connection

Select a model in Models, press `T`, then `Enter` to confirm a test of the saved connection or current draft. A test sends one decision request for a fictional hand and may incur charges. It uses the same agent as live play. The engine validates the action and the screen shows a redacted result and available usage. Press `Esc` to cancel or `R` on the results screen to reopen confirmation. Codex checks CLI login first. **First event to decision** includes CLI and server wait time.

Settings supports terminals as small as 34×12. Use arrow keys to browse entries.

## AI Benchmark

Run the [offline example](../examples/benchmark.json) from the repository root. Three Local Bots play six matches of up to ten hands each, without credentials. The second command verifies completed recordings and rebuilds the summary.

```sh
bun run benchmark examples/benchmark.json
bun run benchmark examples/benchmark.json --resume
```

Copy the example and change `id` to create a new experiment.

| Field | Meaning |
| --- | --- |
| `version`, `id`, `seed` | Use version 1. The experiment ID names the output directory. A nonempty string seed controls shuffles and Local Bots. |
| `matches`, `maxHands` | Match count and hand limit per match. A match ends early if only one player remains. |
| `stack`, `blinds` | Starting chips per seat and blinds, for example `1000` and `{"small":5,"big":10}` |
| `players` | 2–6 entries, each with a unique public `alias`, local `profileId`, and public `strategyVersion` |
| `concurrency` | 1–32 simultaneous matches with at most one model request per match at a time |
| `maxRequests`, `maxTokens` | Shared HTTP request and token budgets. Zero blocks dispatch. Local Bots use neither budget. |
| `maxOutputTokens` | Per-response cap overriding `max_tokens` or `max_completion_tokens` on the connection |

With N entries, every N matches form a rotation. Seats shift one place per match. The same hand number within a rotation uses the same shuffle. The next rotation gets a new shuffle. Choose a multiple of N matches when possible. Eliminations and different actions can change the cards actually dealt.

Local Bots use separate random streams for each rotation and entry, so serial and parallel runs reproduce the same games. Timing, recording UUIDs, and external model output can vary. **Keep the seed and experiment file private when sharing recordings.** A public seed can reveal hole cards.

### HTTP experiments

Save an OpenAI-compatible connection and player profile in AceAce with environment credentials. Copy the example to `.aceace/trial.json`, change the ID, replace an entry with something like `{"alias":"A","profileId":"my-player","strategyVersion":"v2"}`, and set finite budgets. Run `bun run benchmark .aceace/trial.json --allow-http` to authorize potentially billable requests.

The CLI requires `--allow-http` for HTTP profiles. Benchmarks exclude Codex CLI and session keys. Supported `requestOptions` are `temperature`, `top_p`, `seed`, `max_tokens`, and `max_completion_tokens`. The version label identifies the strategy for analysis. The profile supplies the actual strategy. Create separate profiles for different strategies.

### Output

Results go to `.aceace/benchmarks/<id>/` by default.

- `summary.json` and `leaderboard.csv` rank aliases by descending BB/100, then net BB. Entries sharing a profile share a code such as P1 or P2 within that experiment. Codes do not carry across experiments. Outputs omit original profile IDs, model names, prompts, credentials, and complete deck orders. Use non-sensitive experiment IDs, aliases, and version labels.
- `matches/<uuid>/` holds a Public recording for each match started. Run `ACEACE_MATCHES_DIR=.aceace/benchmarks/local-demo/matches bun start` to browse the example in History. Each verified completed match gets a `results/<index>.json` with raw counts and latency samples. Rates pool numerators and denominators, BB/100 uses actual hands played, and P50/P95 use pooled samples. Missing values are `null` in JSON and blank in CSV.
- `requests` includes HTTP dispatch attempts for interrupted matches. Delivery is uncertain. `actions` counts committed actions from completed matches, including fallbacks and local actions. Leaderboard tokens cover those actions only. For the experiment budget, check `reportedTokens`, `reservedTokens`, and `unconfirmedRequests`.

### Budgets and recovery

Before sending a request, AceAce persists a token reservation equal to the UTF-8 byte length of the request body plus 256 plus the output cap. Reported usage replaces the reservation. The experiment stops if the budget runs out, usage is unknown, or a response exceeds its reservation. A total below the minimum implied by known components, or reasoning usage above output usage, triggers `unknown-usage` and retains the reservation.

Reservations can stop a run early. Provider tokenization, hidden overhead, or oversized responses can also push actual usage above the estimate. **Set hard spending limits with your provider.**

Press `Ctrl+C` or send `SIGTERM` to stop and flush progress. Repeat the command with `--resume`. You may change concurrency and the overall request and token limits. Recovery keeps charges from `state.json`, verifies the experiment, profile, and strategy fingerprints, and skips committed matches.

- **Missing results.** AceAce checks `summary.json` against `results/` and the recordings before dispatch. A missing or conflicting result listed in the summary, or a completed recording without a result, stops the run. Restore the original files from backup.
- **Budget rollback.** Recovery compares cumulative requests, confirmed tokens, unconfirmed requests, and reservations per entry. If `state.json` trails the summary, restore a matching or newer checkpoint from the same experiment. A lagging summary is acceptable. A missing summary can be rebuilt. Since 0.1.1, HTTP runs write an independent `budget.sha256` marker before dispatch. Recovery checks it even when the summary is missing or rolled back alongside the state. Back it up and restore it with `state.json`. Older runs receive a marker after verification. Completed results establish a lower bound on HTTP usage. If every file is rolled back together, local checks cannot recover charges that left no surviving evidence.
- **Older checkpoints.** New fingerprints sort JSON object keys recursively and preserve array order. For legacy runs, use the original configuration. Swapping the small and big blind keys is supported. Other key orders may need to match the original until the first successful upgrade. Redacted seats still rotate by recorded seat order. If a legacy entry is missing or mismatched, `Invalid seat mapping` stops recovery. Keep the original directory and use a new experiment ID.
- **Interrupted work.** Uncommitted matches restart from the beginning and may send more requests. Exhausting a shared budget cancels other in-flight matches. Keep results and budget files together. After a forced exit, remove a stale `run.lock` only after checking that the process identified by its PID has exited.

Exit code `0` means complete, `2` means interrupted or a request/token limit reached, and `1` means a runtime or data error.

## Strategy Lab

Compare two public aliases from one experiment. The [offline example](../examples/strategy-lab.json) runs three Local Bots for 31 matches to demonstrate an incomplete rotation. The two bots use the same strategy, so the results illustrate the analysis procedure.

```sh
bun run benchmark examples/strategy-lab.json
bun run lab lab-demo Amber Blue
```

With existing results, run only the second command. Arguments are the experiment ID, alias A, and alias B, all case-sensitive. Wait for Benchmark to exit. Lab reads saved summaries, checkpoints, results, and recordings. It needs no original configuration or credentials and starts no matches or model requests.

You can analyze complete rotations after a clean interruption. Use Benchmark’s `--resume` to continue playing, then rerun Lab. After committing the first new result, Benchmark moves the previous report to `lab.stale.json` and `lab.stale.csv`, retaining one prior comparison. If archiving fails, match results are safe but files at the original report paths may be stale. Fix the filesystem issue and retry `--resume`. Archiving retries before dispatch, even if all matches have finished.

### Reading a comparison

- **Pairing.** Starting at index 0, each block of N consecutive scheduled matches forms a rotation for N seats. Lab includes only complete, validated rotations and never closes gaps by shifting later matches. `leaderboard.csv` and `summary.json` retain all completed matches. Each comparison replaces `lab.json` and `lab.csv`. `excludedMatches` counts completed matches in partial rotations. Unfinished matches equal `planned - completed`.
- **Difference.** Each entry’s BB/100 uses its total net BB divided by its hands played, multiplied by 100. `deltaBB100` is A minus B. The example uses 10 rotations and 30 matches, excluding one. Amber played 119 hands and Blue played 120. The difference is about −16.86 BB/100.
- **Uncertainty.** With seed `paired-rotation-v1`, each bootstrap replicate draws as many rotations as the original complete set, with replacement. Both entries use the same draw, recomputing winnings and hand counts separately. Lab sorts 5,000 differences and interpolates the 2.5th and 97.5th percentiles symmetrically. Swapping A and B reverses and negates the endpoints. The example’s 95% interval of about [−173.13, 107.84] includes zero, so it does not distinguish a winner.
- **Small samples.** With no complete rotations the difference is blank. With one, the interval is unavailable. Fewer than 10 trigger the heuristic `insufficient-groups` warning. The interval assumes roughly independent rotations and cannot correct for early stopping or opponent selection.

### Browse experiments in the lobby

Select **Lab** and press `Enter`. The lobby, Benchmark, and Lab CLI share `.aceace/benchmarks/` by default. Override it with `ACEACE_BENCHMARKS_DIR`. To browse the example, run `bun run benchmark examples/strategy-lab.json` once, then `bun start`.

| Screen | Controls |
| --- | --- |
| Experiments | Use arrows or page keys to select a run and see completed/planned matches. Press `Enter` to verify recordings and results and open the leaderboard. |
| Leaderboard | Choose an alias with `↑↓` and press `Enter` to fix A. Choose a different B and press `Enter`. Narrow layouts show rank, hands, and BB/100. Wider layouts add net BB, VPIP, and PFR. |
| A/B | Review complete and partial rotations, exclusions, the difference, the 95% interval, and uncertainty. Press `R` to recalculate with the same aliases. |
| All screens | Press `R` to refresh or `Esc` to cancel a read, clear a selection, or go back. Use at least 42×18. |

Browsing is read-only. It creates no directories or locks, starts no games or model requests, and leaves `lab.json` and `lab.csv` untouched. The leaderboard includes all completed matches. A/B uses complete rotations only. Refresh with `R` after a resume. Confirming B also reloads results. A `run.lock` marks a run as Running. Refresh after it exits. Concurrent file changes or validation failures stop the comparison.

New checkpoints include a checksum-protected digest of the experiment ID, planned matches, and ordered entries. Lab checks aliases, strategy versions, profile codes, and seat order. For older results, it cross-checks unredacted recording names and recalculated rankings against the saved leaderboard. Conflicts block comparison. Without independent identity data, coordinated edits to legacy files can go undetected. Validation cannot authenticate the source.

### Run experiments from Lab

Press `N` in the experiment list to create a run or `U` on an unfinished run to resume it. Writing begins only after you explicitly start. Pressing `Enter` to browse an existing experiment remains read-only.

| Task | Controls |
| --- | --- |
| Offline run | Press `N`, `S`, then `Enter` for two Local Bots, six matches, and up to ten hands per match. No credentials required. |
| Edit | Select fields with `↑↓`. Use `←/→` for player count and profiles. Press `Enter` to edit and again to apply. Set the ID, matches, hands, concurrency, stack, blinds, aliases, and versions. |
| Confirm | Press `S` to review, `Esc` to go back, or `Enter` to start offline. New runs cannot overwrite existing IDs. |
| Monitor and stop | Track completed matches, HTTP requests, and reported and reserved tokens. Press `X` or `Esc` to stop and wait for writes. A normal exit cancels pending requests and waits for persistence. Completion opens the leaderboard. |
| Resume | Press `U`, adjust concurrency and HTTP budgets, then `S` to review. Recovery revalidates completed matches and keeps prior charges. Cancelling during validation preserves the original summary, budget, and setup. |

**HTTP requests may cost money.** When using an OpenAI-compatible profile, set Requests and Tokens manually. Both default to 0. Output cap defaults to 512 per response. Review the limits, usage, and reservations. Press `Y` to authorize HTTP separately on each start or resume. `Enter` does not authorize requests. Benchmark rules for environment credentials, request options, and reservations apply. Codex CLI and session keys are unsupported. The browser reads verified checkpoint budgets and refuses comparisons when summary and checkpoint usage disagree.

**Keep recovery settings private.** Lobby-created experiments save `experiment.json` in the run directory with owner-only read/write permissions. It contains the generated seed, profile IDs, public aliases, versions, game settings, and budgets. It excludes keys, model connections, strategy text, and HTTP authorization. Recovery reloads profiles from current settings and stops on fingerprint mismatch.

Resume older CLI experiments without this file using their original JSON. You can also resume a lobby-created offline run named `my-run` from the CLI.

```sh
bun run benchmark .aceace/benchmarks/my-run/experiment.json --resume
```

HTTP runs still require `--allow-http`. Uncommitted matches restart and prior requests still count against the budget.

### Confirmation and stability checks

Press `S` to review each alias, profile, and version. HTTP profiles show the model and endpoint scheme, host, and port. Paths, query strings, credentials, and strategy text stay hidden. Scroll with `↓` / `PageDown` and `↑` / `PageUp`. The final page shows budgets. AceAce accepts `Y` only after displaying that page. Pressing `S` and `Y` in the same frame sends nothing. Review again after reopening, resuming, or resizing.

Once the last result is durable, cancellation during the progress callback still yields `Complete` and CLI exit code `0`. Lab shows a resume hint only for `Partial`. Recording, validation, and budget write errors still count as failures.

Run the recovery stress test and the repeated Lab navigation test below. Omit `--long` for ten rounds.

```sh
bun src/benchmark/stability.ts --long
bun test src/experiment-browser.test.tsx -t 'repeated Lab'
```

A reference run on macOS arm64 with Bun 1.4.5 completed 50 rounds after warmup. Each round ran 12 Local Bot matches and 12 loopback mock matches, with up to four concurrent matches. Local runs alternated explicit interruption and shutdown with pending writes. Mock runs exhausted a one-request budget before resuming with a higher limit. The test completed 1,200 matches and 1,250 loopback requests in 10.52 seconds. It checked request and token accounting, match IDs, duplicate results, and lock release. After 20 Lab open/close cycles, keyboard and renderer listener counts returned to baseline.

After forced garbage collection each round, open file descriptors held at 16. RSS went from 50.97 to 53.24 MiB after warmup, with peak process RSS of 86.36 MiB. The JS heap grew from 10.31 to 12.07 MiB, including 0.05 MiB in the final ten rounds. This short single-machine test cannot rule out long-term growth or assess real providers’ networking and billing.
