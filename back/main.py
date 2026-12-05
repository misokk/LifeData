import asyncio
import io
import json
import logging
import math
import os
import re
import time
import warnings
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path
from uuid import UUID, uuid4

import httpx
from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field, field_validator

from back.model_adapter import analyze

ROOT = Path(__file__).resolve().parents[1]
load_dotenv(ROOT / ".env")
SUPABASE_URL = os.getenv("SUPABASE_URL", "").rstrip("/")
PUBLIC_KEY = os.getenv("SUPABASE_PUBLISHABLE_KEY", "")
SECRET_KEY = os.getenv("SUPABASE_SECRET_KEY", "")
EMAIL_DOMAIN = os.getenv("AUTH_EMAIL_DOMAIN", "accounts.lifedata.invalid")
GUIDES = json.loads((ROOT / "back/care_guides.json").read_text(encoding="utf-8"))
DISEASES = {d["disease_id"]: d["name_ko"] for d in GUIDES["diseases"]}
DISEASES["NORMAL"] = "정상 패턴"
AGES = ["0-5", "6-18", "19-29", "30-39", "40-49", "50-59", "60-69", "70+"]
MAX_IMAGE = 5 * 1024 * 1024
Image.MAX_IMAGE_PIXELS = 16_000_000
attempts = defaultdict(deque)


@asynccontextmanager
async def lifespan(app):
    async with httpx.AsyncClient(timeout=20) as client:
        app.state.http = client
        yield


app = FastAPI(title="LifeData · 맑음", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    if request.method == "POST" and request.url.path in ("/api/analyses", "/api/attachments") and not request.headers.get("content-length", "").isdigit():
        return JSONResponse({"detail": "파일 용량을 확인할 수 없습니다. 브라우저에서 다시 전송해 주세요."}, status_code=411)
    if request.headers.get("content-length", "").isdigit() and int(request.headers["content-length"]) > 6 * 1024 * 1024:
        return JSONResponse({"detail": "한 번에 5MB 이하의 파일을 올려 주세요."}, status_code=413)
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Permissions-Policy"] = "camera=(self), microphone=()"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; "
        "style-src 'self'; img-src 'self' blob: data: https://*.supabase.co; "
        "connect-src 'self' https://cdn.jsdelivr.net https://*.supabase.co wss://*.supabase.co; "
        "object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'"
    )
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def require_config(admin=False):
    if not SUPABASE_URL or not PUBLIC_KEY or (admin and not SECRET_KEY):
        raise HTTPException(503, "Supabase 설정이 필요합니다. README의 .env 및 SQL 설정을 확인해 주세요.")


