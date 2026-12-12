# Action Plan: PlayLens — File Upload Action (`input[type="file"]`) & Test Asset Manager

## 1. Feature Overview

Extend **PlayLens** to support automated file uploads on target web forms (`<input type="file">`, including `multiple` and CSS-hidden dropzone inputs) without requiring OS file dialogs or hardcoded local paths:

1. **Shared Test Asset Directory (`storage/uploads/`):** Store test attachments (e.g., `.pdf`, `.jpg`, `.png`, `.xlsx`) in a centralized server directory so Excel test files remain portable between Dev machines and `webhub`.
2. **Auto-Scan Detection:** Update `scanFormToExcel` to automatically detect `<input type="file">` and assign `action: 'upload'`.
3. **Playwright Execution (`setInputFiles`):** Add the `upload` action handler in `executeTest`, supporting both single files and comma-separated multiple files, with visible highlight on the input or its parent/label container.
4. **Web UI Asset Manager:** Add lightweight endpoints (`GET / POST / DELETE /api/test-runner/uploads`) and a compact UI panel/modal in `public/index.html` so users on `webhub` can upload or delete test attachments directly from the browser.

---

## 2. Excel Usage Specification (`upload` Action)

| Sheet       | Column                   | Example Value              | Notes                                                        |
| :---------- | :----------------------- | :------------------------- | :----------------------------------------------------------- |
| `Steps`     | `action`                 | `upload`                   | Target selector points to the `<input type="file">` element  |
| `TestCases` | `<field_key>` (Single)   | `invoice_01.pdf`           | File must exist in `storage/uploads/`                        |
| `TestCases` | `<field_key>` (Multiple) | `invoice_01.pdf, slip.jpg` | Comma-separated filenames for `<input type="file" multiple>` |

---

## 3. Detailed To-Do List for AI Agent

### Phase A: Setup, Types & Security

- [x] **A.1** Ensure `storage/uploads/` directory is created on demand by the service and add `storage/uploads/*` (with `!storage/uploads/.gitkeep` if desired) to `.gitignore`.
- [x] **A.2** Update `src/test-runner/interfaces/test-runner.interface.ts`:
  - Add `'upload'` to the `TestStep['action']` union type.
  - Define `UploadFileInfo` (`name: string`, `size: number`, `updatedAt: string`).

### Phase B: Backend — `TestRunnerService` (`upload` Action & Asset Helpers)

- [x] **B.1** In `src/test-runner/test-runner.service.ts`, implement path-safe asset helpers for `storage/uploads/`:
  - `ensureUploadsDir()`: creates `storage/uploads/` recursively if missing.
  - `sanitizeFileName(name: string)`: strip path segments using `path.basename(name)` and reject/strip unsafe characters to prevent path traversal (`../`).
  - `resolveUploadPaths(rawValue: string): string[]`: split `rawValue` by `,`, trim, sanitize each filename, resolve under `storage/uploads/`, and throw a clear error if any file is missing.
  - `listUploads(): Promise<UploadFileInfo[]>`: return list of files in `storage/uploads/` with size and `updatedAt`.
  - `saveUpload(file: Express.Multer.File): Promise<UploadFileInfo>`: write uploaded file buffer to `storage/uploads/<sanitizedName>`.
  - `deleteUpload(name: string): Promise<boolean>`: safely delete file from `storage/uploads/`.
- [x] **B.2** Update `scanFormToExcel` inside `page.evaluate()`:
  - Detect `type === 'file'` and set `action = 'upload'`.
  - Ensure CSS-hidden `<input type="file">` (e.g., `hidden`, `sr-only`, custom Dropzones) are still captured since only `type="hidden"` is excluded.
- [x] **B.3** Add `upload` handler in `executeTest` step loop:
  - Call `const filePaths = this.resolveUploadPaths(step.value)`.
  - Highlight the `<input type="file">` if visible (`el.offsetParent !== null`), otherwise highlight `el.closest('label') || el.parentElement` with `2px solid #ef4444` and `scrollIntoView({ block: 'center' })`.
  - Execute `await locator.setInputFiles(filePaths)`.
  - Wait `300ms` (or `slowMo`) and clear the red outline on the same target element.

### Phase C: Backend — Controller Endpoints

- [x] **C.1** In `src/test-runner/test-runner.controller.ts`, add Test Asset Management endpoints:
  - `GET /api/test-runner/uploads`: return `listUploads()`.
  - `POST /api/test-runner/uploads`: use `@UseInterceptors(FileInterceptor('file'))`, validate file exists, call `saveUpload(file)`, and return saved `UploadFileInfo`.
  - `DELETE /api/test-runner/uploads/:name`: call `deleteUpload(name)` and return `{ deleted: true }`.

### Phase D: Frontend UI (`public/index.html`)

- [x] **D.1** Add a compact **"Test Files"** button/drawer (or modal) in the Top Control Bar of `public/index.html`:
  - Upload a file via `POST ./api/test-runner/uploads` (multipart `FormData`, field name `file`).
  - Display list of available files in `storage/uploads/` fetched from `GET ./api/test-runner/uploads` with file size, a **Copy Filename** button (for quick paste into Excel), and a **Delete** button (`DELETE ./api/test-runner/uploads/:name`).
  - Use relative paths (`./api/test-runner/uploads`) so it works under both `/` and `/playlens/` on Apache.
  - Escape all filenames safely when rendering to prevent XSS.

### Phase E: Verification

- [x] **E.1** Run `npm run build` and verify zero TypeScript errors.
- [x] **E.2** Test uploading a sample file via the UI -> confirm it appears in `storage/uploads/` and can be deleted cleanly.
- [x] **E.3** Test `Scan Form -> Excel` on a page with `<input type="file">` -> confirm `action` is set to `upload`.
- [x] **E.4** Test `executeTest` with both single file (`sample.pdf`) and multiple files (`a.jpg, b.jpg`) -> confirm files attach without opening an OS dialog and missing filenames report a clean step error without crashing the runner.
