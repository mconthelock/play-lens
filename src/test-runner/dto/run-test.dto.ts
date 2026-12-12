export class RunTestDto {
  targetUrl: string;
  socketId: string;
  slowMo?: string;
  sessionName?: string;
  saveSessionAs?: string;
}

export class StopTestDto {
  socketId: string;
}

export class ScanFormDto {
  targetUrl: string;
  sessionName?: string;
}