async def supabase(method, path, token=None, data=None, params=None, admin=False, content=None, content_type=None):
    require_config(admin)
    headers = {"apikey": SECRET_KEY if admin else PUBLIC_KEY, "Prefer": "return=representation"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    elif admin and SECRET_KEY.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {SECRET_KEY}"
    if content_type:
        headers["Content-Type"] = content_type
    try:
        response = await app.state.http.request(method, f"{SUPABASE_URL}/{path}", headers=headers,
                                                json=data, params=params, content=content)
    except httpx.RequestError:
        raise HTTPException(503, "연결이 원활하지 않습니다. 잠시 후 다시 시도해 주세요.")
    if response.is_error:
        error = response.json() if "json" in response.headers.get("content-type", "") else {}
        code = error.get("error_code") or error.get("code", "")
        if path.startswith("auth/"):
            if not isinstance(code, str) or not re.fullmatch(r"[a-z0-9_]{1,64}", code):
                code = response.headers.get("x-sb-error-code", "")
            code = code if isinstance(code, str) and re.fullmatch(r"[a-z0-9_]{1,64}", code) else "auth_error"
            logging.warning("Supabase Auth failed: status=%s code=%s", response.status_code, code)
            headers = {"X-Auth-Error-Code": code}
            if response.status_code == 429:
                retry = response.headers.get("Retry-After", "60")
                headers["Retry-After"] = str(min(3600, max(1, int(retry)))) if retry.isdigit() else "60"
                message = ("Supabase의 인증 메일 발송 한도에 도달했습니다. Authentication → Sign In / Providers에서 Confirm email을 끄고 저장해 주세요. 계속 제한되면 잠시 후 다시 시도해 주세요."
                           if code == "over_email_send_rate_limit" else "Supabase 인증 서버의 요청 제한에 도달했습니다. 잠시 후 다시 시도해 주세요.")
                raise HTTPException(429, message, headers=headers)
            auth_errors = {
                "invalid_credentials": (401, "아이디 또는 숫자 6자리 비밀번호가 일치하지 않습니다."),
                "email_exists": (409, "이미 사용 중인 아이디입니다. 로그인하거나 다른 아이디를 사용해 주세요."),
                "user_already_exists": (409, "이미 사용 중인 아이디입니다. 로그인하거나 다른 아이디를 사용해 주세요."),
                "weak_password": (400, "Supabase 비밀번호 정책과 맞지 않습니다. Email 설정에서 Minimum password length를 6, Password Requirements를 No requirements로 저장해 주세요."),
                "signup_disabled": (503, "Supabase에서 회원가입이 꺼져 있습니다. Allow new users to sign up을 켜고 저장해 주세요."),
                "email_provider_disabled": (503, "Supabase의 Email 공급자가 꺼져 있습니다. Email 공급자를 켜고 저장해 주세요."),
                "email_not_confirmed": (403, "이 계정은 이메일 확인 대기 상태입니다. Confirm email을 끄고, Supabase Authentication → Users에서 해당 계정의 확인 상태를 점검해 주세요."),
                "email_address_not_authorized": (503, "이메일 확인이 켜져 있어 내부 아이디로 가입할 수 없습니다. Confirm email을 끄고 저장해 주세요."),
                "email_address_invalid": (503, "Supabase가 내부 인증용 주소를 거부했습니다. Confirm email을 끄고 저장한 뒤 다시 시도해 주세요. 계속되면 서버의 오류 코드로 확인이 필요합니다."),
                "captcha_failed": (503, "Supabase CAPTCHA 설정이 현재 가입 화면과 연결되어 있지 않습니다. Authentication의 CAPTCHA 설정을 확인해 주세요."),
                "unexpected_failure": (503, "Supabase에서 계정 또는 프로필을 생성하지 못했습니다. Auth 로그와 schema.sql의 가입 트리거 설정을 확인해 주세요."),
            }
            if code in auth_errors:
                status, message = auth_errors[code]
            elif path == "auth/v1/user" and response.status_code in (401, 403):
                status, message = 401, "로그인이 만료되었습니다. 다시 로그인해 주세요."
            elif response.status_code in (401, 403):
                status, message = 503, "Supabase API 키 또는 인증 설정을 확인해 주세요."
            else:
                status, message = 503, f"Supabase 인증 요청을 처리하지 못했습니다. 오류 코드: {code} (HTTP {response.status_code})"
            raise HTTPException(status, message, headers=headers)
        if response.status_code == 429:
            raise HTTPException(429, "요청이 많습니다. 잠시 후 다시 시도해 주세요.")
        if code == "23505":
            raise HTTPException(409, "이미 등록된 항목입니다.")
        if response.status_code in (401, 403) or code == "42501":
            raise HTTPException(403, "접근 권한이 없거나 로그인이 만료되었습니다.")
        if code == "P0001":
            safe = {"방이 가득 찼습니다.", "참여 중인 방이 아닙니다.", "대화할 수 없는 사용자입니다.", "대상을 찾을 수 없습니다."}
            raise HTTPException(400, error.get("message") if error.get("message") in safe else "요청을 처리할 수 없습니다.")
        if code in ("23514", "23503", "22P02"):
            raise HTTPException(400, "입력값 또는 연결된 항목을 확인해 주세요.")
        logging.error("Supabase request failed: %s %s %s", method, path.split("?")[0], response.status_code)
        raise HTTPException(503, "데이터를 처리하지 못했습니다. Supabase 연결과 schema.sql 설정을 확인해 주세요.")
    return response.json() if response.content else None


async def current_user(authorization: str = Header(default="")):
    if not authorization.startswith("Bearer "):
        raise HTTPException(401, "로그인이 필요합니다.")
    token = authorization[7:]
    user = await supabase("GET", "auth/v1/user", token)
    if not user.get("email", "").endswith("@" + EMAIL_DOMAIN):
        raise HTTPException(403, "서비스 계정으로 로그인해 주세요.")
    return {"id": user["id"], "token": token}


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Credentials(StrictModel):
    username: str = Field(pattern=r"^[a-zA-Z0-9_]{4,20}$")
    password: str = Field(pattern=r"^[0-9]{6}$")


class Profile(StrictModel):
    nickname: str = Field(min_length=1, max_length=20)
    avatar: str = Field(default="ACNE", pattern=r"^(ACNE|AD|PSO|ROS|SD)$")
    share_profile: bool = False


class Questionnaire(StrictModel):
    gender: str = Field(pattern=r"^(female|male)$")
    age_group: str
    extent: str = Field(pattern=r"^(one|some|wide)$")
    itchy: bool
    onset: str = Field(pattern=r"^(days|months|years|birth)$")

    @field_validator("age_group")
    @classmethod
    def valid_age(cls, value):
        if value not in AGES:
            raise ValueError("연령대를 확인해 주세요.")
        return value


class Consent(StrictModel):
    consent: bool


class Post(StrictModel):
    disease_id: str = Field(pattern=r"^(ACNE|AD|PSO|ROS|SD)$")
    title: str = Field(min_length=1, max_length=100)
    content: str = Field(min_length=1, max_length=1000)
    anonymous: bool = True


class Comment(StrictModel):
    content: str = Field(min_length=1, max_length=500)
    anonymous: bool = True
    parent_id: UUID | None = None


class Room(StrictModel):
    kind: str = Field(pattern=r"^(group|direct)$")
    name: str = Field(default="", max_length=50)
    disease_id: str | None = Field(default=None, pattern=r"^(ACNE|AD|PSO|ROS|SD)$")
    target_id: UUID | None = None
    anonymous: bool = True


class MemberSettings(StrictModel):
    muted: bool | None = None
    read: bool = False


class Message(StrictModel):
    content: str = Field(min_length=1, max_length=1000)
    client_id: UUID


async def rpc(name, data, user):
    return await supabase("POST", f"rest/v1/rpc/{name}", user["token"], data)


async def own_analysis(analysis_id, user):
    rows = await supabase("GET", "rest/v1/analyses", user["token"], params={"id": f"eq.{analysis_id}", "select": "*"})
    if not rows:
        raise HTTPException(404, "분석 결과를 찾을 수 없습니다.")
    return rows[0]


async def image_bytes(file: UploadFile):
    data = await file.read(MAX_IMAGE + 1)
    if len(data) > MAX_IMAGE:
        raise HTTPException(413, "사진은 5MB 이하로 올려 주세요.")
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(data)) as img:
                if img.format not in ("JPEG", "PNG", "WEBP") or img.width < 64 or img.height < 64:
                    raise ValueError()
                img.verify()
            with Image.open(io.BytesIO(data)) as decoded:
                decoded.load()
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, Image.DecompressionBombWarning):
        raise HTTPException(400, "64px 이상, 1,600만 화소 이하의 JPG·PNG·WebP 사진을 사용해 주세요.")
    return data


