# Action Plan: PlayLens — Capture & Embed Failure Screenshots in Excel Report

## 1. Feature Overview

Extend the **Export Report (.xlsx)** feature in **PlayLens** to automatically capture a viewport screenshot whenever a step fails during `executeTest()` and embed that image directly into the `StepDetails` sheet of the exported Excel file:

1. **Lightweight JPEG Capture:** Capture `page.screenshot({ type: 'jpeg', quality: 65, fullPage: false })` inside the step `catch` block (safely wrapped with `.catch(() => undefined)` so a closed page never crashes the runner).
2. **Memory Safety:** Cap `MAX_REPORTS` at `10` (or `20`) in `TestRunnerService` to keep in-memory base64 buffers bounded on `webhub`.
3. **ExcelJS Embedded Image:** Add a `Screenshot` column (`width: 36`) to the `StepDetails` sheet, expand row height (`115`) only for failed rows with screenshots, and embed each JPEG (`240x135 px`) anchored to that row's `Screenshot` cell.

---

## 2. Detailed To-Do List for AI Agent

### Phase A: Interface Updates

- [x] **A.1** In `src/test-runner/interfaces/test-runner.interface.ts`, add optional `screenshotBase64?: string` to `StepExecutionResult`.

### Phase B: Backend — Capture Screenshot on Step Failure (`TestRunnerService`)

- [x] **B.1** In `src/test-runner/test-runner.service.ts`, review `MAX_REPORTS` (keep `<= 15`, e.g., `10`) to keep RAM usage predictable when storing failure screenshots.
- [x] **B.2** Inside the step `catch` block of `executeTest()` (Test Mode):
  - Capture screenshot safely:
    ```typescript
    const screenshotBuf = await page
      .screenshot({ type: 'jpeg', quality: 65, fullPage: false })
      .catch(() => undefined);
    ```
  - Store `screenshotBase64: screenshotBuf ? screenshotBuf.toString('base64') : undefined` in the pushed `StepExecutionResult`.
  - Keep all existing error emission (`inspect:step`) and case-failure tracking untouched.

### Phase C: Backend — Embed Images in `exportReportToExcel` (`TestRunnerService`)

- [x] **C.1** In `exportReportToExcel(runId: string)` for Sheet 2 (`StepDetails`):
  - Add column `{ header: 'Screenshot', key: 'screenshot', width: 36 }` as the 11th column (0-based column index `10`).
  - Set `row.alignment = { vertical: 'middle', wrapText: true }` for each step row, and put `'-'` in the `screenshot` cell when `screenshotBase64` is absent.
  - When `s.screenshotBase64` exists:
    - Set `row.height = 115`.
    - Register image with `workbook.addImage({ base64: s.screenshotBase64, extension: 'jpeg' })`.
    - Embed image at `{ tl: { col: 10, row: row.number - 1 }, ext: { width: 240, height: 135 } }`.

### Phase D: Verification

- [x] **D.1** Run `npm run build` and verify zero TypeScript errors.
- [ ] **D.2** Run a Multi-Case Excel test with at least 1 passing step and 1 failing step (e.g., invalid selector or failing `assert_text`) -> click **Export Report (.xlsx)**.
- [ ] **D.3** Open the downloaded `.xlsx` -> verify `StepDetails` shows `'-'` for passing steps and displays the embedded JPEG screenshot cleanly inside the `Screenshot` column (without overlapping adjacent rows) for failing steps.
