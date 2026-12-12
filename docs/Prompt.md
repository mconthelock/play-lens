# 1. เริ่มงาน Phase 1 (Setup & Dependencies)

```text
    Read AGENT.md and ACTION_PLAN.md carefully.
    Execute ONLY Phase 1 (tasks 1.1 to 1.6).
    - Strictly follow all rules in AGENT.md.
    - After completing each task, update ACTION_PLAN.md by marking [x].
    - Run `npm run build` at the end to verify there are no setup errors.
    - Stop after Phase 1 and summarize what was done. Do NOT start Phase 2 yet.
```

# 2. Phase 2 (DTOs, Interfaces & WebSocket Gateway)

```text
    Continue from ACTION_PLAN.md and execute ONLY Phase 2 (tasks 2.1 to 2.3).
    - Keep all WebSocket event payloads and DTOs strongly typed per AGENT.md.
    - Ensure `handleDisconnect` in TestRunnerGateway is ready to clean up active browser sessions.
    - Run `npm run build` to verify zero TypeScript errors.
    - Mark completed tasks as [x] in ACTION_PLAN.md, then stop and report.
```

# 3. Phase 3 (TestRunnerService: Excel + Playwright + CDP + Sessions)

```text
    Execute ONLY Phase 3 (tasks 3.1 to 3.5) in ACTION_PLAN.md.
    Pay strict attention to these AGENT.md guardrails:
    1. Track active Chromium instances in `Map<string, Browser>` keyed by `socketId` and always close inside `finally`.
    2. Sanitize session names with `/^[a-zA-Z0-9_-]+$/` before reading/writing `storage/sessions/`.
    3. Support both Two-Sheet Mode (`Steps` + `TestCases`) and Single-Sheet fallback in `parseExcel`.
    4. Truncate Network `responseBody` at 5,000 chars and wrap `Page.screencastFrameAck` with `.catch(() => {})`.
    - Run `npm run build` and fix any TypeScript errors.
    - Mark completed tasks as [x] in ACTION_PLAN.md, then stop and report.
```

# 4. Phase 4 (Controller & Module)

```text
    Execute ONLY Phase 4 (tasks 4.1 to 4.2) in ACTION_PLAN.md.
    - Keep `POST /api/test-runner/run` non-blocking (do not await `executeTest`).
    - Ensure `GET /api/test-runner/sample` generates a valid 2-sheet `.xlsx` (`Steps` + `TestCases`) on the fly using ExcelJS.
    - Register `TestRunnerModule` in `AppModule`.
    - Run `npm run build` to verify zero errors, update [x] in ACTION_PLAN.md, then stop.
```

# 5. Phase 5 (Frontend UI: public/index.html)

```text
    Execute ONLY Phase 5 (tasks 5.1 to 5.4) in ACTION_PLAN.md.
    - Build everything inside a single `public/index.html` using Tailwind CSS CDN and Vanilla JS (no frontend build tools).
    - Use relative API paths (`./api/test-runner/...`) and dynamic Socket.IO path (`const basePath = window.location.pathname.replace(/\/$/, ''); io('/test-runner', { path: `${basePath}/socket.io` })`) so it works under `/playlens/`.
    - Escape all rendered HTML in Console/Network tabs to prevent XSS.
    - Update [x] in ACTION_PLAN.md, then stop and report.
```

# 6. Phase 6 (Verification & Edge-Case Audit)

```text
    Execute Phase 6 (tasks 6.1 to 6.5) in ACTION_PLAN.md.
    1. Run `npm run build` and fix any warnings/errors.
    2. Audit `test-runner.service.ts` and `public/index.html` against all rules in AGENT.md (zombie browser cleanup, path traversal protection, subpath Socket.IO config, multi-case & single-sheet fallback).
    3. List any remaining gaps or manual test steps I should run locally, and update [x] in ACTION_PLAN.md.
```

# 7. Phase 7 (เตรียม Config สำหรับ Deploy บน webhub)

```text
    Review Phase 7 in ACTION_PLAN.md.
    Per AGENT.md rule 7.4, do NOT modify system files directly. Instead:
    1. Create `.env.example` with `PORT`, `NODE_ENV`, and `PLAYWRIGHT_BROWSERS_PATH`.
    2. Output the exact Apache 2.4 Reverse Proxy + WebSocket config snippet and Oxmgr startup config for Windows Server (`webhub`) so I can apply them manually.
```

# Prompt เสริมกรณีเปิด Chat ใหม่กลางคัน (Resume)

```text
Read AGENT.md and ACTION_PLAN.md. Check which tasks are already marked [x] and inspect the existing files under `src/test-runner/` and `public/`. Continue from the first unchecked task in the current phase only, and stop when that phase is complete.
```
