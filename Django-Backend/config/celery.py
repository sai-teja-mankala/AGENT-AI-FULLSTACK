"""Celery application configuration for Django-Backend."""

from __future__ import annotations

import os
from pathlib import Path

from celery import Celery
from celery.signals import worker_process_init, worker_ready
from dotenv import load_dotenv

_BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(_BASE_DIR / ".env")

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

broker_url = (
    os.getenv("CELERY_BROKER_URL")
    or os.getenv("RABBITMQ_URL")
    or "amqp://guest:guest@localhost:5672//"
)

app = Celery("question_generation")
app.conf.update(
    broker_url=broker_url,
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    task_soft_time_limit=int(os.getenv("CELERY_TASK_SOFT_TIME_LIMIT", "300")),
    task_time_limit=int(os.getenv("CELERY_TASK_TIME_LIMIT", "360")),
    broker_connection_retry_on_startup=True,
    broker_transport_options={"confirm_publish": True},
)
app.autodiscover_tasks()

from agents_for_question_generation.messaging import (  # noqa: E402
    DeadLetterTopologyStep,
    build_kombu_entities,
    get_messaging_config,
)

_msg_cfg = get_messaging_config()
_, _, _task_queue, _, _, _ = build_kombu_entities()

app.conf.update(
    task_queues=(_task_queue,),
    task_default_queue=_msg_cfg["task_queue"],
    task_default_exchange=_msg_cfg["direct_exchange"],
    task_default_routing_key=_msg_cfg["task_routing_key"],
    task_routes={
        "agents_for_question_generation.generate_questions_task": {
            "queue": _msg_cfg["task_queue"],
            "routing_key": _msg_cfg["task_routing_key"],
        }
    },
    task_create_missing_queues=False,
)
app.steps["consumer"].add(DeadLetterTopologyStep)


@worker_process_init.connect
def _init_phoenix_on_worker_process(**_kwargs) -> None:
    from agents_for_question_generation.tracing import init_tracing

    init_tracing()


@worker_ready.connect
def _init_phoenix_on_worker_ready(**_kwargs) -> None:
    # Fallback for Windows --pool=solo / --pool=threads where worker_process_init may not fire
    from agents_for_question_generation.tracing import init_tracing

    init_tracing()
