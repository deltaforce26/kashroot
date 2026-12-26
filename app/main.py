"""FastAPI application entry point.

Modular monolith: feature modules (public search and directory, accounts and sync,
moderation) each mount their own router here.
"""

from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, FastAPI
from sqlalchemy import text
from sqlalchemy.orm import Session

from app import __version__
from app.api.account import router as account_router
from app.api.account_deps import NoStoreMiddleware
from app.api.account_sync import router as account_sync_router
from app.api.admin import router as admin_router
from app.api.public import router as public_router
from app.api.public_directory import router as public_directory_router
from app.api.public_photos import router as public_photos_router
from app.api.public_places import router as public_places_router
from app.api.public_seo import router as public_seo_router
from app.core.config import settings
from app.db.session import get_session

router = APIRouter(tags=["health"])


@router.get("/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "version": __version__, "env": settings.env}


@router.get("/health/db")
def health_db(session: Session = Depends(get_session)) -> dict[str, Any]:
    postgis = session.execute(text("select postgis_version()")).scalar_one()
    return {"status": "ok", "postgis": postgis}


def create_app() -> FastAPI:
    """Build the FastAPI application: health checks, the moderation console API, the
    public consumer API and the optional account API, all on one process.

    Deliberately mounts no CORS middleware (see NOTES.md): the React PWA (Track C)
    reaches ``/v1/*`` through a same-origin Vite dev proxy (``/api`` -> ``:8000``),
    exactly as ``admin/`` already does — cross-origin browser access is not a
    supported path.

    Return:
        FastAPI: the configured application.
    """
    application = FastAPI(
        title="Kashroot API",
        version=__version__,
        description=(
            "Kosher restaurant discovery. Kashrut verdicts are binary and evidence-backed; "
            "fit scores rank soft preferences only and never mix with the verdict."
        ),
    )
    application.add_middleware(NoStoreMiddleware)
    application.include_router(router)
    application.include_router(account_router)
    application.include_router(account_sync_router)
    application.include_router(admin_router)
    application.include_router(public_router)
    application.include_router(public_photos_router)
    application.include_router(public_places_router)
    application.include_router(public_seo_router)
    application.include_router(public_directory_router)

    return application


app = create_app()
