import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Ctx, EventPattern, Payload, RmqContext } from '@nestjs/microservices';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../common/decorators/roles.decorator';
import { PaginationPipe, PaginationQuery } from '../common/pipes/pagination.pipe';
import {
  GenerationJobsService,
  GenerationResultEventData,
} from './generation-jobs.service';

@ApiTags('Generation Jobs')
@ApiHeader({
  name: 'x-user-role',
  required: false,
  description: 'Role header for RBAC (ADMIN | AUTHOR | REVIEWER | VIEWER)',
})
@Controller('jobs')
export class GenerationJobsController {
  constructor(private readonly generationJobsService: GenerationJobsService) {}

  @Get()
  @Roles(Role.VIEWER, Role.REVIEWER, Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary: 'List all question generation jobs and results (paginated)',
  })
  async listJobs(@Query(PaginationPipe) query: PaginationQuery) {
    return this.generationJobsService.listJobsAndResults(
      query.page,
      query.limit,
      query.assessmentId,
    );
  }

  @Get('results')
  @Roles(Role.VIEWER, Role.REVIEWER, Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary: 'Get all persisted question generation results from PostgreSQL',
  })
  async getAllResults(@Query(PaginationPipe) query: PaginationQuery) {
    return this.generationJobsService.listJobsAndResults(
      query.page,
      query.limit,
      query.assessmentId,
    );
  }

  @Get(':id')
  @Roles(Role.VIEWER, Role.REVIEWER, Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary: 'Get status and generated questions for a specific job',
  })
  async getJobById(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.generationJobsService.getJobById(id);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.AUTHOR, Role.ADMIN)
  @ApiOperation({ summary: 'Cancel an active generation job' })
  async cancelJob(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.generationJobsService.cancelJob(id);
  }

  @EventPattern('generation.result')
  async onGenerationResult(
    @Payload() data: GenerationResultEventData,
    @Ctx() context: RmqContext,
  ): Promise<void> {
    await this.generationJobsService.handleResultEvent(data, context);
  }
}
