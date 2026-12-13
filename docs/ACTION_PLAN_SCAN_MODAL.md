# Action Plan: PlayLens — Pre-Scan Click & Scope Selector (Scan JS-Rendered Modals)

## 1. Feature Overview

Extend **Scan Form → Excel** (`POST /api/test-runner/scan`) in **PlayLens** so it can scan forms inside dynamically JS-rendered modals, drawers, or tabs (e.g., Bootstrap Modal loaded via AJAX, jQuery `.append()`, or DataTables Add/Edit modal):

1. **Pre-Scan Click Selector (`preScanClickSelector`):** Before scanning the DOM, Playwright clicks the specified trigger button (e.g., `#btn-add-row` or `button:has-text("เพิ่มรายการ")`), waits for network/AJAX and modal animation (`500ms`) so dynamically injected inputs and widgets (Select2, Flatpickr) finish rendering.
2. **Scope Selector (`scopeSelector`):** Restricts `querySelectorAll` inside `page.evaluate()` to a specific container (e.g., `.modal.show`, `#itemModal`), preventing background page inputs from mixing into the exported Excel template.
3. **Auto-Prepend Trigger Steps in Excel:** When `preScanClickSelector` is provided, automatically prepend a `click` step (for that selector) and a `wait` (`500`) step at the top of Sheet 1 (`Steps`) so the generated Excel is immediately runnable.
4. **UI Persistence:** Persist both optional fields in `localStorage` (`playlens_ui_state`) alongside existing non-sensitive UI inputs.

---

## 2. Execution Flow

```text
POST /api/test-runner/scan
  ├── 1. Launch Chromium + Load sessionName (if provided)
  ├── 2. Auto-Login (performLoginIfNeeded) + Save session (if didLogin)
  ├── 3. Navigate to targetUrl (waitUntil: 'networkidle')
  ├── 4. If preScanClickSelector is provided:
  │     ├── Click locator(preScanClickSelector).first()
  │     ├── Wait networkidle (timeout 5s, graceful catch)
  │     ├── If scopeSelector is provided -> waitFor(scopeSelector, { state: 'visible', timeout: 10000 })
  │     └── Wait 500ms for animations & JS widgets (Select2, Flatpickr)
  ├── 5. Scan DOM inside root = scopeSelector ? document.querySelector(scopeSelector) : document
  └── 6. Build 2-sheet Excel:
        └── If preScanClickSelector was used -> prepend [click preScanClickSelector] + [wait 500] in Steps sheet
```

---

## 3. Detailed To-Do List for AI Agent

### Phase A: Update `ScanFormDto`

- [x] **A.1** In `src/test-runner/dto/run-test.dto.ts`, add optional fields to `ScanFormDto`:
  - `preScanClickSelector?: string`
  - `scopeSelector?: string`

### Phase B: Backend — `TestRunnerController`

- [x] **B.1** In `src/test-runner/test-runner.controller.ts`, update `POST /api/test-runner/scan` to pass `dto.preScanClickSelector` and `dto.scopeSelector` into `this.testRunnerService.scanFormToExcel(...)`.

### Phase C: Backend — `TestRunnerService` (`scanFormToExcel`)

- [x] **C.1** Update `scanFormToExcel` signature in `src/test-runner/test-runner.service.ts` to accept `preScanClickSelector?: string` and `scopeSelector?: string` (either as trailing optional args or a clean options object).
- [x] **C.2** After navigating to `targetUrl` and before running `page.evaluate()`:
  - If `preScanClickSelector?.trim()` is provided:
    - Click `await page.locator(preScanClickSelector.trim()).first().click({ timeout: 10000 })`.
    - Wait `await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})`.
    - If `scopeSelector?.trim()` is provided, wait for visibility: `await page.locator(scopeSelector.trim()).first().waitFor({ state: 'visible', timeout: 10000 })`.
    - Wait `500ms` (`await page.waitForTimeout(500)`) for modal fade-in and widget initialization.
  - Else if only `scopeSelector?.trim()` is provided (without clicking):
    - Wait briefly for `scopeSelector` to exist in DOM (`waitFor({ state: 'attached', timeout: 5000 })`).
- [x] **C.3** Update `page.evaluate()` to accept `scopeSel = scopeSelector?.trim() || null`:
  - Resolve `const root = scopeSel ? document.querySelector(scopeSel) : document;`.
  - If `scopeSel && !root`, return `{ error: \`ไม่พบ Scope Selector: \${scopeSel}\`, fields: [] }`and throw a clear`BadRequestException` in the service.
  - Query form elements from `root.querySelectorAll(...)` instead of `document.querySelectorAll(...)`.
  - Keep existing widget detection (`select2`, `flatpickr`, `select`, `upload`, `check`, `click`, `fill`) and `altInput` duplicate-skipping logic intact.
- [x] **C.4** When populating Sheet 1 (`Steps`) in ExcelJS:
  - If `preScanClickSelector?.trim()` was provided, insert two rows at the top of `Steps` before the scanned fields:
    1. `field_key: ''`, `selector: preScanClickSelector.trim()`, `action: 'click'`, `default_value: ''`, `description: 'Pre-Scan: เปิด Modal / แสดงฟอร์ม'`
    2. `field_key: ''`, `selector: ''`, `action: 'wait'`, `default_value: '500'`, `description: 'รอ Modal และ Widget โหลดเสร็จ'`

### Phase D: Frontend UI (`public/index.html`)

- [x] **D.1** Add a collapsible `<details>` block (or compact section near the Scan Form controls) titled **"Scan Modal / Scope Options (Optional)"** with two inputs:
  - `preScanClickSelector` (placeholder: `Pre-Scan Click Selector (เช่น #btn-add-row, button:has-text("เพิ่ม"))`)
  - `scopeSelector` (placeholder: `Scope Selector (เช่น .modal.show, #myModal)`)
- [x] **D.2** Update `scanForm()` in `public/index.html` to include `preScanClickSelector` and `scopeSelector` in the JSON body sent to `./api/test-runner/scan`, and surface server error messages cleanly if a selector is not found.
- [x] **D.3** Add `preScanClickSelector` and `scopeSelector` (plus the `<details>` open state) to `saveUiState()` / `restoreUiState()` in `localStorage` (`playlens_ui_state`).

### Phase E: Verification

- [x] **E.1** Run `npm run build` and verify zero TypeScript errors.
- [x] **E.2** Test `Scan Form -> Excel` on a page with a JS-rendered modal using both `preScanClickSelector` and `scopeSelector` -> verify the downloaded `.xlsx` starts with `click` + `wait` steps and contains only the fields inside that modal.
- [x] **E.3** Test `Scan Form -> Excel` with both fields left blank -> verify normal full-page scanning still works with zero regression.
- [x] **E.4** Test invalid `scopeSelector` -> verify it returns a clean error message and closes Chromium properly (zero zombie browsers).
