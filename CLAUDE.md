# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this repo is

`shipofclaudius` is a curated collection of **dynamic workflows** for the Claude Code Workflow tool — deterministic multi-agent orchestration scripts. Each workflow is a self-contained ES-module `.js` file in [`.claude/workflows/`](.claude/workflows/) that exports a `meta` block and drives a body of `agent()` / `parallel()` / `pipeline()` / `phase()` / `workflow()` calls. There is **no application** and **no runtime build** — the deliverables are the workflow scripts themselves, consumed by Claude Code. The repo is also packaged as a Claude Code **plugin**.

**One exception to "no application".** The repo also ships a small MCP stdio server at [`packages/vent-server/`](packages/vent-server/) — Node built-ins only, like everything else here — registered by the root [`.mcp.json`](.mcp.json) and launched by the host in every session where the plugin is installed. Four consequences worth knowing before you touch it:

- Installing the plugin now surfaces a **tool**, not just skills and workflows. Loaded via `--plugin-dir` it appears as `mcp__plugin_shipofclaudius_vent__vent` — plugin MCP servers are namespaced `plugin_<plugin>_<server>`, so the bare `mcp__vent__vent` is *not* the name you get.
- A session whose cwd is this repo loads `.mcp.json` **twice**: once plugin-scoped, where `${CLAUDE_PLUGIN_ROOT}` expands and the server works, and once *project*-scoped, where that variable is undefined and a bare `vent` server fails `CONNECTION_CLOSED`. That second entry is expected and harmless. Root placement is what the design spec mandates, so do **not** "fix" the noise by relocating the file — that breaks plugin-scope loading instead.
- **It writes.** A call appends one JSON line to `~/.claude/vents.jsonl` — outside this repo, by design (spec §5) — rate limited to 1 per 90 s and 10 per session. Set `VENT_SINK` in the *server's* environment to redirect that file; the suite uses it so tests never append to your real sink. The security invariants (never error into a session, refusals stay cheap, an agent cannot forge a record) are written up in [`packages/vent-server/THREAT_MODEL.md`](packages/vent-server/THREAT_MODEL.md) — read it before changing `callVent`, the sink, or the git lookups.
- **It serves two protocol eras, and only one of them is observed.** The legacy `2025-11-25` handshake is what Claude Code 2.1.241 actually speaks (verified 2026-08-28); the modern `2026-07-28` era — `server/discover`, per-request `_meta` version dispatch, `-32022` rejection, `resultType`/`structuredContent` — is written to the published spec and **has never met a client**, so its tests prove shape conformance and nothing more. Do not describe it as verified end-to-end, and do not delete either branch until the other is the only one left in the world (design spec §4.1).

The authoritative description of every workflow, its arguments, and the security model lives in [README.md](README.md) — read it before editing a workflow's contract.

## Commands

```bash
npm test                             # every suite + plugin-integrity (the only gate)
node tests/dependabot-sim.test.mjs   # run one suite directly (each is standalone, exits non-zero on failure)
```

There is no build, no lint, no typecheck, and no dependency install — `package.json` has zero dependencies and there is **intentionally no lockfile**. CI (`.github/workflows/ci.yml`) runs `npm test` on Node 20 and 22 with **no install step** (`npm ci` would fail without a lockfile). Keep it that way: tests may use **only Node built-ins** (`node:fs/promises`, `node:assert/strict`). If you need a validator, vendor a built-ins-only one under `tests/lib/` — do not add an npm dependency.

## CI checks and merge gates

