# Action Plan: PlayLens — Persist UI State on Refresh & Auto-Reuse Login Session

## 1. Problems & Goals

1. **Page Refresh Wipes All Inputs:** Refreshing `public/index.html` resets `targetUrl`, `slowMo`, `sessionSelect`, and Auto-Login fields.
   - **Fix:** Auto-save non-sensitive UI state to `localStorage` (`playlens_ui_state`) on input/change and restore it on page load (after `loadSessions()` populates the dropdown). **Security:** NEVER store `loginPassword` in `localStorage`.
2. **Repeated Logins:** After logging in once, subsequent Preview / Scan / Run actions still hit the login page because `storageState` is only saved when `saveSessionAs` is manually typed, and the UI does not auto-select the newly saved session.
   - **Fix:**
     - Whenever `performLoginIfNeeded()` succeeds (`didLogin === true`), automatically save `storageState`. If `saveSessionAs` is blank, auto-generate a safe session name from the target hostname (e.g., `auto_localhost_8080`, sanitized with `/^[a-zA-Z0-9_-]+$/`).
     - Notify the frontend of the saved session name (via Socket.IO event `session:saved` for `/run` and response header `X-PlayLens-Session` for `/scan`) so the UI refreshes the session dropdown, auto-selects that session, and persists it in `localStorage`.

---

## 2. Detailed To-Do List for AI Agent

### Phase A: Backend — Auto-Save Session After Login (`TestRunnerService`)

- [x] **A.1** In `src/test-runner/test-runner.service.ts`, add a private helper `resolveSessionNameForSave(targetUrl: string, saveSessionAs?: string): string`:
  - If `saveSessionAs?.trim()` is provided, return `this.sanitizeSessionName(saveSessionAs)`.
  - Otherwise, parse `new URL(targetUrl).host` (e.g., `localhost:8080`), replace non-alphanumeric characters with `_`, prefix with `auto_`, and pass through `this.sanitizeSessionName(...)` (e.g., `auto_localhost_8080`).
- [x] **A.2** In `executeTest()`:
  - When `didLogin === true`, always call `const savedName = this.resolveSessionNameForSave(targetUrl, saveSessionAs)` and `await this.saveSessionState(context, savedName, emit)`.
  - Emit a Socket.IO event `emit('session:saved', { sessionName: savedName })` so the frontend immediately knows which session to select.
- [x] **A.3** In `scanFormToExcel()`:
  - Change return type to `Promise<{ buffer: Buffer; savedSessionName?: string }>`.
  - When `didLogin === true`, always save session using `resolveSessionNameForSave(targetUrl, saveSessionAs)` and return `savedSessionName` alongside `buffer`.

### Phase B: Backend — Expose Saved Session Header on Scan (`TestRunnerController`)

- [x] **B.1** In `src/test-runner/test-runner.controller.ts`, update `POST /api/test-runner/scan`:
  - Destructure `{ buffer, savedSessionName } = await this.testRunnerService.scanFormToExcel(...)`.
  - If `savedSessionName` is present, set response header `res.setHeader('X-PlayLens-Session', savedSessionName)` and `res.setHeader('Access-Control-Expose-Headers', 'X-PlayLens-Session')`.
  - Send `buffer` as before.

### Phase C: Frontend — `localStorage` Persistence & Auto-Select Session (`public/index.html`)

- [x] **C.1** Implement `saveUiState()` and `restoreUiState()` in `public/index.html` using `localStorage` key `'playlens_ui_state'`:
  - **Fields to persist:** `targetUrl`, `slowMo`, `sessionSelect`, `saveSessionAs`, `loginUrl`, `loginUsername`, `loginUserSel`, `loginPassSel`, `loginSubmitSel`, and `<details>` open/closed state for Auto-Login.
  - **Security Rule:** NEVER save `loginPassword` to `localStorage`.
  - Bind `input` / `change` listeners to all persisted fields so every edit is saved automatically.
  - Add a small **"Reset"** button (or clear option) if desired to clear `localStorage` and reset fields.
- [x] **C.2** Fix initialization order on `DOMContentLoaded`:
  - Restore text inputs first, then `await loadSessions()`, and then restore `sessionSelect.value` (only if that option exists in the loaded list).
- [x] **C.3** Auto-select newly saved session:
  - Listen to `socket.on('session:saved', async ({ sessionName }) => { ... })`: call `await loadSessions()`, set `sessionSelect.value = sessionName`, and call `saveUiState()`.
  - In `scanForm()`: read `const savedSession = res.headers.get('X-PlayLens-Session')`; if present, call `await loadSessions()`, set `sessionSelect.value = savedSession`, and call `saveUiState()`.

### Phase D: Verification

- [x] **D.1** Run `npm run build` and verify zero TypeScript errors.
- [ ] **D.2** Test filling `targetUrl`, `loginUrl`, `loginUsername`, and `slowMo`, then press **F5 / Refresh** -> verify all non-password fields remain populated and `loginPassword` is blank. _(Implemented — pending manual browser verification.)_
- [ ] **D.3** Test **Preview URL** or **Scan Form** with login credentials (leaving `saveSessionAs` blank) -> verify `storage/sessions/auto_<host>.json` is created, `sessionSelect` auto-switches to it, and the next Preview/Scan/Run skips the login page without needing credentials again. _(Implemented — pending manual browser verification.)_
