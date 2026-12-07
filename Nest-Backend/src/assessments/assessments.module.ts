import { Module } from '@nestjs/common';
import { GenerationJobsModule } from '../generation-jobs/generation-jobs.module';
import { LearningObjectivesModule } from '../learning-objectives/learning-objectives.module';
import { AssessmentsController } from './assessments.controller';
import { AssessmentsService } from './assessments.service';

@Module({
  imports: [GenerationJobsModule, LearningObjectivesModule],
  controllers: [AssessmentsController],
  providers: [AssessmentsService],
  exports: [AssessmentsService],
})
export class AssessmentsModule {}
