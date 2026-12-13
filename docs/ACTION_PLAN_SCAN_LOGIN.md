# Action Plan: PlayLens — Fix Scan Form Redirecting to Login Page

## 1. Root Cause & Goal

When scanning a protected URL (e.g., `http://localhost:8080/form/admin/formmaster/detail/`), `POST /api/test-runner/scan` currently launches a fresh browser without running `performLoginIfNeeded()`, causing the target app to redirect to the login page and resulting in a scanned Excel of the login form instead of the target form.

**Goal:** Pass optional Auto-Login credentials (`LoginConfig`) and `saveSessionAs` to `POST /api/test-runner/scan`, authenticate first, jump to `targetUrl`, and then scan the target form.

---

## 2. Detailed To-Do List for AI Agent

### Phase A: Update `ScanFormDto`

- [x] **A.1** In `src/test-runner/dto/run-test.dto.ts`, add optional fields to `ScanFormDto`:
  - `saveSessionAs?: string`
  - `loginUrl?: string`
  - `username?: string`
  - `password?: string`
  - `usernameSelector?: string`
  - `passwordSelector?: string`
  - `submitSelector?: string`

### Phase B: Update `scanFormToExcel` in `TestRunnerService`

- [x] **B.1** In `src/test-runner/test-runner.service.ts`, update `scanFormToExcel` signature:
  ```typescript
  async scanFormToExcel(
    targetUrl: string,
    sessionName?: string,
    loginConfig?: LoginConfig,
    saveSessionAs?: string,
  ): Promise<Buffer>
  ```
- [x] **B.2** After creating `context` and `page` (with `storageState` if `sessionName` exists):
  - Create a lightweight logger-only emit callback (e.g., `const noopEmit = () => {}`) so `performLoginIfNeeded()` and `saveSessionState()` can be reused without requiring a Socket.IO connection.
  - Call `const didLogin = await this.performLoginIfNeeded(page, targetUrl, loginConfig, noopEmit)`.
  - If `didLogin && saveSessionAs`, call `await this.saveSessionState(context, saveSessionAs, noopEmit)`.
  - Ensure the browser is on `targetUrl`: if `!didLogin || page.url() !== targetUrl`, run `await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 30000 })`.
  - Wait `500ms` (`await page.waitForTimeout(500)`) so client-side widgets (Select2, Flatpickr) finish initializing before running `page.evaluate()`.
- [x] **B.3** **Security Rule:** NEVER log `loginConfig.password` anywhere. Always close `browser` inside `finally`.

### Phase C: Update `TestRunnerController`

- [x] **C.1** In `src/test-runner/test-runner.controller.ts`, update `POST /api/test-runner/scan` to extract `loginConfig` and `dto.saveSessionAs` from `ScanFormDto` and pass them into `this.testRunnerService.scanFormToExcel(dto.targetUrl, dto.sessionName, loginConfig, dto.saveSessionAs)`.

### Phase D: Update Frontend (`public/index.html`)

- [x] **D.1** In `public/index.html`, update `scanForm()` to read the existing Auto-Login inputs (`loginUrl`, `loginUsername`, `loginPassword`, `loginUserSel`, `loginPassSel`, `loginSubmitSel`) and `saveSessionAs` input, and include them in the JSON body sent to `./api/test-runner/scan`.
- [x] **D.2** If `saveSessionAs` was provided and the scan succeeds, refresh the session dropdown list (`loadSessions()`) so the newly saved session appears immediately.

### Phase E: Verification

- [x] **E.1** Run `npm run build` and verify zero TypeScript errors.
- [x] **E.2** Test `Scan Form -> Excel` with a protected `targetUrl` + Auto-Login credentials -> verify the downloaded `.xlsx` contains fields from the target page (not the login page).
- [x] **E.3** Test `Scan Form -> Excel` without Auto-Login credentials (public page or using an existing saved `sessionName`) -> verify it still works with no regression.
