"""CPU inference using the supplied DenseNet ONNX model; no training or image storage."""

import asyncio
import io
import json
import logging
import threading
from functools import lru_cache
from pathlib import Path

import numpy as np
import onnxruntime as ort
from fastapi import HTTPException
from PIL import Image

MODEL_DIR = Path(__file__).parent / "checkpoints"
MODEL_NOTICE = "사진만으로 분류한 참고 결과이며 확정 진단이 아닙니다. 문진 답변은 모델 분석에 반영되지 않습니다. 합성 이미지로 학습한 모델이므로 실제 촬영 사진에서 성능이 달라질 수 있습니다."
CLASS_CODES = {"건선": "PSO", "아토피": "AD", "여드름": "ACNE", "정상": "NORMAL", "주사": "ROS", "지루": "SD"}
SEVERITIES = ("clear", "almost_clear", "mild", "moderate", "severe")
SIGN_NAMES = ("홍반", "구진", "긁은 자국", "태선화")
_inference_lock = threading.Lock()


@lru_cache(maxsize=1)
def load_model():
    meta = json.loads((MODEL_DIR / "meta.json").read_text(encoding="utf-8"))
    if len(meta["classes"]) != 6 or set(meta["classes"]) != set(CLASS_CODES) or meta["size"] != 384:
        raise ValueError("Unsupported model metadata")
    options = ort.SessionOptions()
    options.intra_op_num_threads = 1
    options.inter_op_num_threads = 1
    options.add_session_config_entry("session.intra_op.allow_spinning", "0")
    session = ort.InferenceSession(str(MODEL_DIR / "skin_densenet.onnx"), sess_options=options,
                                   providers=["CPUExecutionProvider"])
    return session, meta


def preprocess(image, meta):
    width, height = image.size
    if max(width, height) > 4 * min(width, height):
        raise HTTPException(400, "가로·세로 비율이 4:1 이내인 피부 사진을 사용해 주세요.")
    size = meta["size"]
    image = image.convert("RGB")
    scale = size / min(width, height)
    image = image.resize((round(width * scale), round(height * scale)), Image.Resampling.BICUBIC)
    left, top = (image.width - size) // 2, (image.height - size) // 2
    image = image.crop((left, top, left + size, top + size))
    mean, std = np.array(meta["mean"], np.float32), np.array(meta["std"], np.float32)
    pixels = (np.asarray(image, np.float32) / 255 - mean) / std
    return pixels.transpose(2, 0, 1)[None]


def predict(image_bytes):
    # Keep the lock in the worker: request cancellation must not allow overlapping inference.
    if not _inference_lock.acquire(blocking=False):
        raise HTTPException(429, "다른 사진을 분석 중이에요. 잠시 후 다시 시도해 주세요.", headers={"Retry-After": "3"})
    try:
        session, meta = load_model()
        with Image.open(io.BytesIO(image_bytes)) as image:
            inputs = preprocess(image, meta)
        disease, iga, signs = session.run(["disease", "iga", "signs"], {"image": inputs})
        if disease.shape != (1, 6) or iga.shape != (1, 5) or signs.shape != (1, 4, 4):
            raise ValueError("Invalid output shapes")
        if not all(np.isfinite(output).all() for output in (disease, iga, signs)):
            raise ValueError("Non-finite model output")
        probabilities = disease[0]
        if np.any(probabilities < 0) or np.any(probabilities > 1):
            raise ValueError("Invalid classification scores")
        top = np.argsort(-probabilities)[:3]
        candidates = [{"disease_id": CLASS_CODES[meta["classes"][index]], "score": float(probabilities[index])} for index in top]
        atopic = candidates[0]["disease_id"] == "AD"
        return {
            "disease_id": candidates[0]["disease_id"], "candidates": candidates,
            "severity": SEVERITIES[int(iga[0].argmax())] if atopic else None,
            "findings": {name: int(signs[0][index].argmax()) for index, name in enumerate(SIGN_NAMES)} if atopic else None,
            "is_mock": False, "model_version": "skin-densenet-onnx-v1",
            "score_label": "모델 분류 점수", "notice": MODEL_NOTICE,
        }
    except HTTPException:
        raise
    except Exception:
        logging.exception("Skin model inference failed")
        raise HTTPException(503, "모델 분석을 완료하지 못했습니다. 잠시 후 다시 시도해 주세요.") from None
    finally:
        _inference_lock.release()


async def analyze(image: bytes, questionnaire: dict, direction: str) -> dict:
    return await asyncio.to_thread(predict, image)
