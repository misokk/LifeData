import { useChatClient, watchRoom, stopChat } from "./chat.js";

const app = document.querySelector("#app");
const nav = document.querySelector("#navigation");
const overlay = document.querySelector("#overlay");
const diseases = {
  ACNE: "여드름",
  AD: "아토피피부염",
  PSO: "건선",
  ROS: "주사",
  SD: "지루피부염",
};
const shortNames = {
  ...diseases,
  AD: "아토피",
  SD: "지루",
  NORMAL: "정상 패턴",
};
const pictures = {
  ACNE: "여드름",
  AD: "아토피",
  PSO: "건선",
  ROS: "주사",
  SD: "지루",
};
const ageGroups = [
  "0-5",
  "6-18",
  "19-29",
  "30-39",
  "40-49",
  "50-59",
  "60-69",
  "70+",
];
const severityNames = {
  clear: "깨끗함",
  almost_clear: "거의 깨끗함",
  mild: "경증",
  moderate: "중등도",
  severe: "중증",
};
const state = {
  profile: null,
  pin: "",
  answers: {},
  photo: null,
  photoURL: "",
  direction: "front",
  photoMode: "camera",
  consent: false,
  postDisease: "",
  postFiles: [],
  roomDisease: "AD",
  chatTab: "group",
  communityDisease: "",
  resultBack: "/my",
  postOffset: 0,
  historyOffset: 0,
  roomOffset: 0,
  commentOffset: 0,
  room: null,
  members: [],
  messages: [],
  chatFiles: [],
  reply: null,
  chatMore: false,
};
let sdk = null;
let config = {};
let renderId = 0;
let currentPath = "";
let busy = false;
let mediaStream = null;
let toastTimer;
let authCooldownTimer;
let reconnectTimer;
let chatLoading = false;
let chatPending = false;
let analysisGeneration = 0;
let analysisRunId = null;

const escape = (value = "") =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const iconPaths = {
  back: "M19 12H5m7 7-7-7 7-7",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  up: "M12 19V5m-6 6 6-6 6 6",
  plus: "M12 5v14M5 12h14",
  camera: "M4 7h4l2-3h4l2 3h4v13H4z M16 13a4 4 0 1 1-8 0 4 4 0 0 1 8 0",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  chevron: "m9 5 7 7-7 7",
  heart: "M20 5c-3-3-7-1-8 1-1-2-5-4-8-1-4 4 0 8 8 14 8-6 12-10 8-14z",
};
function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${iconPaths[name] || iconPaths.chevron}"/></svg>`;
}
function avatar(code = "ACNE", extra = "") {
  return `<img class="avatar ${extra}" src="/image/${pictures[code] || pictures.ACNE}.png" alt="">`;
}
function header(back = "/home", right = "") {
  return `<div class="topbar"><button class="icon-button" data-go="${escape(back)}" aria-label="이전 화면">${icon("back")}</button>${right}</div>`;
}
function steps(active, half = false) {
  return `<div class="steps" aria-label="분석 단계">${["문진", "사진", "결과"].map((v, i) => `<span class="${i <= active ? "active" : ""} ${i === active && half ? "half" : ""}" ${i === active ? 'aria-current="step"' : ""}>${v}</span>`).join("")}</div>`;
}
function primary(text, action, extra = "") {
  return `<button class="primary" data-action="${action}" ${extra}>${text}</button>`;
}
function chip(code, active, action) {
  return `<button type="button" class="chip ${active ? "active" : ""}" aria-pressed="${active}" data-action="${action}" data-value="${code}">${shortNames[code]}</button>`;
}
function empty(text) {
  return `<div class="empty">${avatar("AD")}<p>${text}</p></div>`;
}
function more(action, count, size) {
  return count >= size
    ? `<button class="load-more" data-action="${action}">더 보기</button>`
    : "";
}
function date(value) {
  return new Date(value).toLocaleDateString("ko-KR", {
    month: "long",
    day: "numeric",
  });
}
function clock(value) {
  return new Date(value).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
function relative(value) {
  const minutes = Math.max(
    0,
    Math.floor((Date.now() - new Date(value)) / 60000),
  );
  return minutes < 1
    ? "방금"
    : minutes < 60
      ? `${minutes}분 전`
      : minutes < 1440
        ? `${Math.floor(minutes / 60)}시간 전`
        : date(value);
}
function toast(message) {
  clearTimeout(toastTimer);
  const el = document.querySelector("#toast");
  el.textContent = message;
  el.hidden = false;
  toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 5500);
}
function go(path) {
  if (location.hash === `#${path}`) render();
  else location.hash = path;
}
function getPath() {
  return location.hash.slice(1) || "/welcome";
}
function closeOverlay() {
  overlay.hidden = true;
  overlay.classList.remove("panel-overlay");
  overlay.innerHTML = "";
  document.body.classList.remove("modal-open");
  app.inert = false;
  nav.inert = false;
}
function openOverlay(html, panel = false) {
  document.body.classList.add("modal-open");
  overlay.classList.toggle("panel-overlay", panel);
  overlay.innerHTML = `<section class="${panel ? "side-panel" : "sheet"}" role="dialog" aria-modal="true" aria-label="${panel ? "채팅방 정보" : "상세 정보"}" tabindex="-1">${html}<button class="close text-button" data-action="close">닫기</button></section>`;
  overlay.hidden = false;
  app.inert = true;
  nav.inert = true;
  overlay.querySelector("section").focus();
}
function stopCamera() {
  mediaStream?.getTracks().forEach((t) => t.stop());
  mediaStream = null;
}
function clearPhoto() {
  if (state.photoURL) URL.revokeObjectURL(state.photoURL);
  state.photoURL = "";
  state.photo = null;
}

