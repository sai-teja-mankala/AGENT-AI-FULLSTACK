import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { QuestionType } from '../../database/enums';

export class LearningObjectiveInputDto {
  @ApiPropertyOptional({ example: 'lo-1' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  uuid?: string;

  @ApiProperty({
    example: 'Explain how photosynthesis converts light energy into chemical energy',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(2000)
  text: string;
}

export class ResearchConfigDto {
  @ApiPropertyOptional({ example: 'Qwen/Qwen3.8-Flash' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  generationModel?: string;

  @ApiPropertyOptional({ example: 'Qwen/Qwen3.8-Flash' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  validationModel?: string;
}

export class CreateAssessmentDto {
  @ApiProperty({ example: 'Biology Unit 2: Photosynthesis' })
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  title: string;

  @ApiPropertyOptional({
    example: 'Formative assessment covering chloroplast reactions',
  })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string;

  @ApiPropertyOptional({ example: 'user-123' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  ownerId?: string;

  @ApiPropertyOptional({ example: 30, minimum: 1, maximum: 600 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(600)
  durationMinutes?: number;

  @ApiPropertyOptional({ example: 1, minimum: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  version?: number;

  @ApiProperty({
    example:
      'Photosynthesis is the process by which plants use sunlight, water and carbon dioxide to produce glucose and oxygen.',
  })
  @IsString()
  @MinLength(10)
  @MaxLength(100000)
  sourceText: string;

  @ApiProperty({ type: [LearningObjectiveInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(25)
  @Transform(({ value }) =>
    Array.isArray(value)
      ? value.map((item) => {
          if (typeof item === 'string') return { text: item };
          if (
            item &&
            typeof item === 'object' &&
            !item.text &&
            item.description
          ) {
            return { ...item, text: item.description };
          }
          return item;
        })
      : value,
  )
  @ValidateNested({ each: true })
  @Type(() => LearningObjectiveInputDto)
  learningObjectives: LearningObjectiveInputDto[];

  @ApiProperty({
    enum: QuestionType,
    isArray: true,
    example: [QuestionType.MULTIPLE_CHOICE],
  })
  @IsArray()
  @ArrayMinSize(1)
  @IsEnum(QuestionType, { each: true })
  questionTypes: QuestionType[];

  @ApiProperty({ example: ['Beginner', 'Intermediate'] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsString({ each: true })
  difficultyLevels: string[];

  @ApiProperty({ example: 2, minimum: 1, maximum: 20 })
  @IsInt()
  @Min(1)
  @Max(20)
  numberOfQuestions: number;

  @ApiPropertyOptional({ example: 'en-US', default: 'en-US' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  locale?: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  numCorrectOptions?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(5)
  numIncorrectOptions?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  qualityRubric?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  qualityThreshold?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  relevancyThreshold?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  ksPrioritizeEnabled?: boolean;

  @ApiPropertyOptional({ type: ResearchConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ResearchConfigDto)
  research?: ResearchConfigDto;

  @ApiPropertyOptional({
    default: false,
    description:
      'If true, immediately enqueues a generation job in the same transaction',
  })
  @IsOptional()
  @IsBoolean()
  autoGenerate?: boolean;
}
