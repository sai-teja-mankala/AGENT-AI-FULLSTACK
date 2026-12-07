import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class RegenerateQuestionDto {
  @ApiPropertyOptional({
    example:
      'Make the distractors harder and focus on light-dependent reactions',
  })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  instructions?: string;

  @ApiPropertyOptional({ example: 'Intermediate' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  difficultyLevel?: string;
}
