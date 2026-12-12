import { Module } from '@nestjs/common';
import { ServeStaticModule } from '@nestjs/serve-static';
import { join } from 'path';
import { TestRunnerModule } from './test-runner/test-runner.module';

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(process.cwd(), 'public'),
      exclude: /^\/(api|socket\.io)(\/|$)/,
    }),
    TestRunnerModule,
  ],
})
export class AppModule {}
