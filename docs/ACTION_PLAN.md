# Project Specification: PlayLens (Visual Data-Driven Test Runner)

## 1. Project Overview

**PlayLens** is an internal web-based Visual Data-Driven Testing tool. It allows developers and QA engineers to input a **Target URL**, upload an **Excel file (`.xlsx`)** containing test steps and multiple data rows (Test Cases), and execute automated browser actions using **Playwright** on the backend.

Key capabilities:

1. **Multi-Case Data-Driven Execution:** Define form selectors once in a `Steps` sheet and run multiple test data rows sequentially from a `TestCases` sheet (with backward compatibility for single-sheet files).
2. **Live Visual Preview:** Real-time browser screen streaming via Chrome DevTools Protocol (CDP `Page.startScreencast`) with active element highlighting.
3. **DevTools-style Inspect Panel:** Real-time tabs for **Steps** (grouped by Test Case), **Network** (XHR/Fetch/Document with Request Payload & Response Body viewer), and **Console** (logs, warnings, page errors).
4. **Session & Auth Persistence (`storageState`):** Save authenticated browser sessions (Cookies + `localStorage`) after a login flow and reuse them in subsequent test runs without logging in again.

---

## 2. Tech Stack & Architecture

- **Backend:** NestJS (TypeScript), `@nestjs/websockets`, `@nestjs/platform-socket.io`, `socket.io`, `exceljs`, `playwright` (Chromium), `multer` (`@nestjs/platform-express`)
- **Frontend:** Single-page Web UI (HTML5 + Tailwind CSS + Vanilla JS / Socket.IO Client) served via `@nestjs/serve-static` (or standalone)
- **Real-time Communication:** Socket.IO (Namespace: `/test-runner`)
- **Session Storage:** Local JSON files in `storage/sessions/<sessionName>.json` (Playwright `storageState` format)
- **Production Runtime:** Windows Server (`webhub`) behind Apache 2.4 Reverse Proxy (`mod_proxy`, `mod_proxy_http`, `mod_proxy_wstunnel`, `mod_rewrite`), managed via Oxmgr or Windows Service

### Data Flow

```text
[Frontend UI]
  ├── HTTP POST   /api/test-runner/run (multipart/form-data: excel, targetUrl, socketId, slowMo, sessionName?, saveSessionAs?)
  ├── HTTP POST   /api/test-runner/stop (json: { socketId })
  ├── HTTP GET    /api/test-runner/sample (download 2-sheet .xlsx template)
  ├── HTTP GET    /api/test-runner/sessions (list saved sessions)
  ├── HTTP DELETE /api/test-runner/sessions/:name (delete saved session)
  └── WebSocket (/test-runner)
        ├── Listen: live:frame      -> Render base64 JPEG to Live Preview <img>
        ├── Listen: inspect:case    -> Update Test Case progress & Pass/Fail summary
        ├── Listen: inspect:step    -> Update Steps table under the active Test Case
        ├── Listen: inspect:network -> Append Network row & store payload/response
        └── Listen: inspect:console -> Append Console log/error line
```

---

## 3. Excel Input Specification (`.xlsx`)

PlayLens supports **Two-Sheet Mode** (recommended for multi-case form testing) and **Single-Sheet Mode** (fallback if only 1 sheet exists).

### Mode A: Two-Sheet Mode (Multiple Test Cases)

#### Sheet 1: `Steps` (Defines the UI workflow & selectors once)

Parsed starting from **Row 2** (Row 1 is header).

| Column | Header          | Type   | Required | Description                                                                                                                        |
| :----- | :-------------- | :----- | :------- | :--------------------------------------------------------------------------------------------------------------------------------- |
| A      | `field_key`     | string | No       | Column name in `TestCases` sheet to pull dynamic value from (e.g., `emp_id`, `dept`). Leave blank for static actions like `click`. |
| B      | `selector`      | string | Yes      | CSS / Playwright selector (e.g., `#emp_id`, `input[name="email"]`, `button[type="submit"]`)                                        |
| C      | `action`        | string | No       | `fill` (default), `click`, `select`, `check`, `uncheck`, `wait`                                                                    |
| D      | `default_value` | string | No       | Fallback value if `field_key` is empty or cell in `TestCases` is blank                                                             |
| E      | `description`   | string | No       | Human-readable step label shown in the Steps tab                                                                                   |

