"""Unit tests for native Celery queue topology, Kombu publishing, and cancellation hook."""

from unittest.mock import MagicMock, patch

from django.test import SimpleTestCase

from agents_for_question_generation.agents import cancellation
from agents_for_question_generation.messaging import (
    DeadLetterTopologyStep,
    build_kombu_entities,
    publish_result_event,
)
from agents_for_question_generation.tasks import generate_questions_task
from config.celery import app as celery_app


class CancellationHookTests(SimpleTestCase):
    def setUp(self):
        cancellation.clear_cancellation_cache()

    def test_returns_false_when_nest_internal_url_unset(self):
        with patch.dict("os.environ", {"NEST_INTERNAL_URL": ""}, clear=False):
            self.assertFalse(cancellation.is_job_cancelled("job-123"))

    def test_returns_true_when_nest_reports_cancelled_and_caches_briefly(self):
        resp = MagicMock()
        resp.status_code = 200
        resp.json.return_value = {"status": "CANCELLED", "isCancelled": True, "hasResult": False}

        with patch.dict(
            "os.environ",
            {
                "NEST_INTERNAL_URL": "http://localhost:3001",
                "INTERNAL_API_SECRET": "secret",
                "CANCELLATION_CHECK_INTERVAL_SEC": "60",
            },
            clear=False,
        ), patch("agents_for_question_generation.agents.cancellation.requests.get", return_value=resp) as get_mock:
            self.assertTrue(cancellation.is_job_cancelled("job-1"))
            self.assertTrue(cancellation.is_job_cancelled("job-1"))
            get_mock.assert_called_once()

    def test_fails_open_when_nest_is_unreachable_mid_pipeline(self):
        with patch.dict(
            "os.environ",
            {"NEST_INTERNAL_URL": "http://localhost:3001", "CANCELLATION_CHECK_INTERVAL_SEC": "0"},
            clear=False,
        ), patch(
            "agents_for_question_generation.agents.cancellation.requests.get",
            side_effect=RuntimeError("connection refused"),
        ):
            self.assertFalse(cancellation.is_job_cancelled("job-2"))


class CeleryConsumerAndTaskTests(SimpleTestCase):
    def test_native_celery_queue_and_dlq_topology_without_extra_hop(self):
        _, _, task_queue, _, _, _ = build_kombu_entities()
        self.assertEqual(celery_app.conf.task_default_queue, task_queue.name)
        self.assertEqual(
            celery_app.conf.task_routes[
                "agents_for_question_generation.generate_questions_task"
            ]["queue"],
            "agent-question-generation-task-queue",
        )
        self.assertEqual(
            task_queue.queue_arguments["x-dead-letter-exchange"],
            "question-generation.dlx",
        )

        step = DeadLetterTopologyStep(parent=MagicMock())
        channel = MagicMock()
        self.assertEqual(step.get_consumers(channel), [])

    def test_publish_result_event_uses_celery_producer_pool(self):
        producer = MagicMock()
        ctx_mgr = MagicMock()
        ctx_mgr.__enter__.return_value = producer
        ctx_mgr.__exit__.return_value = False
        mock_app = MagicMock()
        mock_app.producer_or_acquire.return_value = ctx_mgr

        publish_result_event(mock_app, "job-9", {"status": "COMPLETED", "output": []})
        mock_app.producer_or_acquire.assert_called_once_with(block=True)
        producer.publish.assert_called_once()
        published_wire = producer.publish.call_args.args[0]
        self.assertEqual(published_wire["pattern"], "generation.result")
        self.assertEqual(published_wire["data"]["jobId"], "job-9")
        self.assertEqual(producer.publish.call_args.kwargs["delivery_mode"], 2)

    def test_task_skips_llm_when_result_already_exists(self):
        envelope = {
            "jobId": "11111111-1111-4111-8111-111111111111",
            "messageId": "22222222-2222-4222-8222-222222222222",
            "payload": {"assessmentId": "a-1", "pipelineInput": {"learningObjectives": ["LO1"]}},
        }
        with patch(
            "agents_for_question_generation.tasks._check_job_status_with_nest",
            return_value={"status": "COMPLETED", "isActive": False, "isCancelled": False, "hasResult": True},
        ), patch("agents_for_question_generation.tasks.OpenAIQuestionAgent") as agent_cls:
            res = generate_questions_task.run(envelope)
            self.assertEqual(res["status"], "SKIPPED_ALREADY_COMPLETED")
            agent_cls.assert_not_called()

    def test_task_publishes_completed_output(self):
        envelope = {
            "jobId": "11111111-1111-4111-8111-111111111111",
            "messageId": "22222222-2222-4222-8222-222222222222",
            "payload": {"assessmentId": "a-1", "pipelineInput": {"learningObjectives": ["LO1"]}},
        }
        fake_output = [
            {
                "LearningObjective": "LO1",
                "LevelOfQuiz": "Beginner",
                "questions": [{"id": "q-1", "questionText": "Q?", "answer": []}],
                "pipeline_stats": {"stem_validation_attempts": 0},
            }
        ]
        agent_instance = MagicMock()
        agent_instance.generate_questions.return_value = fake_output

        with patch(
            "agents_for_question_generation.tasks._check_job_status_with_nest",
            return_value={"status": "QUEUED", "isActive": True, "isCancelled": False, "hasResult": False},
        ), patch(
            "agents_for_question_generation.tasks.OpenAIQuestionAgent",
            return_value=agent_instance,
        ), patch("agents_for_question_generation.tasks._emit_result") as pub_mock:
            res = generate_questions_task.run(envelope)
            self.assertEqual(res["status"], "COMPLETED")
            self.assertEqual(res["questionsGenerated"], 1)
            self.assertEqual(pub_mock.call_count, 2)
            self.assertEqual(pub_mock.call_args_list[0].args[1]["status"], "RUNNING")
            self.assertEqual(pub_mock.call_args_list[1].args[1]["status"], "COMPLETED")
