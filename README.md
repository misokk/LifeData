# 맑음 · LifeData

피부 상태를 기록하고, 질환별 관리 정보를 확인하며, 비슷한 고민을 가진 사람들과 소통하는 모바일 중심 웹서비스입니다. 문진과 사진 입력부터 결과 조회, 커뮤니티, 실시간 채팅까지 하나의 웹 화면에서 이용할 수 있습니다.

> 현재 피부 분석은 실제 AI 모델을 연결하기 전의 **Mock 응답**입니다. 입력 사진과 관계없이 정해진 예시 결과를 반환하며, 실제 진단을 수행하지 않습니다. Mock 결과는 사용자 매칭에서 제외됩니다.

## 주요 기능

- **회원·프로필**: 아이디와 숫자 6자리 비밀번호로 가입·로그인, 닉네임·캐릭터·프로필 공개 설정
- **피부 상태 기록**: 문진 작성, 사진 촬영 또는 업로드, 결과 조회·삭제
- **관리 정보**: 여드름·아토피·건선·주사·지루피부염에 해당하는 JSON 데이터 조회, 출처·라이선스 표시
- **사용자 매칭**: 별도로 동의한 사용자의 실제 분석 결과를 바탕으로 질환 및 아토피 중증도 비교
- **커뮤니티**: 질환별 게시글, 사진 첨부, 익명 작성, 댓글·답글, 공감
- **실시간 채팅**: 그룹방 생성·참여, 참여자 간 1:1 대화, 사진·PDF 전송
- **마이페이지**: 내 분석 기록·작성한 글 확인 및 프로필 관리

중증도와 세부 소견은 아토피에만 적용합니다. 실제 분석 기록이 없는 현재 상태에서는 매칭 목록이 비어 있는 것이 정상입니다.

## 기술 구성

| 구분 | 사용 기술 |
| --- | --- |
| 프론트엔드 | HTML, CSS, Vanilla JavaScript |
| 백엔드 | Python, FastAPI |
| 데이터베이스 | Supabase PostgreSQL |
| 인증 | Supabase Auth |
| 실시간 통신 | Supabase Realtime |
| 첨부파일 저장 | Supabase Storage 비공개 버킷 |

FastAPI가 REST API와 프론트엔드 파일을 함께 제공합니다. Node.js 설치나 프론트엔드 빌드 과정은 필요하지 않습니다. 로컬에서 실행해도 인증·데이터·첨부파일은 설정한 Supabase 프로젝트를 사용합니다.

## 프로젝트 구조

```text
LifeData/
├── front/
│   ├── index.html
│   ├── styles.css
│   ├── app.js
│   ├── chat.js
│   └── image/
├── back/
│   ├── main.py
│   ├── model_adapter.py
│   ├── care_guides.json
│   ├── schema.sql
│   ├── test_core.py
│   └── test_rls.sql
├── .env.example
├── .gitignore
├── requirements.txt
└── README.md
```

## 시작하기

Python 3.11 이상과 Supabase 프로젝트가 필요합니다. 저장소를 내려받은 뒤 프로젝트 루트에서 아래 순서로 진행합니다.

### 1. 설치

**Windows PowerShell**

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
Copy-Item .env.example .env
```

**macOS / Linux**

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
cp .env.example .env
```

`.env` 복사는 처음 설정할 때만 진행합니다. 이미 설정한 파일이 있다면 그대로 사용하세요.

### 2. Supabase 설정

1. Supabase 프로젝트를 생성합니다.
2. SQL Editor에서 [back/schema.sql](back/schema.sql) 전체를 **새 프로젝트에 한 번만** 실행합니다. 테이블, RLS, DB 함수, 가입 트리거, 첨부파일 버킷과 Realtime publication을 구성합니다. 이미 설정된 DB에는 다시 실행하지 않습니다.
3. Authentication의 **Email** 공급자를 켜고 다음과 같이 설정합니다.
   - 회원가입 허용
   - **Confirm email: 끄기**
   - **Minimum password length: 6**
   - **Password requirements: 문자 조합 요구 없음**
4. `supabase_realtime` publication에 `messages`, `attachments` 테이블이 포함되어 있는지 확인합니다. `attachments` Storage 버킷은 비공개로 유지합니다.

서비스는 사용자에게 이메일을 받는 대신 `아이디@accounts.lifedata.invalid`를 내부 인증 식별자로 사용합니다. 인증 메일은 발송하지 않으며, 현재 비밀번호 찾기는 제공하지 않습니다.

### 3. 환경변수

루트의 `.env`에 프로젝트 설정값을 입력합니다.

```dotenv
SUPABASE_URL=https://YOUR_PROJECT.supabase.co
SUPABASE_PUBLISHABLE_KEY=YOUR_PUBLISHABLE_OR_ANON_KEY
SUPABASE_SECRET_KEY=YOUR_SECRET_OR_SERVICE_ROLE_KEY
AUTH_EMAIL_DOMAIN=accounts.lifedata.invalid
```