#### Sheet 2: `TestCases` (Each row = 1 Test Case)

Parsed starting from **Row 2** (Row 1 contains header keys matching `field_key` in Sheet 1).

| `case_id` | `case_name`             | `enabled` | `emp_id` | `start_date` | `dept` |
| :-------- | :---------------------- | :-------- | :------- | :----------- | :----- |
| `TC01`    | Normal Employee         | `Y`       | `EMP001` | `2026-12-12` | `IS`   |
| `TC02`    | Missing Date Validation | `Y`       | `EMP002` |              | `HR`   |
| `TC03`    | Skipped Case            | `N`       | `EMP003` | `2026-12-15` | `QA`   |

- **`enabled`**: Only rows with `Y`, `TRUE`, `1`, or blank are executed. Rows with `N` or `FALSE` are skipped.
- **Dynamic Value Resolution**: For each step, if `field_key` exists and the current Test Case row has a value for that column, use it; otherwise fall back to `default_value`. If `action` is `fill`/`select` and the resolved value is empty, skip the input step (or clear it) without failing.

### Mode B: Single-Sheet Fallback

If the uploaded workbook has only 1 worksheet, treat all rows as a single Test Case (`TC01 - Default`) using columns: `selector | action | value | description`.

---

## 4. Target Directory Structure

```text
src/
├── app.module.ts
├── main.ts
└── test-runner/
    ├── dto/
    │   └── run-test.dto.ts
    ├── interfaces/
    │   └── test-runner.interface.ts
    ├── test-runner.controller.ts
    ├── test-runner.gateway.ts
    ├── test-runner.module.ts
    └── test-runner.service.ts
public/
└── index.html          # Frontend UI (Control Bar + Live Preview + Inspect Tabs)
samples/
└── sample-test.xlsx    # Sample 2-sheet Excel template
storage/
└── sessions/           # Saved Playwright storageState JSON files (gitignored)
```

---

## 5. Detailed To-Do List for AI Agent

### Phase 1: Project Setup & Dependencies

- [ ] **1.1** Initialize or verify NestJS project structure (`package.json`, `tsconfig.json`).
- [ ] **1.2** Install required dependencies:
    - `npm install @nestjs/websockets @nestjs/platform-socket.io socket.io exceljs playwright @nestjs/serve-static`
    - `npm install -D @types/multer`
- [ ] **1.3** Ensure Playwright Chromium binary is installed (`npx playwright install chromium`).
- [ ] **1.4** Configure `main.ts`:
    - Read `PORT` from `process.env.PORT` (default `3010`).
    - Enable CORS (`app.enableCors({ origin: '*' })`).
    - Set global prefix `/api` (excluding static routes if needed).
- [ ] **1.5** Configure `ServeStaticModule` in `app.module.ts` to serve `public/` at root `/`.
- [ ] **1.6** Add `storage/sessions/*.json` to `.gitignore` so sensitive cookies/tokens are never committed.

### Phase 2: Backend — DTOs, Interfaces & WebSocket Gateway

- [ ] **2.1** Create `src/test-runner/interfaces/test-runner.interface.ts`:
    - Define `TestStep` (`row`, `fieldKey?`, `selector`, `action`, `value`, `description`).
    - Define `TestCase` (`caseId`, `caseName`, `steps: TestStep[]`).
    - Define `CaseEventPayload` (`caseId`, `caseName`, `index`, `total`, `status: 'running' | 'passed' | 'failed' | 'skipped'`, `errorCount?`).
    - Define `StepEventPayload` (include `caseId` so UI can group steps by case), `NetworkEventPayload`, `ConsoleEventPayload`, and `SessionInfo`.
