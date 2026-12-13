import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { existsSync, promises as fs } from 'fs';
import type {} from 'multer';
import { Readable } from 'stream';
import { basename, join, resolve, sep } from 'path';
import {
  Browser,
  BrowserContext,
  BrowserContextOptions,
  CDPSession,
  chromium,
  Page,
} from 'playwright';
import {
  CaseEventPayload,
  CaseExecutionResult,
  ConsoleEventPayload,
  ConsoleEventType,
  LiveFramePayload,
  LoginConfig,
  NetworkEventPayload,
  RunCompletePayload,
  RunReport,
  SessionInfo,
  SessionSavedPayload,
  StepEventPayload,
  StepExecutionResult,
  TestAction,
  TestCase,
  TestStep,
  UploadFileInfo,
} from './interfaces/test-runner.interface';
import { TestRunnerGateway } from './test-runner.gateway';

const VALID_SESSION_NAME_REGEX = /^[a-zA-Z0-9_-]+$/;
const MAX_NETWORK_BODY_LENGTH = 5000;
const TRACKED_RESOURCE_TYPES = new Set(['xhr', 'fetch', 'document']);
const SENSITIVE_FIELD_REGEX = /pass(word)?|pwd|secret|token/i;
const MASKED_VALUE = '********';
const MAX_REPORT_ERROR_LENGTH = 2000;
const REPORT_PASS_FILL = 'FFDCFCE7';
const REPORT_PASS_FONT = 'FF166534';
const REPORT_FAIL_FILL = 'FFFEE2E2';
const REPORT_FAIL_FONT = 'FF991B1B';
const REPORT_HEADER_FILL = 'FF1E293B';
const REPORT_HEADER_FONT = 'FFFFFFFF';
const VALID_ACTIONS = new Set<TestAction>([
  'fill',
  'click',
  'select',
  'select2',
  'select2_ajax',
  'flatpickr',
  'check',
  'uncheck',
  'wait',
  'upload',
  'assert_text',
  'assert_url',
]);
const SELECTOR_OPTIONAL_ACTIONS = new Set<TestAction>([
  'wait',
  'assert_text',
  'assert_url',
]);

interface StepTemplate {
  row: number;
  fieldKey?: string;
  selector: string;
  action: TestAction;
  defaultValue: string;
  description: string;
}

@Injectable()
export class TestRunnerService {
  private readonly logger = new Logger(TestRunnerService.name);
  private readonly activeBrowsers = new Map<string, Browser>();
  private readonly sessionsDir = resolve(process.cwd(), 'storage', 'sessions');
  private readonly uploadsDir = resolve(process.cwd(), 'storage', 'uploads');
  private readonly runReports = new Map<string, RunReport>();
  private readonly MAX_REPORTS = 10;

  constructor(private readonly gateway: TestRunnerGateway) {
    this.gateway.registerDisconnectHandler(async (socketId: string) => {
      await this.stopTest(socketId, false);
    });
  }

  sanitizeSessionName(name: string): string {
    const trimmed = name.trim();
    if (!trimmed || !VALID_SESSION_NAME_REGEX.test(trimmed)) {
      throw new BadRequestException(
        'Invalid session name. Only letters, numbers, hyphens, and underscores are allowed.',
      );
    }
    return trimmed;
  }

  private resolveSessionFilePath(sessionName: string): string {
    const sanitized = this.sanitizeSessionName(sessionName);
    const filePath = resolve(this.sessionsDir, `${sanitized}.json`);
    if (!filePath.startsWith(`${this.sessionsDir}${sep}`)) {
      throw new BadRequestException('Invalid session path.');
    }
    return filePath;
  }

  async listSessions(): Promise<SessionInfo[]> {
    await fs.mkdir(this.sessionsDir, { recursive: true });
    const entries = await fs.readdir(this.sessionsDir, { withFileTypes: true });
    const sessions: SessionInfo[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) {
        continue;
      }
      const name = entry.name.slice(0, -'.json'.length);
      if (!VALID_SESSION_NAME_REGEX.test(name)) {
        continue;
      }
      const stats = await fs.stat(join(this.sessionsDir, entry.name));
      sessions.push({
        name,
        updatedAt: stats.mtime.toISOString(),
        sizeBytes: stats.size,
      });
    }

    return sessions.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async deleteSession(name: string): Promise<boolean> {
    const filePath = this.resolveSessionFilePath(name);
    try {
      await fs.unlink(filePath);
      this.logger.log(`Deleted session: ${this.sanitizeSessionName(name)}`);
      return true;
    } catch (error: unknown) {
      if (
        error instanceof Error &&
        'code' in error &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
      ) {
        return false;
      }
      throw error;
    }
  }

  async ensureUploadsDir(): Promise<void> {
    await fs.mkdir(this.uploadsDir, { recursive: true });
  }

  sanitizeFileName(name: string): string {
    const normalized = name.trim().replace(/\\/g, '/');
    const base = basename(normalized);
    const cleaned = base.replace(/[^a-zA-Z0-9._\-() ]+/g, '_').trim();

    if (
      !cleaned ||
      cleaned === '.' ||
      cleaned === '..' ||
      cleaned.startsWith('.') ||
      cleaned.includes('..') ||
      cleaned.includes('/') ||
      cleaned.includes('\\')
    ) {
      throw new BadRequestException(
        'Invalid file name. Path traversal and unsafe characters are not allowed.',
      );
    }

    return cleaned;
  }

  private resolveUploadFilePath(name: string): string {
    const sanitized = this.sanitizeFileName(name);
    const filePath = resolve(this.uploadsDir, sanitized);
    if (!filePath.startsWith(`${this.uploadsDir}${sep}`)) {
      throw new BadRequestException('Invalid upload file path.');
    }
    return filePath;
  }

  resolveUploadPaths(rawValue: string): string[] {
    const names = rawValue
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part.length > 0);

    if (names.length === 0) {
      throw new Error('No upload filename specified.');
    }

    const resolvedPaths: string[] = [];
    for (const rawName of names) {
      const sanitized = this.sanitizeFileName(rawName);
      const filePath = this.resolveUploadFilePath(sanitized);
      if (!existsSync(filePath)) {
        throw new Error(
          `Upload file not found in storage/uploads/: "${sanitized}"`,
        );
      }
      resolvedPaths.push(filePath);
    }

