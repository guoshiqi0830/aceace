import solid from "@opentui/solid/bun-plugin"
import { mkdirSync } from "node:fs"

mkdirSync("dist", { recursive: true })
await Bun.build({
  entrypoints: ["src/standalone.ts"],
  target: "bun",
  plugins: [solid],
  // Bun installs only the native package for the selected libc. Eliminate
  // OpenTUI's optional musl import when bundling the glibc release.
  define: { "process.env.OPENTUI_LIBC": JSON.stringify("glibc") },
  compile: {
    outfile: "dist/aceace",
    autoloadDotenv: false,
    autoloadBunfig: false,
  },
})
