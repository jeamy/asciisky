"""
AsciiSky - ASCII Art Celestial Position Tracker
"""
import asyncio
import hashlib
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware
from starlette.responses import RedirectResponse

# Import routers from the new modules
from api.routes import (
    admin_users,
    auth,
    celestial,
    config,
    filters,
    messier,
    observing,
    session,
    small_bodies,
    user_settings,
    zodiac,
)
from api.routes.auth import _get_user_by_id, _session_clear_user
from db_utils import database_identity, database_target
import settings


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    app.state.precompute_tasks = {}
    print(f"AsciiSky web PostgreSQL target: {database_target()}", flush=True)
    try:
        print(f"AsciiSky web actual PostgreSQL server: {database_identity()}", flush=True)
    except Exception as exc:
        print(f"AsciiSky web PostgreSQL identity unavailable: {exc}", flush=True)
    yield
    # Shutdown (nothing to clean up currently)

# Initialize FastAPI app
app = FastAPI(
    title="AsciiSky API",
    description="API for ASCII art representation of the night sky.",
    lifespan=lifespan
)

_production = settings.is_production()

# Session middleware
SESSION_SECRET = os.environ.get("ASCII_SKY_SESSION_SECRET")
if not SESSION_SECRET:
    if _production:
        raise RuntimeError("ASCII_SKY_SESSION_SECRET must be set in production")
    # Never fall back to a public, predictable signing key.  Development
    # sessions intentionally expire on process restart when no secret is set.
    SESSION_SECRET = secrets.token_urlsafe(48)
# Production is served over HTTPS (nginx); the session cookie must then never
# travel over plain HTTP.  ASCII_SKY_HTTPS_ONLY=false allows a plain-HTTP setup.
_https_only = os.environ.get("ASCII_SKY_HTTPS_ONLY", "true" if _production else "false").lower() == "true"
app.add_middleware(SessionMiddleware, secret_key=SESSION_SECRET, same_site="lax", https_only=_https_only)


@app.middleware("http")
async def add_static_cache_headers(request: Request, call_next):
    """Development favors immediate iteration; production revalidates static assets."""
    response = await call_next(request)
    path = request.url.path or ""
    if path.startswith("/assets/"):
        # The address holds the version of the files (see _asset_version).
        response.headers["Cache-Control"] = (
            "public, max-age=31536000, immutable" if _production and response.status_code == 200 else "no-store"
        )
    elif path.startswith("/static/") and path.endswith((".js", ".css", ".json")):
        if _production:
            response.headers["Cache-Control"] = "public, max-age=300, must-revalidate"
        else:
            response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate, max-age=0"
    return response

# Mount static files
app.mount("/static", StaticFiles(directory="static"), name="static")


def _asset_version() -> str:
    digest = hashlib.sha256()
    for path in sorted(Path("static").rglob("*")):
        if path.is_file():
            digest.update(path.as_posix().encode())
            digest.update(path.read_bytes())
    return digest.hexdigest()[:12]


# The pages load everything from /assets/<version>/, modules import each other
# relative to that.  So a browser never mixes files of two versions, whatever
# it or a proxy has cached.
ASSET_VERSION = _asset_version()
app.mount("/assets/{version}", StaticFiles(directory="static"), name="assets")


@app.get("/api/version", tags=["config"])
async def get_version():
    """Version of the page's files; an open page compares it with its own."""
    return JSONResponse({"version": ASSET_VERSION}, headers={"Cache-Control": "no-store"})


def _page(name: str) -> HTMLResponse:
    html = (Path("templates") / name).read_text(encoding="utf-8")
    return HTMLResponse(html.replace('"/static/', f'"/assets/{ASSET_VERSION}/'), headers={"Cache-Control": "no-cache"})

# Include routers
app.include_router(session.router, prefix="/api", tags=["session"])
app.include_router(celestial.router, prefix="/api", tags=["celestial"])
app.include_router(small_bodies.router, prefix="/api", tags=["small-bodies"])
app.include_router(zodiac.router, prefix="/api", tags=["zodiac"])
app.include_router(messier.router, prefix="/api", tags=["messier"])
app.include_router(observing.router, prefix="/api", tags=["observing"])
app.include_router(config.router, prefix="/api", tags=["config"])
app.include_router(filters.router, prefix="/api", tags=["filters"])
app.include_router(user_settings.router, prefix="/api", tags=["user_settings"])
app.include_router(auth.router, prefix="/api", tags=["auth"])
app.include_router(admin_users.router, prefix="/api", tags=["admin-users"])

@app.get("/", response_class=HTMLResponse, include_in_schema=False)
async def read_root(request: Request):
    """Render the main page."""
    return _page("index.html")


def _require_admin_page(request: Request) -> dict | None:
    user_id = request.session.get("user_id")
    if not user_id:
        return None
    try:
        user = _get_user_by_id(int(user_id))
    except (TypeError, ValueError):
        user = None
    if not user or not user.get("is_active", False):
        _session_clear_user(request)
        return None
    if not user.get("is_admin", False):
        request.session["user_is_admin"] = False
        return None
    request.session["user_is_admin"] = True
    return user


@app.get("/admin", response_class=HTMLResponse, include_in_schema=False)
async def admin_page(request: Request):
    """Render the admin user management page (admins only)."""
    user = await asyncio.to_thread(_require_admin_page, request)
    if not user:
        return RedirectResponse("/", status_code=302)

    return _page("admin.html")

if __name__ == "__main__":
    import uvicorn
    # The port is hardcoded to 8000. If you have issues with zombie processes,
    # you might need to change this or kill the process.
    uvicorn.run(app, host="0.0.0.0", port=8000)
