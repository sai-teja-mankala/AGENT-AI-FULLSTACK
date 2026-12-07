import { Module } from '@nestjs/common';
import { LearningObjectivesModule } from '../learning-objectives/learning-objectives.module';
import { GenerationJobsController } from './generation-jobs.controller';
import { GenerationJobsService } from './generation-jobs.service';
import { InternalGenerationJobsController } from './internal-generation-jobs.controller';

@Module({
  imports: [LearningObjectivesModule],
  controllers: [GenerationJobsController, InternalGenerationJobsController],
  providers: [GenerationJobsService],
  exports: [GenerationJobsService],
})
export class GenerationJobsModule {}
