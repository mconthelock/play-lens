# Action Plan: PlayLens — Auto Scan Form & Advanced Widget Support (Select2 / Flatpickr / Select2 AJAX)

## 1. Feature Overview

Extend **PlayLens** with two major capabilities for real-world enterprise forms:

1. **Auto-Scan Form to Excel (`POST /api/test-runner/scan`):** Given a `targetUrl` (and optional saved `sessionName`), Playwright opens the page, inspects all interactive form elements, detects standard inputs as well as **Select2** and **Flatpickr** widgets, and returns a downloadable 2-sheet `.xlsx` template (`Steps` + `TestCases`).
2. **Advanced Widget Actions in `executeTest`:**
   - `select2`: Sets value on static Select2 dropdowns via jQuery API (`.val().trigger('change')`) and highlights the visible `.select2-container`.
   - `select2_ajax`: Opens the Select2 dropdown, types into `.select2-search__field`, waits for AJAX loading results to finish, and clicks the matching option.
   - `flatpickr`: Sets date via `_flatpickr.setDate(val, true)` (supporting `altInput: true` and `readonly` inputs) and highlights the visible input.

---

## 2. Supported Actions Reference (Updated)

| Action              | Target Widget                    | Behavior in `executeTest`                                                                                                                                          |
| :------------------ | :------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fill`              | Standard `<input>`, `<textarea>` | `locator.fill(value)`                                                                                                                                              |
| `select`            | Native `<select>`                | `locator.selectOption(value)`                                                                                                                                      |
| `select2`           | Static Select2 `<select>`        | Highlight `.select2-container`, resolve value/text, set via `jQuery(el).val(targetVal).trigger('change')`                                                          |
| `select2_ajax`      | AJAX Select2 `<select>`          | Click `.select2-selection` -> fill `.select2-search__field` -> wait for `.loading-results` hidden -> click matching `.select2-results__option` (fallback to first) |
| `flatpickr`         | Flatpickr `<input>`              | Highlight `altInput \|\| input`, call `_flatpickr.setDate(value, true)` (fallback: remove `readonly` + dispatch `input`/`change`)                                  |
| `check` / `uncheck` | Checkbox                         | `locator.check()` / `locator.uncheck()`                                                                                                                            |
| `click`             | Button / Radio                   | `locator.click()`                                                                                                                                                  |
| `wait`              | Any                              | `page.waitForTimeout(Number(value) \|\| 500)`                                                                                                                      |

---

## 3. Detailed To-Do List for AI Agent

### Phase A: DTO & Interface Updates

- [x] **A.1** Update `src/test-runner/dto/run-test.dto.ts`:
  - Add `ScanFormDto` with `targetUrl: string` and `sessionName?: string`.
- [x] **A.2** Update `src/test-runner/interfaces/test-runner.interface.ts`:
  - Expand `TestStep['action']` union type to include `'select2' | 'select2_ajax' | 'flatpickr'`.

### Phase B: Backend — `scanFormToExcel` in `TestRunnerService`

- [x] **B.1** In `src/test-runner/test-runner.service.ts`, implement `scanFormToExcel(targetUrl: string, sessionName?: string): Promise<Buffer>`:
  - Launch headless Chromium; always close inside `finally` (zero zombie browsers).
  - Create context with `viewport: { width: 1280, height: 720 }` and `ignoreHTTPSErrors: true`.
  - If `sessionName` is provided, sanitize with `/^[a-zA-Z0-9_-]+$/` and load `storage/sessions/<safeName>.json` into `storageState` if the file exists.
  - Navigate to `targetUrl` (`waitUntil: 'networkidle'`, timeout 30s).
- [x] **B.2** Implement DOM scanning inside `page.evaluate()`:
  - Query: `input:not([type="hidden"]):not([disabled]), input.flatpickr-input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button[type="submit"]:not([disabled]), input[type="submit"]:not([disabled])`.
  - **Skip Flatpickr duplicate `altInput`:** Skip `<input class="flatpickr-input">` that has no `id` and no `name` when its `previousElementSibling` also has class `flatpickr-input`.
  - **Selector priority:** `[data-testid="..."]` -> `#id` -> `input[name="..."][value="..."]` (for radio) -> `tag[name="..."]` -> `tag[placeholder="..."]` -> `button:has-text("...")`. Skip elements without any stable identifier.
  - **Auto-detect Action:**
    - `select2`: `<select>` with class `select2-hidden-accessible` OR `nextElementSibling` having class `select2-container`.
    - `flatpickr`: `<input>` with class `flatpickr-input` OR `(el as any)._flatpickr` defined.
    - `select`: native `<select>`.
    - `check`: `input[type="checkbox"]`.
    - `click`: `radio`, `submit`, or `button`.
    - `fill`: default for text/number/email/textarea.
  - **Description & Unique `field_key`:** Extract description from `label[for="id"]`, closest `<label>`, `placeholder`, or `innerText`. Generate unique sanitized `field_key` (`[a-zA-Z0-9_]`) for non-`click` actions; deduplicate collisions with `_2`, `_3`, etc.