    return resolvedPaths;
  }

  async listUploads(): Promise<UploadFileInfo[]> {
    await this.ensureUploadsDir();
    const entries = await fs.readdir(this.uploadsDir, { withFileTypes: true });
    const uploads: UploadFileInfo[] = [];

    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) {
        continue;
      }
      const stats = await fs.stat(join(this.uploadsDir, entry.name));
      uploads.push({
        name: entry.name,
        size: stats.size,
        updatedAt: stats.mtime.toISOString(),
      });
    }

    return uploads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async saveUpload(file: Express.Multer.File): Promise<UploadFileInfo> {
    if (!file || !file.originalname || !file.buffer) {
      throw new BadRequestException('A valid file upload is required.');
    }

    await this.ensureUploadsDir();
    const sanitized = this.sanitizeFileName(file.originalname);
    const filePath = this.resolveUploadFilePath(sanitized);
    await fs.writeFile(filePath, file.buffer);
    const stats = await fs.stat(filePath);

    this.logger.log(`Saved upload asset: ${sanitized} (${stats.size} bytes)`);

    return {
      name: sanitized,
      size: stats.size,
      updatedAt: stats.mtime.toISOString(),
    };
  }

  async deleteUpload(name: string): Promise<boolean> {
    const sanitized = this.sanitizeFileName(name);
    const filePath = this.resolveUploadFilePath(sanitized);
    try {
      await fs.unlink(filePath);
      this.logger.log(`Deleted upload asset: ${sanitized}`);
      return true;
    } catch (error: unknown) {
      if (
        error instanceof Error &&
        'code' in error &&
        (error as NodeJS.ErrnoException).code === 'ENOENT'
      ) {
        return false;
      }
      throw error;
    }
  }

  async generateSampleWorkbook(): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'PlayLens';
    workbook.created = new Date();

    const stepsSheet = workbook.addWorksheet('Steps');
    stepsSheet.columns = [
      { header: 'field_key', key: 'field_key', width: 18 },
      { header: 'selector', key: 'selector', width: 28 },
      { header: 'action', key: 'action', width: 12 },
      { header: 'default_value', key: 'default_value', width: 18 },
      { header: 'description', key: 'description', width: 32 },
    ];
    stepsSheet.getRow(1).font = { bold: true };
    stepsSheet.addRows([
      {
        field_key: 'emp_id',
        selector: '#emp_id',
        action: 'fill',
        default_value: '',
        description: 'Enter Employee ID',
      },
      {
        field_key: 'start_date',
        selector: '#start_date',
        action: 'fill',
        default_value: '',
        description: 'Enter Start Date',
      },
      {
        field_key: 'dept',
        selector: '#dept',
        action: 'select',
        default_value: 'IS',
        description: 'Select Department',
      },
      {
        field_key: '',
        selector: 'button[type="submit"]',
        action: 'click',
        default_value: '',
        description: 'Submit Form',
      },
    ]);

    const casesSheet = workbook.addWorksheet('TestCases');
    casesSheet.columns = [
      { header: 'case_id', key: 'case_id', width: 12 },
      { header: 'case_name', key: 'case_name', width: 28 },
      { header: 'enabled', key: 'enabled', width: 10 },
      { header: 'emp_id', key: 'emp_id', width: 15 },
      { header: 'start_date', key: 'start_date', width: 15 },
      { header: 'dept', key: 'dept', width: 12 },
    ];
    casesSheet.getRow(1).font = { bold: true };
    casesSheet.addRows([
      {
        case_id: 'TC01',
        case_name: 'Normal Employee',
        enabled: 'Y',
        emp_id: 'EMP001',
        start_date: '2026-12-12',
        dept: 'IS',
      },
      {
        case_id: 'TC02',
        case_name: 'Missing Date Validation',
        enabled: 'Y',
        emp_id: 'EMP002',
        start_date: '',
        dept: 'HR',
      },
      {
        case_id: 'TC03',
        case_name: 'Skipped Case',
        enabled: 'N',
        emp_id: 'EMP003',
        start_date: '2026-12-15',
        dept: 'QA',
      },
    ]);

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    return Buffer.isBuffer(arrayBuffer)
      ? arrayBuffer
      : Buffer.from(arrayBuffer as unknown as ArrayBuffer);
  }

  async parseExcel(buffer: Buffer): Promise<TestCase[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.read(Readable.from(buffer));

    if (workbook.worksheets.length === 0) {
      return [];
    }

    const stepsSheet =
      workbook.worksheets.find(
        (ws) => ws.name.trim().toLowerCase() === 'steps',
      ) ?? (workbook.worksheets.length >= 2 ? workbook.worksheets[0] : null);

    const testCasesSheet =
      workbook.worksheets.find(
        (ws) => ws.name.trim().toLowerCase() === 'testcases',
      ) ?? (workbook.worksheets.length >= 2 ? workbook.worksheets[1] : null);

    if (stepsSheet && testCasesSheet && stepsSheet !== testCasesSheet) {
      return this.parseTwoSheetWorkbook(stepsSheet, testCasesSheet);
    }

    return this.parseSingleSheetWorkbook(workbook.worksheets[0]);
  }

  private parseTwoSheetWorkbook(
    stepsSheet: ExcelJS.Worksheet,
    testCasesSheet: ExcelJS.Worksheet,
  ): TestCase[] {
    const templates: StepTemplate[] = [];

    for (let rowNum = 2; rowNum <= stepsSheet.rowCount; rowNum++) {
      const row = stepsSheet.getRow(rowNum);
      const fieldKey = this.getCellText(row.getCell(1));
      const selector = this.getCellText(row.getCell(2));
      const action = this.normalizeAction(this.getCellText(row.getCell(3)));
      const defaultValue = this.getCellText(row.getCell(4));
      const description = this.getCellText(row.getCell(5));

      if (!selector && !SELECTOR_OPTIONAL_ACTIONS.has(action)) {
        continue;
      }

      templates.push({
        row: rowNum,
        fieldKey: fieldKey || undefined,
        selector,
        action,
        defaultValue,
        description: description || `${action} ${selector}`.trim(),
      });
    }

    if (templates.length === 0) {
      return [];
    }

    const headerMap = new Map<string, number>();
    const headerRow = testCasesSheet.getRow(1);
    headerRow.eachCell((cell, colNumber) => {
      const key = this.getCellText(cell).toLowerCase();
      if (key) {
        headerMap.set(key, colNumber);
      }
    });

    const testCases: TestCase[] = [];

    for (let rowNum = 2; rowNum <= testCasesSheet.rowCount; rowNum++) {
      const row = testCasesSheet.getRow(rowNum);
      if (this.isRowEmpty(row)) {
        continue;
      }

      const enabledCol = headerMap.get('enabled');
      const enabledVal = enabledCol
        ? this.getCellText(row.getCell(enabledCol)).toUpperCase()
        : '';

      if (enabledVal === 'N' || enabledVal === 'FALSE' || enabledVal === '0') {
        continue;
      }

      const caseIdCol = headerMap.get('case_id');
      const caseNameCol = headerMap.get('case_name');
      const fallbackIndex = rowNum - 1;

      const caseId =
        (caseIdCol ? this.getCellText(row.getCell(caseIdCol)) : '') ||
        `TC${String(fallbackIndex).padStart(2, '0')}`;
      const caseName =
        (caseNameCol ? this.getCellText(row.getCell(caseNameCol)) : '') ||
        `Case ${fallbackIndex}`;

      const steps: TestStep[] = templates.map((tpl) => {
        let resolvedValue = tpl.defaultValue;
        if (tpl.fieldKey) {
          const dataCol = headerMap.get(tpl.fieldKey.toLowerCase());
          if (dataCol) {
            const cellVal = this.getCellText(row.getCell(dataCol));
            if (cellVal !== '') {
              resolvedValue = cellVal;
            }
          }
        }

        return {
          row: tpl.row,
          fieldKey: tpl.fieldKey,
          selector: tpl.selector,
          action: tpl.action,
          value: resolvedValue,
          description: tpl.description,
        };
      });

      testCases.push({ caseId, caseName, steps });
    }

    return testCases;
  }

  private parseSingleSheetWorkbook(sheet: ExcelJS.Worksheet): TestCase[] {
    const steps: TestStep[] = [];

    for (let rowNum = 2; rowNum <= sheet.rowCount; rowNum++) {
      const row = sheet.getRow(rowNum);
      const selector = this.getCellText(row.getCell(1));
      const action = this.normalizeAction(this.getCellText(row.getCell(2)));
      const value = this.getCellText(row.getCell(3));
      const description = this.getCellText(row.getCell(4));

      if (!selector && !SELECTOR_OPTIONAL_ACTIONS.has(action)) {
        continue;
      }

      steps.push({
        row: rowNum,
        selector,
        action,
        value,
        description: description || `${action} ${selector}`.trim(),
      });
    }

    if (steps.length === 0) {
      return [];
    }

    return [
      {
        caseId: 'TC01',
        caseName: 'Default',
        steps,
      },
    ];
  }

  async stopTest(socketId: string, emitEvent = true): Promise<boolean> {
    const browser = this.activeBrowsers.get(socketId);
    if (!browser) {
      return false;
    }

    this.activeBrowsers.delete(socketId);

    try {
      await browser.close();
      this.logger.log(`Closed active browser for socket ${socketId}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Error closing browser for socket ${socketId}: ${message}`,
      );
    }

    if (emitEvent) {
      const payload: StepEventPayload = {
        status: 'stopped',
        message: 'Test stopped by user',
        timestamp: new Date().toISOString(),
      };
      this.gateway.emitToClient(socketId, 'inspect:step', payload);
    }

    return true;
  }

  /**
   * Resolve the session name used when persisting storageState after login.
   * Uses `saveSessionAs` if provided; otherwise derives `auto_<host>` from targetUrl.
   */
  private resolveSessionNameForSave(
    targetUrl: string,
    saveSessionAs?: string,
  ): string {
    if (saveSessionAs?.trim()) {
      return this.sanitizeSessionName(saveSessionAs);
    }

    let host = 'session';
    try {
      host = new URL(targetUrl).host || host;
    } catch {
      // targetUrl is validated by the controller; fall back to a generic name.
    }
    const safeHost = host.replace(/[^a-zA-Z0-9]/g, '_').slice(0, 100);
    return this.sanitizeSessionName(`auto_${safeHost}`);
  }

  private async saveSessionState(
    context: BrowserContext,
    saveSessionAs: string | undefined,
    emit: (payload: Omit<StepEventPayload, 'timestamp'>) => void,
  ): Promise<void> {
    if (!saveSessionAs?.trim()) {
      return;
    }

    const sanitized = this.sanitizeSessionName(saveSessionAs);
    const saveSessionPath = this.resolveSessionFilePath(sanitized);
    await fs.mkdir(this.sessionsDir, { recursive: true });
    await context.storageState({ path: saveSessionPath });
    this.logger.log(`Saved browser session: ${sanitized}`);
    emit({
      status: 'info',
      action: 'session',
      description: `Saved session "${sanitized}"`,
      message: `Saved session "${sanitized}"`,
    });
  }

  private async performLoginIfNeeded(
    page: Page,
    targetUrl: string,
    loginConfig: LoginConfig | undefined,
    emit: (payload: Omit<StepEventPayload, 'timestamp'>) => void,
  ): Promise<boolean> {
    const username = loginConfig?.username?.trim();
    const password = loginConfig?.password;
    if (!username || !password) {
      return false;
    }

    const userSel =
      loginConfig.usernameSelector?.trim() ||
      'input[name="username"], input[name="emp_id"], input[name="email"], input[type="email"], #username, #email';
    const passSel =
      loginConfig.passwordSelector?.trim() ||
      'input[type="password"], input[name="password"], #password';
    const submitSel =
      loginConfig.submitSelector?.trim() ||
      'button[type="submit"], input[type="submit"]';

    const authUrl = loginConfig.loginUrl?.trim() || targetUrl;

    this.logger.log(`Auto-login: navigating to ${authUrl}`);
    emit({
      status: 'info',
      action: 'login',
      selector: authUrl,
      description: `Checking login form at ${authUrl}`,
      message: `Checking login form at ${authUrl}`,
    });

    await page.goto(authUrl, {
      waitUntil: 'networkidle',
      timeout: 30000,
    });

    const passwordLocator = page.locator(passSel).first();
    const isPasswordVisible = await passwordLocator
      .isVisible({ timeout: 3000 })
      .catch(() => false);

    if (!isPasswordVisible) {
      this.logger.log(
        `Auto-login skipped: already logged in or no login form found at ${authUrl}`,
      );
      emit({
        status: 'info',
        action: 'login',
        selector: authUrl,
        description: 'Already logged in or no login form found',
        message: 'Already logged in or no login form found',
      });
      return false;
    }

    emit({
      status: 'running',
      action: 'login',
      selector: authUrl,
      value: username,
      description: `Logging in as ${username}`,
    });

    const usernameLocator = page.locator(userSel).first();
    await usernameLocator.waitFor({ state: 'visible', timeout: 10000 });
    await usernameLocator.fill(username, { timeout: 10000 });
    await passwordLocator.fill(password, { timeout: 10000 });

    const submitLocator = page.locator(submitSel).first();
    await submitLocator.waitFor({ state: 'visible', timeout: 10000 });
    await Promise.all([
      page.waitForLoadState('networkidle', { timeout: 30000 }).catch(() => {}),
      submitLocator.click({ timeout: 10000 }),
    ]);
    await page.waitForTimeout(500);

    this.logger.log(`Auto-login completed at ${authUrl}`);
    emit({
      status: 'success',
      action: 'login',
      selector: authUrl,
      value: username,
      description: `Logged in as ${username}`,
    });

    return true;
  }

  async executeTest(
    targetUrl: string,
    fileBuffer: Buffer | undefined,
    socketId: string,
    slowMo = 0,
    sessionName?: string,
    saveSessionAs?: string,
    loginConfig?: LoginConfig,
  ): Promise<void> {
    if (this.activeBrowsers.has(socketId)) {
      await this.stopTest(socketId, false);
    }

    const emit = (payload: Omit<StepEventPayload, 'timestamp'>): void => {
      this.emitStep(socketId, payload);
    };

    let loadSessionPath: string | undefined;

    try {
      if (sessionName?.trim()) {
        loadSessionPath = this.resolveSessionFilePath(sessionName);
      }
      if (saveSessionAs?.trim()) {
        this.resolveSessionFilePath(saveSessionAs);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      emit({
        status: 'error',
        error: message,
        message,
      });
      emit({
        status: 'done',
        message: 'Test aborted due to invalid session name',
      });
      return;
    }

    const isPreviewMode = !fileBuffer || fileBuffer.length === 0;
    let testCases: TestCase[] = [];

    if (!isPreviewMode) {
      try {
        testCases = await this.parseExcel(fileBuffer);
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Failed to parse Excel file: ${message}`);
        emit({
          status: 'error',
          error: `Failed to parse Excel file: ${message}`,
        });
        emit({
          status: 'done',
          message: 'Test aborted due to Excel parse error',
        });
        return;
      }

      if (testCases.length === 0) {
        emit({
          status: 'error',
          error: 'No enabled test cases or valid steps found in Excel file.',
        });
        emit({
          status: 'done',
          message: 'No test cases to execute',
        });
        return;
      }
    }

    let browser: Browser | null = null;
    let cdpSession: CDPSession | null = null;
    let wasStopped = false;
    let doneMessage = 'Test execution finished';
    let networkCounter = 0;
    let savedSessionName: string | undefined;

    // ---- Run report tracking (Test Mode only) ----
    const runId = isPreviewMode
      ? null
      : `run_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const runStartedAt = new Date();
    const caseResults: CaseExecutionResult[] = [];
    const stepResults: StepExecutionResult[] = [];
    const loginPassword = loginConfig?.password;

    const recordStep = (
      testCase: TestCase,
      stepNo: number,
      step: Pick<TestStep, 'fieldKey' | 'selector' | 'action' | 'value'>,
      status: 'PASS' | 'FAIL',
      startedAtMs: number,
      errorMessage?: string,
      screenshotBase64?: string,
    ): void => {
      if (!runId) return;
      stepResults.push({
        caseId: testCase.caseId,
        caseName: testCase.caseName,
        stepNo,
        fieldKey: step.fieldKey ?? '',
        selector: step.selector,
        action: step.action,
        value: this.maskSensitiveValue(
          step.value,
          step.fieldKey,
          step.selector,
          loginPassword,
        ),
        status,
        durationMs: Date.now() - startedAtMs,
        errorMessage: this.redactSecret(errorMessage, loginPassword),
        screenshotBase64,
      });
    };

    const recordCase = (
      testCase: TestCase,
      status: 'PASS' | 'FAIL',
      startedAtMs: number,
      failedStep?: string,
      errorMessage?: string,
    ): void => {
      if (!runId) return;
      caseResults.push({
        caseId: testCase.caseId,
        caseName: testCase.caseName,
        status,
        durationMs: Date.now() - startedAtMs,
        failedStep,
        errorMessage: this.redactSecret(errorMessage, loginPassword),
        finishedAt: new Date().toISOString(),
      });
    };

    try {
      browser = await chromium.launch({
        headless: true,
        slowMo: Number.isFinite(slowMo) && slowMo > 0 ? slowMo : 0,
      });
      this.activeBrowsers.set(socketId, browser);
      this.logger.log(
        isPreviewMode
          ? `Launched Chromium for socket ${socketId} (Preview Mode)`
          : `Launched Chromium for socket ${socketId} (${testCases.length} case(s))`,
      );

      const contextOptions: BrowserContextOptions = {
        viewport: { width: 1280, height: 720 },
        ignoreHTTPSErrors: true,
      };

      if (loadSessionPath) {
        try {
          await fs.access(loadSessionPath);
          contextOptions.storageState = loadSessionPath;
          this.logger.log(
            `Loaded storageState session for socket ${socketId}: ${this.sanitizeSessionName(sessionName!)}`,
          );
        } catch {
          this.logger.warn(
            `Requested session file not found for socket ${socketId}: ${this.sanitizeSessionName(sessionName!)}`,
          );
        }
      }

      const context = await browser.newContext(contextOptions);
      const page = await context.newPage();

      cdpSession = await context.newCDPSession(page);
      cdpSession.on(
        'Page.screencastFrame',
        (params: { data: string; sessionId: number }) => {
          const framePayload: LiveFramePayload = {
            image: params.data,
            timestamp: new Date().toISOString(),
          };
          this.gateway.emitToClient(socketId, 'live:frame', framePayload);
          void cdpSession
            ?.send('Page.screencastFrameAck', { sessionId: params.sessionId })
            .catch(() => {});
        },
      );

      await cdpSession.send('Page.startScreencast', {
        format: 'jpeg',
        quality: 65,
      });

      page.on('console', (msg) => {
        const location = msg.location();
        const locStr = location.url
          ? `${location.url}:${location.lineNumber}`
          : undefined;
        const consolePayload: ConsoleEventPayload = {
          type: this.mapConsoleType(msg.type()),
          text: msg.text(),
          timestamp: new Date().toISOString(),
          location: locStr,
        };
        this.gateway.emitToClient(socketId, 'inspect:console', consolePayload);
      });

      page.on('pageerror', (err) => {
        const errorPayload: ConsoleEventPayload = {
          type: 'pageerror',
          text: err.message,
          timestamp: new Date().toISOString(),
        };
        this.gateway.emitToClient(socketId, 'inspect:console', errorPayload);
      });

      page.on('response', async (response) => {
        const request = response.request();
        const resourceType = request.resourceType();
        if (!TRACKED_RESOURCE_TYPES.has(resourceType)) {
          return;
        }

        let responseBody: string | null = null;
        let truncated = false;
        try {
          const text = await response.text();
          if (text.length > MAX_NETWORK_BODY_LENGTH) {
            responseBody = text.slice(0, MAX_NETWORK_BODY_LENGTH);
            truncated = true;
          } else {
            responseBody = text;
          }
        } catch {
          responseBody = null;
        }

        networkCounter += 1;
        const networkPayload: NetworkEventPayload = {
          id: `net-${networkCounter}`,
          timestamp: new Date().toISOString(),
          method: request.method(),
          url: response.url(),
          resourceType,
          status: response.status(),
          statusText: response.statusText(),
          requestPayload: request.postData(),
          responseBody,
          truncated,
        };

        this.gateway.emitToClient(socketId, 'inspect:network', networkPayload);
      });

      const didLogin = await this.performLoginIfNeeded(
        page,
        targetUrl,
        loginConfig,
        emit,
      );

      if (this.activeBrowsers.get(socketId) !== browser) {
        wasStopped = true;
        return;
      }

      if (didLogin) {
        savedSessionName = this.resolveSessionNameForSave(
          targetUrl,
          saveSessionAs,
        );
        await this.saveSessionState(context, savedSessionName, emit);
        this.emitSessionSaved(socketId, savedSessionName);
      }

      if (isPreviewMode) {
        if (this.activeBrowsers.get(socketId) !== browser) {
          wasStopped = true;
          return;
        }

        if (page.url() !== targetUrl) {
          emit({
            status: 'running',
            action: 'navigate',
            selector: targetUrl,
            description: `Loading preview URL: ${targetUrl}`,
          });
          await page.goto(targetUrl, {
            waitUntil: 'networkidle',
            timeout: 30000,
          });
          emit({
            status: 'success',
            action: 'navigate',
            selector: targetUrl,
            description: `Loaded preview URL: ${targetUrl}`,
          });
        }

        if (this.activeBrowsers.get(socketId) !== browser) {
          wasStopped = true;
          return;
        }

        await page.waitForTimeout(800);
        doneMessage = 'Preview Mode completed';
        return;
      }

      for (let i = 0; i < testCases.length; i++) {
        if (this.activeBrowsers.get(socketId) !== browser) {
          wasStopped = true;
          break;
        }

        const testCase = testCases[i];
        const runningCasePayload: CaseEventPayload = {
          caseId: testCase.caseId,
          caseName: testCase.caseName,
          index: i + 1,
          total: testCases.length,
          status: 'running',
        };
        this.gateway.emitToClient(socketId, 'inspect:case', runningCasePayload);

        let caseErrorCount = 0;
        const caseStartedAtMs = Date.now();
        let caseFailedStep: string | undefined;
        let caseErrorMessage: string | undefined;
        const navStartedAtMs = Date.now();

        try {
          await page.goto(targetUrl, {
            waitUntil: 'networkidle',
            timeout: 30000,
          });
        } catch (error: unknown) {
          if (this.activeBrowsers.get(socketId) !== browser) {
            wasStopped = true;
            recordCase(
              testCase,
              'FAIL',
              caseStartedAtMs,
              undefined,
              'Stopped by user before case completed',
            );
            break;
          }
          caseErrorCount += 1;
          const message =
            error instanceof Error ? error.message : String(error);
          recordStep(
            testCase,
            0,
            {
              fieldKey: '',
              selector: targetUrl,
              action: 'navigate' as TestAction,
              value: '',
            },
            'FAIL',
            navStartedAtMs,
            message,
          );
          recordCase(
            testCase,
            'FAIL',
            caseStartedAtMs,
            `Step 0 (navigate ${targetUrl})`,
            message,
          );
          this.emitStep(socketId, {
            caseId: testCase.caseId,
            row: 0,
            action: 'navigate',
            selector: targetUrl,
            description: `Navigate to ${targetUrl}`,
            status: 'error',
            error: message,
          });
          const failedCasePayload: CaseEventPayload = {
            caseId: testCase.caseId,
            caseName: testCase.caseName,
            index: i + 1,
            total: testCases.length,
            status: 'failed',
            errorCount: caseErrorCount,
          };
          this.gateway.emitToClient(
            socketId,
            'inspect:case',
            failedCasePayload,
          );
          continue;
        }

        for (let stepIdx = 0; stepIdx < testCase.steps.length; stepIdx++) {
          const step = testCase.steps[stepIdx];
          const stepNo = stepIdx + 1;
          if (this.activeBrowsers.get(socketId) !== browser) {
            wasStopped = true;
            break;
          }

          if (
            (step.action === 'fill' ||
              step.action === 'select' ||
              step.action === 'select2' ||
              step.action === 'select2_ajax' ||
              step.action === 'flatpickr' ||
              step.action === 'upload') &&
            step.value === ''
          ) {
            this.emitStep(socketId, {
              caseId: testCase.caseId,
              row: step.row,
              selector: step.selector,
              action: step.action,
              value: step.value,
              description: step.description,
              status: 'skipped',
              message: 'Skipped empty value',
            });
            continue;
          }

          this.emitStep(socketId, {
            caseId: testCase.caseId,
            row: step.row,
            selector: step.selector,
            action: step.action,
            value: step.value,
            description: step.description,
            status: 'running',
          });

          const stepStartedAtMs = Date.now();

          try {
            if (step.action === 'wait') {
              const duration = Number(step.value) || 1000;
              await page.waitForTimeout(duration);
            } else if (step.action === 'assert_text') {
              const expectedText = (step.value || '').trim();
              if (!expectedText) {
                throw new Error(
                  'assert_text requires a non-empty expected text value',
                );
              }
              const targetSelector = step.selector?.trim() || 'body';
              const target = page.locator(targetSelector);
              const matched = target.filter({ hasText: expectedText }).first();

              try {
                await matched.waitFor({ state: 'visible', timeout: 10000 });
              } catch {
                const actualRaw = await target
                  .first()
                  .innerText({ timeout: 2000 })
                  .catch(() => '');
                const actualSnippet = actualRaw
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 150);
                throw new Error(
                  `assert_text failed on "${targetSelector}": expected text "${expectedText}" not found within 10s. Actual text: "${actualSnippet || '(empty or element not found)'}"`,
                );
              }

              await matched
                .scrollIntoViewIfNeeded({ timeout: 5000 })
                .catch(() => {});
              await matched
                .evaluate((el) => {
                  const htmlEl = el as HTMLElement;
                  htmlEl.dataset.playlensPrevOutline = htmlEl.style.outline;
                  htmlEl.style.outline = '2px solid #22c55e';
                })
                .catch(() => {});
              await page.waitForTimeout(300);
              await matched
                .evaluate((el) => {
                  const htmlEl = el as HTMLElement;
                  htmlEl.style.outline =
                    htmlEl.dataset.playlensPrevOutline ?? '';
                  delete htmlEl.dataset.playlensPrevOutline;
                })
                .catch(() => {});
            } else if (step.action === 'assert_url') {
              const expectedUrlPart = (step.value || '').trim();
              if (!expectedUrlPart) {
                throw new Error(
                  'assert_url requires a non-empty expected URL or path substring',
                );
              }
              try {
                await page.waitForURL(
                  (url) => url.href.includes(expectedUrlPart),
                  { timeout: 10000 },
                );
              } catch {
                throw new Error(
                  `assert_url failed: expected URL to include "${expectedUrlPart}" within 10s, but current URL is "${page.url()}"`,
                );
              }
            } else if (step.action === 'select2') {
              const locator = page.locator(step.selector).first();
              await locator.waitFor({ state: 'attached', timeout: 10000 });

              await locator.evaluate((el, val) => {
                const selectEl = el as HTMLSelectElement;
                const container =
                  selectEl.nextElementSibling as HTMLElement | null;
                if (
                  container &&
                  container.classList.contains('select2-container')
                ) {
                  container.scrollIntoView({ block: 'center' });
                  container.dataset.playlensPrevOutline =
                    container.style.outline;
                  container.style.outline = '2px solid #ef4444';
                } else {
                  selectEl.scrollIntoView({ block: 'center' });
                }

                let targetVal = val;
                const options = Array.from(selectEl.options);
                const matched = options.find(
                  (opt) => opt.value === val || opt.text.trim() === val,
                );
                if (matched) {
                  targetVal = matched.value;
                }

                const jq = (
                  window as unknown as {
                    jQuery?: (target: Element) => {
                      val: (v: string) => { trigger: (evt: string) => void };
                    };
                  }
                ).jQuery;

                if (typeof jq === 'function') {
                  jq(selectEl).val(targetVal).trigger('change');
                } else {
                  selectEl.value = targetVal;
                  selectEl.dispatchEvent(
                    new Event('change', { bubbles: true }),
                  );
                }
              }, step.value);

              const visualDelay = slowMo > 0 ? slowMo : 300;
              await page.waitForTimeout(visualDelay);

              await locator
                .evaluate((el) => {
                  const container = el.nextElementSibling as HTMLElement | null;
                  if (
                    container &&
                    container.classList.contains('select2-container')
                  ) {
                    container.style.outline =
                      container.dataset.playlensPrevOutline ?? '';
                    delete container.dataset.playlensPrevOutline;
                  }
                })
                .catch(() => {});
            } else if (step.action === 'select2_ajax') {
              const locator = page.locator(step.selector).first();
              await locator.waitFor({ state: 'attached', timeout: 10000 });

              const containerLocator = locator.locator(
                'xpath=following-sibling::span[contains(@class, "select2-container")][1]',
              );
              await containerLocator.scrollIntoViewIfNeeded({ timeout: 10000 });
              await containerLocator.evaluate((el) => {
                const htmlEl = el as HTMLElement;
                htmlEl.dataset.playlensPrevOutline = htmlEl.style.outline;
                htmlEl.style.outline = '2px solid #ef4444';
              });

              try {
                await containerLocator
                  .locator('.select2-selection')
                  .first()
                  .click({ timeout: 10000 });

                const searchField = page
                  .locator('.select2-container--open .select2-search__field')
                  .first();
                await searchField.waitFor({ state: 'visible', timeout: 5000 });
                await searchField.fill(step.value, { timeout: 5000 });

                const loadingResults = page.locator(
                  '.select2-container--open .loading-results',
                );
                if (await loadingResults.isVisible().catch(() => false)) {
                  await loadingResults.waitFor({
                    state: 'hidden',
                    timeout: 10000,
                  });
                }

                const optionsLocator = page.locator(
                  '.select2-container--open .select2-results__option:not(.loading-results):not(.select2-results__message):not([aria-disabled="true"])',
                );
                await optionsLocator
                  .first()
                  .waitFor({ state: 'visible', timeout: 10000 });

                const matchedOption = optionsLocator.filter({
                  hasText: step.value,
                });
                if ((await matchedOption.count()) > 0) {
                  await matchedOption.first().click({ timeout: 10000 });
                } else {
                  await optionsLocator.first().click({ timeout: 10000 });
                }

                const visualDelay = slowMo > 0 ? slowMo : 300;
                await page.waitForTimeout(visualDelay);
              } finally {
                await containerLocator
                  .evaluate((el) => {
                    const htmlEl = el as HTMLElement;
                    htmlEl.style.outline =
                      htmlEl.dataset.playlensPrevOutline ?? '';
                    delete htmlEl.dataset.playlensPrevOutline;
                  })
                  .catch(() => {});
              }
            } else if (step.action === 'flatpickr') {
              const locator = page.locator(step.selector).first();
              await locator.waitFor({ state: 'attached', timeout: 10000 });

              await locator.evaluate((el, val) => {
                const inputEl = el as HTMLInputElement & {
                  _flatpickr?: {
                    altInput?: HTMLElement;
                    setDate: (date: string, triggerChange?: boolean) => void;
                  };
                };
                const visibleEl: HTMLElement =
                  inputEl._flatpickr?.altInput || inputEl;
                visibleEl.scrollIntoView({ block: 'center' });
                visibleEl.dataset.playlensPrevOutline = visibleEl.style.outline;
                visibleEl.style.outline = '2px solid #ef4444';

                if (
                  inputEl._flatpickr &&
                  typeof inputEl._flatpickr.setDate === 'function'
                ) {
                  inputEl._flatpickr.setDate(val, true);
                } else {
                  inputEl.removeAttribute('readonly');
                  inputEl.value = val;
                  inputEl.dispatchEvent(new Event('input', { bubbles: true }));
                  inputEl.dispatchEvent(new Event('change', { bubbles: true }));
                }
              }, step.value);

              const visualDelay = slowMo > 0 ? slowMo : 300;
              await page.waitForTimeout(visualDelay);

              await locator
                .evaluate((el) => {
                  const inputEl = el as HTMLInputElement & {
                    _flatpickr?: { altInput?: HTMLElement };
                  };
                  const visibleEl: HTMLElement =
                    inputEl._flatpickr?.altInput || inputEl;
                  visibleEl.style.outline =
                    visibleEl.dataset.playlensPrevOutline ?? '';
                  delete visibleEl.dataset.playlensPrevOutline;
                })
                .catch(() => {});
            } else if (step.action === 'upload') {
              const filePaths = this.resolveUploadPaths(step.value);
              const locator = page.locator(step.selector).first();
              await locator.waitFor({ state: 'attached', timeout: 10000 });

              await locator.evaluate((el) => {
                const inputEl = el as HTMLElement;
                const targetEl =
                  inputEl.offsetParent !== null
                    ? inputEl
                    : ((inputEl.closest('label') ||
                        inputEl.parentElement) as HTMLElement | null);
                if (targetEl) {
                  targetEl.scrollIntoView({ block: 'center' });
                  targetEl.dataset.playlensPrevOutline = targetEl.style.outline;
                  targetEl.style.outline = '2px solid #ef4444';
                }
              });

              try {
                await locator.setInputFiles(filePaths);
                const visualDelay = slowMo > 0 ? slowMo : 300;
                await page.waitForTimeout(visualDelay);
              } finally {
                await locator
                  .evaluate((el) => {
                    const inputEl = el as HTMLElement;
                    const targetEl =
                      inputEl.offsetParent !== null
                        ? inputEl
                        : ((inputEl.closest('label') ||
                            inputEl.parentElement) as HTMLElement | null);
                    if (targetEl) {
                      targetEl.style.outline =
                        targetEl.dataset.playlensPrevOutline ?? '';
                      delete targetEl.dataset.playlensPrevOutline;
                    }
                  })
                  .catch(() => {});
              }
            } else {
              const locator = page.locator(step.selector).first();
              await locator.scrollIntoViewIfNeeded({ timeout: 10000 });
              await locator.evaluate((el) => {
                const htmlEl = el as HTMLElement;
                htmlEl.dataset.playlensPrevOutline = htmlEl.style.outline;
                htmlEl.style.outline = '2px solid #ef4444';
              });

              switch (step.action) {
                case 'fill':
                  await locator.fill(step.value, { timeout: 10000 });
                  break;
                case 'click':
                  await locator.click({ timeout: 10000 });
                  break;
                case 'select':
                  await locator.selectOption(step.value, { timeout: 10000 });
                  break;
                case 'check':
                  await locator.check({ timeout: 10000 });
                  break;
                case 'uncheck':
                  await locator.uncheck({ timeout: 10000 });
                  break;
              }

              const visualDelay = slowMo > 0 ? slowMo : 300;
              await page.waitForTimeout(visualDelay);

              await locator
                .evaluate((el) => {
                  const htmlEl = el as HTMLElement;
                  htmlEl.style.outline =
                    htmlEl.dataset.playlensPrevOutline ?? '';
                  delete htmlEl.dataset.playlensPrevOutline;
                })
                .catch(() => {});
            }

            this.emitStep(socketId, {
              caseId: testCase.caseId,
              row: step.row,
              selector: step.selector,
              action: step.action,
              value: step.value,
              description: step.description,
              status: 'success',
            });
            recordStep(testCase, stepNo, step, 'PASS', stepStartedAtMs);
          } catch (error: unknown) {
            if (this.activeBrowsers.get(socketId) !== browser) {
              wasStopped = true;
              break;
            }
            caseErrorCount += 1;
            const message =
              error instanceof Error ? error.message : String(error);
            const screenshotBuf = await page
              .screenshot({ type: 'jpeg', quality: 65, fullPage: false })
              .catch(() => undefined);
            const screenshotBase64 = screenshotBuf
              ? screenshotBuf.toString('base64')
              : undefined;
            recordStep(
              testCase,
              stepNo,
              step,
              'FAIL',
              stepStartedAtMs,
              message,
              screenshotBase64,
            );
            if (!caseFailedStep) {
              caseFailedStep = `Step ${stepNo} (${`${step.action} ${step.selector}`.trim()})`;
              caseErrorMessage = message;
            }
            this.emitStep(socketId, {
              caseId: testCase.caseId,
              row: step.row,
              selector: step.selector,
              action: step.action,
              value: step.value,
              description: step.description,
              status: 'error',
              error: message,
            });
          }
        }

        if (wasStopped) {
          recordCase(
            testCase,
            'FAIL',
            caseStartedAtMs,
            caseFailedStep,
            caseErrorMessage
              ? `${caseErrorMessage} (stopped by user before case completed)`
              : 'Stopped by user before case completed',
          );
          break;
        }

        recordCase(
          testCase,
          caseErrorCount === 0 ? 'PASS' : 'FAIL',
          caseStartedAtMs,
          caseFailedStep,
          caseErrorMessage,
        );

        const finishedCasePayload: CaseEventPayload = {
          caseId: testCase.caseId,
          caseName: testCase.caseName,
          index: i + 1,
          total: testCases.length,
          status: caseErrorCount === 0 ? 'passed' : 'failed',
          errorCount: caseErrorCount,
        };
        this.gateway.emitToClient(
          socketId,
          'inspect:case',
          finishedCasePayload,
        );
      }

      if (
        !wasStopped &&
        (saveSessionAs?.trim() || savedSessionName) &&
        this.activeBrowsers.get(socketId) === browser
      ) {
        const finalSessionName =
          savedSessionName ?? this.sanitizeSessionName(saveSessionAs!);
        await this.saveSessionState(context, finalSessionName, emit);
        if (!savedSessionName) {
          this.emitSessionSaved(socketId, finalSessionName);
        }
      }
    } catch (error: unknown) {
      if (browser === null || this.activeBrowsers.get(socketId) === browser) {
        const message = error instanceof Error ? error.message : String(error);
        this.logger.error(`Execution error for socket ${socketId}: ${message}`);
        this.emitStep(socketId, {
          status: 'error',
          error: message,
        });
      } else {
        wasStopped = true;
      }
    } finally {
      if (cdpSession) {
        await cdpSession.send('Page.stopScreencast').catch(() => {});
      }
      if (browser && this.activeBrowsers.get(socketId) === browser) {
        this.activeBrowsers.delete(socketId);
      }
      if (browser) {
        await browser.close().catch(() => {});
      }
      if (runId) {
        this.finalizeRunReport(
          socketId,
          runId,
          targetUrl,
          runStartedAt,
          caseResults,
          stepResults,
        );
      }
      this.emitStep(socketId, {
        status: 'done',
        message: wasStopped ? 'Test stopped by user' : doneMessage,
      });
    }
  }

  // ---------- Run Report Store & Excel Export ----------

  /**
   * Mask step values that look sensitive (password-like field/selector) or that
   * equal the auto-login password, so secrets never land in RunReport / .xlsx.
   */
  private maskSensitiveValue(
    value: string,
    fieldKey: string | undefined,
    selector: string,
    loginPassword: string | undefined,
  ): string {
    if (!value) return value;
    if (loginPassword && value === loginPassword) return MASKED_VALUE;
    if (
      SENSITIVE_FIELD_REGEX.test(fieldKey ?? '') ||
      SENSITIVE_FIELD_REGEX.test(selector)
    ) {
      return MASKED_VALUE;
    }
    return value;
  }

  private redactSecret(
    text: string | undefined,
    secret: string | undefined,
  ): string | undefined {
    if (!text) return text;
    const redacted = secret ? text.split(secret).join(MASKED_VALUE) : text;
    // Strip ANSI escape sequences and XML-invalid control chars (would corrupt .xlsx),
    // then cap length well below Excel's 32,767-char cell limit.
    const cleaned = redacted
      // eslint-disable-next-line no-control-regex
      .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
      .trim();
    return cleaned.length > MAX_REPORT_ERROR_LENGTH
      ? `${cleaned.slice(0, MAX_REPORT_ERROR_LENGTH)}…`
      : cleaned;
  }

  private saveRunReport(report: RunReport): void {
    this.runReports.set(report.runId, report);
    while (this.runReports.size > this.MAX_REPORTS) {
      const oldestKey = this.runReports.keys().next().value;
      if (oldestKey === undefined) break;
      this.runReports.delete(oldestKey);
    }
  }

  private finalizeRunReport(
    socketId: string,
    runId: string,
    targetUrl: string,
    runStartedAt: Date,
    cases: CaseExecutionResult[],
    steps: StepExecutionResult[],
  ): void {
    try {
      const passedCases = cases.filter((c) => c.status === 'PASS').length;
      const failedCases = cases.length - passedCases;
      const report: RunReport = {
        runId,
        targetUrl,
        startedAt: runStartedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        totalCases: cases.length,
        passedCases,
        failedCases,
        cases,
        steps,
      };
      this.saveRunReport(report);
      this.logger.log(
        `Stored run report ${runId} (${passedCases}/${cases.length} passed)`,
      );

      const payload: RunCompletePayload = {
        runId,
        total: cases.length,
        passed: passedCases,
        failed: failedCases,
      };
      this.gateway.emitToClient(socketId, 'run:complete', payload);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to store run report ${runId}: ${message}`);
    }
  }

  async exportReportToExcel(runId: string): Promise<Buffer> {
    const report = this.runReports.get(runId);
    if (!report) {
      throw new NotFoundException(
        `Run report "${runId}" not found or has expired.`,
      );
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'PlayLens';
    workbook.created = new Date();

    const thinBorder: Partial<ExcelJS.Borders> = {
      top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
      right: { style: 'thin', color: { argb: 'FFCBD5E1' } },
    };

    const styleHeaderRow = (row: ExcelJS.Row): void => {
      row.eachCell((cell) => {
        cell.font = { bold: true, color: { argb: REPORT_HEADER_FONT } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: REPORT_HEADER_FILL },
        };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border = thinBorder;
      });
    };

    const styleStatusCell = (cell: ExcelJS.Cell, status: string): void => {
      const isPass = status === 'PASS';
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: isPass ? REPORT_PASS_FILL : REPORT_FAIL_FILL },
      };
      cell.font = {
        bold: true,
        color: { argb: isPass ? REPORT_PASS_FONT : REPORT_FAIL_FONT },
      };
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    };

    // ---- Sheet 1: Summary ----
    const summary = workbook.addWorksheet('Summary');
    summary.columns = [
      { key: 'caseId', width: 14 },
      { key: 'caseName', width: 32 },
      { key: 'status', width: 10 },
      { key: 'durationMs', width: 14 },
      { key: 'failedStep', width: 36 },
      { key: 'errorMessage', width: 60 },
      { key: 'finishedAt', width: 26 },
    ];

    const passRate =
      report.totalCases > 0
        ? ((report.passedCases / report.totalCases) * 100).toFixed(1)
        : '0.0';

    const titleRow = summary.addRow(['PlayLens Test Execution Report']);
    titleRow.font = { bold: true, size: 16 };
    summary.mergeCells(titleRow.number, 1, titleRow.number, 7);

    const metaRows: Array<[string, string]> = [
      ['Run ID', report.runId],
      ['Target URL', report.targetUrl],
      ['Started At', report.startedAt],
      ['Finished At', report.finishedAt],
      [
        'Summary',
        `Total: ${report.totalCases} | Passed: ${report.passedCases} | Failed: ${report.failedCases} | Pass Rate: ${passRate}%`,
      ],
    ];
    for (const [label, value] of metaRows) {
      const row = summary.addRow([label, value]);
      row.getCell(1).font = { bold: true };
      summary.mergeCells(row.number, 2, row.number, 7);
    }
    summary.addRow([]);

    const caseHeaderRow = summary.addRow([
      'Case ID',
      'Case Name',
      'Status',
      'Duration (ms)',
      'Failed Step',
      'Error Message',
      'Finished At',
    ]);
    styleHeaderRow(caseHeaderRow);

    for (const c of report.cases) {
      const row = summary.addRow([
        c.caseId,
        c.caseName,
        c.status,
        c.durationMs,
        c.failedStep ?? '',
        c.errorMessage ?? '',
        c.finishedAt,
      ]);
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = thinBorder;
        cell.alignment = { vertical: 'top', wrapText: true };
      });
      styleStatusCell(row.getCell(3), c.status);
    }
    summary.views = [{ state: 'frozen', ySplit: caseHeaderRow.number }];

    // ---- Sheet 2: StepDetails ----
    const details = workbook.addWorksheet('StepDetails');
    details.columns = [
      { header: 'Case ID', key: 'caseId', width: 14 },
      { header: 'Case Name', key: 'caseName', width: 28 },
      { header: 'Step #', key: 'stepNo', width: 8 },
      { header: 'Field Key', key: 'fieldKey', width: 18 },
      { header: 'Selector', key: 'selector', width: 36 },
      { header: 'Action', key: 'action', width: 14 },
      { header: 'Value', key: 'value', width: 24 },
      { header: 'Status', key: 'status', width: 10 },
      { header: 'Duration (ms)', key: 'durationMs', width: 14 },
      { header: 'Error Message', key: 'errorMessage', width: 60 },
      { header: 'Screenshot', key: 'screenshot', width: 36 },
    ];
    styleHeaderRow(details.getRow(1));
    details.views = [{ state: 'frozen', ySplit: 1 }];

    for (const s of report.steps) {
      const row = details.addRow({
        caseId: s.caseId,
        caseName: s.caseName,
        stepNo: s.stepNo,
        fieldKey: s.fieldKey,
        selector: s.selector,
        action: s.action,
        value: s.value,
        status: s.status,
        durationMs: s.durationMs,
        errorMessage: s.errorMessage ?? '',
        screenshot: s.screenshotBase64 ? '' : '-',
      });
      row.alignment = { vertical: 'middle', wrapText: true };
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = thinBorder;
        cell.alignment = { vertical: 'middle', wrapText: true };
      });
      styleStatusCell(row.getCell('status'), s.status);

      if (s.screenshotBase64) {
        row.height = 115;
        const imageId = workbook.addImage({
          base64: s.screenshotBase64,
          extension: 'jpeg',
        });
        details.addImage(imageId, {
          tl: { col: 10, row: row.number - 1 },
          br: { col: 11, row: row.number },
        });
      }
    }
    if (report.steps.length > 0) {
      details.autoFilter = {
        from: { row: 1, column: 1 },
        to: { row: 1, column: 11 },
      };
    }

    const arrayBuffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(arrayBuffer as unknown as ArrayBuffer);
  }

  private emitSessionSaved(socketId: string, sessionName: string): void {
    const payload: SessionSavedPayload = { sessionName };
    this.gateway.emitToClient(socketId, 'session:saved', payload);
  }

  private emitStep(
    socketId: string,
    payload: Omit<StepEventPayload, 'timestamp'>,
  ): void {
    const fullPayload: StepEventPayload = {
      ...payload,
      timestamp: new Date().toISOString(),
    };
    this.gateway.emitToClient(socketId, 'inspect:step', fullPayload);
  }

  private mapConsoleType(type: string): ConsoleEventType {
    switch (type) {
      case 'warning':
      case 'error':
      case 'info':
      case 'debug':
      case 'log':
        return type;
      default:
        return 'log';
    }
  }

  private normalizeAction(raw: string): TestAction {
    const normalized = raw.trim().toLowerCase() as TestAction;
    return VALID_ACTIONS.has(normalized) ? normalized : 'fill';
  }

  private isRowEmpty(row: ExcelJS.Row): boolean {
    let hasValue = false;
    row.eachCell((cell) => {
      if (this.getCellText(cell) !== '') {
        hasValue = true;
      }
    });
    return !hasValue;
  }

  private getCellText(cell: ExcelJS.Cell): string {
    const val = cell.value;
    if (val === null || val === undefined) {
      return '';
    }
    if (val instanceof Date) {
      return val.toISOString().split('T')[0];
    }
    if (typeof val === 'object') {
      if ('richText' in val && Array.isArray(val.richText)) {
        return val.richText
          .map((part) => part.text)
          .join('')
          .trim();
      }
      if ('result' in val && val.result !== undefined && val.result !== null) {
        if (val.result instanceof Date) {
          return val.result.toISOString().split('T')[0];
        }
        return String(val.result).trim();
      }
      if ('text' in val && typeof val.text === 'string') {
        return val.text.trim();
      }
    }
    return String(val).trim();
  }

  async scanFormToExcel(
    targetUrl: string,
    sessionName?: string,
    loginConfig?: LoginConfig,
    saveSessionAs?: string,
    preScanClickSelector?: string,
    scopeSelector?: string,
  ): Promise<{ buffer: Buffer; savedSessionName?: string }> {
    let loadSessionPath: string | undefined;
    if (sessionName?.trim()) {
      loadSessionPath = this.resolveSessionFilePath(sessionName);
    }
    if (saveSessionAs?.trim()) {
      this.resolveSessionFilePath(saveSessionAs);
    }

    let browser: Browser | undefined;

    try {
      browser = await chromium.launch({ headless: true });

      // รองรับการโหลด Session กรณีหน้าฟอร์มต้อง Login ก่อน
      const contextOptions: Parameters<Browser['newContext']>[0] = {
        viewport: { width: 1280, height: 720 },
        ignoreHTTPSErrors: true,
      };

      if (loadSessionPath) {
        try {
          await fs.access(loadSessionPath);
          contextOptions.storageState = loadSessionPath;
        } catch {
          this.logger.warn(
            `Requested session file not found for scan: ${this.sanitizeSessionName(sessionName!)}`,
          );
        }
      }

      const context = await browser.newContext(contextOptions);
      const page = await context.newPage();

      const noopEmit = (): void => {};
      const didLogin = await this.performLoginIfNeeded(
        page,
        targetUrl,
        loginConfig,
        noopEmit,
      );

      let savedSessionName: string | undefined;
      if (didLogin) {
        savedSessionName = this.resolveSessionNameForSave(
          targetUrl,
          saveSessionAs,
        );
        await this.saveSessionState(context, savedSessionName, noopEmit);
      }

      if (!didLogin || page.url() !== targetUrl) {
        await page.goto(targetUrl, {
          waitUntil: 'networkidle',
          timeout: 30000,
        });
      }

      const trimmedPreScanClick = preScanClickSelector?.trim() || '';
      const trimmedScope = scopeSelector?.trim() || '';

      if (trimmedPreScanClick) {
        this.logger.log(`Pre-scan clicking: ${trimmedPreScanClick}`);
        try {
          await page
            .locator(trimmedPreScanClick)
            .first()
            .click({ timeout: 10000 });
        } catch (error: unknown) {
          const message =
            error instanceof Error ? error.message : String(error);
          throw new BadRequestException(
            `ไม่สามารถคลิก Pre-Scan Click Selector (${trimmedPreScanClick}) ได้: ${message}`,
          );
        }

        await page
          .waitForLoadState('networkidle', { timeout: 5000 })
          .catch(() => {});

        if (trimmedScope) {
          try {
            await page
              .locator(trimmedScope)
              .first()
              .waitFor({ state: 'visible', timeout: 10000 });
          } catch {
            throw new BadRequestException(
              `ไม่พบ Scope Selector หรือยังไม่แสดงผล: ${trimmedScope}`,
            );
          }
        }

        await page.waitForTimeout(500);
      } else if (trimmedScope) {
        await page
          .locator(trimmedScope)
          .first()
          .waitFor({ state: 'attached', timeout: 5000 })
          .catch(() => {});
        await page.waitForTimeout(500);
      } else {
        await page.waitForTimeout(500);
      }

      // สแกน Element ฟอร์มทั้งหมดบนหน้าเว็บ (หรือจำกัดเฉพาะใน Scope Selector)
      const scanResult = await page.evaluate((scopeSel: string | null) => {
        let root: ParentNode | null = document;
        if (scopeSel) {
          try {
            root = document.querySelector(scopeSel);
          } catch {
            return {
              error: `Scope Selector ไม่ถูกต้อง: ${scopeSel}`,
              fields: [] as Array<{
                field_key: string;
                selector: string;
                action: string;
                default_value: string;
                description: string;
              }>,
            };
          }
          if (!root) {
            return {
              error: `ไม่พบ Scope Selector: ${scopeSel}`,
              fields: [] as Array<{
                field_key: string;
                selector: string;
                action: string;
                default_value: string;
                description: string;
              }>,
            };
          }
        }

        const elements = root.querySelectorAll<HTMLElement>(
          'input:not([type="hidden"]):not([disabled]), input.flatpickr-input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button[type="submit"]:not([disabled]), input[type="submit"]:not([disabled])',
        );

        const usedKeys = new Set<string>();
        const results: Array<{
          field_key: string;
          selector: string;
          action: string;
          default_value: string;
          description: string;
        }> = [];

        elements.forEach((el) => {
          const tag = el.tagName.toLowerCase();
          const type = (el.getAttribute('type') || '').toLowerCase();
          const id = el.id?.trim();
          const name = el.getAttribute('name')?.trim();
          const testId = el.getAttribute('data-testid')?.trim();
          const placeholder = el.getAttribute('placeholder')?.trim();
          const val = (el as HTMLInputElement).value?.trim();

          // ข้าม Flatpickr altInput ที่ซ้ำกับ input หลัก
          if (
            tag === 'input' &&
            el.classList.contains('flatpickr-input') &&
            !id &&
            !name &&
            el.previousElementSibling?.classList.contains('flatpickr-input')
          ) {
            return;
          }

          // เลือก Selector ตามลำดับความเสถียร
          let selector = '';
          if (testId) selector = `[data-testid="${testId}"]`;
          else if (id) selector = `#${id}`;
          else if (name && type === 'radio' && val)
            selector = `input[name="${name}"][value="${val}"]`;
          else if (name) selector = `${tag}[name="${name}"]`;
          else if (placeholder)
            selector = `${tag}[placeholder="${placeholder}"]`;
          else if (tag === 'button' && el.innerText.trim()) {
            selector = `button:has-text("${el.innerText.trim().replace(/"/g, '\\"')}")`;
          } else {
            return; // ข้าม element ที่ไม่มี attribute อ้างอิง
          }

          // กำหนด Action อัตโนมัติ (รองรับ Select2 และ Flatpickr)
          let action = 'fill';
          if (tag === 'select') {
            const isSelect2 =
              el.classList.contains('select2-hidden-accessible') ||
              Boolean(
                el.nextElementSibling?.classList.contains('select2-container'),
              );
            action = isSelect2 ? 'select2' : 'select';
          } else if (type === 'file') {
            action = 'upload';
          } else if (
            tag === 'input' &&
            (el.classList.contains('flatpickr-input') ||
              Boolean((el as unknown as { _flatpickr?: unknown })._flatpickr))
          ) {
            action = 'flatpickr';
          } else if (type === 'checkbox') {
            action = 'check';
          } else if (type === 'radio' || type === 'submit' || tag === 'button') {
            action = 'click';
          }

          // หาคำอธิบายจาก <label> หรือ placeholder
          const labelEl =
            (id
              ? document.querySelector(`label[for="${CSS.escape(id)}"]`)
              : null) || el.closest('label');
          const description =
            labelEl?.textContent?.trim() ||
            placeholder ||
            el.innerText?.trim() ||
            name ||
            id ||
            '';

          // สร้าง field_key เฉพาะช่องที่ต้องรับค่า (ไม่สร้างให้ปุ่มกด)
          let fieldKey = '';
          if (action !== 'click') {
            const baseKey = (
              name ||
              id ||
              `field_${results.length + 1}`
            ).replace(/[^a-zA-Z0-9_]/g, '_');
            fieldKey = baseKey;
            let counter = 2;
            while (usedKeys.has(fieldKey)) {
              fieldKey = `${baseKey}_${counter++}`;
            }
            usedKeys.add(fieldKey);
          }

          results.push({
            field_key: fieldKey,
            selector,
            action,
            default_value: '',
            description,
          });
        });

        return { error: null as string | null, fields: results };
      }, trimmedScope || null);

      if (scanResult.error) {
        throw new BadRequestException(scanResult.error);
      }

      const scannedSteps = scanResult.fields;

      // สร้างไฟล์ Excel 2 Sheets (Steps + TestCases)
      const workbook = new ExcelJS.Workbook();

      // --- Sheet 1: Steps ---
      const stepsSheet = workbook.addWorksheet('Steps');
      stepsSheet.columns = [
        { header: 'field_key', key: 'field_key', width: 22 },
        { header: 'selector', key: 'selector', width: 35 },
        { header: 'action', key: 'action', width: 12 },
        { header: 'default_value', key: 'default_value', width: 20 },
        { header: 'description', key: 'description', width: 30 },
      ];

      if (trimmedPreScanClick) {
        stepsSheet.addRow({
          field_key: '',
          selector: trimmedPreScanClick,
          action: 'click',
          default_value: '',
          description: 'Pre-Scan: เปิด Modal / แสดงฟอร์ม',
        });
        stepsSheet.addRow({
          field_key: '',
          selector: '',
          action: 'wait',
          default_value: '500',
          description: 'รอ Modal และ Widget โหลดเสร็จ',
        });
      }

      scannedSteps.forEach((step) => stepsSheet.addRow(step));

      // --- Sheet 2: TestCases ---
      const casesSheet = workbook.addWorksheet('TestCases');
      const fieldKeys = scannedSteps.map((s) => s.field_key).filter(Boolean);
      const caseHeaders = ['case_id', 'case_name', 'enabled', ...fieldKeys];

      casesSheet.addRow(caseHeaders);
      casesSheet.addRow([
        'TC01',
        'Sample Case 1',
        'Y',
        ...fieldKeys.map(() => ''),
      ]);

      // ทำหัวตารางตัวหนาทั้ง 2 Sheet
      [stepsSheet, casesSheet].forEach((sheet) => {
        sheet.getRow(1).font = { bold: true };
      });

      const rawBuffer = await workbook.xlsx.writeBuffer();
      const buffer = Buffer.isBuffer(rawBuffer)
        ? rawBuffer
        : Buffer.from(rawBuffer as unknown as ArrayBuffer);
      return { buffer, savedSessionName };
    } finally {
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  }
}