- [ ] **2.2** Create `src/test-runner/dto/run-test.dto.ts`:
    - `RunTestDto`: `targetUrl: string`, `socketId: string`, `slowMo?: string`, `sessionName?: string`, `saveSessionAs?: string`.
    - `StopTestDto`: `socketId: string`.
- [ ] **2.3** Create `src/test-runner/test-runner.gateway.ts`:
    - Decorate with `@WebSocketGateway({ cors: { origin: '*' }, namespace: '/test-runner' })`.
    - Implement `emitToClient(socketId: string, event: string, payload: unknown)`.
    - Implement `handleDisconnect(client: Socket)` to trigger cleanup/abort if the user closes the browser tab mid-test.

### Phase 3: Backend — TestRunnerService (Excel + Playwright + CDP + Sessions)

- [ ] **3.1** Create `src/test-runner/test-runner.service.ts` with an in-memory `Map<string, Browser>` (`activeBrowsers`) keyed by `socketId` to support concurrent users and mid-run cancellation.
- [ ] **3.2** Implement Session Storage helpers (`storage/sessions/`):
    - `sanitizeSessionName(name: string)`: allow only `[a-zA-Z0-9_-]` to prevent path traversal attacks.
    - `listSessions(): Promise<SessionInfo[]>`: ensure directory exists, return saved `.json` session files with `updatedAt` timestamps.
    - `deleteSession(name: string): Promise<boolean>`: delete the corresponding `.json` file safely.
- [ ] **3.3** Implement `parseExcel(buffer: Buffer): Promise<TestCase[]>`:
    - Load workbook using `ExcelJS`.
    - **Two-Sheet Detection:** Look for sheets named `Steps` and `TestCases` (or `worksheets.length >= 2` using index 0 and 1).
        - Parse `Steps` template rows (`field_key`, `selector`, `action`, `default_value`, `description`).
        - Parse `TestCases` header row into a column-index map (`Map<string, number>`).
        - For each data row in `TestCases`:
            - Check `enabled` column; skip if `N` or `FALSE`.
            - Clone `Steps` template and resolve each step's `value` from the matching `field_key` column (falling back to `default_value`).
            - Push constructed `TestCase` into result array.
    - **Single-Sheet Fallback:** If only 1 sheet exists, parse as 1 `TestCase` (`caseId: 'TC01'`, `caseName: 'Default'`).
- [ ] **3.4** Implement `stopTest(socketId: string): Promise<boolean>`:
    - Look up `Browser` in `activeBrowsers`, close it safely, delete from map, and emit `inspect:step` with `{ status: 'stopped', message: 'Test stopped by user' }`.
- [ ] **3.5** Implement `executeTest(targetUrl, fileBuffer, socketId, slowMo, sessionName?, saveSessionAs?)`:
    - If an active browser already exists for `socketId`, close it first.
    - Parse `testCases = await this.parseExcel(fileBuffer)`.
    - Launch `chromium.launch({ headless: true, slowMo })` and store in `activeBrowsers`.
    - **Load Session (`storageState`):** If `sessionName` is provided and `storage/sessions/<sanitized>.json` exists, pass `storageState: filePath` into `browser.newContext({ viewport: { width: 1280, height: 720 }, ignoreHTTPSErrors: true, storageState })`.
    - **CDP Screencast:** Attach `context.newCDPSession(page)`, call `Page.startScreencast({ format: 'jpeg', quality: 65 })`, emit `live:frame`, and acknowledge each frame (`Page.screencastFrameAck`).
    - **Console & Network Listeners:** Attach `page.on('console')`, `page.on('pageerror')`, and `page.on('response')` (for `xhr`, `fetch`, `document`; truncate responseBody at 5,000 chars).
    - **Multi-Case Execution Loop:**
        - Iterate through `testCases` with index `i`:
            - Check if `activeBrowsers.has(socketId)` before each case (abort cleanly if user clicked Stop).
            - Emit `inspect:case` with `{ caseId, caseName, index: i + 1, total: testCases.length, status: 'running' }`.
            - Navigate to `targetUrl` (`waitUntil: 'networkidle'`, timeout 30s) so each Test Case starts from a clean page state.
            - Track `caseErrorCount = 0`.
            - Iterate through `testCase.steps`:
                - Emit `inspect:step` (`status: 'running'`, `caseId`).
                - Locate element (`page.locator(step.selector).first()`), scroll into view, highlight with red outline (`2px solid #ef4444`).
                - Execute action: `fill`, `click`, `select`, `check`, `uncheck`, `wait`.
                - Wait `300ms` (or `slowMo`), remove outline, emit `success` status (`caseId`).
                - On error: increment `caseErrorCount`, emit `inspect:step` (`status: 'error'`, `caseId`, `error: err.message`), and continue to next step.
            - Emit `inspect:case` with `status: caseErrorCount === 0 ? 'passed' : 'failed'`, `errorCount: caseErrorCount`.
    - **Save Session (`storageState`):** After all cases complete, if `saveSessionAs` is provided, save `await context.storageState({ path: sessionFilePath })`.
    - **Cleanup (`finally`):** Stop screencast, close browser, remove `socketId` from `activeBrowsers`, emit `done` status.

