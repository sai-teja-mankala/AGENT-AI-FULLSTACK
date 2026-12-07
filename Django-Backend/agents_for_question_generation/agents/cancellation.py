"""Job cancellation and duplicate-result guard backed by Nest-Backend internal status API."""

from __future__ import annotations

import logging
import os
import threading
import time
from typing import Dict, Optional, Tuple

import requests

logger = logging.getLogger(__name__)

_CACHE_LOCK = threading.Lock()
_STATUS_CACHE: Dict[str, Tuple[float, bool]] = {}


def _get_nest_config() -> Tuple[str, str, float]:
    base_url = (os.getenv("NEST_INTERNAL_URL") or "").strip().rstrip("/")
    token = (os.getenv("INTERNAL_API_SECRET") or "").strip()
    interval = float(os.getenv("CANCELLATION_CHECK_INTERVAL_SEC", "5"))
    return base_url, token, interval


def fetch_job_status(task_id: str) -> Optional[dict]:
    """Query Nest-Backend internal job status endpoint. Returns None if unconfigured or unreachable."""
    base_url, token, _ = _get_nest_config()
    if not base_url or not task_id or task_id == "task_id_not_found":
        return None

    headers = {}
    if token:
        headers["x-internal-token"] = token

    resp = requests.get(
        f"{base_url}/internal/jobs/{task_id}/status",
        headers=headers,
        timeout=2.0,
    )
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.json()


def is_job_cancelled(task_id) -> bool:
    """Return True if Nest-Backend reports the job is cancelled or already has a result.

    Throttled per task_id to avoid hitting Nest-Backend on every fast LangGraph step.
    Fails open (returns False) if Nest-Backend is temporarily unreachable mid-pipeline.
    """
    if not task_id or task_id == "task_id_not_found":
        return False

    base_url, _, interval = _get_nest_config()
    if not base_url:
        return False

    key = str(task_id)
    now = time.monotonic()
    with _CACHE_LOCK:
        cached = _STATUS_CACHE.get(key)
        if cached and (now - cached[0]) < interval:
            return cached[1]

    try:
        data = fetch_job_status(key)
        cancelled = bool(
            data
            and (
                data.get("isCancelled")
                or data.get("status") == "CANCELLED"
                or data.get("hasResult")
            )
        )
    except Exception as exc:
        logger.warning("CANCELLATION: check failed for job %s (continuing): %s", key, exc)
        cancelled = False

    with _CACHE_LOCK:
        _STATUS_CACHE[key] = (now, cancelled)
    return cancelled


def clear_cancellation_cache(task_id: Optional[str] = None) -> None:
    with _CACHE_LOCK:
        if task_id is None:
            _STATUS_CACHE.clear()
        else:
            _STATUS_CACHE.pop(str(task_id), None)
