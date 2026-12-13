export class RunTestDto {
  targetUrl: string;
  socketId: string;
  slowMo?: string;
  sessionName?: string;
  saveSessionAs?: string;
  loginUrl?: string;
  username?: string;
  password?: string;
  usernameSelector?: string;
  passwordSelector?: string;
  submitSelector?: string;
}

export class StopTestDto {
  socketId: string;
}

export class ScanFormDto {
  targetUrl: string;
  sessionName?: string;
  saveSessionAs?: string;
  loginUrl?: string;
  username?: string;
  password?: string;
  usernameSelector?: string;
  passwordSelector?: string;
  submitSelector?: string;
  preScanClickSelector?: string;
  scopeSelector?: string;
}
