# Action Plan: PlayLens — Preview URL Mode & Auto-Login Before Jump

## 1. Feature Overview

Extend **PlayLens** with two connected workflow improvements:

1. **Preview URL Mode (No Excel Required):** Allow users to load a `targetUrl` without uploading an Excel file so they can inspect the `onload` state (Live Preview, Network XHR/Fetch, and Console logs/errors) immediately.
2. **Auto-Login Before Jump:** Allow users to optionally provide login credentials (`loginUrl`, `username`, `password`, and optional custom selectors). Playwright will authenticate first, optionally save the session (`storageState` via `saveSessionAs`), and then jump to `targetUrl` for either Preview Mode or Multi-Case Excel execution.

---

## 2. Execution Flow

```text
POST /api/test-runner/run (excel is now optional)
  ├── 1. Launch Chromium + Load existing sessionName (if provided)
  ├── 2. Attach CDP Screencast + Console + Network listeners
  ├── 3. Auto-Login (if username & password provided):
  │     ├── Navigate to loginUrl (or targetUrl if loginUrl is blank)
  │     ├── Check if password input is visible (skip if already authenticated)
  │     ├── Fill username & password (NEVER log password) -> Click submit -> wait networkidle
  │     └── If saveSessionAs is provided -> Save storageState immediately
  ├── 4. Jump to targetUrl (if current page.url() !== targetUrl)
  └── 5. Branch:
        ├── No Excel file -> Preview Mode: wait 800ms for final frames/XHR -> emit done -> close browser
        └── Has Excel file -> Run Multi-Case / Single-Sheet Test Cases as usual -> close browser
```

---

## 3. Detailed To-Do List for AI Agent

### Phase A: DTO & Interface Updates

- [x] **A.1** Update `src/test-runner/dto/run-test.dto.ts`:
  - Add optional Auto-Login fields to `RunTestDto`:
    - `loginUrl?: string`
    - `username?: string`
    - `password?: string`
    - `usernameSelector?: string`
    - `passwordSelector?: string`
    - `submitSelector?: string`
- [x] **A.2** Update `src/test-runner/interfaces/test-runner.interface.ts`:
  - Define `LoginConfig` interface (`loginUrl?`, `username?`, `password?`, `usernameSelector?`, `passwordSelector?`, `submitSelector?`).

### Phase B: Backend — `TestRunnerController`

- [x] **B.1** Update `POST /api/test-runner/run` in `src/test-runner/test-runner.controller.ts`:
  - Make `@UploadedFile() file: Express.Multer.File | undefined` optional; validate only `dto.targetUrl`.
  - Extract `loginConfig: LoginConfig` from `dto` and pass `file?.buffer` + `loginConfig` into `this.testRunnerService.executeTest(...)`.
  - Return `{ status: 'started', mode: file ? 'test' : 'preview' }`.

### Phase C: Backend — `TestRunnerService` (Auto-Login + Preview Mode)

- [x] **C.1** In `src/test-runner/test-runner.service.ts`, extract/reuse a helper `saveSessionState(context, saveSessionAs, emit)` so sessions can be saved cleanly right after login or at the end of a run.
- [x] **C.2** Implement private helper `performLoginIfNeeded(page, targetUrl, loginConfig, emit): Promise<boolean>`:
  - Return `false` immediately if `loginConfig?.username` or `loginConfig?.password` is missing.
  - Default selectors when omitted:
    - `usernameSelector`: `'input[name="username"], input[name="emp_id"], input[name="email"], input[type="email"], #username, #email'`
    - `passwordSelector`: `'input[type="password"], input[name="password"], #password'`
    - `submitSelector`: `'button[type="submit"], input[type="submit"]'`
  - Navigate to `loginConfig.loginUrl?.trim() || targetUrl` (`waitUntil: 'networkidle'`, timeout 30s).
  - Check if `page.locator(passSel).first().isVisible({ timeout: 3000 })`. If not visible, emit `info` ("Already logged in or no login form found") and return `false`.
  - Fill username and password, then click submit alongside `page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {})`, followed by `waitForTimeout(500)`.
  - **Security Rule:** NEVER log or emit `loginConfig.password` anywhere (neither in `Logger` nor `inspect:step`).
  - Return `true`.
- [x] **C.3** Update `executeTest` signature to accept `fileBuffer: Buffer | undefined` and `loginConfig?: LoginConfig`:
  - After attaching CDP Screencast, Console, and Network listeners, call `const didLogin = await this.performLoginIfNeeded(page, targetUrl, loginConfig, emit)`.
  - If `didLogin && saveSessionAs`, save session via `saveSessionState(...)`.
  - **Preview Mode (`!fileBuffer`):**
    - If `page.url() !== targetUrl`, navigate to `targetUrl` (`waitUntil: 'networkidle'`, timeout 30s).
    - Wait `800ms` so final screencast frames and `onload` XHRs finish streaming.
    - Emit `inspect:step` with `{ status: 'done', message: 'Preview Mode completed' }` and return (allowing `finally` to close the browser cleanly).
  - **Test Mode (`fileBuffer` present):** Proceed with existing `parseExcel` and multi-case execution loop untouched.

### Phase D: Frontend UI (`public/index.html`)

- [x] **D.1** Add a **"Preview URL"** button (`id="btn-preview"`) next to the Target URL input (beside "Scan Form -> Excel").
- [x] **D.2** Add a collapsible `<details>` section titled **"Auto-Login Before Jump (Optional)"** containing inputs:
  - `loginUrl` (text), `loginUsername` (text), `loginPassword` (password)
  - `loginUserSel` (text), `loginPassSel` (text), `loginSubmitSel` (text)
- [x] **D.3** Add a helper `appendLoginFields(formData)` in JS and call it in both `previewUrl()` and `startTest()` so login credentials are sent whenever filled.
- [x] **D.4** Implement `previewUrl()`:
  - Validate `targetUrl` is non-empty.
  - Clear previous inspect logs/tables and toggle running/stop button state.
  - POST `targetUrl`, `socketId`, optional `sessionName`, optional `saveSessionAs`, and login fields to `./api/test-runner/run` (no Excel file).
- [x] **D.5** Allow clicking **Run Test** without an Excel file (or fall back cleanly to Preview Mode) without blocking the user.

### Phase E: Verification

- [x] **E.1** Run `npm run build` and verify zero TypeScript errors.
- [ ] **E.2** Test **Preview URL** without an Excel file -> verify Live Preview, `onload` Network XHRs, and Console logs appear and browser closes cleanly.
- [ ] **E.3** Test **Auto-Login + Jump** with `saveSessionAs` -> verify login succeeds, session JSON is saved, browser jumps to `targetUrl`, and password never appears in logs/UI.
- [ ] **E.4** Test **Auto-Login + Existing Session** -> verify login step is skipped when already authenticated.
- [ ] **E.5** Verify existing Multi-Case Excel, Scan Form, Select2/Flatpickr, Upload, and Stop button features still work without regression.
