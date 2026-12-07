import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Role, Roles } from '../common/decorators/roles.decorator';
import { RegenerateQuestionDto } from './dto/learning-objectives.dto';
import { LearningObjectivesService } from './learning-objectives.service';

@ApiTags('Learning Objectives & Questions')
@ApiHeader({
  name: 'x-user-role',
  required: false,
  description: 'Role header for RBAC (ADMIN | AUTHOR | REVIEWER | VIEWER)',
})
@Controller('assessments/:assessmentId/learning-objectives')
export class LearningObjectivesController {
  constructor(
    private readonly learningObjectivesService: LearningObjectivesService,
  ) {}

  @Get()
  @Roles(Role.VIEWER, Role.REVIEWER, Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get all learning objectives and their generated questions for an assessment',
  })
  async findAllByAssessment(
    @Param('assessmentId', new ParseUUIDPipe()) assessmentId: string,
  ) {
    return this.learningObjectivesService.getByAssessment(assessmentId);
  }

  @Get(':loId/questions')
  @Roles(Role.VIEWER, Role.REVIEWER, Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Get a specific learning objective and all questions under it for an assessment',
  })
  async findQuestionsByLearningObjective(
    @Param('assessmentId', new ParseUUIDPipe()) assessmentId: string,
    @Param('loId', new ParseUUIDPipe()) loId: string,
  ) {
    return this.learningObjectivesService.getLearningObjectiveQuestions(
      assessmentId,
      loId,
    );
  }

  @Post(':loId/questions/:questionId/regenerate')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.AUTHOR, Role.ADMIN)
  @ApiOperation({
    summary:
      'Regenerate an individual question (scoped by assessmentId + loId) via NestJS few-shot prompt',
  })
  async regenerateSingleQuestion(
    @Param('assessmentId', new ParseUUIDPipe()) assessmentId: string,
    @Param('loId', new ParseUUIDPipe()) loId: string,
    @Param('questionId', new ParseUUIDPipe()) questionId: string,
    @Body() dto: RegenerateQuestionDto,
  ) {
    return this.learningObjectivesService.regenerateQuestion(
      assessmentId,
      loId,
      questionId,
      dto,
    );
  }
}
