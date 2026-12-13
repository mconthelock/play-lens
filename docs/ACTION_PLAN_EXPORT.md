# Action Plan: PlayLens — Export Test Execution Report to Excel (.xlsx)

## 1. Feature Overview

Add an **Export Report (.xlsx)** capability to **PlayLens** so users can download the full Pass/Fail execution results after running a Multi-Case (or Single-Sheet) Excel test suite without re-running the tests:

1. **In-Memory Run Report Store:** Store structured case-level and step-level execution results in `TestRunnerService` keyed by `runId` (capped at the latest 20 runs to prevent unbounded memory growth).
2. **Real-Time Completion Event (`run:complete`):** Emit `run:complete` via Socket.IO with `{ runId, total, passed, failed }` when the test suite finishes.
3. **2-Sheet Excel Export (`GET /api/test-runner/export/:runId`):**
   - **Sheet 1 (`Summary`):** Report metadata (Target URL, timestamps, Pass/Fail counts, Pass Rate %) + Case-level table (`Case ID`, `Case Name`, `Status`, `Duration (ms)`, `Failed Step`, `Error Message`, `Finished At`) with green/red conditional styling.
   - **Sheet 2 (`StepDetails`):** Granular step-level log (`Case ID`, `Case Name`, `Step #`, `Field Key`, `Selector`, `Action`, `Value`, `Status`, `Duration (ms)`, `Error Message`).
4. **Frontend Export Button:** Enable the **Export Report (.xlsx)** button on `run:complete`, display the Pass/Total count, and download via relative path `./api/test-runner/export/:runId`.

---

## 2. Detailed To-Do List for AI Agent

### Phase A: Interfaces

- [x] **A.1** In `src/test-runner/interfaces/test-runner.interface.ts`, define:
  - `StepExecutionResult`: `caseId`, `caseName`, `stepNo`, `fieldKey`, `selector`, `action`, `value`, `status: 'PASS' | 'FAIL'`, `durationMs`, `errorMessage?`.
  - `CaseExecutionResult`: `caseId`, `caseName`, `status: 'PASS' | 'FAIL'`, `durationMs`, `failedStep?`, `errorMessage?`, `finishedAt`.
  - `RunReport`: `runId`, `targetUrl`, `startedAt`, `finishedAt`, `totalCases`, `passedCases`, `failedCases`, `cases: CaseExecutionResult[]`, `steps: StepExecutionResult[]`.

### Phase B: Backend — Report Tracking & Excel Builder (`TestRunnerService`)

- [x] **B.1** In `src/test-runner/test-runner.service.ts`, add an in-memory report cache:
  - `private readonly runReports = new Map<string, RunReport>();`
  - `private readonly MAX_REPORTS = 20;`
  - Helper `saveRunReport(report: RunReport)` that inserts the report and evicts the oldest entry when `size > MAX_REPORTS`.
- [x] **B.2** Update `executeTest()` (Test Mode only — skip report creation in Preview Mode when `!fileBuffer`):
  - Generate `runId = \`run_${Date.now()}\``and record`runStartedAt`.
  - Track `durationMs`, `PASS`/`FAIL` status, `failedStep`, and `errorMessage` for every step and every test case inside the execution loop.
  - Ensure all existing step actions (`fill`, `click`, `select`, `select2`, `select2_ajax`, `flatpickr`, `upload`, `check`, `uncheck`, `wait`) and Stop-button checks remain intact.
  - **Security Rule:** Never store or export `loginConfig.password` in `RunReport`.
  - After the loop finishes (even if stopped early with partial results), call `saveRunReport(...)` and emit `run:complete` with `{ runId, total, passed, failed }`.
- [x] **B.3** Implement `exportReportToExcel(runId: string): Promise<Buffer>`:
  - Look up `runId` in `this.runReports`; throw `NotFoundException` if not found.
  - Build a 2-sheet `.xlsx` workbook using `ExcelJS`:
    - **Sheet 1 (`Summary`):** Header block (Title, Target URL, Started At, Finished At, Summary with Pass Rate %) + styled table of `report.cases` with green fill/font for `PASS` (`#DCFCE7` / `#166534`) and red fill/font for `FAIL` (`#FEE2E2` / `#991B1B`).
    - **Sheet 2 (`StepDetails`):** Styled table of `report.steps` with green/red status styling.
  - Return `Buffer.from(await workbook.xlsx.writeBuffer())`.

### Phase C: Backend — Controller Endpoint (`TestRunnerController`)

- [x] **C.1** In `src/test-runner/test-runner.controller.ts`, add `GET /api/test-runner/export/:runId`:
  - Sanitize `runId` with `runId.replace(/[^a-zA-Z0-9_-]/g, '')`.
  - Call `this.testRunnerService.exportReportToExcel(safeRunId)`.
  - Set headers:
    - `Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`
    - `Content-Disposition: attachment; filename="playlens-report-${safeRunId}.xlsx"`
  - Send the `Buffer` via `@Res() res: Response`.

### Phase D: Frontend UI (`public/index.html`)

- [x] **D.1** Add an **"Export Report (.xlsx)"** button (`id="btn-export"`, initially `disabled`) in the Control Bar next to Run / Stop.
- [x] **D.2** Add state `let lastRunId = null;`:
  - Reset `lastRunId = null`, disable `#btn-export`, and restore default label `"Export Report (.xlsx)"` whenever a new test run starts (`startTest()`).
  - Listen to `socket.on('run:complete', ({ runId, total, passed, failed }) => { ... })`: set `lastRunId = runId`, enable `#btn-export`, and update button label to `Export Report (${passed}/${total} Pass)`. - Implement `exportReport()` to trigger download via relative URL `./api/test-runner/export/${encodeURIComponent(lastRunId)}` (Apache `/playlens/` subpath-safe).

### Phase E: Verification

- [x] **E.1** Run `npm run build` and verify zero TypeScript errors.
- [x] **E.2** Run a Multi-Case Excel test with at least 1 passing case and 1 failing case -> verify `run:complete` enables the Export button with accurate counts.
- [x] **E.3** Click **Export Report** -> verify the downloaded `.xlsx` opens cleanly with both `Summary` and `StepDetails` sheets, accurate Pass/Fail colors, durations, and error messages.
- [x] **E.4** Verify requesting an invalid/expired `runId` returns `404 Not Found` cleanly without crashing NestJS.