async function api(path, { method = "GET", body, auth = true } = {}) {
  const headers = {};
  if (auth) {
    const session = sdk ? (await sdk.auth.getSession()).data.session : null;
    if (!session) {
      const err = new Error("로그인 후 이용해 주세요.");
      err.login = true;
      throw err;
    }
    headers.Authorization = `Bearer ${session.access_token}`;
  }
  if (body && !(body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
    body = JSON.stringify(body);
  }
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    path === "/analyses" ? 55000 : 30000,
  );
  try {
    const response = await fetch(`/api${path}`, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok) {
      const error = new Error(
        typeof result.detail === "string"
          ? result.detail
          : "입력값을 확인해 주세요.",
      );
      error.login = response.status === 401;
      if (response.status === 429) {
        const retry = Number(response.headers.get("Retry-After"));
        error.retryAfter =
          Number.isFinite(retry) && retry > 0 ? Math.min(3600, retry) : 60;
      }
      throw error;
    }
    return result;
  } catch (error) {
    if (error.name === "AbortError")
      throw new Error(
        "서버 응답이 늦어지고 있어요. 잠시 후 다시 확인해 주세요.",
      );
    if (error instanceof TypeError)
      throw new Error("네트워크 연결을 확인해 주세요.");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function welcome() {
  return `<section class="welcome"><p class="wordmark">malgeum</p><h1>맑은 피부를 향한<strong>첫 기록</strong></h1><p class="tagline">문진과 사진 한 장으로,<br>나와 비슷한 피부 패턴을 찾아 드려요.</p><img class="welcome-art" src="/image/첫페이지.png" alt="다섯 피부 캐릭터가 함께 서 있는 모습"><div class="push-bottom">${primary("로그인", "go-login")}<p class="welcome-footer">계정이 없나요? <a href="#/signup">회원가입</a></p></div></section>`;
}

function authScreen(signup) {
  return `<section class="auth-screen screen-column">${header("/welcome")}<h1>${signup ? "반가워요<strong>계정을 만들어 주세요</strong>" : "다시 만나서<strong>반가워요</strong>"}</h1><form id="auth-form" class="screen-column"><label class="field"><span>아이디</span><input id="username" name="username" class="input flat" placeholder="SKHU_123" autocomplete="username" pattern="[a-zA-Z0-9_]{4,20}" minlength="4" maxlength="20" required aria-describedby="username-help"></label><p class="small muted" id="username-help">영문·숫자·밑줄 4–20자 · 대소문자 구분 없음</p><div class="field pin-field"><span id="pin-label">비밀번호 숫자 6자리</span><div class="pin-boxes">${Array.from({ length: 6 }, (_, i) => `<span class="pin-box ${i === state.pin.length ? "focused" : ""}" aria-hidden="true">${i < state.pin.length ? "●" : ""}</span>`).join("")}<input id="pin" class="pin-input" type="password" name="password" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" minlength="6" required autocomplete="${signup ? "new-password" : "current-password"}" value="${state.pin}" aria-labelledby="pin-label"></div><p class="pin-hint">비밀번호 찾기 기능이 없어요. 꼭 기억해 주세요.</p></div><p id="auth-error" class="field-error" role="alert"></p><div class="auth-bottom"><div class="keypad" aria-label="비밀번호 숫자 키패드">${[1, 2, 3, 4, 5, 6, 7, 8, 9, "", 0, "backspace"].map((k) => (k === "" ? "<span></span>" : `<button type="button" data-key="${k}" aria-label="${k === "backspace" ? "한 자리 지우기" : k}">${k === "backspace" ? "←" : k}</button>`)).join("")}</div><button class="primary" type="submit">${signup ? "가입하고 문진 시작" : "로그인"}</button></div></form></section>`;
}

function home() {
  return `<section class="home-screen">${header("/welcome")}<div class="row home-greeting"><img class="avatar" src="/image/선택페이지1.png" alt=""><span>${escape(state.profile?.nickname || "여러분")}님, 반가워요</span></div><h1>오늘은<strong>무엇을 할까요?</strong></h1><div class="stack"><a class="choice-card analysis" href="#/questionnaire"><img src="/image/선택페이지2.png" alt=""><h2>문진하고 사진 분석하기</h2><p>지금의 피부 상태를 확인해요</p><span class="small">바로 가기 ${icon("arrow")}</span></a><a class="choice-card community" href="#/community"><img src="/image/선택페이지3.png" alt=""><h2>커뮤니티 둘러보기</h2><p>비슷한 고민을 나눠요</p><span class="small">바로 가기 ${icon("arrow")}</span></a></div><p class="bottom-caption">선택한 화면은 하단 탭에서 바꿀 수 있어요.</p></section>`;
}

function questionGroup(name, title, number, options) {
  return `<div class="card-flat question-card"><p class="question-number">${number}</p><h2>${title}</h2><div class="chip-list" role="group" aria-label="${title}">${options.map(([value, label]) => `<button type="button" class="chip ${String(state.answers[name]) === value ? "active" : ""}" aria-pressed="${String(state.answers[name]) === value}" data-answer="${name}" data-value="${value}">${label}</button>`).join("")}</div></div>`;
}

function questionnaire() {
  return `<section class="question-screen screen-column">${header("/home")}${steps(0)}<div class="screen-intro"><h1>요즘 피부 상태를<strong>알려 주세요</strong></h1></div><div class="stack question-stack">${questionGroup(
    "gender",
    "성별",
    "01",
    [
      ["female", "여성"],
      ["male", "남성"],
    ],
  )}${questionGroup(
    "age_group",
    "나이",
    "02",
    ageGroups.map((a) => [a, a === "70+" ? "70세 이상" : `${a}세`]),
  )}${questionGroup("extent", "침범 범위", "03", [
    ["one", "한 곳"],
    ["some", "일부분"],
    ["wide", "넓게"],
  ])}${questionGroup("itchy", "가려움이 있나요?", "04", [
    ["true", "가려움"],
    ["false", "없음"],
  ])}${questionGroup("onset", "언제부터 그랬나요?", "05", [
    ["days", "며칠 전"],
    ["months", "몇 달 전"],
    ["years", "수 년 전"],
    ["birth", "태어날 때부터"],
  ])}</div><div class="push-bottom">${primary(`동의하고 계속 ${icon("arrow")}`, "question-next")}</div></section>`;
}

function consentScreen() {
  const rows = [
    [
      "1",
      "패턴 분석에만 써요",
      "얼굴 사진은 비슷한 피부 패턴을 찾는 데만 사용해요.",
    ],
    [
      "2",
      "저장, 삭제 방식",
      "분석 요청 처리 중에만 사용하며 영구 저장하지 않아요.",
    ],
    ["3", "진단이 아닌 참고용", "결과는 의료 진단을 대신하지 않아요."],
  ];
  return `<section class="consent-screen screen-column">${header("/questionnaire")}${steps(1, true)}<div class="screen-intro"><h1>사진을 쓰기 전에<strong>알려 드릴게요</strong></h1></div><div class="card-flat consent-card">${rows.map(([n, title, text]) => `<div class="consent-item"><span class="consent-icon"><img src="/image/사진동의${n}.png" alt=""></span><div><h2>${title}</h2><p>${text}</p></div></div>`).join("")}</div><label class="check-row"><input type="checkbox" id="photo-consent" ${state.consent ? "checked" : ""}><span>안내를 확인했고, 동의해요</span></label><p class="mock-caption">사진 기반 AI 참고 분석 · 문진 답변은 분석에 반영되지 않아요.</p><div class="push-bottom">${primary(`동의하고 계속 ${icon("arrow")}`, "consent-next")}</div></section>`;
}

function photoScreen() {
  return `<section class="photo-screen screen-column">${header("/consent")}${steps(1)}<div class="screen-intro"><h1>사진은 어떻게<strong>준비할까요?</strong></h1></div><div class="photo-options"><button class="photo-option ${state.photoMode === "camera" ? "selected" : ""}" data-action="camera"><span class="consent-icon">${icon("camera")}</span><strong>촬영</strong><small>지금 바로 찍기</small></button><button class="photo-option ${state.photoMode === "upload" ? "selected" : ""}" data-action="pick-photo"><span class="consent-icon"><img src="/image/업로드.png" alt=""></span><strong>업로드</strong><small>앨범에서 고르기</small></button></div><div class="field"><span>어느 방향 사진인가요?</span><p class="small muted">정면 또는 측면 중 하나를 골라 주세요.</p><div class="segmented spaced-top"><button data-action="direction" data-value="front" class="${state.direction === "front" ? "active" : ""}" aria-pressed="${state.direction === "front"}">정면</button><button data-action="direction" data-value="side" class="${state.direction === "side" ? "active" : ""}" aria-pressed="${state.direction === "side"}">측면</button></div><p class="photo-help">밝은 곳에서, 앞머리와 안경은 치우고, 화장은 지운 상태로<br>사진을 찍어 주세요.</p><p class="upload-constraints">JPG·PNG·WebP · 최대 5MB</p></div><input id="analysis-file" type="file" accept="image/jpeg,image/png,image/webp" hidden><div id="camera-area"></div><div id="photo-selected">${photoPreview()}</div><div class="push-bottom">${primary(`다음 ${icon("arrow")}`, "analyze")}</div></section>`;
}
function photoPreview() {
  return state.photo
    ? `<img class="photo-preview" src="${escape(state.photoURL)}" alt="분석 요청할 사진 미리보기"><p class="photo-name">${escape(state.photo.name)}</p><button class="preview-remove" data-action="remove-photo">사진 선택 취소</button>`
    : "";
}

function analyzing() {
  return `<section class="analysis-screen">
    <div class="analysis-ring" role="progressbar" aria-label="분석 요청 처리 진행률" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
      <svg viewBox="0 0 270 270" aria-hidden="true">
        <circle class="ring-track" cx="135" cy="135" r="120"/>
        <circle class="ring-progress" cx="135" cy="135" r="120" pathLength="100" stroke-dasharray="100 100" stroke-dashoffset="100"/>
        <g id="ring-tip" transform="rotate(0 135 135)"><circle class="ring-tip" cx="255" cy="135" r="9"/></g>
      </svg>
      <img src="/image/사진분석.png" alt="">
    </div>
    <p class="analysis-percentage" aria-live="off"><span id="analysis-percent">0</span>%<span class="mock-indicator" title="모델 내부의 추론 진행률이 아닌 분석 요청 처리 단계 표시">사진 기반 AI 분석</span></p>
    <h1>피부 패턴을<strong>비교하고 있어요</strong></h1>
    <p class="analysis-subtitle">잠시만 기다려 주세요</p>
    <ol class="card analysis-stages" aria-label="분석 요청 처리 단계">
      ${["사진 확인", "문진 답변 정리", "비슷한 패턴 찾는 중", "결과 정리"].map((label, i) => `<li class="analysis-stage ${i === 0 ? "is-active" : ""}" data-stage="${i}"><span class="stage-mark" aria-hidden="true"></span><span>${label}</span><span class="sr-only stage-status">${i === 0 ? "진행 중" : "대기"}</span></li>`).join("")}
    </ol>
    <p class="footer-notice">진단이 아닌 참고용 정보예요.</p>
  </section>`;
}

function setAnalysisStage(active) {
  document.querySelectorAll(".analysis-stage").forEach((stage, index) => {
    stage.classList.toggle("is-complete", index < active);
    stage.classList.toggle("is-active", index === active);
    stage.querySelector(".stage-status").textContent =
      index < active ? "완료" : index === active ? "진행 중" : "대기";
  });
}

function animateAnalysisProgress(target, duration, generation) {
  const from = Number(
    document.querySelector("#analysis-percent")?.textContent || 0,
  );
  return new Promise((resolve) => {
    const start = performance.now();
    function frame(now) {
      if (generation !== analysisGeneration || getPath() !== "/analyzing") {
        resolve(false);
        return;
      }
      const fraction = Math.min(1, (now - start) / duration);
      const value =
        fraction === 1 ? target : Math.floor(from + (target - from) * fraction);
      const ring = document.querySelector(".analysis-ring");
      if (!ring) {
        resolve(false);
        return;
      }
      ring.setAttribute("aria-valuenow", value);
      ring
        .querySelector(".ring-progress")
        .setAttribute("stroke-dashoffset", 100 - value);
      ring
        .querySelector("#ring-tip")
        .setAttribute("transform", `rotate(${value * 3.6} 135 135)`);
      if (value === 100) setAnalysisStage(4);
      document.querySelector("#analysis-percent").textContent = value;
      if (fraction < 1) requestAnimationFrame(frame);
      else resolve(true);
    }
    requestAnimationFrame(frame);
  });
}

function careCard(card, index) {
  const source = card.source;
  const type = {
    consultation: "진료 안내",
    prompt_consultation: "신속한 진료 안내",
    education: "질환 이해",
  }[card.type];
  return `<article class="card care-card"><span class="care-number">${index + 1}</span><div class="grow">${type ? `<span class="care-type">${type}</span>` : ""}<h3>${escape(card.title)}</h3><p>${escape(card.content)}</p>${card.scope === "facial_adult" ? '<p class="scope-label">성인 안면부 중심 자료</p>' : ""}<p class="source-summary">${escape(source.source_name)} · ${escape(source.license)}<br>한국어 요약·재구성</p><details><summary>출처 · 라이선스 자세히</summary><div class="source">${escape(source.authors?.join(", ") || source.source_name)}<br><a href="${escape(card.source_url)}" target="_blank" rel="noopener noreferrer">${escape(source.title)}</a><br><a href="${escape(source.license_url)}" target="_blank" rel="noopener noreferrer">${escape(source.license)}</a><br>${escape(source.attribution)}</div></details></div></article>`;
}

async function resultScreen(id) {
  const item = await api(`/analyses/${id}`);
  const guides = await api(
    `/care-guides?disease_id=${item.disease_id}&age_group=${encodeURIComponent(item.questionnaire.age_group)}`,
    { auth: false },
  );
  const candidates = item.candidates.slice(0, 3);
  const score = Math.round(
    (candidates.find((c) => c.disease_id === item.disease_id)?.score || 0) *
      100,
  );
  const deleteButton = ["/my", "/history"].includes(state.resultBack)
    ? `<button class="text-button danger" data-action="delete-analysis" data-id="${id}">삭제하기</button>`
    : "";
  const severity =
    item.disease_id === "AD"
      ? `<h2 class="section-label">중증도 참고 ${item.is_mock ? '<span class="count-note">· Mock 예시</span>' : ""}</h2><div class="card"><div class="row between"><h2>${severityNames[item.severity] || "제공되지 않음"}</h2><span class="small muted">${item.is_mock ? "임시 응답" : "모델 제공 값"}</span></div>${
          item.severity
            ? `<div class="severity-labels">${Object.entries(severityNames)
                .map(
                  ([k, v]) =>
                    `<span class="${k === item.severity ? "active" : ""}">${v}</span>`,
                )
                .join("")}</div>`
            : ""
        }${
          item.findings
            ? `<div class="findings">${Object.entries(item.findings)
                .map(
                  ([key, value]) =>
                    `<div class="row between"><span>${escape(key)}</span><span class="dots" aria-label="3단계 중 ${Number(value)}"><span class="filled">${"●".repeat(Math.min(3, Math.max(0, Number(value))))}</span>${"●".repeat(Math.max(0, 3 - Number(value)))}</span></div>`,
                )
                .join("")}</div>`
            : ""
        }<p class="small muted spaced-top">${item.is_mock ? "임상 척도로 검증된 평가가 아닌 화면 테스트 예시예요." : "아토피에 한해 제공되는 참고 정보예요."}</p></div>`
      : "";
  return `<section class="result-screen">${header(state.resultBack, deleteButton)}<div class="screen-intro"><h1>가장 비슷한 패턴은<strong>${shortNames[item.disease_id]}${["ACNE", "PSO", "NORMAL"].includes(item.disease_id) ? "이에요" : "예요"}</strong></h1><p>${date(item.created_at)} ${item.is_mock ? "테스트" : "분석"}</p></div><div class="${item.is_mock ? "mock-banner" : "note"}">${escape(item.notice)}</div><div class="score-card"><p class="score-label">${escape(item.score_label)}</p><p class="score-number">${score}%</p><small>${item.is_mock ? "실제 분석 점수·확률이 아닌 고정된 예시예요." : "모델이 제공한 점수이며 확정 진단을 뜻하지 않아요."}</small></div><h2 class="section-label">비슷한 패턴 TOP 3</h2><div class="card patterns">${candidates.map((c) => `<div class="pattern-row"><div class="row between"><span>${shortNames[c.disease_id] || escape(c.disease_id)}</span><span>${Math.round(c.score * 100)}%</span></div><progress value="${Number(c.score)}" max="1" aria-label="${shortNames[c.disease_id]} ${Math.round(c.score * 100)}퍼센트"></progress></div>`).join("")}</div>${severity}<h2 class="section-label">맞춤 관리 정보</h2><p class="section-description">${item.disease_id === "NORMAL" ? "정상 패턴에는 연결된 질환별 관리 정보가 없어요. 피부질환이 없다는 뜻은 아니에요." : "해당 질환의 일반 관리 정보예요. 중증도별 권장 사항은 아니에요."}</p><div class="stack">${guides.cards.slice(0, 4).map(careCard).join("")}</div>${
    guides.cards.length > 4
      ? `<details class="spaced-top"><summary class="link-button">관리 정보 모두 보기 (${guides.cards.length}개)</summary><div class="stack spaced-top">${guides.cards
          .slice(4)
          .map((c, i) => careCard(c, i + 4))
          .join("")}</div></details>`
      : ""
  }${guides.scope_notice ? `<p class="footer-notice">${escape(guides.scope_notice)}</p>` : ""}<div class="note">${escape(guides.notice)}<br>비영리 교육용 · 출처 확인, 임상의 검토 전<br>한국어 요약·재구성 자료입니다.</div>${item.disease_id !== "NORMAL" ? `<button class="text-button matching-settings" data-action="matching-settings" data-id="${id}" data-enabled="${item.matching_consent}" data-mock="${item.is_mock}">사용자 매칭 설정${item.matching_consent ? " · 동의함" : ""}</button>` : ""}<button class="primary" data-action="result-community" data-value="${item.disease_id === "NORMAL" ? "" : item.disease_id}">커뮤니티 확인하기 ${icon("arrow")}</button></section>`;
}

function postCard(post) {
  return `<button class="card post-card" data-go="/post/${post.id}"><span class="pill">${shortNames[post.disease_id]}</span><h2>${escape(post.title)}</h2><p class="post-excerpt">${escape(post.content)}</p><p class="post-meta">${escape(post.nickname)} · ${relative(post.created_at)} · 댓글 ${post.comment_count}</p></button>`;
}

async function community() {
  const filters = new URLSearchParams({ offset: state.postOffset });
  if (state.communityDisease) filters.set("disease_id", state.communityDisease);
  const posts = await api(`/posts?${filters}`);
  return `<section class="community-screen">${header("/home")}<h1 class="page-title">커뮤니티</h1><div class="chip-list" role="group" aria-label="질환 필터"><button class="chip ${!state.communityDisease ? "active" : ""}" data-action="community-filter" data-value="" aria-pressed="${!state.communityDisease}">전체</button>${Object.keys(
    diseases,
  )
    .map((c) => chip(c, state.communityDisease === c, "community-filter"))
    .join(
      "",
    )}</div><div id="posts">${posts.length ? posts.map(postCard).join("") : empty("아직 올라온 글이 없어요.<br>첫 번째 이야기를 나눠 주세요.")}</div>${more("more-posts", posts.length, 20)}${state.postOffset ? '<button class="load-more" data-action="first-posts">처음으로</button>' : ""}<button class="primary floating" data-go="/write">${icon("plus")} 글쓰기</button></section>`;
}

function commentCard(c) {
  return `<article class="card comment-card ${c.parent_id ? "reply" : ""}">${avatar(c.avatar, "tiny")}<div class="grow"><div class="comment-meta"><strong>${escape(c.nickname)}</strong><span class="muted">${relative(c.created_at)}</span>${!c.parent_id ? `<button data-action="reply" data-id="${c.id}" data-value="${escape(c.nickname)}">답글</button>` : '<span class="muted">답글</span>'}</div><p>${escape(c.content)}</p></div></article>`;
}
async function postDetail(id) {
  const [post, comments, files] = await Promise.all([
    api(`/posts/${id}`),
    api(`/posts/${id}/comments?offset=${state.commentOffset}`),
    api(`/attachments?post_id=${id}`),
  ]);
  return `<section class="post-detail">${header("/community")}<h1 class="page-title">게시글</h1><article class="card"><span class="pill">${shortNames[post.disease_id]}</span><h1>${escape(post.title)}</h1><div class="row author-line">${avatar(post.avatar, "tiny")}<span>${escape(post.nickname)} · ${relative(post.created_at)}</span></div><p class="post-body">${escape(post.content)}</p><div class="post-attachments">${files.map((f) => `<a href="${escape(f.url)}" target="_blank" rel="noopener noreferrer"><img src="${escape(f.url)}" alt="게시글 첨부 사진" loading="lazy"></a>`).join("")}</div><div class="post-actions"><button class="${post.liked ? "liked" : ""}" data-action="like" data-id="${id}" data-liked="${post.liked}">${icon("heart")} 공감 ${post.like_count}</button><span>댓글 ${post.comment_count}</span><button data-action="share" data-id="${id}">공유</button></div></article><h2 class="section-label">댓글 ${post.comment_count}</h2><div id="comments">${comments.map(commentCard).join("") || '<p class="empty">첫 댓글을 남겨 주세요.</p>'}</div>${more("more-comments", comments.length, 30)}${state.commentOffset ? '<button class="load-more" data-action="first-comments">처음 댓글 보기</button>' : ""}<div id="reply-target" class="reply-target" ${state.reply ? "" : "hidden"}>${state.reply ? `${escape(state.reply.name)}님에게 답글` : ""}<button data-action="cancel-reply">취소</button></div><form class="composer" id="comment-form" data-id="${id}"><label class="toggle vertical"><input id="comment-anonymous" type="checkbox" checked><span>익명</span></label><input class="input" name="content" aria-label="댓글" placeholder="댓글을 입력하세요" required maxlength="500"><button type="submit" class="send-button" aria-label="댓글 등록">${icon("up")}</button></form></section>`;
}

function writeScreen() {
  return `<section class="compose-screen">${header("/community", '<button class="link-button" data-action="submit-post">등록</button>')}<h1 class="page-title">글쓰기</h1><form id="post-form"><div class="field"><span>질환 선택</span><div class="chip-list">${Object.keys(
    diseases,
  )
    .map((c) => chip(c, state.postDisease === c, "post-disease"))
    .join(
      "",
    )}</div></div><label class="field"><span>제목</span><input class="input" name="title" placeholder="제목을 입력하세요" required maxlength="100"></label><label class="field"><span>내용</span><textarea class="input" name="content" placeholder="피부 고민이나 관리 경험을 자유롭게 나눠 주세요." required maxlength="1000"></textarea><span class="counter" id="post-count">0 / 1000</span></label><div class="field"><div class="row between spaced-bottom"><span class="bold small">사진 첨부 (선택)</span><span class="count-note" id="file-count">${state.postFiles.length} / 3</span></div><div class="attachment-choices"><div id="post-previews" class="attachment-choices"></div><button type="button" class="attach-box" data-action="post-files" aria-label="사진 첨부">+</button><label class="toggle grow between">익명으로 올리기<input id="post-anonymous" type="checkbox" checked></label></div><input id="post-files" type="file" accept="image/jpeg,image/png,image/webp" multiple hidden></div><p class="footer-notice">사진은 선택 시 커뮤니티에 공개돼요. 얼굴·개인정보에 주의해 주세요.<br>진단이나 처방처럼 보이는 내용은 다른 사람에게 오해를 줄 수 있어요.</p><p id="post-error" class="field-error" role="alert"></p><button class="primary" type="submit">등록하기</button></form></section>`;
}

function roomCard(room, discover = false) {
  return `<div class="card room-card">${avatar(room.avatar)}<button class="grow" data-action="${discover && !room.joined ? "join-room" : "open-room"}" data-id="${room.id}"><h2>${escape(room.name)}</h2><p>${discover ? `${room.member_count}명 · ${shortNames[room.disease_id] || ""}` : `${room.kind === "group" ? `${room.member_count}명 · ` : ""}${escape(room.last_message || "아직 대화가 없어요")}`}</p></button>${discover ? `<button class="secondary" data-action="${room.joined ? "open-room" : "join-room"}" data-id="${room.id}">${room.joined ? "열기" : "참여"}</button>` : room.unread ? `<span class="unread">${room.unread}</span>` : ""}</div>`;
}

async function chatList() {
  const rooms = await api(`/chat-rooms?offset=${state.roomOffset}`);
  return `<section class="chat-list-screen">${header("/home")}<h1 class="page-title">채팅</h1><div class="segmented"><button class="${state.chatTab === "group" ? "active" : ""}" data-action="chat-tab" data-value="group">그룹</button><button class="${state.chatTab === "direct" ? "active" : ""}" data-action="chat-tab" data-value="direct">1:1</button></div><div class="room-list">${
    rooms
      .filter((r) => r.kind === state.chatTab)
      .map((r) => roomCard(r))
      .join("") ||
    empty(
      state.chatTab === "group"
        ? "참여 중인 그룹이 없어요.<br>비슷한 고민을 나눌 방을 찾아보세요."
        : "아직 1:1 대화가 없어요.<br>그룹 참여자의 프로필에서 대화를 시작해 보세요.",
    )
  }${more("more-rooms", rooms.length, 20)}${state.roomOffset ? '<button class="load-more" data-action="first-rooms">처음으로</button>' : ""}</div><button class="primary floating" data-go="/rooms/new">${icon("plus")} 새 채팅</button></section>`;
}

async function newRoom() {
  const rooms = await api("/chat-rooms?discover=true");
  const matches = await api("/matches");
  return `<section class="room-discovery">${header("/chats", '<label class="toggle vertical"><input id="room-anonymous" type="checkbox" checked><span>익명</span></label>')}<form class="card room-create" id="room-form"><h2>새 방 만들기</h2><input name="name" class="input" placeholder="방 이름 (예: 겨울 아토피 보습 이야기)" maxlength="50" required aria-label="방 이름"><p class="small subtle spaced-bottom">질환 태그</p><div class="chip-list">${Object.keys(
    diseases,
  )
    .map((c) => chip(c, state.roomDisease === c, "room-disease"))
    .join(
      "",
    )}</div><p class="small muted spaced-top">최대 50명 · 누구나 들어올 수 있어요</p><button type="submit" class="primary">방 만들기</button><p class="field-error" id="room-error" role="alert"></p></form><h2 class="section-label">참여할 수 있는 방</h2><form id="room-search-form" class="spaced-bottom" role="search"><input name="q" type="search" enterkeyhint="search" class="input search" placeholder="방 이름이나 질환으로 찾기" maxlength="50" aria-label="채팅방 검색"></form><div id="discovered-rooms">${rooms.map((r) => roomCard(r, true)).join("") || empty("아직 만들어진 방이 없어요.")}${more("discover-more", rooms.length, 20)}</div><details class="matches"><summary class="link-button">비슷한 사용자 매칭${matches.length ? ` (${matches.length}명)` : ""}</summary><p class="match-caption">서로 매칭에 동의한 실제 분석 결과만 비교해요.<br>Mock 결과는 제외돼요.</p>${matches.length ? matches.map((m) => `<div class="card room-card">${avatar(m.avatar)}<div class="grow"><h2>${escape(m.nickname)}</h2><p>${shortNames[m.disease_id]} 일치${m.same_severity ? " · 중증도 일치" : ""}</p></div><button class="secondary" data-action="match-chat" data-id="${m.user_id}">대화</button></div>`).join("") : '<p class="empty">현재 매칭 가능한 사용자가 없어요.</p>'}</details></section>`;
}

function messageHTML(message) {
  const member = state.members.find((m) => m.user_id === message.sender_id);
  const mine = message.sender_id === state.profile?.id;
  const files = state.chatFiles.filter((f) => f.message_id === message.id);
  return `<article class="chat-message ${mine ? "mine" : ""}" data-message="${message.id}">${mine ? "" : `<button data-action="member-profile" data-id="${message.sender_id}" aria-label="${escape(member?.nickname || "참여자")} 프로필">${avatar(member?.avatar || "AD")}</button>`}<div class="message-content">${mine ? "" : `<p class="message-author">${escape(member?.nickname || "이전 참여자")}</p>`}<div class="bubble">${escape(message.content)}${files.map((f) => `<span class="message-file"><a href="${escape(f.url)}" target="_blank" rel="noopener noreferrer">${f.mime.startsWith("image/") ? `<img src="${escape(f.url)}" alt="채팅 첨부 사진" loading="lazy">` : escape(f.name)}</a></span>`).join("")}</div><time class="message-time">${clock(message.created_at)}</time></div></article>`;
}

async function chatScreen(id) {
  const [room, members, messages, files] = await Promise.all([
    api(`/chat-rooms/${id}`),
    api(`/chat-rooms/${id}/members`),
    api(`/chat-rooms/${id}/messages`),
    api(`/attachments?room_id=${id}`),
  ]);
  state.room = room;
  state.members = members;
  state.messages = messages.reverse();
  state.chatFiles = files;
  state.chatMore = messages.length === 40;
  return `<section class="chat-screen"><header class="chat-header"><button class="icon-button" data-go="/chats" aria-label="채팅 목록">${icon("back")}</button><div class="grow"><h1>${escape(room.name)}</h1><small>${room.kind === "group" ? `${room.member_count}명` : "1:1 대화"}</small></div><button class="icon-button" data-action="room-info" aria-label="채팅방 정보">${icon("more")}</button></header><p id="realtime-status" class="small muted center" role="status">실시간 연결 중…</p>${room.kind === "direct" ? '<p class="chat-system">함께 있는 공간에서 시작된 대화예요.</p>' : ""}<div id="older-messages">${state.chatMore ? '<button class="load-more" data-action="older-messages">이전 메시지</button>' : ""}</div><div id="messages">${messageListHTML()}</div><div id="chat-bottom" class="scroll-anchor"></div><p id="chat-draft" class="attachment-draft" hidden></p><form id="message-form" class="composer"><button type="button" class="icon-button" data-action="chat-file" aria-label="사진 또는 PDF 첨부">${icon("plus")}</button><input class="input" name="content" placeholder="메시지 보내기" aria-label="메시지" maxlength="1000"><button class="send-button" type="submit" aria-label="메시지 전송">${icon("up")}</button><input id="chat-file" type="file" accept="image/jpeg,image/png,image/webp,application/pdf" hidden></form></section>`;
}

function messageListHTML() {
  if (!state.messages.length)
    return empty("아직 대화가 없어요.<br>첫 인사를 건네 보세요.");
  let lastDay = "";
  return state.messages
    .map((m) => {
      const day = date(m.created_at);
      const html = `${day !== lastDay ? `<p class="chat-day">${day}</p>` : ""}${messageHTML(m)}`;
      lastDay = day;
      return html;
    })
    .join("");
}

async function refreshChat() {
  if (!getPath().startsWith("/chat/")) return;
  if (chatLoading) {
    chatPending = true;
    return;
  }
  chatLoading = true;
  const id = getPath().split("/")[2];
  try {
    const nearBottom =
      document.documentElement.scrollHeight -
        window.scrollY -
        window.innerHeight <
      180;
    const [messages, members, files] = await Promise.all([
      api(`/chat-rooms/${id}/messages`),
      api(`/chat-rooms/${id}/members`),
      api(`/attachments?room_id=${id}`),
    ]);
    if (getPath() !== `/chat/${id}`) return;
    const all = new Map([...state.messages, ...messages].map((m) => [m.id, m]));
    state.messages = [...all.values()].sort(
      (a, b) =>
        a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id),
    );
    state.members = members;
    state.chatFiles = files;
    document.querySelector("#messages").innerHTML = messageListHTML();
    if (nearBottom)
      document.querySelector("#chat-bottom")?.scrollIntoView({ block: "end" });
    await api(`/chat-rooms/${id}/membership`, {
      method: "PATCH",
      body: { read: true },
    });
  } catch (error) {
    toast(error.message);
  } finally {
    chatLoading = false;
    if (chatPending) {
      chatPending = false;
      refreshChat();
    }
  }
}

async function myPage() {
  const records = await api("/analyses");
  const latest = records[0];
  return `<section class="my-screen">${header("/home")}<h1 class="page-title">마이페이지</h1><button class="row profile-row" data-go="/profile">${avatar(state.profile.avatar, "large")}<div class="grow"><h2>${escape(state.profile.nickname)}</h2><p>${latest ? `${shortNames[latest.disease_id]}${latest.is_mock ? " · Mock 예시" : ""}` : "아직 분석 기록이 없어요"}</p></div></button><div class="row between section-label"><h2>내 병변 결과</h2><button class="icon-button" data-go="/history" aria-label="분석 기록 모두 보기">${icon("chevron")}</button></div><div class="card list-card">${
    records
      .slice(0, 2)
      .map(
        (a) =>
          `<button class="list-link" data-go="/result/${a.id}"><span>${shortNames[a.disease_id]} ${Math.round((a.candidates[0]?.score || 0) * 100)}%${a.is_mock ? " · Mock" : ""}<small>${date(a.created_at)}${a.disease_id === "AD" && a.severity ? ` · ${severityNames[a.severity]}` : ""}</small></span>${icon("chevron")}</button>`,
      )
      .join("") || '<p class="empty">저장된 분석 결과가 없어요.</p>'
  }</div><div class="card list-card"><button class="list-link" data-go="/my-posts">내가 쓴 글 ${icon("chevron")}</button><button class="list-link" data-action="logout">로그아웃</button></div></section>`;
}

function profileScreen() {
  return `<section class="profile-form">${header("/my")}<h1 class="page-title">프로필 관리</h1><form id="profile-form"><label class="field"><span>아이디</span><input class="input" value="${escape(state.profile.username)}" disabled></label><label class="field"><span>닉네임</span><input class="input" name="nickname" value="${escape(state.profile.nickname)}" required maxlength="20"></label><p class="small bold">프로필 캐릭터</p><div class="avatar-options">${Object.keys(
    diseases,
  )
    .map(
      (c) =>
        `<button type="button" data-action="profile-avatar" data-value="${c}" class="${state.profile.avatar === c ? "active" : ""}" aria-label="${diseases[c]} 캐릭터" aria-pressed="${state.profile.avatar === c}">${avatar(c)}</button>`,
    )
    .join(
      "",
    )}</div><label class="check-row"><input id="share-profile" type="checkbox" ${state.profile.share_profile ? "checked" : ""}><span>익명이 아닌 채팅 프로필에 질환·성별·연령대 공개</span></label><p class="note spaced-top">기본적으로 분석 결과는 나에게만 보여요. 공개에 동의해도 문진 전체·사진·점수·중증도는 공개하지 않아요. 사용자 매칭 동의는 각 결과 화면에서 별도로 설정해요.</p><button type="submit" class="primary">저장하기</button><p id="profile-error" class="field-error" role="alert"></p></form></section>`;
}

async function historyScreen() {
  const records = await api(`/analyses?offset=${state.historyOffset}`);
  return `<section>${header("/my")}<h1 class="page-title">내 병변 결과</h1>${records.map((a) => `<button class="card history-card" data-go="/result/${a.id}"><div class="row between"><h2>${shortNames[a.disease_id]}${a.is_mock ? " · Mock 예시" : ""}</h2>${icon("chevron")}</div><small>${date(a.created_at)}${a.disease_id === "AD" && a.severity ? ` · ${severityNames[a.severity]}` : ""}</small></button>`).join("") || empty("아직 분석 기록이 없어요.")}${more("more-history", records.length, 20)}${state.historyOffset ? '<button class="load-more" data-action="first-history">처음으로</button>' : ""}</section>`;
}

async function myPosts() {
  const posts = await api(`/posts?mine=true&offset=${state.postOffset}`);
  return `<section>${header("/my")}<h1 class="page-title">내가 쓴 글</h1>${posts.map(postCard).join("") || empty("아직 작성한 글이 없어요.")}${more("more-posts", posts.length, 20)}</section>`;
}

async function render() {
  clearInterval(authCooldownTimer);
  const sequence = ++renderId;
  const path = getPath();
  if (path === "/analyzing" && analysisRunId !== analysisGeneration) {
    history.replaceState(null, "", "#/photo");
    return render();
  }
  if (path !== "/analyzing") analysisGeneration++;
  document.querySelector(".app-shell").dataset.screen = path.split("/")[1];
  const parts = path.split("/");
  closeOverlay();
  clearTimeout(reconnectTimer);
  await stopChat();
  stopCamera();
  state.chatFile = null;
  if (currentPath !== path) {
    if (path === "/write") state.postDisease = state.communityDisease;
    if (path.startsWith("/result/")) {
      state.resultBack = ["/my", "/history"].includes(currentPath)
        ? currentPath
        : currentPath
          ? "/home"
          : "/my";
    }
    if (currentPath === "/write") {
      state.postFiles.forEach((file) => URL.revokeObjectURL(file.url));
      state.postFiles = [];
    }
    state.pin = "";
    if (!path.startsWith("/post/")) {
      state.reply = null;
      state.commentOffset = 0;
    }
    if (!path.startsWith("/community") && path !== "/my-posts")
      state.postOffset = 0;
  }
  currentPath = path;
  const active = [
    "/community",
    "/chats",
    "/my",
    "/history",
    "/my-posts",
    "/profile",
  ].includes(path);
  nav.hidden = !active;
  app.classList.toggle("with-nav", active);
  nav.innerHTML = [
    ["분석", "/home"],
    ["커뮤니티", "/community"],
    ["채팅방", "/chats"],
    ["마이페이지", "/my"],
  ]
    .map(
      ([label, target]) =>
        `<a href="#${target}" class="${target === path || (target === "/my" && ["/history", "/my-posts", "/profile"].includes(path)) ? "active" : ""}" ${target === path ? 'aria-current="page"' : ""}>${label}</a>`,
    )
    .join("");
  app.innerHTML = '<div class="loading">화면을 불러오고 있어요</div>';
  try {
    let html;
    switch (parts[1]) {
      case "welcome":
        html = welcome();
        break;
      case "login":
        html = authScreen(false);
        break;
      case "signup":
        html = authScreen(true);
        break;
      case "home":
        html = home();
        break;
      case "questionnaire":
        html = questionnaire();
        break;
      case "consent":
        html = consentScreen();
        break;
      case "photo":
        html = photoScreen();
        break;
      case "analyzing":
        html = analyzing();
        break;
      case "result":
        html = await resultScreen(parts[2]);
        break;
      case "community":
        html = await community();
        break;
      case "post":
        html = await postDetail(parts[2]);
        break;
      case "write":
        await ensureLogin();
        html = writeScreen();
        break;
      case "chats":
        html = await chatList();
        break;
      case "rooms":
        html = await newRoom();
        break;
      case "chat":
        html = await chatScreen(parts[2]);
        break;
      case "my":
        html = await myPage();
        break;
      case "history":
        html = await historyScreen();
        break;
      case "profile":
        await ensureLogin();
        html = profileScreen();
        break;
      case "my-posts":
        html = await myPosts();
        break;
      default:
        html = `${header("/home")}${empty("페이지를 찾을 수 없어요.")}<a class="primary" href="#/home">처음으로</a>`;
    }
    if (sequence !== renderId) return;
    app.innerHTML = html;
    document.title = `${{ welcome: "맑은 피부를 향한 첫 기록", login: "로그인", signup: "회원가입", home: "오늘은 무엇을 할까요?", community: "커뮤니티", chats: "채팅", my: "마이페이지" }[parts[1]] || "피부 기록"} · 맑음`;
    window.scrollTo(0, 0);
    app.focus({ preventScroll: true });
    if (parts[1] === "chat") {
      await watchRoom(
        parts[2],
        () => refreshChat(),
        (status) => {
          if (getPath() !== path) return;
          const el = document.querySelector("#realtime-status");
          if (el) {
            el.hidden = status === "SUBSCRIBED";
            el.textContent =
              status === "SUBSCRIBED"
                ? ""
                : "연결을 확인하고 있어요. 재연결 시 대화를 다시 불러와요.";
          }
          if (status === "SUBSCRIBED") refreshChat();
          if (["CHANNEL_ERROR", "TIMED_OUT", "CLOSED"].includes(status)) {
            reconnectTimer = setTimeout(() => {
              if (getPath() === path) render();
            }, 5000);
          }
        },
      );
      await api(`/chat-rooms/${parts[2]}/membership`, {
        method: "PATCH",
        body: { read: true },
      });
      document.querySelector("#chat-bottom")?.scrollIntoView({ block: "end" });
    }
  } catch (error) {
    if (sequence !== renderId) return;
    app.innerHTML = `${header("/home")}<div class="error-box"><p>${escape(error.message)}</p><button class="secondary" data-${error.login ? 'go="/login"' : 'action="retry"'}>${error.login ? "로그인하기" : "다시 시도"}</button></div>`;
  }
}

async function ensureLogin() {
  if (!sdk || !(await sdk.auth.getSession()).data.session) {
    const error = new Error("로그인 후 이용해 주세요.");
    error.login = true;
    throw error;
  }
  if (!state.profile) state.profile = await api("/me");
}

function updatePin(value) {
  state.pin = value.replace(/\D/g, "").slice(0, 6);
  const input = document.querySelector("#pin");
  if (input) input.value = state.pin;
  app.querySelectorAll(".pin-box").forEach((el, i) => {
    el.textContent = i < state.pin.length ? "●" : "";
    el.classList.toggle("focused", i === state.pin.length);
  });
}
function setChips(button) {
  for (const sibling of button.parentElement.querySelectorAll("button")) {
    const active = sibling === button;
    sibling.classList.toggle("active", active);
    sibling.setAttribute("aria-pressed", active);
  }
}
async function run(task, errorId) {
  if (busy) return;
  busy = true;
  const controls = [
    ...document.querySelectorAll(
      'button[type="submit"], button[data-action="submit-post"], button[data-action="analyze"]',
    ),
  ];
  controls.forEach((b) => {
    b.disabled = true;
  });
  try {
    await task();
  } catch (error) {
    const target = errorId && document.querySelector(errorId);
    if (target) target.textContent = error.message;
    else toast(error.message);
    if (error.retryAfter && errorId === "#auth-error") {
      const button = document.querySelector('#auth-form button[type="submit"]');
      if (button) {
        clearInterval(authCooldownTimer);
        const originalText = button.textContent;
        const retryAt = Date.now() + error.retryAfter * 1000;
        button.dataset.cooldown = "true";
        const update = () => {
          const seconds = Math.max(0, Math.ceil((retryAt - Date.now()) / 1000));
          button.textContent = seconds
            ? `${seconds}초 후 다시 시도`
            : originalText;
          button.disabled = seconds > 0;
          if (!seconds || !button.isConnected) {
            clearInterval(authCooldownTimer);
            delete button.dataset.cooldown;
          }
        };
        authCooldownTimer = setInterval(update, 1000);
        update();
      }
    }
  } finally {
    busy = false;
    controls.forEach((b) => {
      if (b.isConnected && !b.dataset.cooldown) b.disabled = false;
    });
  }
}

async function startCamera() {
  state.photoMode = "camera";
  app
    .querySelectorAll(".photo-option")
    .forEach((el, i) => el.classList.toggle("selected", i === 0));
  if (!navigator.mediaDevices?.getUserMedia) {
    toast(
      "촬영은 HTTPS 또는 localhost에서 사용할 수 있어요. 사진 업로드를 이용해 주세요.",
    );
    return;
  }
  stopCamera();
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user", width: { ideal: 1200 } },
      audio: false,
    });
    if (getPath() !== "/photo") {
      stopCamera();
      return;
    }
    document.querySelector("#camera-area").innerHTML =
      '<video class="camera-view" autoplay muted playsinline aria-label="카메라 미리보기"></video><div class="camera-actions"><button class="primary" data-action="take-photo">사진 찍기</button><button class="secondary" data-action="close-camera">닫기</button></div>';
    document.querySelector("video").srcObject = mediaStream;
  } catch {
    toast("카메라 권한을 확인해 주세요. 업로드로도 진행할 수 있어요.");
  }
}

