import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  UseGuards,
} from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../common/decorators/public.decorator';
import { SkipResponseTransform } from '../common/decorators/skip-response-transform.decorator';
import { InternalAuthGuard } from '../common/guards/internal-auth.guard';
import { GenerationJobsService } from './generation-jobs.service';

@ApiExcludeController()
@Public()
@SkipResponseTransform()
@UseGuards(InternalAuthGuard)
@Controller('internal/jobs')
export class InternalGenerationJobsController {
  constructor(private readonly generationJobsService: GenerationJobsService) {}

  @Get(':id/status')
  async getStatus(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.generationJobsService.getInternalJobStatus(id);
  }
}
