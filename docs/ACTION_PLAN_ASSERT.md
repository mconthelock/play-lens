# Action Plan: PlayLens — Assertion Actions (`assert_text` & `assert_url`)

## 1. Feature Overview

Add two built-in assertion actions to **PlayLens** so Multi-Case Excel tests can verify that form submissions actually succeeded (or failed with expected validation messages) instead of only checking whether inputs were filled:

1. **`assert_text`:** Waits up to 10 seconds for `step.value` to appear inside `step.selector` (defaults to `body` if `selector` is blank). Highlights the matched element in **green** (`#22c55e`) on pass, or throws a clear error containing the actual text snippet on failure.
2. **`assert_url`:** Waits up to 10 seconds for `page.url()` to include `step.value` (supports partial paths like `/form/admin/list` or full URLs). Throws a clear error showing expected vs. actual URL on failure.
3. **Excel Report Integration:** Because both actions throw standard `Error` objects on failure, the existing `try/catch` in `executeTest()` automatically marks the step and test case as `FAIL` and records the assertion message in the Exportable Excel Report.

---

## 2. Excel Usage Specification

| Sheet   | `field_key`  | `selector`                                | `action`      | Example Value (`TestCases` / `default_value`) |
| :------ | :----------- | :---------------------------------------- | :------------ | :-------------------------------------------- |
| `Steps` | `expect_msg` | `.swal2-title` _(or blank for full page)_ | `assert_text` | `บันทึกข้อมูลสำเร็จ`                               |
| `Steps` | `expect_url` | _(leave blank)_                           | `assert_url`  | `/form/admin/list`                            |

---

## 3. Detailed To-Do List for AI Agent

### Phase A: Interface Updates

- [x] **A.1** In `src/test-runner/interfaces/test-runner.interface.ts`, expand `TestStep['action']` union type to include `'assert_text' | 'assert_url'`.

### Phase B: Backend — `parseExcel` & `executeTest` (`TestRunnerService`)

- [x] **B.1** In `src/test-runner/test-runner.service.ts`, inspect `parseExcel()`:
  - Ensure rows with an **empty `selector`** are NOT skipped when `action` is `'assert_url'`, `'assert_text'`, or `'wait'`.
- [x] **B.2** In `executeTest()` step execution loop, add `assert_text` handler:
  - Validate `const expectedText = (step.value || '').trim()` (throw error if empty).
  - Resolve `const targetSelector = step.selector?.trim() || 'body'`.
  - Use `const target = page.locator(targetSelector)` and `const matched = target.filter({ hasText: expectedText }).first()`.
  - Wait with `await matched.waitFor({ state: 'visible', timeout: 10000 })`.
  - On pass: scroll into view, highlight with `2px solid #22c55e` (green) for `300ms`, then clear outline.
  - On timeout/fail: read up to 150 chars of `target.first().innerText({ timeout: 2000 })` (with safe `.catch()` fallback) and throw a descriptive `Error` comparing expected vs. actual text.
- [x] **B.3** In `executeTest()` step execution loop, add `assert_url` handler:
  - Validate `const expectedUrlPart = (step.value || '').trim()` (throw error if empty).
  - Wait with `await page.waitForURL((url) => url.href.includes(expectedUrlPart), { timeout: 10000 })`.
  - On timeout/fail: throw a descriptive `Error` comparing `expectedUrlPart` vs. `page.url()`.

### Phase C: Verification

- [x] **C.1** Run `npm run build` and verify zero TypeScript errors.
- [x] **C.2** Test a passing case with `assert_text` (both with a specific selector and with a blank selector) and `assert_url` (with blank selector) -> verify green highlight appears on `assert_text` and Excel Report marks the case `PASS`.
- [x] **C.3** Test a failing case (wrong expected text or URL) -> verify `executeTest()` does not crash, logs the assertion error in `inspect:step`, continues to the next Test Case, and exports the failure reason accurately in the Excel Report.