function choosePhoto(file) {
  if (!file) return;
  if (
    file.size > 5 * 1024 * 1024 ||
    !["image/jpeg", "image/png", "image/webp"].includes(file.type)
  )
    throw new Error("5MB 이하의 JPG·PNG·WebP 사진을 선택해 주세요.");
  clearPhoto();
  state.photo = file;
  state.photoURL = URL.createObjectURL(file);
  document.querySelector("#photo-selected").innerHTML = photoPreview();
}

async function submitAnalysis() {
  await ensureLogin();
  if (!state.consent) {
    toast("사진 이용 안내에 동의해 주세요.");
    go("/consent");
    return;
  }
  if (!state.photo) throw new Error("분석할 사진을 촬영하거나 선택해 주세요.");
  if (Object.keys(state.answers).length !== 5) {
    go("/questionnaire");
    throw new Error("문진을 먼저 완료해 주세요.");
  }
  const generation = ++analysisGeneration;
  analysisRunId = generation;
  const active = () =>
    generation === analysisGeneration && getPath() === "/analyzing";
  history.pushState(null, "", "#/analyzing");
  await render();
  try {
    const image = new Image();
    image.src = state.photoURL;
    await image.decode();
    if (
      image.naturalWidth < 64 ||
      image.naturalHeight < 64 ||
      image.naturalWidth * image.naturalHeight > 16000000
    )
      throw new Error("64px 이상, 1,600만 화소 이하의 사진을 선택해 주세요.");
    if (!(await animateAnalysisProgress(25, 500, generation))) return;
    setAnalysisStage(1);
    const form = new FormData();
    form.set("file", state.photo);
    form.set("questionnaire", JSON.stringify(state.answers));
    form.set("direction", state.direction);
    form.set("photo_consent", "true");
    if (!(await animateAnalysisProgress(45, 500, generation))) return;
    setAnalysisStage(2);
    const [result] = await Promise.all([
      api("/analyses", { method: "POST", body: form }),
      animateAnalysisProgress(85, 1400, generation),
    ]);
    if (!active()) return;
    setAnalysisStage(3);
    if (!(await animateAnalysisProgress(100, 650, generation))) return;
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (!active()) return;
    clearPhoto();
    history.replaceState(null, "", `#/result/${result.id}`);
    await render();
  } catch (error) {
    if (!active()) return;
    analysisGeneration++;
    history.replaceState(null, "", "#/photo");
    await render();
    if (error.name === "EncodingError")
      throw new Error("사진을 읽을 수 없어요. 다른 사진을 선택해 주세요.");
    throw error;
  } finally {
    if (analysisRunId === generation) analysisRunId = null;
  }
}

