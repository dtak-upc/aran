"""
FREYJA's HTTP sidecar — how Aran calls it.

Three operators under ``/operators``, each a thin layer over library
code: ``/profile`` over ``operator.profile_operator.execute_profile``,
and ``/distance`` and ``/rank``, which Aran's join discovery calls, over
``profiling.join_scoring``. ``/healthz`` stays open for probes.

Three deliberate choices:

1. **Shared HTTP client.** A single ``httpx.Client`` is created on
   startup and shared across all requests (keep-alive to the lake).
   Closed on shutdown.

2. **The join-ranking model loads once, at startup, and is optional.**
   ``models/model.pkl`` backs ``/rank``'s ``ml`` method. Without it the
   sidecar serves everything else, ``/rank`` answers 503 for that method,
   and ``/healthz`` reports the sidecar degraded.

3. **No file paths anywhere.** The API takes UUIDs and returns
   structured data; nothing accepts or returns a filesystem path.
"""
from __future__ import annotations

import logging
import os
import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
import joblib
import joblib.numpy_pickle
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, status
from fastapi.responses import JSONResponse

from freyja.api import correlation
from freyja.api.security import require_bearer, resolve_caller_secrets
from freyja.executors.lake import LakeConfig
from freyja.models.schemas import (
    ColumnProfileResponse,
    DistanceRow,
    DistancesRequest,
    DistancesResponse,
    ProfileRequest,
    ProfileResponse,
    RankedCandidate,
    RankingRequest,
    RankingResponse,
)
from freyja.operator.profile_operator import (
    FederatedSourceError,
    InvalidFederatedScanError,
    InvalidWrapperSqlError,
    LakeUnavailableError,
    SnapshotNotFoundError,
    execute_profile,
)
from freyja.profiling import join_scoring
from freyja.profiling.profiler import ProfileOptions

logger = logging.getLogger(__name__)

# The pre-trained ML model for join discovery.
MODEL_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "models", "model.pkl")


class _CompatibleUnpickler(joblib.numpy_pickle.NumpyUnpickler):
    def find_class(self, module, name):
        if module == '_loss' or module.startswith('_loss'):
            import sklearn._loss
            if hasattr(sklearn._loss, name):
                return getattr(sklearn._loss, name)
            import sklearn._loss.loss
            if hasattr(sklearn._loss.loss, name):
                return getattr(sklearn._loss.loss, name)
            import sklearn._loss._loss
            if hasattr(sklearn._loss._loss, name):
                return getattr(sklearn._loss._loss, name)
        return super().find_class(module, name)


def _load_model() -> Any | None:
    """Load the join-discovery estimator, or return None with the reason logged."""
    if not os.path.exists(MODEL_PATH):
        logger.warning("Pre-trained ML model NOT found at %s", MODEL_PATH)
        return None
    try:
        loaded = joblib.load(MODEL_PATH)
        logger.info("Loaded pre-trained ML model for join discovery from %s", MODEL_PATH)
        return loaded
    except Exception as e:
        logger.warning("Standard joblib.load failed (%s), attempting compatible unpickler...", e)
        try:
            with open(MODEL_PATH, 'rb') as f:
                u = _CompatibleUnpickler(MODEL_PATH, f, ensure_native_byte_order=False)
                loaded = u.load()
                logger.info("Loaded pre-trained ML model using compatible unpickler from %s", MODEL_PATH)
                return loaded
        except Exception as e2:
            logger.exception("Failed to load pre-trained ML model from %s: %s", MODEL_PATH, e2)
            return None


def get_optional_model(http_request: Request) -> Any | None:
    """The estimator, or None. Optional on purpose: ``method="exact"`` needs no model."""
    return getattr(http_request.app.state, "model", None)


# ---- lifespan: shared HTTP client to the lake ---- #

@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    # Before anything else. An unauthenticated FREYJA is a cross-tenant read
    # primitive (see freyja/api/security.py), so a process that cannot authenticate
    # callers must not reach the point of listening on a port. Raising here fails
    # uvicorn's startup, which is the loud, unmissable failure we want — as opposed
    # to the warning-per-request this replaced.
    resolve_caller_secrets()

    cfg = LakeConfig.from_env()
    # We use the sync httpx.Client because the FREYJA library is sync.
    # FastAPI runs sync route handlers in a thread pool, so this is fine.
    client = httpx.Client(timeout=cfg.timeout_seconds)
    app.state.lake_config = cfg
    app.state.http = client
    app.state.model = _load_model()
    uninstall_log_record_factory = correlation.install_log_record_factory()
    logger.info(
        "FREYJA sidecar ready — lake=%s, join-discovery model=%s",
        cfg.endpoint,
        "loaded" if app.state.model is not None else "MISSING (rank will answer 503)",
    )
    try:
        yield
    finally:
        uninstall_log_record_factory()
        client.close()


app = FastAPI(title="FREYJA — PROFILE operator", lifespan=lifespan)
app.add_middleware(correlation.CorrelationIdMiddleware)


# Auth is declared on the ROUTER, not on each endpoint, so an endpoint added later
# cannot be reachable unauthenticated by forgetting a decorator. /healthz is
# registered on the app instead and stays open for probes.
router = APIRouter(
    prefix="/operators",
    tags=["profile"],
    dependencies=[Depends(require_bearer)],
)