- [x] **B.3** Generate 2-sheet `.xlsx` Buffer with `ExcelJS`:
  - **Sheet 1 (`Steps`):** Columns `field_key | selector | action | default_value | description` (bold header row).
  - **Sheet 2 (`TestCases`):** Header row `case_id | case_name | enabled | ...fieldKeys` + 1 starter row `['TC01', 'Sample Case 1', 'Y', ...emptyValues]` (bold header row).

### Phase C: Backend — `executeTest` Widget Handlers (`select2`, `select2_ajax`, `flatpickr`)

- [x] **C.1** In `src/test-runner/test-runner.service.ts` inside the step execution loop, add dedicated branches before standard actions:
- [x] **C.2** **`select2` handler:**
  - Highlight visible `el.nextElementSibling` (`.select2-container`) with `2px solid #ef4444` and `scrollIntoView({ block: 'center' })`.
  - Match `step.value` against either `option.value` or `option.text.trim()`.
  - Set value via `window.jQuery(selectEl).val(targetVal).trigger('change')` (fallback to native `.value` + `dispatchEvent(new Event('change', { bubbles: true }))`).
  - Wait `300ms` (or `slowMo`) and clear outline on `.select2-container`.
- [x] **C.3** **`select2_ajax` handler:**
  - Locate visible container via `locator.locator('xpath=following-sibling::span[contains(@class, "select2-container")][1]')`.
  - Scroll into view and highlight container with `2px solid #ef4444`.
  - Click `.select2-selection` inside container.
  - Wait for `.select2-container--open .select2-search__field` (timeout 5s) and call `.fill(step.value)`.
  - If `.select2-container--open .loading-results` is visible, wait for it to become `hidden` (timeout 10s).
  - Wait for selectable options: `.select2-container--open .select2-results__option:not(.loading-results):not(.select2-results__message)[aria-disabled!="true"]` (timeout 10s).
  - Click the first option matching `filter({ hasText: step.value })`; if count is 0, fallback to clicking `.first()`.
  - Wait `300ms` and clear container outline.
- [x] **C.4** **`flatpickr` handler:**
  - Resolve visible element as `inputEl._flatpickr?.altInput || inputEl`; scroll into view and highlight with `2px solid #ef4444`.
  - If `inputEl._flatpickr` exists, call `inputEl._flatpickr.setDate(step.value, true)`.
  - Fallback if instance not attached: `inputEl.removeAttribute('readonly')`, set `inputEl.value = step.value`, dispatch `input` and `change` events.
  - Wait `300ms` and clear outline on the visible element.

### Phase D: Backend — Controller Endpoint

- [x] **D.1** In `src/test-runner/test-runner.controller.ts`, add `POST /api/test-runner/scan`:
  - Validate `dto.targetUrl` (throw `BadRequestException` if missing).
  - Call `this.testRunnerService.scanFormToExcel(dto.targetUrl, dto.sessionName)`.
  - Set headers:
    - `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
    - `Content-Disposition: attachment; filename="playlens-scanned-template.xlsx"`
  - Send the `Buffer` via `@Res() res: Response`.

### Phase E: Frontend UI (`public/index.html`)

- [x] **E.1** Add **Scan Form → Excel** button (`id="btn-scan"`) in the Top Control Bar next to the Target URL input.
- [x] **E.2** Implement `scanForm()` in JS:
  - Read `targetUrl` and currently selected `sessionName` from the existing inputs.
  - Disable button and show `Scanning...` while in flight.
  - Call `fetch('./api/test-runner/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ targetUrl, sessionName }) })` (relative path required for Apache `/playlens/` subpath).
  - Trigger browser file download for `playlens-scanned-template.xlsx` from `res.blob()`.
  - Handle non-OK responses with a clear error alert and restore button state in `finally`.

### Phase F: Verification

- [x] **F.1** Run `npm run build` and verify zero TypeScript errors.
- [x] **F.2** Test `POST /api/test-runner/scan` against a form containing standard inputs, Select2, and Flatpickr -> verify downloaded `.xlsx` has both `Steps` and `TestCases` sheets with correct `action` values and no duplicate Flatpickr `altInput` rows.
- [x] **F.3** Test `executeTest` using the scanned Excel (including switching an AJAX Select2 row's action to `select2_ajax`) -> verify red highlight appears on visible widgets, values are selected/populated, and `change` events fire properly.
- [x] **F.4** Verify `Scan Form → Excel` works with a saved `sessionName` on an authenticated page and leaves no zombie Chromium processes.