def validate_prediction(result):
    try:
        if result["disease_id"] not in DISEASES:
            raise ValueError()
        candidates = result["candidates"]
        if not isinstance(candidates, list) or not 1 <= len(candidates) <= 3:
            raise ValueError()
        if len({c["disease_id"] for c in candidates}) != len(candidates) or result["disease_id"] != candidates[0]["disease_id"]:
            raise ValueError()
        for candidate in candidates:
            if candidate["disease_id"] not in DISEASES or type(candidate["score"]) not in (int, float) or not math.isfinite(candidate["score"]) or not 0 <= candidate["score"] <= 1:
                raise ValueError()
        if type(result["is_mock"]) is not bool:
            raise ValueError()
        for field, limit in (("model_version", 100), ("score_label", 80), ("notice", 2000)):
            if not isinstance(result[field], str) or not 1 <= len(result[field]) <= limit:
                raise ValueError()
        severity, findings = result.get("severity"), result.get("findings")
        if result["disease_id"] == "AD":
            if severity not in (None, "clear", "almost_clear", "mild", "moderate", "severe"):
                raise ValueError()
            if findings is not None:
                if not isinstance(findings, dict) or len(findings) > 10 or not all(isinstance(k, str) and 1 <= len(k) <= 30 and type(v) is int and 0 <= v <= 3 for k, v in findings.items()):
                    raise ValueError()
        else:
            severity, findings = None, None
        return {"disease_id": result["disease_id"], "candidates": [{"disease_id": c["disease_id"], "score": c["score"]} for c in candidates], "severity": severity, "findings": findings,
                **{k: result[k] for k in ("is_mock", "model_version", "score_label", "notice")}}
    except (KeyError, TypeError, ValueError, IndexError):
        raise HTTPException(502, "모델 응답 형식을 확인해 주세요.")


