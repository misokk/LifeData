import io
import unittest
from unittest.mock import AsyncMock, Mock, patch

import httpx

from fastapi.testclient import TestClient
from PIL import Image

from back.main import app, attempts, current_user, validate_prediction
from back.model_adapter import analyze


ANSWERS = '{"gender":"female","age_group":"19-29","itchy":true,"onset":"months"}'
USER = {"id": "11111111-1111-1111-1111-111111111111", "token": "test-token"}


def photo():
    output = io.BytesIO()
    Image.new("RGB", (64, 64), "white").save(output, format="PNG")
    return output.getvalue()


class CoreTests(unittest.TestCase):
    def setUp(self):
        attempts.clear()
        self.context = TestClient(app)
        self.client = self.context.__enter__()

    def tearDown(self):
        attempts.clear()
        app.dependency_overrides.clear()
        self.context.__exit__(None, None, None)

    def signed_in(self):
        app.dependency_overrides[current_user] = lambda: USER

    def test_front_and_health_serve_without_supabase(self):
        self.assertEqual(self.client.get("/").status_code, 200)
        self.assertEqual(self.client.get("/api/health").json(), {"status": "ok"})
        self.assertEqual(self.client.get("/image/첫페이지.png").status_code, 200)
        self.assertEqual(self.client.get("/와이어프레임.png").status_code, 404)

    def test_config_never_exposes_secret(self):
        with patch("back.main.SECRET_KEY", "do-not-expose"):
            response = self.client.get("/api/config")
        self.assertNotIn("do-not-expose", response.text)
        self.assertIn("no-store", response.headers["cache-control"])

    def test_private_endpoints_require_login(self):
        for path in ("/api/me", "/api/analyses", "/api/posts", "/api/chat-rooms", "/api/matches"):
            with self.subTest(path=path):
                self.assertEqual(self.client.get(path).status_code, 401)

    def test_six_ascii_digits_and_username_required(self):
        for pin in ("1234", "12345", "1234567", "12345a", "１２３４５６"):
            with self.subTest(pin=pin):
                self.assertEqual(self.client.post("/api/auth/login", json={"username": "tester", "password": pin}).status_code, 422)
        self.assertEqual(self.client.post("/api/auth/signup", json={"username": "a@b.c", "password": "123456"}).status_code, 422)

    def test_username_login_uses_internal_identifier(self):
        auth = AsyncMock(return_value={"access_token": "a", "refresh_token": "r", "expires_in": 3600})
        with patch("back.main.supabase", auth):
            response = self.client.post("/api/auth/login", json={"username": "SKHU_123", "password": "012345"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(auth.call_args.kwargs["data"]["password"], "012345")
        self.assertTrue(auth.call_args.kwargs["data"]["email"].startswith("skhu_123@"))

    def test_guides_preserve_attribution_and_types(self):
        response = self.client.get("/api/care-guides?disease_id=AD&age_group=19-29")
        cards = response.json()["cards"]
        self.assertEqual(len(cards), 11)
        self.assertTrue(all(card["severity"] == "unspecified" for card in cards))
        self.assertTrue(all("한국어 요약·재구성" in card["source"]["attribution"] for card in cards))
        self.assertEqual(self.client.get("/api/care-guides?disease_id=OTHER").status_code, 404)

    def test_adult_facial_guides_are_not_applied_to_children(self):
        for age in ("0-5", "6-18", "", "unknown"):
            self.assertEqual(len(self.client.get(f"/api/care-guides?disease_id=SD&age_group={age}").json()["cards"]), 3)
        cards = self.client.get("/api/care-guides?disease_id=SD&age_group=19-29").json()["cards"]
        self.assertEqual(len(cards), 9)
        self.assertEqual(cards[-1]["source"]["license"], "CC BY-NC 4.0")

    def test_prompt_consultation_is_preserved(self):
        cards = self.client.get("/api/care-guides?disease_id=ROS").json()["cards"]
        self.assertEqual(sum(c["type"] == "prompt_consultation" for c in cards), 1)

    def analysis_request(self, **overrides):
        data = {"questionnaire": ANSWERS, "direction": "front", "photo_consent": "true", **overrides}
        return self.client.post("/api/analyses", data=data, files={"file": ("photo.png", photo(), "image/png")})

    def test_analysis_rejects_missing_consent_and_bad_questionnaire(self):
        self.signed_in()
        self.assertEqual(self.analysis_request(photo_consent="false").status_code, 400)
        self.assertEqual(self.analysis_request(questionnaire="{}").status_code, 422)
        self.assertEqual(self.analysis_request(direction="unknown").status_code, 400)

    def test_four_question_answers_accept_70_to_79_without_extent(self):
        self.signed_in()
        save = AsyncMock(side_effect=lambda *args, **kwargs: [kwargs["data"]])
        with patch("back.main.supabase", save):
            response = self.analysis_request(questionnaire=ANSWERS.replace("19-29", "70-79"))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(set(response.json()["questionnaire"]), {"gender", "age_group", "itchy", "onset"})
        self.assertEqual(response.json()["questionnaire"]["age_group"], "70-79")

    def test_upload_checks_file_content_and_size(self):
        self.signed_in()
        data = {"questionnaire": ANSWERS, "direction": "front", "photo_consent": "true"}
        self.assertEqual(self.client.post("/api/analyses", data=data, files={"file": ("bad.png", b"not an image", "image/png")}).status_code, 400)
        self.assertEqual(self.client.post("/api/analyses", data=data, files={"file": ("invalid.png", b"x" * (4 * 1024 * 1024), "image/png")}).status_code, 400)
        self.assertEqual(self.client.post("/api/analyses", data=data, files={"file": ("large.png", b"x" * (4 * 1024 * 1024 + 1), "image/png")}).status_code, 413)

    def test_request_limit_keeps_multipart_below_vercel_limit(self):
        from back.main import MAX_FILE_SIZE
        with patch("back.main.analyze", AsyncMock()) as model:
            response = self.client.post("/api/analyses", content=b"", headers={"Content-Length": str(MAX_FILE_SIZE + 64 * 1024 + 1)})
        self.assertEqual(response.status_code, 413)
        self.assertIn("4MB", response.json()["detail"])
        model.assert_not_awaited()

    def test_pdf_attachment_accepts_four_mb_and_rejects_one_byte_over(self):
        from back.main import MAX_FILE_SIZE
        self.signed_in()
        writes = []

        async def database(method, path, token=None, data=None, **kwargs):
            if method == "GET":
                return [{"sender_id": USER["id"]}]
            writes.append(path)
            if path.startswith("storage/"):
                self.assertEqual(len(kwargs["content"]), MAX_FILE_SIZE)
                return {}
            return [{"id": "attachment-id", **data}]

        pdf = b"%PDF-1.4\n" + b"x" * (MAX_FILE_SIZE - len(b"%PDF-1.4\n"))
        with patch("back.main.supabase", database):
            response = self.client.post("/api/attachments", data={"message_id": "22222222-2222-2222-2222-222222222222"}, files={"file": ("test.pdf", pdf, "application/pdf")})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.json()["size"], MAX_FILE_SIZE)
            self.assertEqual(len(writes), 2)
            writes.clear()
            response = self.client.post("/api/attachments", data={"message_id": "22222222-2222-2222-2222-222222222222"}, files={"file": ("test.pdf", pdf + b"x", "application/pdf")})
        self.assertEqual(response.status_code, 413)
        self.assertFalse(writes)

    def test_real_model_result_stores_no_photo(self):
        self.signed_in()
        save = AsyncMock(side_effect=lambda *a, **kw: [kw["data"]])
        with patch("back.main.supabase", save):
            response = self.analysis_request()
        self.assertEqual(response.status_code, 200)
        result = response.json()
        self.assertFalse(result["is_mock"])
        self.assertIn("확정 진단이 아닙니다", result["notice"])
        self.assertNotIn("image", result)
        self.assertNotIn("photo_url", result)
        self.assertTrue(save.call_args.kwargs["admin"])

    def test_non_ad_result_has_no_severity(self):
        self.signed_in()
        result = {"disease_id": "ACNE", "candidates": [{"disease_id": "ACNE", "score": .8}],
                  "severity": "moderate", "findings": {"홍반": 2}, "is_mock": True,
                  "model_version": "test", "score_label": "예시", "notice": "Mock"}
        save = AsyncMock(side_effect=lambda *a, **kw: [kw["data"]])
        with patch("back.main.analyze", AsyncMock(return_value=result)), patch("back.main.supabase", save):
            response = self.analysis_request()
        self.assertIsNone(response.json()["severity"])
        self.assertIsNone(response.json()["findings"])

    def test_cannot_fetch_another_users_analysis(self):
        self.signed_in()
        with patch("back.main.supabase", AsyncMock(return_value=[])):
            response = self.client.get("/api/analyses/22222222-2222-2222-2222-222222222222")
        self.assertEqual(response.status_code, 404)

    def test_analysis_deletion_requires_login(self):
        response = self.client.delete("/api/analyses/22222222-2222-2222-2222-222222222222")
        self.assertEqual(response.status_code, 401)

    def test_delete_analysis_checks_rls_then_owner_filter(self):
        self.signed_in()
        analysis_id = "22222222-2222-2222-2222-222222222222"
        database = AsyncMock(side_effect=[[{"id": analysis_id, "user_id": USER["id"]}], [{"id": analysis_id}]])
        with patch("back.main.supabase", database):
            response = self.client.delete(f"/api/analyses/{analysis_id}")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"deleted": True})
        read, delete = database.await_args_list
        self.assertEqual(read.args[0], "GET")
        self.assertEqual(read.args[2], USER["token"])
        self.assertEqual(delete.args[0], "DELETE")
        self.assertEqual(delete.kwargs["params"], {"id": f"eq.{analysis_id}", "user_id": f"eq.{USER['id']}"})
        self.assertTrue(delete.kwargs["admin"])

    def test_cannot_delete_another_users_analysis(self):
        self.signed_in()
        database = AsyncMock(return_value=[])
        with patch("back.main.supabase", database):
            response = self.client.delete("/api/analyses/22222222-2222-2222-2222-222222222222")
        self.assertEqual(response.status_code, 404)
        self.assertEqual(database.await_count, 1)

    def test_delete_concurrently_removed_analysis_returns_not_found(self):
        self.signed_in()
        database = AsyncMock(side_effect=[[{"user_id": USER["id"]}], []])
        with patch("back.main.supabase", database):
            response = self.client.delete("/api/analyses/22222222-2222-2222-2222-222222222222")
        self.assertEqual(response.status_code, 404)

    def test_all_community_posts_do_not_filter_empty_disease(self):
        self.signed_in()
        for query, expected in (("", None), ("?disease_id=", None), ("?disease_id=ACNE", "ACNE")):
            call = AsyncMock(return_value=[])
            with patch("back.main.rpc", call):
                response = self.client.get(f"/api/posts{query}")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(call.call_args.args[1]["filter_disease"], expected)

    def test_post_validation(self):
        self.signed_in()
        for content in ("", "  ", "x" * 1001):
            self.assertEqual(self.client.post("/api/posts", json={"disease_id": "AD", "title": "제목", "content": content}).status_code, 422)

    def test_invalid_model_contract_is_rejected(self):
        from fastapi import HTTPException
        for response in ({}, {"disease_id": "AD", "candidates": []}, {"disease_id": "AD", "candidates": [{"disease_id": "AD", "score": float("nan")}] } ):
            with self.assertRaises(HTTPException) as error:
                validate_prediction(response)
            self.assertEqual(error.exception.status_code, 502)

    def test_model_cannot_override_result_owner(self):
        import asyncio
        response = asyncio.run(analyze(photo(), {}, "front"))
        response["user_id"] = "another-user"
        self.assertNotIn("user_id", validate_prediction(response))

    def test_cannot_attach_to_another_users_message(self):
        self.signed_in()
        database = AsyncMock(return_value=[{"sender_id": "other-user"}])
        with patch("back.main.supabase", database):
            response = self.client.post("/api/attachments", data={"message_id": "22222222-2222-2222-2222-222222222222"},
                                        files={"file": ("test.pdf", b"%PDF-1.4\ntest", "application/pdf")})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(database.await_count, 1)

    def test_attachment_strips_exif_and_private_identifiers(self):
        self.signed_in()
        image = Image.new("RGB", (64, 64), "white")
        exif = Image.Exif()
        exif[270] = "private metadata"
        output = io.BytesIO()
        image.save(output, format="JPEG", exif=exif)
        uploaded = []

        async def database(method, path, token=None, data=None, **kwargs):
            if path == "rest/v1/posts":
                return [{"author_id": USER["id"]}]
            if path.startswith("storage/"):
                uploaded.append(kwargs["content"])
                return {}
            return [{"id": "attachment-id", **data}]

        with patch("back.main.supabase", database):
            response = self.client.post("/api/attachments", data={"post_id": "22222222-2222-2222-2222-222222222222"},
                                        files={"file": ("photo.jpg", output.getvalue(), "image/jpeg")})
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("path", response.json())
        self.assertNotIn("owner_id", response.json())
        with Image.open(io.BytesIO(uploaded[0])) as stored:
            self.assertEqual(len(stored.getexif()), 0)

    def test_empty_private_attachment_list_never_uses_admin(self):
        self.signed_in()
        database = AsyncMock(return_value=[])
        with patch("back.main.supabase", database):
            response = self.client.get("/api/attachments?post_id=22222222-2222-2222-2222-222222222222")
        self.assertEqual(response.json(), [])
        self.assertEqual(database.await_count, 1)
        self.assertNotIn("admin", database.call_args.kwargs)

    def test_email_confirmation_preflight_does_not_send_signup_or_lock_account(self):
        database = AsyncMock(return_value={"mailer_autoconfirm": False, "external": {"email": True}})
        with patch("back.main.supabase", database):
            for _ in range(12):
                response = self.client.post("/api/auth/signup", json={"username": "qa_user", "password": "012345"})
                self.assertEqual(response.status_code, 503)
                self.assertIn("Confirm email", response.json()["detail"])
        self.assertTrue(all(call.args[0] == "GET" for call in database.await_args_list))
        self.assertTrue(all(not queue for queue in attempts.values()))

    def test_signup_after_settings_are_correct_uses_normal_auth(self):
        database = AsyncMock(side_effect=[{"mailer_autoconfirm": True, "external": {"email": True}},
                                          {"access_token": "test-access", "refresh_token": "test-refresh", "expires_in": 3600}])
        with patch("back.main.supabase", database):
            response = self.client.post("/api/auth/signup", json={"username": "qa_user", "password": "012345"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(database.await_args_list[1].args[1], "auth/v1/signup")

    def test_auth_errors_are_specific_without_echoing_upstream_private_data(self):
        cases = [(429, "over_email_send_rate_limit", 429, "메일 발송"),
                 (429, "over_request_rate_limit", 429, "인증 서버"),
                 (400, "weak_password", 400, "Minimum password length"),
                 (500, "unexpected_failure", 503, "가입 트리거")]
        for upstream_status, code, expected, message in cases:
            attempts.clear()
            def respond(request):
                return httpx.Response(upstream_status, json={"code": code, "msg": "PRIVATE_UPSTREAM_VALUE"}, headers={"Retry-After": "42"})
            original = app.state.http
            with patch("back.main.SUPABASE_URL", "https://unit-test.supabase.co"), patch("back.main.PUBLIC_KEY", "public-test-key"):
                app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
                try:
                    response = self.client.post("/api/auth/login", json={"username": "qa_user", "password": "012345"})
                finally:
                    import asyncio
                    asyncio.run(app.state.http.aclose())
                    app.state.http = original
            self.assertEqual(response.status_code, expected)
            self.assertIn(message, response.json()["detail"])
            self.assertNotIn("PRIVATE_UPSTREAM_VALUE", response.text)
            self.assertEqual(response.headers["X-Auth-Error-Code"], code)
            if expected == 429:
                self.assertEqual(response.headers["Retry-After"], "42")

    def test_only_wrong_password_failures_lock_account(self):
        from fastapi import HTTPException
        failure = HTTPException(401, "incorrect credentials", headers={"X-Auth-Error-Code": "invalid_credentials"})
        with patch("back.main.supabase", AsyncMock(side_effect=failure)):
            for _ in range(10):
                self.assertEqual(self.client.post("/api/auth/login", json={"username": "qa_user", "password": "012345"}).status_code, 401)
            response = self.client.post("/api/auth/login", json={"username": "qa_user", "password": "012345"})
        self.assertEqual(response.status_code, 429)
        self.assertEqual(response.headers["X-Auth-Error-Code"], "local_rate_limit")
        self.assertGreater(int(response.headers["Retry-After"]), 0)

    def test_invalid_credentials_support_actual_supabase_response_formats(self):
        responses = [
            ({"code": 400, "error_code": "invalid_credentials", "msg": "Invalid login credentials"}, {}),
            ({"code": "invalid_credentials", "message": "Invalid login credentials"}, {}),
            ({"code": 400}, {"x-sb-error-code": "invalid_credentials"}),
        ]
        for payload, headers in responses:
            attempts.clear()
            def respond(request):
                return httpx.Response(400, json=payload, headers=headers)
            original = app.state.http
            with patch("back.main.SUPABASE_URL", "https://unit-test.supabase.co"), patch("back.main.PUBLIC_KEY", "public-test-key"):
                app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(respond))
                try:
                    response = self.client.post("/api/auth/login", json={"username": "wrong_user", "password": "012345"})
                finally:
                    import asyncio
                    asyncio.run(app.state.http.aclose())
                    app.state.http = original
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.headers["X-Auth-Error-Code"], "invalid_credentials")
            self.assertEqual(response.json()["detail"], "아이디 또는 숫자 6자리 비밀번호가 일치하지 않습니다.")
            self.assertEqual(len(attempts["account:wrong_user"]), 1)

    def test_successful_logins_do_not_lock_account(self):
        with patch("back.main.supabase", AsyncMock(return_value={"access_token": "test-access", "refresh_token": "test-refresh", "expires_in": 3600})):
            for _ in range(12):
                response = self.client.post("/api/auth/login", json={"username": "qa_user", "password": "012345"})
                self.assertEqual(response.status_code, 200)

    def test_upstream_setup_errors_do_not_count_as_wrong_password(self):
        from fastapi import HTTPException
        failure = HTTPException(400, "password policy setup", headers={"X-Auth-Error-Code": "weak_password"})
        with patch("back.main.supabase", AsyncMock(side_effect=failure)):
            for _ in range(12):
                self.assertEqual(self.client.post("/api/auth/login", json={"username": "qa_user", "password": "012345"}).status_code, 400)
        self.assertFalse(attempts["account:qa_user"])

    def test_normal_has_no_invented_guides_or_matching(self):
        self.assertEqual(self.client.get("/api/care-guides?disease_id=NORMAL").json()["cards"], [])
        self.signed_in()
        with patch("back.main.supabase", AsyncMock(return_value=[{"disease_id": "NORMAL"}])):
            response = self.client.patch("/api/analyses/22222222-2222-2222-2222-222222222222/matching-consent", json={"consent": True})
        self.assertEqual(response.status_code, 400)

    def test_normal_is_not_a_community_disease(self):
        self.signed_in()
        self.assertEqual(self.client.post("/api/posts", json={"disease_id": "NORMAL", "title": "test", "content": "test"}).status_code, 422)