| 변수 | 설명 |
| --- | --- |
| `SUPABASE_URL` | Supabase 프로젝트 URL |
| `SUPABASE_PUBLISHABLE_KEY` | 공개 publishable 키 또는 기존 anon 키 |
| `SUPABASE_SECRET_KEY` | 서버 전용 secret 키 또는 기존 service_role 키 |
| `AUTH_EMAIL_DOMAIN` | 내부 인증 식별자 도메인. 기본값 유지 |

`.env`는 Git에서 제외됩니다. 서버 전용 키는 프론트엔드나 공개 저장소에 넣지 마세요.

### 4. 실행

**Windows PowerShell**

```powershell
.\.venv\Scripts\python -m uvicorn back.main:app --reload --host 127.0.0.1 --port 8000
```

**macOS / Linux**

```bash
.venv/bin/python -m uvicorn back.main:app --reload --host 127.0.0.1 --port 8000
```

브라우저에서 **<http://localhost:8000>**으로 접속합니다. `front/index.html`을 파일로 직접 열지 않습니다. 서버 상태는 `/api/health`에서 확인할 수 있습니다.

회원가입 시 아이디는 영문·숫자·밑줄 4–20자, 비밀번호는 숫자 6자리를 사용합니다. 아이디의 대소문자는 구분하지 않습니다. 채팅을 확인하려면 서로 다른 브라우저 또는 시크릿 창에서 두 계정으로 로그인해 같은 그룹방에 참여하세요.

## 데이터와 개인정보

- 문진과 분석 결과는 기본 비공개이며 본인만 조회·삭제할 수 있습니다. 매칭 활용과 프로필 공개는 각각 별도 동의를 받습니다.
- 분석용 사진은 요청 처리 중에만 사용하며 영구 저장하지 않습니다. 커뮤니티·채팅에 직접 첨부한 파일은 Supabase Storage에 저장됩니다.
- 채팅 메시지와 첨부파일은 해당 방의 참여자만 조회합니다. DB에는 RLS를 적용하고, 파일 다운로드 링크는 권한 확인 후 단기간 발급합니다.
- 게시글에는 사진 최대 3장, 채팅 메시지에는 사진 또는 PDF 1개를 첨부할 수 있습니다. 파일당 최대 크기는 5MB입니다.
- 관리 정보는 [back/care_guides.json](back/care_guides.json)의 조건 조회로 제공합니다. 별도의 LLM 호출이나 중증도별 관리 정보 생성은 하지 않습니다.

관리 정보는 일반적인 참고 자료이며 의료진의 진단·치료를 대체하지 않습니다. 각 자료의 원문·저자·라이선스와 한국어 요약·재구성 사실을 화면에 표시합니다. CC BY-NC 자료를 포함하므로 원자료별 이용 조건을 확인해야 하며, 전체 관리 데이터를 하나의 자유이용 라이선스로 취급하지 않습니다.

## AI 모델 연결

모델 호출은 [back/model_adapter.py](back/model_adapter.py)의 다음 함수에 분리되어 있습니다.

```python
async def analyze(image: bytes, questionnaire: dict, direction: str) -> dict:
    ...
```

실제 모델을 연결할 때 함수 내부를 Python 추론 함수 또는 외부 API 호출로 교체합니다. 반환값은 `disease_id`, `candidates`, `severity`, `findings`, `is_mock`, `model_version`, `score_label`, `notice` 형식을 유지합니다. 구체적인 예시는 해당 파일에서 확인할 수 있습니다.

- 질환 코드: `ACNE`, `AD`, `PSO`, `ROS`, `SD`
- 후보 점수: 0–1 범위. 점수의 의미는 `score_label`로 전달
- 아토피 외 질환: `severity`, `findings`는 `null`
- 실제 모델 검증 후: `is_mock=false`와 모델 버전·안내 문구를 함께 설정

아토피 중증도·세부 소견의 척도는 모델 담당자와 합의해야 합니다. 기존 Mock 기록은 실제 분석 기록으로 변환되지 않습니다.

## 테스트

```powershell
.\.venv\Scripts\python -m unittest back.test_core -v
```

macOS / Linux에서는 `.venv/bin/python -m unittest back.test_core -v`를 실행합니다. API 입력 검증, 인증 오류, 사진 검사, 결과 접근·삭제, Mock 구분, 관리 정보 출처 등을 검사합니다. 실제 Supabase 데이터에 쓰지 않고 외부 응답을 대체하여 테스트합니다.

DB 권한 검증은 **별도의 빈 테스트 프로젝트**에서 `schema.sql`을 적용한 뒤 [back/test_rls.sql](back/test_rls.sql)을 실행합니다. 테스트 데이터는 마지막에 롤백됩니다. 중간에 실패하면 같은 SQL 세션에서 `ROLLBACK;`을 실행합니다. 실제 서비스 데이터가 있는 프로젝트에서는 실행하지 않습니다.