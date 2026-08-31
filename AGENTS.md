# Onlook Codex Fork

## Project identity
- Fork: https://github.com/andremflores/onlook-desktop
- Local path: `/Users/andreflores/Documents/onlook-codex`
- Upstream: https://github.com/onlook-dev/desktop
- Active feature branch: `feature/codex-subscription-auth`

## Current priority
Add a local Codex provider that uses the official `codex` CLI/app server and the user's existing ChatGPT subscription login. Credentials must remain owned by Codex and must never be copied into Onlook.

## Known state
- Upstream desktop version: 0.2.31.
- Existing chat is Anthropic-only and routes through Onlook's backend or `VITE_ANTHROPIC_API_KEY`.
- Official Codex CLI 0.150.1 is installed globally.
- `codex login status` returns `Logged in using ChatGPT`.
- macOS host is Apple Silicon.

## Decisions
- Prefer a small working local integration over reproducing every Anthropic feature.
- Use a child process or `codex app-server`; never read or store `~/.codex/auth.json`.
- The active Onlook project's folder is the Codex working directory.
- Show clear Codex availability/auth status in the UI.
- Preserve existing Anthropic support where practical.

## What not to do yet
- Do not publish releases or merge to `main` without Andre's approval.
- Do not add OpenAI API-key billing as a substitute for ChatGPT subscription auth.
- Do not expose or log secrets.
- Do not redesign unrelated Onlook UI.

## Verification
- `bun install`
- `bun run typecheck`
- `bun run build:studio`
- Focused tests for Codex process/auth and stream parsing
- Build macOS arm64 package from `apps/studio`
- Launch the packaged app and verify bundle/version/process path
