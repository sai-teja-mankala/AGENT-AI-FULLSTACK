import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../common/decorators/roles.decorator';
import { PaginationPipe, PaginationQuery } from '../common/pipes/pagination.pipe';
import { AssessmentsService } from './assessments.service';
import { CreateAssessmentDto } from './dto/create-assessment.dto';
import {
  GenerateAssessmentDto,
  RegenerateLoDto,
} from './dto/regenerate.dto';

@ApiTags('Assessments')
@ApiHeader({
  name: 'x-user-role',
  required: false,
  description: 'Role header for RBAC (ADMIN | AUTHOR | REVIEWER | VIEWER)',
})
@Controller('assessments')
export class AssessmentsController {
  constructor(private readonly assessmentsService: AssessmentsService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @Roles(Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Create an assessment with metadata and learning objectives (optionally auto-enqueues LangGraph generation)',
  })
  async create(@Body() dto: CreateAssessmentDto) {
    return this.assessmentsService.createAssessment(dto);
  }

  @Get()
  @Roles(Role.VIEWER, Role.REVIEWER, Role.AUTHOR, Role.ADMIN)
  @ApiOperation({ summary: 'List all assessments for the UI list page' })
  async findAll(@Query(PaginationPipe) query: PaginationQuery) {
    return this.assessmentsService.listAssessments(query.page, query.limit);
  }

  @Get(':id')
  @Roles(Role.VIEWER, Role.REVIEWER, Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get assessment metadata along with its learning objectives, questions, and job history',
  })
  async findOne(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.assessmentsService.getAssessmentById(id);
  }

  @Post(':id/generate')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Generate or regenerate the complete assessment via RabbitMQ + Django LangGraph pipeline',
  })
  async generateAssessment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: GenerateAssessmentDto,
  ) {
    return this.assessmentsService.triggerAssessmentGeneration(id, dto);
  }

  @Post(':id/learning-objectives/:loId/regenerate')
  @HttpCode(HttpStatus.ACCEPTED)
  @Roles(Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Regenerate all questions for a single learning objective via RabbitMQ + Django LangGraph pipeline',
  })
  async regenerateLearningObjective(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('loId', new ParseUUIDPipe()) loId: string,
    @Body() dto: RegenerateLoDto,
  ) {
    return this.assessmentsService.regenerateLearningObjective(id, loId, dto);
  }
}
