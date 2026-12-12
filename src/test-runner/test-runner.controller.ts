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
  ): { status: 'started' } {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('An Excel (.xlsx) file is required.');
    }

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

    const socketId = dto.socketId?.trim();
    if (!socketId) {
      throw new BadRequestException('socketId is required.');
    }

    const parsedSlowMo = dto.slowMo ? Number(dto.slowMo) : 0;
    const slowMo =
      Number.isFinite(parsedSlowMo) && parsedSlowMo > 0 ? parsedSlowMo : 0;

    this.logger.log(
      `Starting test run for socket ${socketId} against ${targetUrl} (slowMo=${slowMo}ms)`,
    );

    void this.testRunnerService.executeTest(
      targetUrl,
      file.buffer,
      socketId,
      slowMo,
      dto.sessionName,
      dto.saveSessionAs,
    );

    return { status: 'started' };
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

    this.logger.log(`Scanning form elements at ${targetUrl}`);

    const excelBuffer = await this.testRunnerService.scanFormToExcel(
      targetUrl,
      dto.sessionName,
    );

    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="playlens-scanned-template.xlsx"',
    );
    res.send(excelBuffer);
  }
}
