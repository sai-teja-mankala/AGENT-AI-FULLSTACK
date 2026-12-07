"""Celery/Kombu messaging topology and result publisher."""

from __future__ import annotations

import logging
import os
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Tuple

import kombu
from celery import bootsteps

logger = logging.getLogger(__name__)

SCHEMA_VERSION = 1


def get_messaging_config() -> Dict[str, Any]:
    return {
        "direct_exchange": os.getenv("RABBITMQ_DIRECT_EXCHANGE", "question-generation.direct"),
        "dlx_exchange": os.getenv("RABBITMQ_DLX_EXCHANGE", "question-generation.dlx"),
        "task_queue": os.getenv("RABBITMQ_TASK_QUEUE", "agent-question-generation-task-queue"),
        "task_routing_key": os.getenv("RABBITMQ_TASK_ROUTING_KEY", "generation.task"),
        "task_dlq": os.getenv("RABBITMQ_TASK_DLQ", "agent-question-generation-task-dlq"),
        "results_queue": os.getenv(
            "RABBITMQ_RESULTS_QUEUE", "agent-question-generation-results-queue"
        ),
        "results_routing_key": os.getenv("RABBITMQ_RESULTS_ROUTING_KEY", "generation.result"),
        "results_dlq": os.getenv(
            "RABBITMQ_RESULTS_DLQ", "agent-question-generation-results-dlq"
        ),
        "max_retries": int(os.getenv("RABBITMQ_MAX_RETRIES", "3")),
    }


def build_kombu_entities() -> Tuple[
    kombu.Exchange,
    kombu.Exchange,
    kombu.Queue,
    kombu.Queue,
    kombu.Queue,
    kombu.Queue,
]:
    cfg = get_messaging_config()
    direct_exchange = kombu.Exchange(cfg["direct_exchange"], type="direct", durable=True)
    dlx_exchange = kombu.Exchange(cfg["dlx_exchange"], type="direct", durable=True)

    task_dlq = kombu.Queue(
        cfg["task_dlq"],
        exchange=dlx_exchange,
        routing_key=cfg["task_dlq"],
        durable=True,
    )
    task_queue = kombu.Queue(
        cfg["task_queue"],
        exchange=direct_exchange,
        routing_key=cfg["task_routing_key"],
        durable=True,
        queue_arguments={
            "x-dead-letter-exchange": cfg["dlx_exchange"],
            "x-dead-letter-routing-key": cfg["task_dlq"],
        },
    )

    results_dlq = kombu.Queue(
        cfg["results_dlq"],
        exchange=dlx_exchange,
        routing_key=cfg["results_dlq"],
        durable=True,
    )
    results_queue = kombu.Queue(
        cfg["results_queue"],
        exchange=direct_exchange,
        routing_key=cfg["results_routing_key"],
        durable=True,
        queue_arguments={
            "x-dead-letter-exchange": cfg["dlx_exchange"],
            "x-dead-letter-routing-key": cfg["results_dlq"],
        },
    )
    return direct_exchange, dlx_exchange, task_queue, task_dlq, results_queue, results_dlq


def create_envelope(
    message_type: str,
    job_id: str,
    payload: Any,
    *,
    message_id: str | None = None,
) -> Dict[str, Any]:
    return {
        "messageType": message_type,
        "schemaVersion": SCHEMA_VERSION,
        "messageId": message_id or str(uuid.uuid4()),
        "jobId": str(job_id),
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "payload": payload,
    }


def publish_result_event(
    celery_app: Any,
    job_id: str,
    payload: Dict[str, Any],
    *,
    message_type: str = "generation.result",
) -> None:
    """Publish a result/status event using Celery's built-in Kombu producer pool."""
    cfg = get_messaging_config()
    direct_exchange, dlx_exchange, _, _, results_queue, results_dlq = build_kombu_entities()

    envelope = create_envelope(message_type, job_id, payload)
    wire_message = {
        "pattern": cfg["results_routing_key"],
        "data": envelope,
    }

    with celery_app.producer_or_acquire(block=True) as producer:
        producer.publish(
            wire_message,
            exchange=direct_exchange,
            routing_key=cfg["results_routing_key"],
            serializer="json",
            delivery_mode=2,
            mandatory=True,
            declare=[direct_exchange, dlx_exchange, results_dlq, results_queue],
            retry=True,
            retry_policy={
                "max_retries": 3,
                "interval_start": 0.5,
                "interval_step": 1,
                "interval_max": 3,
            },
            confirm_timeout=5.0,
            message_id=envelope["messageId"],
        )


class DeadLetterTopologyStep(bootsteps.ConsumerStep):
    """Declare DLX and DLQs on Celery's AMQP channel before consuming task_queue."""

    def get_consumers(self, channel):
        _, dlx_exchange, _, task_dlq, _, results_dlq = build_kombu_entities()
        dlx_exchange(channel).declare()
        task_dlq(channel).declare()
        results_dlq(channel).declare()
        return []