function renderPostPreviews() {
  document.querySelector("#post-previews").innerHTML = state.postFiles
    .map(
      (f, i) =>
        `<div class="attachment-thumb"><img src="${escape(f.url)}" alt="첨부 사진 ${i + 1}"><button type="button" data-action="remove-post-file" data-index="${i}" aria-label="첨부 사진 ${i + 1} 삭제">×</button></div>`,
    )
    .join("");
  document.querySelector("#file-count").textContent =
    `${state.postFiles.length} / 3`;
}

async function submitPost(form) {
  if (!form.reportValidity()) return;
  if (!state.postDisease) throw new Error("글을 등록할 질환을 선택해 주세요.");
  const data = new FormData(form);
  const post = await api("/posts", {
    method: "POST",
    body: {
      disease_id: state.postDisease,
      title: data.get("title"),
      content: data.get("content"),
      anonymous: document.querySelector("#post-anonymous").checked,
    },
  });
  let failed = 0;
  for (const file of state.postFiles) {
    const body = new FormData();
    body.set("post_id", post.id);
    body.set("file", file.file);
    try {
      await api("/attachments", { method: "POST", body });
    } catch {
      failed++;
    }
    URL.revokeObjectURL(file.url);
  }
  state.postFiles = [];
  go(`/post/${post.id}`);
  toast(
    failed
      ? `글은 등록됐지만 사진 ${failed}개를 올리지 못했어요.`
      : "이야기를 등록했어요.",
  );
}