@app.get("/api/health")
async def health():
    return {"status": "ok"}


@app.get("/api/config")
async def config():
    return {"supabase_url": SUPABASE_URL, "supabase_key": PUBLIC_KEY,
            "configured": bool(SUPABASE_URL and PUBLIC_KEY and SECRET_KEY)}


@app.post("/api/auth/{action}")
async def authenticate(action: str, body: Credentials, request: Request):
    if action not in ("signup", "login"):
        raise HTTPException(404)
    now = time.monotonic()
    # Bounded, single-worker limiter; Supabase's own Auth rate limits also apply.
    for key in list(attempts):
        if not attempts[key] or now - attempts[key][-1] > 900:
            del attempts[key]
    keys = [f"ip:{request.client.host if request.client else 'unknown'}", f"account:{body.username.lower()}"]
    for key in keys:
        queue = attempts[key]
        while queue and now - queue[0] > 900:
            queue.popleft()
        if len(queue) >= (30 if key.startswith("ip:") else 10) or len(attempts) > 10000:
            wait = max(1, math.ceil(900 - (now - queue[0]))) if queue else 60
            raise HTTPException(429, f"이 서비스의 인증 시도 제한에 도달했습니다. 약 {math.ceil(wait / 60)}분 후 다시 시도해 주세요.",
                                headers={"Retry-After": str(wait), "X-Auth-Error-Code": "local_rate_limit"})
    if action == "signup":
        settings = await supabase("GET", "auth/v1/settings")
        if settings.get("disable_signup"):
            raise HTTPException(503, "Supabase에서 Allow new users to sign up을 켜고 저장해 주세요.")
        if settings.get("external", {}).get("email") is False:
            raise HTTPException(503, "Supabase의 Email 공급자를 켜고 저장해 주세요.")
        if settings.get("mailer_autoconfirm") is not True:
            raise HTTPException(503, "Supabase에서 이메일 확인이 켜져 있습니다. Authentication → Sign In / Providers의 Confirm email을 끄고 Save changes를 눌러 주세요. 이 상태에서는 가입 요청을 보내지 않습니다.")
    attempts[keys[0]].append(now)
    email = f"{body.username.lower()}@{EMAIL_DOMAIN}"
    payload = {"email": email, "password": body.password}
    path = "auth/v1/signup" if action == "signup" else "auth/v1/token?grant_type=password"
    if action == "signup":
        payload["data"] = {"nickname": body.username}
    try:
        result = await supabase("POST", path, data=payload)
    except HTTPException as error:
        if error.headers and error.headers.get("X-Auth-Error-Code") == "invalid_credentials":
            attempts[keys[1]].append(time.monotonic())
        raise
    if not result.get("access_token"):
        raise HTTPException(400, "가입을 완료하지 못했습니다. 아이디 중복 및 Supabase의 이메일 확인 비활성화 설정을 확인해 주세요.")
    attempts.pop(keys[1], None)
    return {k: result.get(k) for k in ("access_token", "refresh_token", "expires_in")}


@app.get("/api/me")
async def get_me(user=Depends(current_user)):
    rows = await supabase("GET", "rest/v1/profiles", user["token"], params={"id": f"eq.{user['id']}"})
    if not rows:
        raise HTTPException(503, "프로필이 없습니다. schema.sql 적용 후 새로 가입해 주세요.")
    return rows[0]