class ModelTests(unittest.IsolatedAsyncioTestCase):
    def test_all_six_classes_and_atopic_severity_mapping(self):
        import json
        import numpy as np
        from back.model_adapter import CLASS_CODES, MODEL_DIR, predict
        meta = json.loads((MODEL_DIR / "meta.json").read_text(encoding="utf-8"))
        for index, name in enumerate(meta["classes"]):
            disease = np.full((1, 6), .02, dtype=np.float32)
            disease[0, index] = .9
            iga = np.zeros((1, 5), dtype=np.float32)
            iga[0, 3] = 1
            signs = np.zeros((1, 4, 4), dtype=np.float32)
            for sign in range(4):
                signs[0, sign, 3-sign] = 1
            session = Mock()
            session.run.return_value = (disease, iga, signs)
            with patch("back.model_adapter.load_model", return_value=(session, meta)):
                result = validate_prediction(predict(photo()))
            self.assertEqual(result["disease_id"], CLASS_CODES[name])
            self.assertFalse(result["is_mock"])
            self.assertAlmostEqual(result["candidates"][0]["score"], .9)
            self.assertEqual(result["severity"], "moderate" if name == "아토피" else None)
            self.assertEqual(list(result["findings"].values()) if result["findings"] else None, [3, 2, 1, 0] if name == "아토피" else None)

    async def test_timeout_does_not_release_worker_lock_early(self):
        import asyncio
        import threading
        from fastapi import HTTPException
        from back.model_adapter import _inference_lock
        started, finish = threading.Event(), threading.Event()

        def slow_load():
            started.set()
            finish.wait(3)
            raise HTTPException(503, "test stopped")

        with patch("back.model_adapter.load_model", side_effect=slow_load):
            task = asyncio.create_task(analyze(photo(), {}, "front"))
            await asyncio.to_thread(started.wait, 2)
            self.assertTrue(started.is_set())
            task.cancel()
            try:
                with self.assertRaises(asyncio.CancelledError):
                    await task
                with self.assertRaises(HTTPException) as busy:
                    await analyze(photo(), {}, "front")
                self.assertEqual(busy.exception.status_code, 429)
                self.assertTrue(_inference_lock.locked())
            finally:
                finish.set()
                for _ in range(100):
                    if not _inference_lock.locked():
                        break
                    await asyncio.sleep(.01)
            self.assertFalse(_inference_lock.locked())

    def test_extreme_image_ratio_is_rejected_before_resize(self):
        from fastapi import HTTPException
        from back.model_adapter import preprocess
        with self.assertRaises(HTTPException) as error:
            preprocess(Image.new("RGB", (64, 2048)), {"size": 384})
        self.assertEqual(error.exception.status_code, 400)

    def test_missing_model_returns_safe_error_and_releases_lock(self):
        from fastapi import HTTPException
        from back.model_adapter import predict, _inference_lock
        with patch("back.model_adapter.load_model", side_effect=FileNotFoundError("PRIVATE_PATH")), self.assertLogs(level="ERROR"):
            with self.assertRaises(HTTPException) as error:
                predict(photo())
        self.assertEqual(error.exception.status_code, 503)
        self.assertNotIn("PRIVATE_PATH", error.exception.detail)
        self.assertFalse(_inference_lock.locked())


if __name__ == "__main__":
    unittest.main()