async function showMember(id) {
  const member = state.members.find((m) => m.user_id === id);
  if (!member) {
    toast("현재 참여 중인 사용자가 아니에요.");
    return;
  }
  openOverlay(
    `<div class="profile">${avatar(member.avatar, "large")}<h2>${escape(member.nickname)}</h2><p>${member.disease_id ? `${shortNames[member.disease_id]}${member.is_mock ? " · Mock 예시" : ""}` : "피부 정보 비공개"}${member.gender ? ` · ${member.gender === "female" ? "여성" : "남성"}` : ""}${member.age_group ? ` · ${escape(member.age_group)}세` : ""}</p><p>함께 있는 방 · ${escape(state.room.name)}</p>${member.is_me ? "" : primary("1:1 대화하기", "direct-chat", `data-id="${id}"`)}<p class="panel-caption spaced-top">상대가 공개에 동의한 정보만 표시해요.</p></div>`,
  );
  overlay.querySelector(".sheet").classList.add("profile");
}

async function roomInfo() {
  const room = await api(`/chat-rooms/${state.room.id}`);
  state.room = room;
  state.members = await api(`/chat-rooms/${room.id}/members`);
  if (room.kind === "direct") {
    const other = state.members.find((m) => !m.is_me);
    openOverlay(
      `<button class="list-link" data-action="member-profile" data-id="${other?.user_id}">프로필 보기</button><label class="toggle list-link">알림 켜기<input id="room-notifications" type="checkbox" ${!room.muted ? "checked" : ""}></label><button class="list-link" data-action="room-files">사진 · 파일 모아 보기</button><button class="list-link danger" data-action="leave-room">채팅방 나가기</button><p class="panel-caption">나가면 대화 내용이 내 목록에서 사라져요. 상대방 기록은 유지돼요.</p>`,
      true,
    );
  } else {
    openOverlay(
      `<h2>채팅방 정보</h2><div class="room-info-card"><h3>${escape(room.name)}</h3><p class="spaced-top"><span class="pill">${shortNames[room.disease_id]}</span></p><small>참여자 ${room.member_count}명 · ${date(room.created_at)} 개설</small></div><div class="row between"><h3>참여자 ${state.members.length}</h3><button class="link-button" data-action="all-members">전체 보기</button></div>${state.members.map((m) => `<button class="member-button" data-action="member-profile" data-id="${m.user_id}">${avatar(m.avatar)}<span class="grow"><strong>${escape(m.nickname)}${m.is_me ? " (나)" : ""}${m.user_id === room.owner_id ? " · 방장" : ""}</strong><small>${m.disease_id ? shortNames[m.disease_id] : "피부 정보 비공개"}${m.age_group ? ` · ${escape(m.age_group)}` : ""}</small></span>${icon("chevron")}</button>`).join("")}<hr class="divider"><label class="toggle">알림<input id="room-notifications" type="checkbox" ${!room.muted ? "checked" : ""}></label><button class="list-link" data-action="room-files">사진 · 파일 모아 보기 ${icon("chevron")}</button><hr class="divider"><button class="list-link danger" data-action="leave-room">채팅방 나가기</button><p class="panel-caption">방장이 나가면 다음 참여자에게 방장이 넘어가요.</p>`,
      true,
    );
    overlay.querySelectorAll(".member-button").forEach((button, index) => {
      button.hidden = index >= 4;
    });
    overlay.querySelector('[data-action="all-members"]').hidden =
      state.members.length <= 4;
  }
}

