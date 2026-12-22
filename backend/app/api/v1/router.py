"""
API v1 unified router aggregator.
"""

from fastapi import APIRouter, Depends

from backend.app.api.v1.audit import router as audit_router
from backend.app.api.v1.auth import router as auth_router
from backend.app.api.v1.components import router as components_router
from backend.app.api.v1.debug import router as debug_router
from backend.app.api.v1.ingest import router as ingest_router
from backend.app.api.v1.judge import router as judge_router
from backend.app.api.v1.lot_decisions import router as lot_decisions_router
from backend.app.api.v1.lots import router as lots_router
from backend.app.api.v1.metrics import router as metrics_router
from backend.app.api.v1.model_artifacts import router as model_artifacts_router
from backend.app.api.v1.parts import router as parts_router
from backend.app.api.v1.reviews import router as reviews_router
from backend.app.api.v1.system import router as system_router
from backend.app.api.v1.value import router as value_router
from backend.app.core.auth import require_reader

api_v1_router = APIRouter(prefix="/api/v1")

api_v1_router.include_router(auth_router)
# Everything except sign-in itself needs a session with ACCESS_MODE=locked. Writes have their own, stricter guards.
READ = [Depends(require_reader)]
api_v1_router.include_router(lots_router, dependencies=READ)
api_v1_router.include_router(components_router, dependencies=READ)
api_v1_router.include_router(reviews_router, dependencies=READ)
api_v1_router.include_router(metrics_router, dependencies=READ)
api_v1_router.include_router(ingest_router, dependencies=READ)
api_v1_router.include_router(audit_router, dependencies=READ)
api_v1_router.include_router(parts_router, dependencies=READ)
api_v1_router.include_router(system_router, dependencies=READ)
api_v1_router.include_router(judge_router, dependencies=READ)
api_v1_router.include_router(debug_router, dependencies=READ)
api_v1_router.include_router(model_artifacts_router, dependencies=READ)
api_v1_router.include_router(lot_decisions_router, dependencies=READ)
api_v1_router.include_router(value_router, dependencies=READ)
