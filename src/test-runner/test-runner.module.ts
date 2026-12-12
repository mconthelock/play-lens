import { Module } from '@nestjs/common';
import { TestRunnerController } from './test-runner.controller';
import { TestRunnerService } from './test-runner.service';
import { TestRunnerGateway } from './test-runner.gateway';

@Module({
  controllers: [TestRunnerController],
  providers: [TestRunnerService, TestRunnerGateway]
})
export class TestRunnerModule {}