async function showFiles(offset = 0) {
  const files = await api(
    `/attachments?room_id=${state.room.id}&offset=${offset}`,
  );
  openOverlay(
    `<h2>사진 · 파일 모아 보기</h2><p class="panel-caption spaced-bottom">링크는 1분 동안 유효해요. 만료되면 다시 열어 주세요.</p><div class="file-list">${files.map((f) => `<a href="${escape(f.url)}" target="_blank" rel="noopener noreferrer">${f.mime.startsWith("image/") ? `<img src="${escape(f.url)}" alt="채팅 첨부 사진" loading="lazy">` : ""}${escape(f.name)}<br><small class="muted">${date(f.created_at)}</small></a>`).join("") || '<p class="empty files-empty">아직 첨부파일이 없어요.</p>'}</div>${files.length === 30 ? `<button class="load-more" data-action="more-files" data-offset="${offset + 30}">다음 파일</button>` : ""}`,
  );
}

document.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;
  if (button.dataset.go) {
    event.preventDefault();
    go(button.dataset.go);
    return;
  }
  if (button.dataset.key !== undefined) {
    updatePin(
      button.dataset.key === "backspace"
        ? state.pin.slice(0, -1)
        : state.pin + button.dataset.key,
    );
    return;
  }
  if (button.dataset.answer) {
    state.answers[button.dataset.answer] =
      button.dataset.answer === "itchy"
        ? button.dataset.value === "true"
        : button.dataset.value;
    setChips(button);
    return;
  }
  const { action, value, id } = button.dataset;
  if (!action) return;
  event.preventDefault();
  const simpleActions = {
    "go-login": () => go("/login"),
    "all-members": () => {
      overlay.querySelectorAll(".member-button").forEach((member) => {
        member.hidden = false;
      });
      button.hidden = true;
    },
    "matching-settings": () =>
      openOverlay(
        `<h2>사용자 매칭 설정</h2><div class="consent-box"><label class="check-row"><input type="checkbox" id="matching-consent" data-id="${id}" data-mock="${button.dataset.mock}" ${button.dataset.enabled === "true" ? "checked" : ""}><span>분석 결과를 사용자 매칭에 활용하는 데 동의해요.</span></label><p>질환과, 아토피의 경우 중증도 일치 여부를 비교해요. 문진·사진·전체 결과는 공개하지 않아요. 언제든 해제할 수 있어요.${button.dataset.mock === "true" ? "<br>Mock 결과는 실제 사용자 매칭에 사용하지 않아요." : ""}</p></div>`,
      ),
    close: closeOverlay,
    retry: render,
    "question-next": () => {
      if (Object.keys(state.answers).length < 5)
        toast("문진 항목 5개를 모두 선택해 주세요.");
      else go("/consent");
    },
    "consent-next": () => {
      state.consent = document.querySelector("#photo-consent").checked;
      if (state.consent) go("/photo");
      else toast("안내를 확인하고 동의해 주세요.");
    },
    "pick-photo": () => {
      state.photoMode = "upload";
      stopCamera();
      document.querySelector("#camera-area").innerHTML = "";
      app
        .querySelectorAll(".photo-option")
        .forEach((el, i) => el.classList.toggle("selected", i === 1));
      document.querySelector("#analysis-file").click();
    },
    "remove-photo": () => {
      clearPhoto();
      document.querySelector("#photo-selected").innerHTML = "";
    },
    "close-camera": () => {
      stopCamera();
      document.querySelector("#camera-area").innerHTML = "";
    },
    direction: () => {
      state.direction = value;
      setChips(button);
    },
    "community-filter": () => {
      state.communityDisease = value;
      state.postOffset = 0;
      render();
    },
    "result-community": () => {
      state.communityDisease = value;
      state.postOffset = 0;
      go("/community");
    },
    "post-disease": () => {
      state.postDisease = value;
      setChips(button);
    },
    "room-disease": () => {
      state.roomDisease = value;
      setChips(button);
    },
    "post-files": () => document.querySelector("#post-files").click(),
    "remove-post-file": () => {
      const [file] = state.postFiles.splice(Number(button.dataset.index), 1);
      URL.revokeObjectURL(file.url);
      renderPostPreviews();
    },
    "submit-post": () => document.querySelector("#post-form").requestSubmit(),
    "chat-tab": () => {
      state.chatTab = value;
      render();
    },
    "more-posts": () => {
      state.postOffset += 20;
      render();
    },
    "first-posts": () => {
      state.postOffset = 0;
      render();
    },
    "more-history": () => {
      state.historyOffset += 20;
      render();
    },
    "first-history": () => {
      state.historyOffset = 0;
      render();
    },
    "more-rooms": () => {
      state.roomOffset += 20;
      render();
    },
    "first-rooms": () => {
      state.roomOffset = 0;
      render();
    },
    "more-comments": () => {
      state.commentOffset += 30;
      render();
    },
    "first-comments": () => {
      state.commentOffset = 0;
      render();
    },
    "open-room": () => go(`/chat/${id}`),
    reply: () => {
      state.reply = { id, name: value };
      const target = document.querySelector("#reply-target");
      target.hidden = false;
      target.innerHTML = `${escape(value)}님에게 답글 <button data-action="cancel-reply">취소</button>`;
      document.querySelector('#comment-form input[name="content"]').focus();
    },
    "cancel-reply": () => {
      state.reply = null;
      document.querySelector("#reply-target").hidden = true;
    },
    "profile-avatar": () => {
      state.profile.avatar = value;
      setChips(button);
    },
    "chat-file": () => document.querySelector("#chat-file").click(),
  };
  if (simpleActions[action]) {
    simpleActions[action]();
    return;
  }
  run(async () => {
    switch (action) {
      case "camera":
        await startCamera();
        break;
      case "take-photo": {
        const video = document.querySelector("video");
        if (!video?.videoWidth)
          throw new Error("카메라가 준비될 때까지 기다려 주세요.");
        const canvas = document.createElement("canvas");
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        canvas.getContext("2d").drawImage(video, 0, 0);
        const blob = await new Promise((resolve) =>
          canvas.toBlob(resolve, "image/jpeg", 0.9),
        );
        if (!blob)
          throw new Error("사진 촬영에 실패했어요. 다시 시도해 주세요.");
        choosePhoto(new File([blob], "촬영사진.jpg", { type: "image/jpeg" }));
        stopCamera();
        document.querySelector("#camera-area").innerHTML = "";
        break;
      }
      case "analyze":
        await submitAnalysis();
        break;
      case "logout": {
        await stopChat();
        if (sdk) await sdk.auth.signOut();
        state.profile = null;
        state.answers = {};
        state.consent = false;
        clearPhoto();
        go("/welcome");
        break;
      }
      case "like":
        await api(`/posts/${id}/like`, {
          method: button.dataset.liked === "true" ? "DELETE" : "PUT",
        });
        await render();
        break;
      case "delete-analysis":
        openOverlay(
          `<h2>분석 결과를 삭제할까요?</h2><p class="small subtle">선택한 분석 결과와 문진 정보가 삭제돼요. 삭제한 결과는 사용자 매칭에 사용되지 않으며, 되돌릴 수 없어요.</p><div class="delete-actions spaced-top"><button class="secondary" data-action="close">취소</button><button class="primary danger-button" data-action="confirm-delete-analysis" data-id="${id}">삭제하기</button></div>`,
        );
        overlay.querySelector(".sheet > .close").remove();
        break;
      case "confirm-delete-analysis":
        button.disabled = true;
        try {
          await api(`/analyses/${id}`, { method: "DELETE" });
          state.historyOffset = 0;
          closeOverlay();
          go(state.resultBack);
          toast("분석 결과를 삭제했어요.");
        } finally {
          if (button.isConnected) button.disabled = false;
        }
        break;
      case "share": {
        const url = new URL(location.href);
        url.hash = `/post/${id}`;
        if (navigator.share) {
          try {
            await navigator.share({ title: "맑음 커뮤니티", url: url.href });
          } catch (e) {
            if (e.name !== "AbortError") throw e;
          }
        } else if (navigator.clipboard) {
          await navigator.clipboard.writeText(url.href);
          toast("게시글 링크를 복사했어요.");
        } else
          openOverlay(
            `<h2>게시글 공유</h2><input class="input" value="${escape(url.href)}" readonly aria-label="공유 링크">`,
          );
        break;
      }
      case "join-room": {
        const anonymous =
          document.querySelector("#room-anonymous")?.checked ?? true;
        await api(`/chat-rooms/${id}/membership`, {
          method: "POST",
          body: { consent: anonymous },
        });
        go(`/chat/${id}`);
        break;
      }
      case "direct-chat":
      case "match-chat": {
        const room = await api("/chat-rooms", {
          method: "POST",
          body: { kind: "direct", target_id: id, anonymous: true },
        });
        go(`/chat/${room.id}`);
        break;
      }
      case "member-profile":
        await showMember(id);
        break;
      case "room-info":
        await roomInfo();
        break;
      case "room-files":
        await showFiles();
        break;
      case "more-files":
        await showFiles(Number(button.dataset.offset));
        break;
      case "leave-room": {
        openOverlay(
          `<h2>채팅방을 나갈까요?</h2><p class="small muted">${state.room.kind === "group" ? "나가면 메시지와 파일에 접근할 수 없어요. 다시 참여할 수 있어요." : "내 목록에서 숨겨지며, 상대방의 대화 기록은 유지돼요."}</p><div class="spaced-top">${primary("나가기", "confirm-leave")}</div>`,
        );
        break;
      }
      case "confirm-leave":
        await api(`/chat-rooms/${state.room.id}/membership`, {
          method: "DELETE",
        });
        go("/chats");
        break;
      case "older-messages": {
        const records = await api(
          `/chat-rooms/${state.room.id}/messages?before=${encodeURIComponent(state.messages[0].created_at)}`,
        );
        state.messages = [...records.reverse(), ...state.messages];
        document.querySelector("#messages").innerHTML = messageListHTML();
        if (records.length < 40) button.remove();
        break;
      }
      case "discover-more": {
        const list = document.querySelector("#discovered-rooms");
        const offset = list.querySelectorAll(".room-card").length;
        const q = new FormData(document.querySelector("#room-search-form")).get(
          "q",
        );
        const rows = await api(
          `/chat-rooms?discover=true&offset=${offset}&q=${encodeURIComponent(q)}`,
        );
        button.remove();
        list.insertAdjacentHTML(
          "beforeend",
          rows.map((r) => roomCard(r, true)).join("") +
            more("discover-more", rows.length, 20),
        );
        break;
      }
    }
  });
});

