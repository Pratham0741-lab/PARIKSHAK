"""What the screen is worth (operating points) and whether its model is still up to date."""

from __future__ import annotations

from typing import Any, Dict

from fastapi import APIRouter

from backend.app.core.database import SessionLocal
from backend.app.services.model_health import model_health
from backend.app.services.operating import operating_summary

router = APIRouter(prefix="/metrics", tags=["Metrics"])


@router.get("/operating", summary="Whole-process result (24 h screen + 168 h rule), review budget and cost range")
def get_operating() -> Dict[str, Any]:
    with SessionLocal() as session:
        return operating_summary(session)


@router.get("/health", summary="Uploaded lots compared with the lots the model was trained on")
def get_model_health() -> Dict[str, Any]:
    with SessionLocal() as session:
        return model_health(session)