### Phase 4: Backend — Controller & Module

- [ ] **4.1** Create `src/test-runner/test-runner.controller.ts`:
    - `POST /api/test-runner/run`: Use `@UseInterceptors(FileInterceptor('excel'))`. Validate `targetUrl` and `file`. Trigger `executeTest` asynchronously and return `{ status: 'started' }`.
    - `POST /api/test-runner/stop`: Call `stopTest(dto.socketId)` and return `{ status: 'stopped' }`.
    - `GET /api/test-runner/sample`: Generate and return a downloadable **2-sheet `.xlsx` template** (`Steps` + `TestCases` with 2 example cases) on-the-fly using `ExcelJS`.
    - `GET /api/test-runner/sessions`: Return list of saved sessions.
    - `DELETE /api/test-runner/sessions/:name`: Delete a saved session.
- [ ] **4.2** Create `src/test-runner/test-runner.module.ts` and register it in `AppModule`.

### Phase 5: Frontend UI (`public/index.html`)

- [ ] **5.1** Build a clean, dark-themed IDE/DevTools layout using Tailwind CSS (CDN) and relative Socket.IO client path (`./socket.io/socket.io.js` so it works seamlessly under both root `/` and subpaths like `/playlens/`).
- [ ] **5.2** **Top Control Bar:**
    - Target URL text input, Excel file input (`.xlsx`) + "Download Sample Excel" link (`./api/test-runner/sample`), SlowMo dropdown (`0ms`, `300ms`, `800ms`, `1500ms`).
    - Session Controls: "Load Session" dropdown + Delete button, "Save Session As" text input.
    - **Run Test** button (green), **Stop** button (red), and Connection status badge.
- [ ] **5.3** **Main Split Workspace:**
    - **Left/Top Pane (Live Preview):** Responsive 16:9 container displaying `<img id="live-screen">` + a compact **Active Case Banner** above the screen (e.g., `Running Case 1/3: TC01 - Normal Employee`).
    - **Right/Bottom Pane (Inspect Panel):** Tabbed interface with live counters:
        1. **Steps Tab:** Group steps under collapsible **Test Case headers** showing `Case ID | Case Name | Pass/Fail Badge`. Inside each case, display `# | Action | Selector | Value | Status Badge` + error message.
        2. **Network Tab:** Table showing `Time | Method | Status (color-coded) | URL`. Clicking any row opens a split detail view showing **Request Payload** and **Response Body** (pretty-printed JSON). Include a "Clear" button and URL filter input.
        3. **Console Tab:** Monospace log stream color-coded by `log`, `warning`, `error` with timestamps.
