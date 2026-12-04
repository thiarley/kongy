from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel

from app.config import settings
from app.kong.client import KongClient, get_kong_client, kong_write_lock
from app.middleware.auth import get_current_admin


router = APIRouter(prefix="/system", tags=["System"], dependencies=[Depends(get_current_admin)])


def allowed_admin_url(value: str) -> str:
    url = value.rstrip("/")
    try:
        parts = urlsplit(url)
        valid = (parts.scheme in {"http", "https"} and parts.hostname and parts.username is None
                 and parts.password is None and not parts.query and not parts.fragment
                 and not any(char.isspace() or char in "\\?#" for char in url))
        if parts.port == 0:
            valid = False
    except ValueError:
        valid = False
    permitted = [settings.KONG_ADMIN_URL, *settings.KONG_ALLOWED_ADMIN_URLS]
    if not valid or url not in {item.rstrip("/") for item in permitted}:
        raise ValueError("Kong Admin API URL must match a configured destination")
    return url


class ConnectionConfig(BaseModel):
    kong_admin_url: str


@router.get("/config/connection")
async def get_connection_config():
    return {"kong_admin_url": get_kong_client().base_url}


@router.post("/config/connection")
async def update_connection_config(config: ConnectionConfig):
    try:
        url = allowed_admin_url(config.kong_admin_url)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc

    async with kong_write_lock:
        candidate = KongClient(url)
        result = await candidate.get_status()
        if result.get("error") or not isinstance(result.get("version"), str):
            raise HTTPException(400, "Could not verify Kong at the configured destination")
        get_kong_client().configure(url)
    return {"message": "Connection updated successfully", "kong_version": result["version"], "url": url}
