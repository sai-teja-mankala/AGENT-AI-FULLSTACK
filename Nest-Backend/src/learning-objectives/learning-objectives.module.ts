import { Module } from '@nestjs/common';
import { FewShotRegeneratorService } from './few-shot-regenerator.service';
import { LearningObjectivesController } from './learning-objectives.controller';
import { LearningObjectivesService } from './learning-objectives.service';

@Module({
  controllers: [LearningObjectivesController],
  providers: [LearningObjectivesService, FewShotRegeneratorService],
  exports: [LearningObjectivesService, FewShotRegeneratorService],
})
export class LearningObjectivesModule {}
