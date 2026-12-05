"""Replace analyze() internals when the team's model contract is ready."""

MOCK_NOTICE = "테스트용 임시 결과입니다. 사진을 실제로 분석하지 않았으며 진단 결과가 아닙니다."


async def analyze(image: bytes, questionnaire: dict, direction: str) -> dict:
    # A fixed fixture, deliberately unrelated to the submitted image or symptoms.
    return {
        "disease_id": "AD",
        "candidates": [
            {"disease_id": "AD", "score": 0.72},
            {"disease_id": "SD", "score": 0.18},
            {"disease_id": "PSO", "score": 0.06},
        ],
        "severity": "moderate",
        "findings": {"홍반": 2, "구진": 2, "긁은 자국": 1, "태선화": 0},
        "is_mock": True,
        "model_version": "mock-v1",
        "score_label": "예시 점수",
        "notice": MOCK_NOTICE,
    }
