# AGENT.md — Coding Rules & Guidelines for PlayLens

## 1. Project Context

**PlayLens** is an internal Visual Data-Driven Testing tool built with **NestJS (TypeScript)**, **Playwright (Chromium)**, **Socket.IO**, and **ExcelJS**, deployed on a Windows Server (`webhub`) behind an Apache 2.4 Reverse Proxy (subpath `/playlens/`).

Always read `ACTION_PLAN.md` before starting work and follow its phases sequentially.

---

## 2. Tech Stack & Dependency Rules

- **Backend:** NestJS (TypeScript), `@nestjs/websockets`, `@nestjs/platform-socket.io`, `socket.io`, `exceljs`, `playwright`, `@nestjs/serve-static`, `multer`.
- **Frontend:** Single-file `public/index.html` using Tailwind CSS (CDN), Vanilla JS, and Socket.IO client. **Do NOT** introduce React, Vue, Vite, or a separate frontend build pipeline.
- **No Unnecessary Packages:** Do not install extra npm packages (e.g., lodash, axios, moment) unless explicitly required by `ACTION_PLAN.md`. Use native Node.js/JS APIs.

---

## 3. NestJS Architecture & Coding Standards

- **Strict Separation of Concerns:**
    - `*.controller.ts`: HTTP routing, multipart file validation, and delegating to service. Never put Playwright or Excel parsing logic here.
    - `*.service.ts`: Core business logic (ExcelJS parsing, Playwright execution, CDP screencast, session file I/O).
    - `*.gateway.ts`: Socket.IO room/client emission and `handleDisconnect` lifecycle only.
    - `dto/` & `interfaces/`: Keep all request DTOs and WebSocket event payload types strongly typed. Avoid `any` except where strictly forced by external library typings (e.g., `exceljs` Buffer cast).
- **Non-blocking Execution:** `POST /api/test-runner/run` must return `{ status: 'started' }` immediately and execute Playwright asynchronously (`void this.service.executeTest(...)`). Progress is streamed exclusively via WebSocket (`/test-runner`).
- **Logging:** Use NestJS `Logger` (`new Logger(ClassName.name)`), never `console.log` in backend code.

---

## 4. Playwright, CDP & Resource Safety Rules

- **Zero Zombie Browsers:**
    - Track every active Chromium instance in `Map<string, Browser>` keyed by `socketId`.
    - Always close the browser and delete the `socketId` entry inside a `finally` block.
    - If a user disconnects (`handleDisconnect`) or clicks Stop, close their browser immediately.
    - Check if `activeBrowsers.has(socketId)` before starting each Test Case so a stopped run never proceeds to the next case.
- **CDP Screencast:**
    - Always call `Page.screencastFrameAck` after emitting each `live:frame` (wrap in `.catch(() => {})` to prevent unhandled rejections if the page closes mid-frame).
    - Use `format: 'jpeg'`, `quality: 65` to keep WebSocket bandwidth low.
- **Internal/Local Target Compatibility:**
    - Always set `ignoreHTTPSErrors: true` in `browser.newContext()` to support self-signed certs on internal dev servers.
    - Never hardcode Chromium executable paths; rely on `process.env.PLAYWRIGHT_BROWSERS_PATH` when set.
- **Resilient Step Execution:**
    - Wrap individual steps in `try/catch` so a single missing selector emits `status: 'error'` with `err.message` without crashing the NestJS process or aborting the entire suite unexpectedly.

---

## 5. Security & Performance Guardrails

- **Session File Path Traversal Prevention:** Always sanitize `sessionName` and `saveSessionAs` using `/^[a-zA-Z0-9_-]+$/` (strip or reject anything else) before resolving paths under `storage/sessions/`. _ **Sensitive Data:** Never log cookie values, auth headers, or `storageState` file contents. Ensure `storage/sessions/_.json`is in`.gitignore`. * **Socket Payload Protection:** Truncate captured Network `responseBody`to **5,000 characters** and filter to`['xhr', 'fetch', 'document']` only so large binary/HTML responses do not flood Socket.IO.  ---  ## 6. Frontend & Apache Subpath Rules (`public/index.html`) * **Subpath-Safe URLs:** The app may run at `/`locally or`/playlens/`behind Apache on`webhub`. * Use **relative paths** for all HTTP calls (`./api/test-runner/run`, `./api/test-runner/sample`, `./api/test-runner/sessions`). * Load Socket.IO script via `./socket.io/socket.io.js`. * Initialize Socket.IO dynamically: ```javascript const basePath = window.location.pathname.replace(/\/$/, ''); const socket = io('/test-runner', { path: `${basePath}/socket.io` });
    ```

    ```
- **UI Responsiveness:** Keep the DevTools-style dark theme clean, auto-scroll active log tabs, and safely escape HTML (`textContent` or an escape helper) when rendering Console logs or Network JSON to prevent XSS.

---

## 7. Agent Execution Workflow

1. Work through `ACTION_PLAN.md` **one phase at a time**.
2. After completing each task, update `ACTION_PLAN.md` by changing `- [ ]` to `- [x]`.
3. Run `npm run build` after each backend phase and fix all TypeScript errors before moving on.
4. Do not modify Apache config files or Windows system environment variables directly; output exact config snippets/commands for the user to apply on `webhub`.