@app.patch("/api/me")
async def update_me(body: Profile, user=Depends(current_user)):
    return (await supabase("PATCH", "rest/v1/profiles", user["token"], body.model_dump(), {"id": f"eq.{user['id']}"}))[0]


@app.post("/api/analyses")
async def create_analysis(questionnaire: str = Form(), direction: str = Form(), photo_consent: bool = Form(),
                          file: UploadFile = File(), user=Depends(current_user)):
    if not photo_consent or direction not in ("front", "side"):
        raise HTTPException(400, "사진 이용 동의와 촬영 방향을 확인해 주세요.")
    try:
        answers = Questionnaire.model_validate_json(questionnaire).model_dump()
    except ValueError:
        raise HTTPException(422, "문진 항목을 모두 선택해 주세요.")
    try:
        data = await image_bytes(file)
        result = await asyncio.wait_for(analyze(data, answers, direction), timeout=30)
    except (TimeoutError, httpx.RequestError):
        raise HTTPException(503, "분석을 완료하지 못했습니다. 다시 시도해 주세요.")
    finally:
        await file.close()
    result = validate_prediction(result)
    row = {"user_id": user["id"], "questionnaire": answers, "direction": direction,
           "photo_consent_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), **result}
    return (await supabase("POST", "rest/v1/analyses", data=row, admin=True))[0]


@app.get("/api/analyses")
async def analyses(offset: int = Query(0, ge=0), user=Depends(current_user)):
    return await supabase("GET", "rest/v1/analyses", user["token"], params={"order": "created_at.desc", "limit": 20, "offset": offset})


@app.get("/api/analyses/{analysis_id}")
async def analysis_detail(analysis_id: UUID, user=Depends(current_user)):
    return await own_analysis(analysis_id, user)


@app.delete("/api/analyses/{analysis_id}")
async def delete_analysis(analysis_id: UUID, user=Depends(current_user)):
    await own_analysis(analysis_id, user)
    deleted = await supabase("DELETE", "rest/v1/analyses", admin=True,
                             params={"id": f"eq.{analysis_id}", "user_id": f"eq.{user['id']}"})
    if not deleted:
        raise HTTPException(404, "분석 결과를 찾을 수 없습니다.")
    return {"deleted": True}


@app.patch("/api/analyses/{analysis_id}/matching-consent")
async def matching_consent(analysis_id: UUID, body: Consent, user=Depends(current_user)):
    analysis = await own_analysis(analysis_id, user)
    if analysis["disease_id"] == "NORMAL" and body.consent:
        raise HTTPException(400, "정상 패턴 결과는 질환 기반 사용자 매칭에 사용하지 않습니다.")
    await rpc("set_matching_consent", {"analysis_id": str(analysis_id), "enabled": body.consent}, user)
    return {"consent": body.consent}


@app.get("/api/care-guides")
async def care_guides(disease_id: str, age_group: str | None = None):
    if disease_id not in DISEASES:
        raise HTTPException(404, "해당 질환의 관리 정보가 없습니다.")
    adult = age_group in AGES[2:]
    cards = [dict(card, source=GUIDES["sources"][card["source_id"]]) for card in GUIDES["care_guides"]
             if card["disease_id"] == disease_id and (card["scope"] != "facial_adult" or adult)]
    return {"disease": DISEASES[disease_id], "cards": cards, "notice": GUIDES["notice"],
            "review_status": GUIDES["review_status"], "purpose": GUIDES["purpose"],
            "scope_notice": "성인 안면부 중심 항목은 성인 연령대가 확인된 경우에만 표시합니다." if disease_id == "SD" else None}


@app.get("/api/matches")
async def matches(user=Depends(current_user)):
    return await rpc("find_matches", {}, user)


@app.get("/api/posts")
async def posts(disease_id: str | None = None, mine: bool = False, offset: int = Query(0, ge=0), user=Depends(current_user)):
    disease_id = disease_id or None
    if disease_id and disease_id not in DISEASES:
        raise HTTPException(422, "질환을 확인해 주세요.")
    return await rpc("read_posts", {"filter_disease": disease_id, "only_mine": mine, "page_offset": offset}, user)


@app.post("/api/posts")
async def create_post(body: Post, user=Depends(current_user)):
    return (await supabase("POST", "rest/v1/posts", user["token"], {"author_id": user["id"], **body.model_dump()}))[0]


@app.get("/api/posts/{post_id}")
async def post_detail(post_id: UUID, user=Depends(current_user)):
    rows = await rpc("read_posts", {"target_post": str(post_id)}, user)
    if not rows:
        raise HTTPException(404, "게시글을 찾을 수 없습니다.")
    return rows[0]


@app.get("/api/posts/{post_id}/comments")
async def comments(post_id: UUID, offset: int = Query(0, ge=0), user=Depends(current_user)):
    return await rpc("read_comments", {"target_post": str(post_id), "page_offset": offset}, user)


@app.post("/api/posts/{post_id}/comments")
async def add_comment(post_id: UUID, body: Comment, user=Depends(current_user)):
    return (await supabase("POST", "rest/v1/comments", user["token"],
                           {"post_id": str(post_id), "author_id": user["id"], **body.model_dump(mode="json")}))[0]


@app.put("/api/posts/{post_id}/like")
async def like(post_id: UUID, user=Depends(current_user)):
    await rpc("set_like", {"target_post": str(post_id), "enabled": True}, user)
    return {"liked": True}


@app.delete("/api/posts/{post_id}/like")
async def unlike(post_id: UUID, user=Depends(current_user)):
    await rpc("set_like", {"target_post": str(post_id), "enabled": False}, user)
    return {"liked": False}


@app.get("/api/chat-rooms")
async def rooms(discover: bool = False, q: str = Query("", max_length=50), offset: int = Query(0, ge=0), user=Depends(current_user)):
    return await rpc("read_rooms", {"discover": discover, "search_text": q, "page_offset": offset}, user)


@app.post("/api/chat-rooms")
async def create_room(body: Room, user=Depends(current_user)):
    if body.kind == "group" and (not body.name or not body.disease_id):
        raise HTTPException(422, "방 이름과 질환을 선택해 주세요.")
    if body.kind == "direct" and not body.target_id:
        raise HTTPException(422, "대화 상대를 선택해 주세요.")
    return await rpc("room_action", {"action": "create", "room_kind": body.kind, "room_name": body.name,
                                     "disease": body.disease_id, "target_user": str(body.target_id) if body.target_id else None,
                                     "is_anonymous": body.anonymous}, user)


@app.get("/api/chat-rooms/{room_id}")
async def room_detail(room_id: UUID, user=Depends(current_user)):
    rows = await rpc("read_rooms", {"target_room": str(room_id)}, user)
    if not rows:
        raise HTTPException(404, "참여 중인 채팅방을 찾을 수 없습니다.")
    return rows[0]


@app.post("/api/chat-rooms/{room_id}/membership")
async def join(room_id: UUID, body: Consent, user=Depends(current_user)):
    return await rpc("room_action", {"action": "join", "target_room": str(room_id), "is_anonymous": body.consent}, user)


@app.delete("/api/chat-rooms/{room_id}/membership")
async def leave(room_id: UUID, user=Depends(current_user)):
    return await rpc("room_action", {"action": "leave", "target_room": str(room_id)}, user)


@app.patch("/api/chat-rooms/{room_id}/membership")
async def member_settings(room_id: UUID, body: MemberSettings, user=Depends(current_user)):
    return await rpc("room_action", {"action": "settings", "target_room": str(room_id),
                                     "mute": body.muted, "mark_read": body.read}, user)


@app.get("/api/chat-rooms/{room_id}/members")
async def members(room_id: UUID, user=Depends(current_user)):
    return await rpc("read_members", {"target_room": str(room_id)}, user)


@app.get("/api/chat-rooms/{room_id}/messages")
async def messages(room_id: UUID, before: str | None = None, user=Depends(current_user)):
    await room_detail(room_id, user)
    params = {"room_id": f"eq.{room_id}", "order": "created_at.desc,id.desc", "limit": 40}
    if before:
        try:
            from datetime import datetime
            datetime.fromisoformat(before.replace("Z", "+00:00"))
        except ValueError:
            raise HTTPException(422, "메시지 조회 시각을 확인해 주세요.")
        params["created_at"] = f"lt.{before}"
    return await supabase("GET", "rest/v1/messages", user["token"], params=params)


@app.post("/api/chat-rooms/{room_id}/messages")
async def send_message(room_id: UUID, body: Message, user=Depends(current_user)):
    return await rpc("send_message", {"target_room": str(room_id), "message_text": body.content, "request_id": str(body.client_id)}, user)


@app.post("/api/attachments")
async def upload_attachment(file: UploadFile = File(), post_id: UUID | None = Form(None),
                            message_id: UUID | None = Form(None), user=Depends(current_user)):
    if bool(post_id) == bool(message_id):
        raise HTTPException(422, "첨부할 게시글 또는 메시지를 선택해 주세요.")
    target_table, target_id = ("posts", post_id) if post_id else ("messages", message_id)
    rows = await supabase("GET", f"rest/v1/{target_table}", user["token"], params={"id": f"eq.{target_id}"})
    if not rows or rows[0]["author_id" if post_id else "sender_id"] != user["id"]:
        raise HTTPException(403, "본인이 작성한 항목에만 첨부할 수 있습니다.")
    data = await file.read(MAX_IMAGE + 1)
    await file.close()
    if len(data) > MAX_IMAGE or not data:
        raise HTTPException(413, "첨부파일은 0바이트보다 크고 5MB 이하여야 합니다.")
    mime = "application/pdf"
    ext = "pdf"
    if post_id or not data.startswith(b"%PDF-"):
        # Re-encode to remove EXIF, including location metadata.
        temp = UploadFile(file=io.BytesIO(data), filename="upload")
        checked = await image_bytes(temp)
        with Image.open(io.BytesIO(checked)) as img:
            img.load()
            out = io.BytesIO()
            img.convert("RGB").save(out, format="JPEG", quality=85)
            data = out.getvalue()
        mime, ext = "image/jpeg", "jpg"
    if len(data) > MAX_IMAGE:
        raise HTTPException(413, "변환된 사진이 5MB를 초과합니다. 더 작은 사진을 사용해 주세요.")
    path = f"{uuid4()}.{ext}"
    await supabase("POST", f"storage/v1/object/attachments/{path}", admin=True, content=data, content_type=mime)
    try:
        saved = (await supabase("POST", "rest/v1/attachments", admin=True, data=
                               {"owner_id": user["id"], "post_id": str(post_id) if post_id else None,
                                "message_id": str(message_id) if message_id else None,
                                "path": path, "name": Path(file.filename or "첨부파일").name[:100], "mime": mime, "size": len(data)}))[0]
        return {k: v for k, v in saved.items() if k not in ("path", "owner_id")}
    except HTTPException:
        await supabase("DELETE", "storage/v1/object/attachments", admin=True, data={"prefixes": [path]})
        raise


@app.get("/api/attachments")
async def attachments(post_id: UUID | None = None, room_id: UUID | None = None,
                      offset: int = Query(0, ge=0), user=Depends(current_user)):
    if bool(post_id) == bool(room_id):
        raise HTTPException(422, "게시글 또는 방을 선택해 주세요.")
    params = {"select": "id,post_id,message_id,room_id,name,mime,size,created_at", "order": "created_at.desc", "limit": 30, "offset": offset}
    if post_id:
        params["post_id"] = f"eq.{post_id}"
    else:
        await room_detail(room_id, user)
        params["room_id"] = f"eq.{room_id}"
    rows = await supabase("GET", "rest/v1/attachments", user["token"], params=params)
    if not rows:
        return []
    stored = await supabase("GET", "rest/v1/attachments", params={"id": f"in.({','.join(row['id'] for row in rows)})", "select": "id,path"}, admin=True)
    paths = {row["id"]: row["path"] for row in stored}
    signed_files = await asyncio.gather(*(supabase("POST", f"storage/v1/object/sign/attachments/{paths[row['id']]}", admin=True, data={"expiresIn": 60}) for row in rows))
    for row, signed in zip(rows, signed_files):
        row["url"] = f"{SUPABASE_URL}/storage/v1" + signed["signedURL"]
    return rows


app.mount("/", StaticFiles(directory=ROOT / "front", html=True), name="front")
