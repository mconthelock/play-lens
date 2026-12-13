import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Logger,
  NotFoundException,
  Param,
  Post,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import type {} from 'multer';
import { RunTestDto, ScanFormDto, StopTestDto } from './dto/run-test.dto';
import {
  LoginConfig,
  SessionInfo,
  UploadFileInfo,
} from './interfaces/test-runner.interface';
import { TestRunnerService } from './test-runner.service';

@Controller('test-runner')
export class TestRunnerController {
  private readonly logger = new Logger(TestRunnerController.name);

  constructor(private readonly testRunnerService: TestRunnerService) {}

  @Post('run')
  @UseInterceptors(FileInterceptor('excel'))
  runTest(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: RunTestDto,
  ): { status: 'started'; mode: 'test' | 'preview' } {
    const targetUrl = dto.targetUrl?.trim();
    if (!targetUrl) {
      throw new BadRequestException('targetUrl is required.');
    }

    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Unsupported protocol');
      }
    } catch {
      throw new BadRequestException(
        'targetUrl must be a valid http:// or https:// URL.',
      );
    }

    const loginUrl = dto.loginUrl?.trim();
    if (loginUrl) {
      try {
        const parsedLogin = new URL(loginUrl);
        if (
          parsedLogin.protocol !== 'http:' &&
          parsedLogin.protocol !== 'https:'
        ) {
          throw new Error('Unsupported protocol');
        }
      } catch {
        throw new BadRequestException(
          'loginUrl must be a valid http:// or https:// URL.',
        );
      }
    }

    const socketId = dto.socketId?.trim();
    if (!socketId) {
      throw new BadRequestException('socketId is required.');
    }

    const parsedSlowMo = dto.slowMo ? Number(dto.slowMo) : 0;
    const slowMo =
      Number.isFinite(parsedSlowMo) && parsedSlowMo > 0 ? parsedSlowMo : 0;

    const fileBuffer =
      file?.buffer && file.buffer.length > 0 ? file.buffer : undefined;
    const mode: 'test' | 'preview' = fileBuffer ? 'test' : 'preview';

    const loginConfig: LoginConfig | undefined =
      loginUrl || dto.username?.trim() || dto.password
        ? {
            loginUrl: loginUrl || undefined,
            username: dto.username?.trim() || undefined,
            password: dto.password || undefined,
            usernameSelector: dto.usernameSelector?.trim() || undefined,
            passwordSelector: dto.passwordSelector?.trim() || undefined,
            submitSelector: dto.submitSelector?.trim() || undefined,
          }
        : undefined;

    this.logger.log(
      `Starting ${mode} run for socket ${socketId} against ${targetUrl} (slowMo=${slowMo}ms, autoLogin=${Boolean(loginConfig?.username && loginConfig?.password)})`,
    );

    void this.testRunnerService.executeTest(
      targetUrl,
      fileBuffer,
      socketId,
      slowMo,
      dto.sessionName,
      dto.saveSessionAs,
      loginConfig,
    );

    return { status: 'started', mode };
  }

  @Post('stop')
  async stopTest(
    @Body() dto: StopTestDto,
  ): Promise<{ status: 'stopped'; stopped: boolean }> {
    const socketId = dto.socketId?.trim();
    if (!socketId) {
      throw new BadRequestException('socketId is required.');
    }

    const stopped = await this.testRunnerService.stopTest(socketId);
    return { status: 'stopped', stopped };
  }

  @Get('sample')
  @Header(
    'Content-Type',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  )
  @Header('Content-Disposition', 'attachment; filename="playlens-sample.xlsx"')
  async downloadSample(): Promise<StreamableFile> {
    const buffer = await this.testRunnerService.generateSampleWorkbook();
    return new StreamableFile(buffer);
  }

  @Get('sessions')
  async listSessions(): Promise<SessionInfo[]> {
    return this.testRunnerService.listSessions();
  }

  @Delete('sessions/:name')
  async deleteSession(
    @Param('name') name: string,
  ): Promise<{ deleted: boolean; name: string }> {
    const deleted = await this.testRunnerService.deleteSession(name);
    if (!deleted) {
      throw new NotFoundException(`Session "${name}" not found.`);
    }
    return { deleted: true, name };
  }

  @Get('uploads')
  async listUploads(): Promise<UploadFileInfo[]> {
    return this.testRunnerService.listUploads();
  }

  @Post('uploads')
  @UseInterceptors(FileInterceptor('file'))
  async uploadAsset(
    @UploadedFile() file: Express.Multer.File | undefined,
  ): Promise<UploadFileInfo> {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('A file is required.');
    }
    return this.testRunnerService.saveUpload(file);
  }

  @Delete('uploads/:name')
  async deleteUpload(
    @Param('name') name: string,
  ): Promise<{ deleted: boolean }> {
    const deleted = await this.testRunnerService.deleteUpload(name);
    if (!deleted) {
      throw new NotFoundException(`Upload file "${name}" not found.`);
    }
    return { deleted: true };
  }

  @Post('scan')
  async scanForm(
    @Body() dto: ScanFormDto,
    @Res() res: Response,
  ): Promise<void> {
    const targetUrl = dto.targetUrl?.trim();
    if (!targetUrl) {
      throw new BadRequestException('targetUrl is required.');
    }

    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('Unsupported protocol');
      }
    } catch {
      throw new BadRequestException(
        'targetUrl must be a valid http:// or https:// URL.',
      );
    }

    const loginUrl = dto.loginUrl?.trim();
    if (loginUrl) {
      try {
        const parsedLogin = new URL(loginUrl);
        if (
          parsedLogin.protocol !== 'http:' &&
          parsedLogin.protocol !== 'https:'
        ) {
          throw new Error('Unsupported protocol');
        }
      } catch {
        throw new BadRequestException(
          'loginUrl must be a valid http:// or https:// URL.',
        );
      }
    }

    const loginConfig: LoginConfig | undefined =
      loginUrl || dto.username?.trim() || dto.password
        ? {
            loginUrl: loginUrl || undefined,
            username: dto.username?.trim() || undefined,
            password: dto.password || undefined,
            usernameSelector: dto.usernameSelector?.trim() || undefined,
            passwordSelector: dto.passwordSelector?.trim() || undefined,
            submitSelector: dto.submitSelector?.trim() || undefined,
          }
        : undefined;

    const preScanClickSelector = dto.preScanClickSelector?.trim() || undefined;
    const scopeSelector = dto.scopeSelector?.trim() || undefined;

    this.logger.log(
      `Scanning form elements at ${targetUrl} (autoLogin=${Boolean(loginConfig?.username && loginConfig?.password)}, preScanClick=${Boolean(preScanClickSelector)}, scope=${scopeSelector ?? 'full-page'})`,
    );

    const { buffer, savedSessionName } =
      await this.testRunnerService.scanFormToExcel(
        targetUrl,
        dto.sessionName,
        loginConfig,
        dto.saveSessionAs,
        preScanClickSelector,
        scopeSelector,
      );

    if (savedSessionName) {
      res.setHeader('X-PlayLens-Session', savedSessionName);
      res.setHeader('Access-Control-Expose-Headers', 'X-PlayLens-Session');
    }
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="playlens-scanned-template.xlsx"',
    );
    res.send(buffer);
  }

  @Get('export/:runId')
  async exportReport(
    @Param('runId') runId: string,
    @Res() res: Response,
  ): Promise<void> {
    const safeRunId = (runId ?? '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeRunId) {
      throw new NotFoundException('Run report not found.');
    }

    const buffer = await this.testRunnerService.exportReportToExcel(safeRunId);

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="playlens-report-${safeRunId}.xlsx"`,
    );
    res.send(buffer);
  }
}
