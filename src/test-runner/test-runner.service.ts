import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import { existsSync, promises as fs } from 'fs';
import type {} from 'multer';
import { basename, join, resolve, sep } from 'path';
import {
  Browser,
  BrowserContextOptions,
  CDPSession,
  chromium,
} from 'playwright';
import {
  CaseEventPayload,
  ConsoleEventPayload,
  ConsoleEventType,
  LiveFramePayload,
  NetworkEventPayload,
  SessionInfo,
  StepEventPayload,
  TestAction,
  TestCase,
  TestStep,
  UploadFileInfo,
} from './interfaces/test-runner.interface';
import { TestRunnerGateway } from './test-runner.gateway';

const VALID_SESSION_NAME_REGEX = /^[a-zA-Z0-9_-]+$/;
const MAX_NETWORK_BODY_LENGTH = 5000;
const TRACKED_RESOURCE_TYPES = new Set(['xhr', 'fetch', 'document']);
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
    return Buffer.from(arrayBuffer);
  }

  async parseExcel(buffer: Buffer): Promise<TestCase[]> {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ExcelJS.Buffer);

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

      if (!selector && action !== 'wait') {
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

      if (!selector && action !== 'wait') {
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

  async executeTest(
    targetUrl: string,
    fileBuffer: Buffer,
    socketId: string,
    slowMo = 0,
    sessionName?: string,
    saveSessionAs?: string,
  ): Promise<void> {
    if (this.activeBrowsers.has(socketId)) {
      await this.stopTest(socketId, false);
    }

    let loadSessionPath: string | undefined;
    let saveSessionPath: string | undefined;

    try {
      if (sessionName?.trim()) {
        loadSessionPath = this.resolveSessionFilePath(sessionName);
      }
      if (saveSessionAs?.trim()) {
        saveSessionPath = this.resolveSessionFilePath(saveSessionAs);
      }
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.emitStep(socketId, {
        status: 'error',
        error: message,
        message,
      });
      this.emitStep(socketId, {
        status: 'done',
        message: 'Test aborted due to invalid session name',
      });
      return;
    }

    let testCases: TestCase[];
    try {
      testCases = await this.parseExcel(fileBuffer);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Failed to parse Excel file: ${message}`);
      this.emitStep(socketId, {
        status: 'error',
        error: `Failed to parse Excel file: ${message}`,
      });
      this.emitStep(socketId, {
        status: 'done',
        message: 'Test aborted due to Excel parse error',
      });
      return;
    }

    if (testCases.length === 0) {
      this.emitStep(socketId, {
        status: 'error',
        error: 'No enabled test cases or valid steps found in Excel file.',
      });
      this.emitStep(socketId, {
        status: 'done',
        message: 'No test cases to execute',
      });
      return;
    }

    let browser: Browser | null = null;
    let cdpSession: CDPSession | null = null;
    let wasStopped = false;
    let networkCounter = 0;

    try {
      browser = await chromium.launch({
        headless: true,
        slowMo: Number.isFinite(slowMo) && slowMo > 0 ? slowMo : 0,
      });
      this.activeBrowsers.set(socketId, browser);
      this.logger.log(
        `Launched Chromium for socket ${socketId} (${testCases.length} case(s))`,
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

        try {
          await page.goto(targetUrl, {
            waitUntil: 'networkidle',
            timeout: 30000,
          });
        } catch (error: unknown) {
          if (this.activeBrowsers.get(socketId) !== browser) {
            wasStopped = true;
            break;
          }
          caseErrorCount += 1;
          const message =
            error instanceof Error ? error.message : String(error);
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

        for (const step of testCase.steps) {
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

          try {
            if (step.action === 'wait') {
              const duration = Number(step.value) || 1000;
              await page.waitForTimeout(duration);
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
          } catch (error: unknown) {
            if (this.activeBrowsers.get(socketId) !== browser) {
              wasStopped = true;
              break;
            }
            caseErrorCount += 1;
            const message =
              error instanceof Error ? error.message : String(error);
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
          break;
        }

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
        saveSessionPath &&
        this.activeBrowsers.get(socketId) === browser
      ) {
        await fs.mkdir(this.sessionsDir, { recursive: true });
        await context.storageState({ path: saveSessionPath });
        this.logger.log(
          `Saved browser session for socket ${socketId}: ${this.sanitizeSessionName(saveSessionAs!)}`,
        );
      }
    } catch (error: unknown) {
      if (this.activeBrowsers.get(socketId) === browser) {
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
      this.emitStep(socketId, {
        status: 'done',
        message: wasStopped
          ? 'Test stopped by user'
          : 'Test execution finished',
      });
    }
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
  ): Promise<Buffer> {
    let browser: Browser | undefined;

    try {
      browser = await chromium.launch({ headless: true });

      // รองรับการโหลด Session กรณีหน้าฟอร์มต้อง Login ก่อน
      const contextOptions: Parameters<Browser['newContext']>[0] = {
        viewport: { width: 1280, height: 720 },
        ignoreHTTPSErrors: true,
      };

      if (sessionName?.trim()) {
        const sessionPath = this.resolveSessionFilePath(sessionName);
        try {
          await fs.access(sessionPath);
          contextOptions.storageState = sessionPath;
        } catch {
          this.logger.warn(
            `Requested session file not found for scan: ${this.sanitizeSessionName(sessionName)}`,
          );
        }
      }

      const context = await browser.newContext(contextOptions);
      const page = await context.newPage();

      await page.goto(targetUrl, { waitUntil: 'networkidle', timeout: 30000 });

      // สแกน Element ฟอร์มทั้งหมดบนหน้าเว็บ
      const scannedSteps = await page.evaluate(() => {
        const elements = document.querySelectorAll<HTMLElement>(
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

        return results;
      });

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

      const buffer = await workbook.xlsx.writeBuffer();
      return Buffer.from(buffer);
    } finally {
      if (browser) {
        await browser.close().catch(() => {});
      }
    }
  }
}
