export type TestAction =
  | 'fill'
  | 'click'
  | 'select'
  | 'select2'
  | 'select2_ajax'
  | 'flatpickr'
  | 'check'
  | 'uncheck'
  | 'wait'
  | 'upload'
  | 'assert_text'
  | 'assert_url';

export interface TestStep {
  row: number;
  fieldKey?: string;
  selector: string;
  action: TestAction;
  value: string;
  description: string;
}

export interface TestCase {
  caseId: string;
  caseName: string;
  steps: TestStep[];
}

export type CaseStatus = 'running' | 'passed' | 'failed' | 'skipped';

export interface CaseEventPayload {
  caseId: string;
  caseName: string;
  index: number;
  total: number;
  status: CaseStatus;
  errorCount?: number;
}

export interface LoginConfig {
  loginUrl?: string;
  username?: string;
  password?: string;
  usernameSelector?: string;
  passwordSelector?: string;
  submitSelector?: string;
}

export type StepStatus =
  | 'running'
  | 'success'
  | 'error'
  | 'skipped'
  | 'stopped'
  | 'done'
  | 'info';

export interface StepEventPayload {
  caseId?: string;
  row?: number;
  selector?: string;
  action?: TestAction | string;
  value?: string;
  description?: string;
  status: StepStatus;
  error?: string;
  message?: string;
  timestamp: string;
}

export interface LiveFramePayload {
  image: string;
  timestamp: string;
}

export interface NetworkEventPayload {
  id: string;
  timestamp: string;
  method: string;
  url: string;
  resourceType: string;
  status: number;
  statusText: string;
  requestPayload?: string | null;
  responseBody?: string | null;
  truncated?: boolean;
}

export type ConsoleEventType =
  | 'log'
  | 'info'
  | 'warning'
  | 'error'
  | 'debug'
  | 'pageerror';

export interface ConsoleEventPayload {
  type: ConsoleEventType;
  text: string;
  timestamp: string;
  location?: string;
}

export interface SessionInfo {
  name: string;
  updatedAt: string;
  sizeBytes?: number;
}

export interface UploadFileInfo {
  name: string;
  size: number;
  updatedAt: string;
}

export type TestRunnerEvent =
  | 'live:frame'
  | 'inspect:case'
  | 'inspect:step'
  | 'inspect:network'
  | 'inspect:console'
  | 'session:saved'
  | 'run:complete';

export interface SessionSavedPayload {
  sessionName: string;
}

export type ExecutionResultStatus = 'PASS' | 'FAIL';

export interface StepExecutionResult {
  caseId: string;
  caseName: string;
  stepNo: number;
  fieldKey: string;
  selector: string;
  action: TestAction | string;
  value: string;
  status: ExecutionResultStatus;
  durationMs: number;
  errorMessage?: string;
  screenshotBase64?: string;
}

export interface CaseExecutionResult {
  caseId: string;
  caseName: string;
  status: ExecutionResultStatus;
  durationMs: number;
  failedStep?: string;
  errorMessage?: string;
  finishedAt: string;
}

export interface RunReport {
  runId: string;
  targetUrl: string;
  startedAt: string;
  finishedAt: string;
  totalCases: number;
  passedCases: number;
  failedCases: number;
  cases: CaseExecutionResult[];
  steps: StepExecutionResult[];
}

export interface RunCompletePayload {
  runId: string;
  total: number;
  passed: number;
  failed: number;
}
