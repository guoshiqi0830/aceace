# AceAce

**English** · [简体中文](README.zh-CN.md) · [User guide](docs/guide.md)

> A terminal Texas Hold'em arena for humans and AI agents.

Play against local bots, inspect AI decisions, replay hands, and benchmark competing strategies — all in your terminal.

![A three-player hand in AceAce. You are on the button with 10♥ 8♠, facing a call of 10 into a pot of 15.](docs/play.png)

## Quick Start

Prebuilt releases support **Apple Silicon Macs** and **Linux x64 with glibc**. You do not need to install Bun.

### Homebrew

```sh
brew install guoshiqi0830/tap/aceace
aceace
```

### Direct download

Download the archive for your platform and `SHA256SUMS` from [GitHub Releases](https://github.com/guoshiqi0830/aceace/releases/latest). Verify the SHA-256 checksum, extract the archive, and run `./aceace` in an interactive terminal.

| Platform | Archive |
| --- | --- |
| macOS ARM64 | `aceace-darwin-arm64.tar.gz` |
| Linux x64 | `aceace-linux-x64.tar.gz` |

The installed command stores settings and experiments in `~/.aceace/` by default, regardless of the working directory. Run `aceace --help` for commands.

<details>
<summary>Run or build from source</summary>

Install [Git](https://git-scm.com/downloads) and [Bun](https://bun.sh/) 1.4.5 or later. Run these commands in an interactive terminal.

```sh
git clone https://github.com/guoshiqi0830/aceace.git
cd aceace
bun install
bun run start
```

Run `bun run build` to create `dist/aceace` for the current platform.

</details>

### Your first hand

**Press `Enter` to play your first hand.** Tables support 2–6 players. The default opponent is a Local Bot. You can play, watch, and run local experiments offline without an API key.

| From the lobby | Try this |
| --- | --- |
| **Play** | Press `Enter`. Use `C` to check or call, `R` to bet or raise, and `F` to fold. |
| **Watch** | Press `→` then `Enter`. Pause with `P`, step one action with `S`, or open [AI Inspector](docs/guide.md#ai-inspector) with `I`. |
| **History** | Choose a saved match. Press `Enter` for details, then `Enter` again to replay. Press `E` before an action to explore equity and pot odds. |
| **Lab** | Press `N`, then `S` to review the default six-match experiment. Press `Enter` to run it with two Local Bots. |

Use `←` and `→` to switch menus and `↑` and `↓` to select fields. Try 120×40 to start. For a side-by-side action log at larger tables, use at least 124 columns. See [table controls](docs/guide.md#table-controls) for shortcuts and minimum sizes.

## Compare two strategies

Save the [offline example](examples/strategy-lab.json) as `strategy-lab.json` and run these commands from that directory. From a source checkout, replace `aceace` with `bun run` and use `examples/strategy-lab.json`. The first command plays 31 matches. The second compares two entries using the saved results.

```sh
aceace benchmark strategy-lab.json
aceace lab lab-demo Amber Blue
```

Three bots rotate through all three seats. Strategy Lab compares only complete rotations, so it uses 30 matches and excludes the last one. Amber finishes **16.86 big blinds per 100 hands behind Blue**, but the 95% interval spans zero. Both bots use the same strategy. This example shows why a difference on the leaderboard alone can be misleading.

Open **Lab → lab-demo** to browse the results, or find the installed app’s `lab.json` and `lab.csv` in `~/.aceace/benchmarks/lab-demo/`. To verify an existing run or continue an interrupted one, add `--resume` to the benchmark command. For a new run, copy the example and change its `id`.

[Configure a benchmark](docs/guide.md#ai-benchmark) · [Interpret a comparison](docs/guide.md#reading-a-comparison) · [Recover a run](docs/guide.md#budgets-and-recovery)

## Play with a model

1. In **Settings → Models**, add an OpenAI-compatible connection. For an API key, enter the name of an environment variable or use a session key.
2. In **Players**, create a profile linked to that model. Use `F2` to apply the strategy, apply the profile, and finally save from the list. To compare two strategies on one model, create two profiles.
3. Assign the profile to a seat in **Watch**. After a decision, press `I` to compare the proposed and committed actions. Use `Tab` to explore the request context, history, and strategy versions.

**External requests may incur charges.** Connection tests also send a request. HTTP benchmarks use environment credentials and require `--allow-http` in the CLI or `Y` in Lab. Set request and token budgets before starting. For a hard spending limit, use your provider’s controls.

**Keep private data local.** Public recordings are the default. Full recordings can include hole cards, prompts, and model responses. Review recordings before sharing and keep experiment seeds private.

[Example configuration](aceace.example.json) · [Model connections and credentials](docs/guide.md#model-connections) · [Recording and privacy](docs/guide.md#local-match-recordings)

## Development

```sh
bun run typecheck
bun test
```

[User guide](docs/guide.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
