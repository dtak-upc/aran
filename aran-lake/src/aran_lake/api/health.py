"""Liveness / readiness probes."""
from __future__ import annotations

from fastapi import APIRouter, Response, status
from pydantic import BaseModel
from sqlalchemy import text

from aran_lake.catalog.session import get_session_factory

router = APIRouter(tags=["health"])


class HealthResponse(BaseModel):
    status: str
    version: str
    database: str


@router.get("/health", status_code=status.HTTP_200_OK)
async def health(response: Response) -> HealthResponse:
    """
    Liveness + DB-reachability probe.

    Deliberately *not* under ``/api`` and *not* auth-gated — the container
    healthcheck and orchestrator probes must be able to reach it.

    A failed database check answers 503: every consumer (the container
    healthcheck, the start script, Aran's System page) reads only the status
    code, so a 200 here said the lake was fine while it could serve nothing.
    """
    from aran_lake import __version__
    try:
        factory = get_session_factory()
        async with factory() as session:
            await session.execute(text("SELECT 1"))
    except Exception as e:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return HealthResponse(
            status="degraded", version=__version__, database=f"error: {type(e).__name__}",
        )
    return HealthResponse(status="ok", version=__version__, database="ok")