document.addEventListener("input", (event) => {
  if (event.target.id === "pin") updatePin(event.target.value);
  if (event.target.matches("#post-form textarea"))
    document.querySelector("#post-count").textContent =
      `${event.target.value.length} / 1000`;
});

document.addEventListener("change", (event) => {
  const target = event.target;
  if (target.id === "analysis-file") {
    try {
      choosePhoto(target.files[0]);
    } catch (error) {
      toast(error.message);
    }
    target.value = "";
  }
  if (target.id === "post-files") {
    for (const file of target.files) {
      if (state.postFiles.length >= 3) {
        toast("사진은 3장까지 첨부할 수 있어요.");
        break;
      }
      if (
        file.size > 5 * 1024 * 1024 ||
        !["image/jpeg", "image/png", "image/webp"].includes(file.type)
      ) {
        toast("5MB 이하의 JPG·PNG·WebP 사진을 사용해 주세요.");
        continue;
      }
      state.postFiles.push({ file, url: URL.createObjectURL(file) });
    }
    renderPostPreviews();
    target.value = "";
  }
  if (target.id === "chat-file") {
    const file = target.files[0];
    if (
      file &&
      (file.size > 5 * 1024 * 1024 ||
        !["image/jpeg", "image/png", "image/webp", "application/pdf"].includes(
          file.type,
        ))
    ) {
      toast("5MB 이하의 사진 또는 PDF를 선택해 주세요.");
      target.value = "";
      return;
    }
    state.chatFile = file;
    const draft = document.querySelector("#chat-draft");
    draft.hidden = !file;
    draft.textContent = file ? `첨부 대기: ${file.name}` : "";
    if (file) toast("파일을 선택했어요. 전송 버튼을 눌러 주세요.");
  }
  if (target.id === "photo-consent") state.consent = target.checked;
  if (target.id === "matching-consent") {
    const enabled = target.checked;
    target.disabled = true;
    api(`/analyses/${target.dataset.id}/matching-consent`, {
      method: "PATCH",
      body: { consent: enabled },
    })
      .then(() => {
        const summary = document.querySelector(
          '[data-action="matching-settings"]',
        );
        if (summary && summary.dataset.id === target.dataset.id) {
          summary.dataset.enabled = String(enabled);
          summary.textContent = `사용자 매칭 설정${enabled ? " · 동의함" : ""}`;
        }
        toast(
          enabled
            ? target.dataset.mock === "true"
              ? "매칭 동의를 저장했어요. Mock 결과는 제외돼요."
              : "매칭 동의를 저장했어요."
            : "매칭 동의를 철회했어요.",
        );
      })
      .catch((e) => {
        target.checked = !enabled;
        toast(e.message);
      })
      .finally(() => {
        target.disabled = false;
      });
  }
  if (target.id === "room-notifications") {
    target.disabled = true;
    api(`/chat-rooms/${state.room.id}/membership`, {
      method: "PATCH",
      body: { muted: !target.checked },
    })
      .then(() => toast("서비스 내 채팅 알림 설정을 저장했어요."))
      .catch((e) => {
        target.checked = !target.checked;
        toast(e.message);
      })
      .finally(() => {
        target.disabled = false;
      });
  }
});