@router.post("/profile", response_model=ProfileResponse)
def profile(request: ProfileRequest) -> ProfileResponse:
    """Execute the PROFILE operator against one snapshot or one federated scan."""
    options = ProfileOptions(
        varchar_only=request.varchar_only,
        explicit_columns=(
            tuple(request.explicit_columns)
            if request.explicit_columns is not None else None
        ),
        max_concurrent_column_queries=request.max_concurrent_column_queries,
        # source_label: overwritten inside execute_profile on the snapshot
        # path; the federated-scan path has no snapshot to name.
        source_label=(
            str(request.snapshot_id)
            if request.snapshot_id is not None else "federated-scan"
        ),
    )

    started = time.monotonic()
    try:
        result = execute_profile(
            tenant_id=request.tenant_id,
            snapshot_id=request.snapshot_id,
            options=options,
            lake_config=app.state.lake_config,
            actor_id=request.actor_id,
            correlation_id=correlation.current(),
            shared_http_client=app.state.http,
            wrapper_sql=request.wrapper_sql,
            scan_expression=(
                request.federated_scan.expression
                if request.federated_scan is not None else None
            ),
            scan_setup_sql=(
                request.federated_scan.setup_sql
                if request.federated_scan is not None else None
            ),
        )
    except (InvalidWrapperSqlError, InvalidFederatedScanError) as e:
        # The caller's mistake (bad wrapper_sql or a scan expression that
        # fails the fail-closed shape check), not an upstream's — 400,
        # not the 502/500 below meant for an unwell upstream.
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST, detail=str(e),
        ) from e
    except SnapshotNotFoundError as e:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail=str(e),
        ) from e
    except (LakeUnavailableError, FederatedSourceError) as e:
        # 502 — we are reachable, but our upstream (the lake, or the
        # federated source itself) isn't.
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY, detail=str(e),
        ) from e
    except Exception as e:
        logger.exception("profile operator failed")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(e),
        ) from e

    elapsed = time.monotonic() - started
    return ProfileResponse(
        tenant_id=request.tenant_id,
        snapshot_id=request.snapshot_id,
        row_count=result.row_count,
        columns=[
            ColumnProfileResponse(
                column_name=c.column_name,
                column_index=c.column_index,
                source_type=c.source_type,
                metrics=c.metrics,
            )
            for c in result.columns
        ],
        errors=result.errors,
        excluded=result.excluded,
        elapsed_seconds=round(elapsed, 4),
    )


@router.post("/distance", response_model=DistancesResponse)
def distance(request: DistancesRequest) -> DistancesResponse:
    query = request.query
    distances = []
    unsampled: set[str] = set()

    for c in request.candidates:
        metric_distances, unsampled_here = join_scoring.metric_distances(query, c)
        unsampled.update(unsampled_here)
        distances.append(DistanceRow(
            candidate_column=c.column_name,
            candidate_index=c.column_index,
            metric_distances=metric_distances,
            name_distance=float(
                join_scoring.compute_levenshtein(query.column_name, c.column_name)
            ),
        ))

    if unsampled:
        # The only trace of an unscored pair: discovery drops its zero score without a word.
        logger.warning(
            "exact join score: no value sample for %s — profiled before samples existed; "
            "re-run profiling to score these columns", sorted(unsampled),
        )

    return DistancesResponse(
        tenant_id=request.tenant_id,
        query_column=query.column_name,
        distances=distances
    )


@router.post("/rank", response_model=RankingResponse)
def rank(
    request: RankingRequest,
    model: Any | None = Depends(get_optional_model),
) -> RankingResponse:
    if request.method == "exact":
        scores = join_scoring.exact_scores(
            (d.metric_distances for d in request.distances), request.strictness,
        )
    else:
        if model is None:
            # 503, not 500: the caller did nothing wrong — the sidecar is not able to serve
            # this method. /healthz reports the same condition, so an orchestrator can act.
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Gradient Boosting model is not loaded in sidecar",
            )

        features = join_scoring.feature_frame(request.distances)
        try:
            predicted_scores = model.predict(features)
        except Exception as e:
            logger.exception("Failed to run model prediction: %s", e)
            raise HTTPException(status_code=500, detail=f"Model prediction failed: {e}") from e
        # By position, one per request row: a surplus prediction is ignored and a missing one
        # fails here, so the zip below never meets a length mismatch.
        scores = [float(predicted_scores[i]) for i in range(len(request.distances))]

    # Stable: pairs with equal scores keep their request order.
    ranked = sorted(
        zip(request.distances, scores, strict=True), key=lambda pair: pair[1], reverse=True,
    )
    return RankingResponse(
        tenant_id=request.tenant_id,
        ranking=[
            RankedCandidate(
                candidate_column=d.candidate_column,
                candidate_index=d.candidate_index,
                score=score,
                rank=rank_idx,
            )
            for rank_idx, (d, score) in enumerate(ranked, 1)
        ],
    )


app.include_router(router)


@app.get("/healthz")
def healthz(http_request: Request) -> JSONResponse:
    """Reports the model, so a missing one fails the probe instead of surfacing per-request.

    This used to return "ok" unconditionally, which meant a sidecar that had failed to load
    its estimator passed every health check and then answered every rank request with an
    error.
    """
    model_loaded = getattr(http_request.app.state, "model", None) is not None
    body = {"status": "ok" if model_loaded else "degraded", "model": "loaded" if model_loaded else "missing"}
    code = status.HTTP_200_OK if model_loaded else status.HTTP_503_SERVICE_UNAVAILABLE
    return JSONResponse(status_code=code, content=body)
