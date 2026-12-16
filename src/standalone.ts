import { mkdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { version } from "../package.json"

const args = Bun.argv.slice(2)
const commands = ["benchmark", "lab"]
if (args[0] === "--version" || args[0] === "-v") {
  console.log(version)
} else if (args.length && !commands.includes(args[0])) {
  console.log(`AceAce ${version}

  aceace                  Open the lobby
  aceace benchmark FILE [--resume] [--allow-http]
  aceace lab ID ALIAS_A ALIAS_B
  aceace --version`)
  if (!["--help", "-h"].includes(args[0])) process.exitCode = 1
} else {
  // An installed command must not load model connections from an arbitrary working directory.
  const home = join(homedir(), ".aceace")
  mkdirSync(home, { recursive: true, mode: 0o700 })
  for (const [key, file] of Object.entries({
    ACEACE_CONFIG_FILE: "aceace.json",
    ACEACE_MODELS_FILE: "models.json",
    ACEACE_EFFECTS_FILE: "effects.json",
    ACEACE_BENCHMARKS_DIR: "benchmarks",
    ACEACE_STAKES_FILE: "stakes.json",
  })) {
    if (!process.env[key]) process.env[key] = join(home, file)
  }
  if (args.length) Bun.argv.splice(2, 1)
  if (args[0] === "benchmark") await import("./benchmark/cli")
  else if (args[0] === "lab") await import("./benchmark/lab-cli")
  else await import("./index")
}
