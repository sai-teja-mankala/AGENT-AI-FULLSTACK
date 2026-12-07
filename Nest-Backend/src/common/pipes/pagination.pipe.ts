import {
  BadRequestException,
  Injectable,
  Logger,
  PipeTransform,
} from '@nestjs/common';

export interface PaginationQuery {
  page: number;
  limit: number;
  assessmentId?: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * [STEP 3 of 4 — PIPE] Runs right before the controller method.
 * Needed because TypeScript interfaces (PaginationQuery) are erased at runtime,
 * so this pipe validates and normalizes `page`, `limit`, and optional `assessmentId`.
 */
@Injectable()
export class PaginationPipe
  implements PipeTransform<Record<string, unknown>, PaginationQuery>
{
  private readonly logger = new Logger(PaginationPipe.name);

  transform(value: Record<string, unknown> = {}): PaginationQuery {
    const page = this.parseIntInRange(value.page, 'page', 1, 1, Number.MAX_SAFE_INTEGER);
    const limit = this.parseIntInRange(value.limit, 'limit', 20, 1, 100);

    const result: PaginationQuery = { page, limit };
    if (value.assessmentId !== undefined && value.assessmentId !== '') {
      const id = String(value.assessmentId).trim();
      if (!UUID_REGEX.test(id)) {
        throw new BadRequestException('Query parameter "assessmentId" must be a valid UUID');
      }
      result.assessmentId = id;
    }

    this.logger.debug(`[3/4 Pipe] Pagination normalized: page=${page}, limit=${limit}`);
    return result;
  }

  private parseIntInRange(
    raw: unknown,
    name: string,
    fallback: number,
    min: number,
    max: number,
  ): number {
    if (raw === undefined || raw === '') return fallback;
    const num = Number(raw);
    if (!Number.isInteger(num) || num < min || num > max) {
      const rangeMsg =
        max === Number.MAX_SAFE_INTEGER
          ? `a positive integer`
          : `an integer between ${min} and ${max}`;
      throw new BadRequestException(`Query parameter "${name}" must be ${rangeMsg}`);
    }
    return num;
  }
}
