"""
Kongy FastAPI Application Entry Point
"""

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.config import settings
from app.auth.router import router as auth_router
from app.kong.client import admin_http_client, get_kong_client
from app.kong.route_copy import router as copy_router
from app.kong.route_import import router as import_router
from app.kong.router import router as kong_router
from app.system.router import router as system_router
from app.middleware.security import RateLimitMiddleware


@asynccontextmanager
async def lifespan(app: FastAPI):
    client = get_kong_client()
    async with admin_http_client(client.timeout) as http:
        client.http = http
        try:
            yield
        finally:
            client.http = None


def create_app() -> FastAPI:
    """Create and configure the FastAPI application."""
    
    app = FastAPI(
        title=settings.APP_NAME,
        lifespan=lifespan,
        version=settings.APP_VERSION,
        description="Kong Gateway Manager - Open Source",
        docs_url="/api/docs" if settings.DEBUG else None,
        redoc_url="/api/redoc" if settings.DEBUG else None,
        openapi_url="/api/openapi.json" if settings.DEBUG else None,
    )
    
    # Add rate limiting middleware
    app.add_middleware(RateLimitMiddleware)
    
    # Add CORS middleware
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    
    # Include routers
    app.include_router(auth_router, prefix="/api/auth", tags=["Authentication"])
    app.include_router(copy_router, prefix="/api/kong", tags=["Route copy"])
    app.include_router(import_router, prefix="/api/kong", tags=["Route import"])
    app.include_router(kong_router, prefix="/api/kong", tags=["Kong Proxy"])
    app.include_router(system_router, prefix="/api", tags=["System"])
    
    @app.get("/api/health", tags=["Health"])
    async def health_check():
        """Health check endpoint for container orchestration."""
        return {"status": "healthy", "app": settings.APP_NAME, "version": settings.APP_VERSION}
    
    return app


# Application instance
app = create_app()