document.addEventListener("submit", (event) => {
  const form = event.target;
  event.preventDefault();
  run(async () => {
    const values = new FormData(form);
    switch (form.id) {
      case "auth-form": {
        if (!config.configured || !sdk)
          throw new Error(
            "Supabase 설정이 필요해요. README의 .env와 schema.sql을 확인해 주세요.",
          );
        const action = getPath() === "/signup" ? "signup" : "login";
        const session = await api(`/auth/${action}`, {
          method: "POST",
          auth: false,
          body: { username: values.get("username"), password: state.pin },
        });
        const { error } = await sdk.auth.setSession(session);
        if (error)
          throw new Error("세션을 저장하지 못했어요. 다시 로그인해 주세요.");
        state.pin = "";
        state.answers = {};
        state.consent = false;
        clearPhoto();
        state.profile = await api("/me");
        go("/home");
        break;
      }
      case "post-form":
        await submitPost(form);
        break;
      case "comment-form": {
        await api(`/posts/${form.dataset.id}/comments`, {
          method: "POST",
          body: {
            content: values.get("content"),
            anonymous: document.querySelector("#comment-anonymous").checked,
            parent_id: state.reply?.id || null,
          },
        });
        state.reply = null;
        await render();
        break;
      }
      case "room-form": {
        const room = await api("/chat-rooms", {
          method: "POST",
          body: {
            kind: "group",
            name: values.get("name"),
            disease_id: state.roomDisease,
            anonymous: document.querySelector("#room-anonymous").checked,
          },
        });
        go(`/chat/${room.id}`);
        break;
      }
      case "room-search-form": {
        let query = values.get("q").trim();
        query =
          Object.keys(diseases).find(
            (k) => diseases[k] === query || shortNames[k] === query,
          ) || query;
        const rooms = await api(
          `/chat-rooms?discover=true&q=${encodeURIComponent(query)}`,
        );
        document.querySelector("#discovered-rooms").innerHTML =
          rooms.map((r) => roomCard(r, true)).join("") +
            more("discover-more", rooms.length, 20) ||
          empty("검색한 방이 없어요.");
        break;
      }
      case "message-form": {
        const content = values.get("content").trim();
        if (!content && !state.chatFile) return;
        const pendingFile = state.chatFile;
        const requestId = form.dataset.requestId || crypto.randomUUID();
        form.dataset.requestId = requestId;
        const message = await api(`/chat-rooms/${state.room.id}/messages`, {
          method: "POST",
          body: {
            content:
              content ||
              (pendingFile?.type === "application/pdf"
                ? "파일을 보냈어요."
                : "사진을 보냈어요."),
            client_id: requestId,
          },
        });
        delete form.dataset.requestId;
        form.querySelector('[name="content"]').value = "";
        if (pendingFile) {
          const body = new FormData();
          body.set("message_id", message.id);
          body.set("file", pendingFile);
          try {
            await api("/attachments", { method: "POST", body });
          } catch (error) {
            toast(
              `메시지는 전송됐지만 첨부파일을 올리지 못했어요. ${error.message}`,
            );
          }
          state.chatFile = null;
          form.querySelector("#chat-file").value = "";
          document.querySelector("#chat-draft").hidden = true;
        }
        await refreshChat();
        document
          .querySelector("#chat-bottom")
          ?.scrollIntoView({ block: "end" });
        break;
      }
      case "profile-form": {
        state.profile = await api("/me", {
          method: "PATCH",
          body: {
            nickname: values.get("nickname"),
            avatar: state.profile.avatar,
            share_profile: document.querySelector("#share-profile").checked,
          },
        });
        toast("프로필을 저장했어요.");
        go("/my");
        break;
      }
    }
  }, { "auth-form": "#auth-error", "post-form": "#post-error", "profile-form": "#profile-error", "room-form": "#room-error" }[form.id]);
});

overlay.addEventListener("click", (event) => {
  if (event.target === overlay) closeOverlay();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !overlay.hidden) closeOverlay();
  if (event.key === "Tab" && !overlay.hidden) {
    const focusable = [
      ...overlay.querySelectorAll('button,a,input,[tabindex="0"]'),
    ].filter((el) => !el.disabled && !el.hidden);
    if (!focusable.length) return;
    if (event.shiftKey && document.activeElement === focusable[0]) {
      event.preventDefault();
      focusable.at(-1).focus();
    } else if (!event.shiftKey && document.activeElement === focusable.at(-1)) {
      event.preventDefault();
      focusable[0].focus();
    }
  }
});
window.addEventListener("hashchange", render);
window.addEventListener("pagehide", () => {
  stopCamera();
  stopChat();
  clearPhoto();
});
window.addEventListener("online", () => {
  if (getPath().startsWith("/chat/")) render();
});
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && getPath().startsWith("/chat/")) refreshChat();
});

async function init() {
  try {
    config = await api("/config", { auth: false });
    if (config.configured) {
      const { createClient } =
        await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.57.4/+esm");
      sdk = createClient(config.supabase_url, config.supabase_key, {
        auth: {
          persistSession: true,
          storage: sessionStorage,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      });
      useChatClient(sdk);
      sdk.auth.onAuthStateChange((event, session) => {
        if (session) sdk.realtime.setAuth(session.access_token);
        if (event === "SIGNED_OUT") {
          state.profile = null;
          stopChat();
        }
      });
      if ((await sdk.auth.getSession()).data.session) {
        try {
          state.profile = await api("/me");
        } catch (error) {
          toast(error.message);
        }
      }
    }
  } catch (error) {
    toast(error.message);
  }
  document.querySelector("#setup-notice").hidden = Boolean(
    config.configured && sdk,
  );
  await render();
}

init();