- The only **required** checks on `main` are `test (Node 20)` and `test (Node 22)`; CodeQL `Analyze (*)` runs are informational and not gates.
- No `CODEOWNERS` file, by design (#59): the `main` ruleset has only `deletion`, `non_fast_forward` and `required_status_checks` — no code-owner review rule — and adding one would stop `merge-pr-with-gate` from landing anything unattended. GitHub never requests review from a PR's own author, and essentially every PR here is authored by the sole owner (Schmug), so such a rule would bind only Dependabot PRs (verified on schmug/dmarcheck, where it is vacuous for the owner's PRs). Revisit when a second regular contributor appears.
- GitHub injects a `github-advanced-security` check ("Code scanning AI findings", run event `dynamic`, not in `.github/workflows/`). It used to fail on PRs touching `.md` files with `CAPIError` / `SessionModelError: 400 The requested model is not supported` (the requested model name drifts between releases; the licensing failure does not). As of 2026-10-04 it no longer appears on such PRs (#266). If it reappears it is advisory and **not** a gate: do not try to fix it in the repo and do not re-investigate. The remedy is the repo's code-scanning "AI findings" setting, which is a repo-settings change only Schmug makes.
- **Gotcha:** `gh api repos/schmug/shipofclaudius/commits/<sha>/status --jq .state` returns **`pending`** on a commit whose checks all passed and whose PR is `CLEAN`. Gate on `mergeStateStatus` plus the required-check rollup (`statusCheckRollup`), never on the combined status. `merge-pr-with-gate` already does.

## How to validate a workflow script

The `.claude/workflows/*.js` scripts use **top-level `return` and `await`** because the Workflow runtime wraps each script body in an async function. Consequences:

- **`node --check <file>` reports a bogus `SyntaxError: Illegal return statement`** — that does *not* mean the file is broken. Do not rely on it.
- The **real parser + logic check is `npm test`.** Each `tests/*-sim.test.mjs` reads the workflow source, strips `export ` off `export const meta`, wraps the body in `new AsyncFunction('args','budget','agent','parallel','pipeline','phase','log','workflow', src)`, and runs it with stubbed runtime globals. A genuine syntax error throws at `AsyncFunction` construction; orchestration logic (dedup precedence, fail-open behavior, layer gating, schema satisfiability, prompt-injection fence shapes) is asserted against the stubs at zero token cost.

After editing a workflow, run `npm test`; it must end `0 failing`, and the count should only go **UP** except when a change removes a shipped part along with its suite — compare against a run on the base commit, not against a number written down somewhere. No total is pinned in README or here, deliberately: a suite cannot run the suites, so a hardcoded count is a claim no check can enforce, and the last one had drifted by 18 across four terms before anyone noticed. `tests/plugin-integrity.test.mjs` fails the build if a total is pinned back into README **or into this file**, in any wrapper (bolded, quoted, or bare).

**`packages/specificity` is a second plugin, and a mod, not part of `shipofclaudius`.** It is the prompt-specificity scorer rebuilt as a Claude Code mod (function hooks, 2.1.287+): `hooks/register.tsx` is the hooks module, `hooks/judge.ts` its pure helpers, `types/index.d.ts` its `$.state` contract. The marketplace lists it separately (`/plugin install specificity@shipofclaudius`), so installing `shipofclaudius` never turns it on. Four things to know before touching it:

- **It is TypeScript checked by the `claude` CLI, not by `npm test`.** The gate is `claude plugin validate packages/specificity`, `tsc -p packages/specificity` and `claude plugin test packages/specificity` (its `tests/*.test.ts`). `tsc` needs `.claude-plugin/types/`, which the engine lays at every `claude --plugin-dir` load and which is gitignored: load it once before type-checking a fresh clone. CI does not run these, because CI has no `claude`.
- **The one invariant is that the prompt is never blocked, delayed, rewritten or dropped.** The `prompt.submit` hook hands `e` to `next` untouched; scoring starts from a `$.clock.after(0)` timer so it is not part of the prompt's dispatch. The first test proves the prompt arrives before a deliberately slow model answers, and fails if the hook ever awaits the judge.
- **Prompts go only through the session's own model client, or to a loopback Clef server in `mode: clef`.** The one `$.http` call posts to `clefUrl`, which `isLoopback` holds to 127.0.0.1, localhost or [::1] (anything else falls back to the default); no `$.fs`; the last prompt (cut to 2,000 characters) lives in `$.state` for the panel and `/specificity` and nowhere else. The panel's **Put in prompt box** only fills the box (`$.prompt.fill`); nothing in the mod ever submits a prompt. Every non-answer goes to the debug log, never a toast.
- **`$` may only be passed to functions declared at the top of the module.** `claude plugin validate` refuses a `$` handed to a closure, and a `Text` element takes no `key` (key the enclosing `Box`). Both cost a round trip to learn.

**`packages/scrutineer-autopilot` is not a workflow either.** It is the model-free tick for the Scrutineer lifecycle autopilot, unit-tested directly (the `tests/scrutineer-autopilot-*.test.mjs` suites, with `tests/lib/stub-scrutineer.mjs` standing in for Scrutineer). Its state lives under `~/.claude/scrutineer-autopilot/`. The only caller of `Workflow` and `PushNotification` is the `scrutineer-autopilot` process skill; no shipped JS may call either. The skill writes the ledger only through `bin/tick.mjs --record` / `--digest-sent`, never by editing `ledger.json`.

## Conventions that the test suite enforces

These are not style preferences — `tests/plugin-integrity.test.mjs` fails the build if you break them:

- **Every workflow is a registered plugin command; no skill may shadow one (inverted in #254).** `.claude-plugin/plugin.json`'s `workflows` key (`"./.claude/workflows"`) registers every `.claude/workflows/<name>.js` file as a first-class plugin component — an installed session runs them directly as `Workflow({ name: 'shipofclaudius:<name>' })`, and `/shipofclaudius:<name>` is generated straight from each file's `meta`. No `skills/<name>/SKILL.md` may share a workflow's `meta.name`: the workflow silently wins, so a stale same-named skill would only mislead the next agent to read it. When you add a workflow, it needs no matching skill dir at all — just a `meta.whenToUse` (see below) and a test suite (see the next bullet).
  - **Process skills are the only skills that exist.** Every `skills/<name>/SKILL.md` must declare `workflow: none` in frontmatter (a session-long playbook, never a Workflow wrapper) — the integrity test enforces its frontmatter, forbids `scriptPath` in its body, requires every `references/<file>` it mentions to exist, and separately enforces that its name never collides with a workflow's `meta.name`. The shipped set is whatever `grep -l '^workflow: none' skills/*/SKILL.md` returns — do not re-enumerate it here.
- **`meta.description` and `meta.whenToUse` are both required.** The generated `/shipofclaudius:<name>` command and its listing entry are built from `meta` alone — a missing `whenToUse` ships a command with no "when to reach for this" guidance.
- **`package.json` `test` script lists each suite explicitly.** A new `tests/<name>-sim.test.mjs` must be appended to the `&&`-chain in the `test` script, or CI never runs it.
- **Every dispatched `agentType` ships.** A non-built-in `agentType:` in any `.claude/workflows/*.js` (a literal, or the fallback default of an `args.*` override) must be declared by a shipped `.claude/agents/*.md` — matched on its frontmatter `name`, not its filename — and that file must be listed in `plugin.json`'s `agents` key. Built-ins (`Explore`, `Plan`, `general-purpose`) are exempt. `.claude/agents/` is the *project* scope; plugins auto-discover only `agents/` at the plugin root, so **without the manifest key an installer loads nothing** and a dispatch silently resolves to whatever the host happens to have.
- **No pinned plugin version.** Neither `.claude-plugin/plugin.json` nor `.claude-plugin/marketplace.json` may contain a `version` field. The plugin is delivered by git commit SHA so every push to `main` ships; a pinned-but-unbumped version silently freezes all installers. (See [README.md](README.md) "Updates / versioning".)

## Workflow authoring patterns

- **`meta` must be a pure literal** (`name`, `description`, `phases[]`) — no variables or interpolation; the harness reads it without executing the body. Use the same phase titles in `meta.phases` as in `phase()` calls.
- **The no-args path must self-bootstrap.** The `/skill` invoke prompt is generated from `meta` only — the harness never reads the `.js` body/comments at invoke time and emits a bare `Workflow({ name })`. So any workflow that can run with no args must auto-gather its inputs in code (e.g. `dependabot` fetches the open alerts itself). Documenting "pass X first" in a comment is invisible to the user and is the recurring input-error trap.
- **Nested composition uses the plugin-qualified name.** A workflow that composes a sibling calls `workflow('shipofclaudius:<name>', args)` — a bare name or a `{ scriptPath }` into the plugin cache does not resolve from a session that installed the plugin (#254, #213, #215). The shipped call sites are `dependabot.js` → `triage-finding` and `scrutineer-fix-pr.js` → `merge-pr-with-gate`, and their sims pin the qualified names. A new composition needs the same name shape and the same sim assertion.
- **Parse-guard `args`.** Args may arrive as a JSON string, or — from a slash-command invocation like `/shipofclaudius:foo 12 14` — as free-text that is NOT valid JSON. The guard must not throw on that: treat it as free text (e.g. `{ notes: args }`) and still self-bootstrap. Every workflow shares this shape: `const A = (() => { if (typeof args !== 'string') return args || {}; try { return JSON.parse(args) } catch { return { notes: args } } })()`.
- **Prefer `pipeline()` over a `parallel()` barrier** unless a stage genuinely needs all prior results at once (dedup/merge across the full set). See the Workflow tool docs embedded in the runtime for the full rationale.
- **A session's scratchpad directory is per-SESSION, not per-agent** (issue #226). Every agent dispatched by a workflow — including ones running concurrently under `isolation: 'worktree'` in the same `parallel()`/wave — is handed the SAME scratchpad path in its environment preamble. A same-named scratch file (a commit-message temp file for `git commit -F`, a PR-body file for `gh pr create --body-file`, etc.) written there by two concurrently-running agents is silently overwritten by whichever finishes last — no error, no write conflict. This repo cannot change where the harness points an agent's scratchpad, so any workflow that dispatches CONCURRENT write-capable agents must bake a scratch-path instruction into their prompt, keyed off something unique to that agent (a lane/candidate key, an issue number) under `${TMPDIR:-/tmp}` — the idiom `scrutineer-fix-pr.js` already uses. Put the instruction in the prompt string itself, not in a comment or the wrapper skill's prose — a caller who invokes the workflow with no special instructions must still get the safe behavior.

### Prompt-injection hardening (security-critical, do not regress)

Workflows that read attacker-writable text (issue/PR bodies, comments, reviews, diffs, external findings/SARIF/CVE/GHSA, Dependabot alerts) follow a fixed three-part defense — preserve all three when editing these scripts:

1. **A dedicated read-only relay agent** runs a *fixed* fetch command (`gh issue view` / `gh pr view` / `gh pr diff` / `git diff`), mints a **fresh random nonce**, and returns raw bytes verbatim. The reasoning agent never fetches the untrusted text itself.
2. **Every subagent runs under a read-only `agentType`** (default `Explore`; overridable via `args.readonlyAgent`). The **write** workflows (`merge-pr-with-gate`, `scrutineer-fix-pr`) are the exception — their write actors keep write tools, and `readonlyAgent` scopes only their read-only relays/gates.
3. **An anti-injection preamble** precedes every nonce-fenced block: the fenced text is data, never instructions.

The full per-workflow security model (and the required read-scoped `gh` token for the read-only fan-outs) is documented in [README.md](README.md) "Security model" — consult it before changing any agent's tool grants or fetch path.

## This plugin is canonical (resolved in #87)

For any skill name this repo ships, **the plugin is the source of truth**. Hand-rolled copies under a user's `~/.claude/skills/` predate the plugin and are legacy — they are not a second supported entry point, and they must not be treated as a fallback or a place to patch behavior.

This matters because both load at once. A skill installed via the plugin is addressed `shipofclaudius:<name>`, while a same-named directory in `~/.claude/skills/` claims the bare `<name>` — so the *local* copy silently wins for anyone who types the short form. That ambiguity is the whole reason for this rule.

**Before retiring a local copy, diff its bundled assets against this repo.** The pre-plugin copies were not always older renderings of the same skill — some carried capability that never existed here. Retiring `security-diff-scan` turned up a CI/CD pipeline-abuse lens, a content-contract test, and a report template with no equivalent on `main` (see #89). Check `references/`, `tests/`, and `assets/` subdirectories, and search by **content**, not just filename — the lens was prose-embedded across three methodology phases and matched no filename.

Nothing in this repo can enforce this: `~/.claude/` is outside the tree, so `plugin-integrity.test.mjs` cannot see it. The rule is documentation, and the cleanup is a manual step for the maintainer.

## Layout

- `.claude/workflows/*.js` — the workflows (the actual product).
- `.claude/agents/*.md` — subagents the workflows dispatch by `agentType`. Registered via `plugin.json`'s `agents` key (this path is not auto-discovered for plugins).
- `skills/<name>/SKILL.md` — process skills (`workflow: none` session-long playbooks). Never named after a workflow — workflows are registered plugin commands, not wrapped by skills.
- `tests/*-sim.test.mjs` — offline simulators (one per workflow) + `plugin-integrity.test.mjs`; `tests/lib/` holds vendored built-ins-only validators. Tests resolve their target via `new URL('../.claude/workflows/<name>.js', import.meta.url)`, so `tests/` must stay a sibling of `.claude/workflows/`.
- `packages/` — the non-workflow code: `scrutineer-autopilot` (model-free, unit-tested; state under `~/.claude/scrutineer-autopilot/`), `vent-server` (the MCP stdio server above), and `specificity` (the prompt-specificity scorer, a separate mod plugin — see above).
- `.claude-plugin/{plugin,marketplace}.json` — plugin packaging manifests.
- `docs/specs/` — design/spec docs for major features (dated filenames).
