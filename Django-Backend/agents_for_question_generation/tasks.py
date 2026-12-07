"""Celery tasks for executing question-generation jobs and publishing results via Celery/Kombu."""

from __future__ import annotations

import logging
import os
from typing import Any, Dict, Optional

import requests
from billiard.exceptions import SoftTimeLimitExceeded, TimeLimitExceeded
from celery import shared_task

from .agents.cancellation import clear_cancellation_cache
from .agents.langgraph_pipeline import PipelineCancelled
from .agents.openai_agent import OpenAIQuestionAgent, QuestionGenerationError
from .messaging import publish_result_event

logger = logging.getLogger(__name__)


def _check_job_status_with_nest(job_id: str) -> Optional[Dict[str, Any]]:
    """Read-only pre-flight check against NestJS before starting LangGraph."""
    base_url = (os.getenv("NEST_INTERNAL_URL") or "").strip().rstrip("/")
    if not base_url:
        return None

    token = (os.getenv("INTERNAL_API_SECRET") or "").strip()
    headers = {}
    if token:
        headers["x-internal-token"] = token

    resp = requests.get(
        f"{base_url}/internal/jobs/{job_id}/status",
        headers=headers,
        timeout=5.0,
    )
    if resp.status_code == 404:
        return {"isActive": False, "notFound": True}
    resp.raise_for_status()
    return resp.json()


def _emit_result(
    job_id: str,
    payload: Dict[str, Any],
    *,
    message_type: str = "generation.result",
) -> None:
    from config.celery import app as celery_app

    publish_result_event(celery_app, job_id, payload, message_type=message_type)


@shared_task(
    bind=True,
    name="agents_for_question_generation.generate_questions_task",
    max_retries=3,
)
def generate_questions_task(self, envelope: Dict[str, Any]) -> Dict[str, Any]:
    job_id = str(envelope.get("jobId") or "")
    if not job_id:
        raise ValueError("Task envelope missing jobId")

    inner_payload = envelope.get("payload") or {}
    pipeline_input = dict(inner_payload.get("pipelineInput") or inner_payload)
    assessment_id = inner_payload.get("assessmentId") or pipeline_input.get("assessment_container_id")
    if assessment_id:
        pipeline_input["assessment_container_id"] = str(assessment_id)
    pipeline_input["task_id"] = job_id

    try:
        status_res = _check_job_status_with_nest(job_id)
    except requests.RequestException as exc:
        logger.warning(
            "TASK %s: NestJS status check failed (%s); retrying before running LLM",
            job_id,
            exc,
        )
        raise self.retry(exc=exc, countdown=15)

    if status_res is not None:
        if status_res.get("notFound"):
            logger.warning("TASK %s: job not found in NestJS; skipping", job_id)
            return {"jobId": job_id, "status": "SKIPPED_NOT_FOUND"}
        if status_res.get("hasResult") or status_res.get("status") == "COMPLETED":
            logger.info("TASK %s: result already generated; skipping duplicate execution", job_id)
            return {"jobId": job_id, "status": "SKIPPED_ALREADY_COMPLETED"}
        if status_res.get("isCancelled") or status_res.get("status") == "CANCELLED":
            logger.info("TASK %s: job is cancelled; skipping execution", job_id)
            return {"jobId": job_id, "status": "SKIPPED_CANCELLED"}
        if status_res.get("status") == "FAILED" or status_res.get("isActive") is False:
            logger.info(
                "TASK %s: job is inactive (status=%s); skipping execution",
                job_id,
                status_res.get("status"),
            )
            return {"jobId": job_id, "status": "SKIPPED_INACTIVE"}

    try:
        _emit_result(job_id, {"status": "RUNNING"})
    except Exception as exc:
        logger.warning("TASK %s: failed to publish RUNNING event (%s)", job_id, exc)

    clear_cancellation_cache(job_id)
    try:
        output = OpenAIQuestionAgent().generate_questions(pipeline_input)
        total_questions = sum(len(lo.get("questions", [])) for lo in (output or []))
        pipeline_stats = (
            output[0].get("pipeline_stats")
            if output and isinstance(output[0], dict)
            else None
        )
        pipeline_errors = (
            output[0].get("pipeline_errors")
            if output and isinstance(output[0], dict)
            else None
        )

        if total_questions == 0:
            reason = "No questions passed pipeline quality checks"
            if pipeline_errors:
                reason = f"{reason}: {pipeline_errors}"
            _emit_result(
                job_id,
                {
                    "status": "FAILED",
                    "errorReason": reason,
                    "pipelineStats": pipeline_stats,
                    "pipelineErrors": pipeline_errors,
                },
            )
            return {"jobId": job_id, "status": "FAILED", "errorReason": reason}

        _emit_result(
            job_id,
            {
                "status": "COMPLETED",
                "output": output,
                "pipelineStats": pipeline_stats,
                "pipelineErrors": pipeline_errors,
            },
        )
        return {"jobId": job_id, "status": "COMPLETED", "questionsGenerated": total_questions}

    except PipelineCancelled:
        logger.info("TASK %s: aborted due to job cancellation", job_id)
        _emit_result(
            job_id,
            {"status": "CANCELLED", "errorReason": "Job cancelled during generation"},
        )
        return {"jobId": job_id, "status": "CANCELLED"}

    except (SoftTimeLimitExceeded, TimeLimitExceeded) as exc:
        reason = f"Question generation timed out: {exc}"
        logger.error("TASK %s: %s", job_id, reason)
        _emit_result(job_id, {"status": "FAILED", "errorReason": reason})
        return {"jobId": job_id, "status": "FAILED", "errorReason": reason}

    except (QuestionGenerationError, Exception) as exc:
        reason = str(exc)
        logger.exception("TASK %s: failed: %s", job_id, reason)
        _emit_result(job_id, {"status": "FAILED", "errorReason": reason})
        return {"jobId": job_id, "status": "FAILED", "errorReason": reason}

    finally:
        clear_cancellation_cache(job_id)
