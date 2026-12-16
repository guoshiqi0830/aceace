# Shipping a standalone build

Use Bun 1.4.5, Python 3, and a native Apple Silicon macOS or x86-64 Linux (glibc) runner. Build each archive on its target system so the OpenTUI optional dependency matches the executable.

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
bash scripts/package.sh
```

The package script compiles a single executable, bundles third-party notices alongside it, then extracts just the executable into an empty directory. It tests startup and exit in a pseudo-terminal, an offline benchmark, resume, and Lab. The macOS binary uses Bun’s ad hoc signature. It has no Developer ID signature or Apple notarization.

## Release process

1. Update the version in `package.json` and date the changelog. Open a PR. Both platform builds must pass. The **Standalone release** workflow also accepts manual runs that build artifacts without publishing.
2. Merge the tested PR and tag that commit with its exact version, including the leading `v`. Pushing the tag triggers both builds. The workflow checks the tag against the package version and creates a GitHub Release with two archives, `SHA256SUMS`, and `aceace.rb`.
3. For the first release, commit the generated `aceace.rb` to `Formula/aceace.rb` on the default branch of the public `guoshiqi0830/homebrew-tap` repository. Use the formula attached to the same release as the archives. A local rebuild can have different hashes.
4. Subsequent releases can update the existing formula through the optional `HOMEBREW_TAP_TOKEN` Actions secret. Scope it to Contents write on the tap alone. Without the secret, repeat step 3. If only the tap update fails, retry that job alone.
5. Verify `brew install guoshiqi0830/tap/aceace`, `brew test guoshiqi0830/tap/aceace`, and `aceace --version`. Check both direct downloads against `SHA256SUMS`.