- [ ] **5.4** Wire Socket.IO client dynamically to support Apache subpath deployment:
    - Detect base path from `window.location.pathname` (e.g., `const basePath = window.location.pathname.replace(/\/$/, '');`).
    - Connect using `io('/test-runner', { path: `${basePath}/socket.io` })` and use relative `./api/test-runner/...` for all `fetch()` calls.
    - Listen to `inspect:case` to render/update Case headers and the Active Case Banner.
    - Clear previous logs/tables when clicking **Run Test**.
    - Auto-refresh the "Load Session" dropdown on `done` if `saveSessionAs` was used.

### Phase 6: Verification & Edge-Case Handling

- [ ] **6.1** Verify `npm run build` passes with zero TypeScript errors.
- [ ] **6.2** Test **Multi-Case Flow:** Download 2-sheet sample Excel -> verify `Steps` + `TestCases` (with 1 enabled and 1 disabled row) -> Run -> confirm enabled cases execute sequentially with page reload between cases and disabled cases are skipped.
- [ ] **6.3** Test **Single-Sheet Fallback:** Upload a 1-sheet Excel -> verify it runs as `TC01 - Default` without errors.
- [ ] **6.4** Test **Session Persistence:** Save session on login run -> reload session on authenticated multi-case run -> verify login is bypassed across all cases.
- [ ] **6.5** Test **Stop** button mid-case and verify Chromium process terminates cleanly without starting the next Test Case.

### Phase 7: Deployment (Windows Server `webhub` + Apache Reverse Proxy)

- [ ] **7.1** **Shared Playwright Browser Path (Windows Service / Oxmgr):**
    - Set a system-wide or `.env` variable `PLAYWRIGHT_BROWSERS_PATH=D:\apps\playlens\ms-playwright` (avoid `%USERPROFILE%\AppData\Local\ms-playwright`, which becomes inaccessible when running under a Windows Service / SYSTEM account).
    - Run `npx playwright install chromium` with `PLAYWRIGHT_BROWSERS_PATH` set so the binary is stored in that shared folder.
- [ ] **7.2** **Production Build & Process Manager (`Oxmgr`):**
    - Build the NestJS app (`npm run build`) and configure `.env` (`PORT=3010`, `NODE_ENV=production`, `PLAYWRIGHT_BROWSERS_PATH=...`).
    - Register `node dist/main.js` under **Oxmgr** (or Windows Service) with auto-restart enabled and log output directed to a rotating log directory.
- [ ] **7.3** **Apache 2.4 Reverse Proxy & WebSocket Config (`httpd-vhosts.conf`):**
    - Ensure required Apache modules are uncommented in `httpd.conf`:
        - `mod_proxy.so`, `mod_proxy_http.so`, `mod_proxy_wstunnel.so`, `mod_rewrite.so`.
    - Add subpath reverse proxy rules for `/playlens` (handling both HTTP and Socket.IO WebSocket upgrade):

        ```apache
        # Redirect /playlens -> /playlens/ so relative paths resolve properly
        RedirectMatch 301 ^/playlens$ /playlens/

        ProxyPreserveHost On
        RewriteEngine On

        # Upgrade WebSocket requests for Socket.IO
        RewriteCond %{HTTP:Upgrade} =websocket [NC]
        RewriteCond %{HTTP:Connection} upgrade [NC]
        RewriteRule ^/playlens/socket\.io/(.*)$ ws://127.0.0.1:3010/socket.io/$1 [P,L]

        # Proxy HTTP polling & API/Static requests
        ProxyPass        /playlens/ [http://127.0.0.1:3010/](http://127.0.0.1:3010/)
        ProxyPassReverse /playlens/ [http://127.0.0.1:3010/](http://127.0.0.1:3010/)
        ```

    - Reload/restart Apache (`httpd -t` first to validate syntax).

- [ ] **7.4** **Deployment Verification on `webhub`:**
    - Open `https://webhub/playlens/` in Chrome DevTools -> **Network (WS)** tab -> verify `socket.io/?EIO=4&transport=websocket` returns **101 Switching Protocols** (no 403/404 errors).
    - Run a test against an internal URL (or Dev LAN IP `:8082`) and confirm live screencast frames stream smoothly through Apache without buffering/timeout.
