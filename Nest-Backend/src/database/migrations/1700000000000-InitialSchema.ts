import { MigrationInterface, QueryRunner } from 'typeorm';

export class InitialSchema1700000000000 implements MigrationInterface {
  name = 'InitialSchema1700000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "assessments" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "title" character varying(255) NOT NULL,
        "description" text,
        "owner_id" character varying(255),
        "duration_minutes" integer,
        "version" integer NOT NULL DEFAULT 1,
        "source_text" text NOT NULL,
        "question_types" jsonb NOT NULL DEFAULT '["MULTIPLE_CHOICE"]',
        "difficulty_levels" jsonb NOT NULL DEFAULT '["Intermediate"]',
        "number_of_questions" integer NOT NULL DEFAULT 1,
        "locale" character varying(32) NOT NULL DEFAULT 'en-US',
        "num_correct_options" integer,
        "num_incorrect_options" integer,
        "quality_rubric" text,
        "quality_threshold" integer,
        "relevancy_threshold" integer,
        "ks_prioritize_enabled" boolean NOT NULL DEFAULT false,
        "research_config" jsonb,
        "status" character varying(32) NOT NULL DEFAULT 'DRAFT',
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_assessments_id" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "learning_objectives" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "assessment_id" uuid NOT NULL,
        "external_uuid" character varying(128),
        "text" text NOT NULL,
        "order_index" integer NOT NULL DEFAULT 0,
        "level_of_quiz" character varying(64),
        "is_uploaded" boolean NOT NULL DEFAULT false,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_learning_objectives_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_learning_objectives_assessment" FOREIGN KEY ("assessment_id")
          REFERENCES "assessments"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_learning_objectives_assessment_id" ON "learning_objectives" ("assessment_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "generation_jobs" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "assessment_id" uuid NOT NULL,
        "learning_objective_id" uuid,
        "scope" character varying(32) NOT NULL DEFAULT 'ASSESSMENT',
        "status" character varying(32) NOT NULL DEFAULT 'PENDING_PUBLISH',
        "message_id" uuid NOT NULL,
        "request_payload" jsonb NOT NULL,
        "result_payload" jsonb,
        "pipeline_stats" jsonb,
        "pipeline_errors" jsonb,
        "error_reason" text,
        "publish_attempts" integer NOT NULL DEFAULT 0,
        "next_publish_at" TIMESTAMPTZ,
        "claim_token" uuid,
        "claimed_at" TIMESTAMPTZ,
        "started_at" TIMESTAMPTZ,
        "completed_at" TIMESTAMPTZ,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_generation_jobs_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_generation_jobs_assessment" FOREIGN KEY ("assessment_id")
          REFERENCES "assessments"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_generation_jobs_learning_objective" FOREIGN KEY ("learning_objective_id")
          REFERENCES "learning_objectives"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_generation_jobs_assessment_id" ON "generation_jobs" ("assessment_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_generation_jobs_learning_objective_id" ON "generation_jobs" ("learning_objective_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_generation_jobs_status" ON "generation_jobs" ("status")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_generation_jobs_next_publish_at" ON "generation_jobs" ("next_publish_at")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "questions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "assessment_id" uuid NOT NULL,
        "learning_objective_id" uuid NOT NULL,
        "generation_job_id" uuid,
        "question_type" character varying(64) NOT NULL,
        "ai_generated_difficulty" character varying(64) NOT NULL,
        "question_text" text NOT NULL,
        "is_uploaded" boolean NOT NULL DEFAULT false,
        "order_index" integer NOT NULL DEFAULT 0,
        "regeneration_count" integer NOT NULL DEFAULT 0,
        "column_a_answers" jsonb,
        "column_b_answers" jsonb,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_questions_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_questions_assessment" FOREIGN KEY ("assessment_id")
          REFERENCES "assessments"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_questions_learning_objective" FOREIGN KEY ("learning_objective_id")
          REFERENCES "learning_objectives"("id") ON DELETE CASCADE,
        CONSTRAINT "FK_questions_generation_job" FOREIGN KEY ("generation_job_id")
          REFERENCES "generation_jobs"("id") ON DELETE SET NULL
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_questions_assessment_id" ON "questions" ("assessment_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_questions_learning_objective_id" ON "questions" ("learning_objective_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_questions_assessment_lo" ON "questions" ("assessment_id", "learning_objective_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_questions_generation_job_id" ON "questions" ("generation_job_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "question_options" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "question_id" uuid NOT NULL,
        "answer_text" text NOT NULL,
        "is_correct" boolean NOT NULL DEFAULT false,
        "explanation" text NOT NULL DEFAULT '',
        "order_index" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_question_options_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_question_options_question" FOREIGN KEY ("question_id")
          REFERENCES "questions"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_question_options_question_id" ON "question_options" ("question_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "matching_pairs" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "question_id" uuid NOT NULL,
        "term" text NOT NULL,
        "definition" text NOT NULL,
        "explanation" text NOT NULL DEFAULT '',
        "order_index" integer NOT NULL DEFAULT 0,
        CONSTRAINT "PK_matching_pairs_id" PRIMARY KEY ("id"),
        CONSTRAINT "FK_matching_pairs_question" FOREIGN KEY ("question_id")
          REFERENCES "questions"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_matching_pairs_question_id" ON "matching_pairs" ("question_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "processed_messages" (
        "message_id" uuid NOT NULL,
        "job_id" uuid NOT NULL,
        "message_type" character varying(64) NOT NULL,
        "processed_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "PK_processed_messages_message_id" PRIMARY KEY ("message_id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_processed_messages_job_id" ON "processed_messages" ("job_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "processed_messages"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "matching_pairs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "question_options"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "questions"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "generation_jobs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "learning_objectives"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "assessments"`);
  }
}
