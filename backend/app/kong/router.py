"""
Kong Proxy Router

Proxies all requests to Kong Admin API with authentication.
"""

from asyncio import gather
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from fastapi import APIRouter, Depends, Request, HTTPException

from app.config import settings
from app.middleware.auth import get_current_admin
from app.kong.client import get_kong_client, kong_write_lock
from app.kong.route_import import list_entities


router = APIRouter()



class PluginEndpoint(BaseModel):
    type: Literal["route", "service"]
    id: UUID


class PluginCopy(BaseModel):
    source: PluginEndpoint
    target: PluginEndpoint
    plugin_ids: Annotated[list[UUID], Field(max_length=500)] | None = None


@router.post("/copy-plugins")
async def copy_plugins(data: PluginCopy, current_user: dict = Depends(get_current_admin)):
    client = get_kong_client()
    async with kong_write_lock:
        plugins = await list_entities(client, f"/{data.source.type}s/{data.source.id}/plugins")
        if data.plugin_ids:
            selected = {str(plugin_id) for plugin_id in data.plugin_ids}
            plugins = [plugin for plugin in plugins if plugin["id"] in selected]

        count = 0
        errors = []
        for plugin in plugins:
            payload = {
                "name": plugin["name"],
                "config": plugin["config"],
                "enabled": plugin.get("enabled", True),
                "tags": plugin.get("tags", []),
                "protocols": plugin.get("protocols", ["http", "https"]),
                data.target.type: {"id": str(data.target.id)},
            }
            response = await client.request("POST", "/plugins", body=payload)
            if response.get("error"):
                errors.append({"plugin": plugin["name"], "error": response.get("details")})
            else:
                count += 1

    return {"success": True, "count": count, "errors": errors}


def preferred_plugin_ranks() -> dict[str, int]:
    return {name: index for index, name in enumerate(dict.fromkeys(settings.KONGY_PREFERRED_PLUGINS))}


@router.get("/plugin-catalog")
async def plugin_catalog(current_user: dict = Depends(get_current_admin)):
    response = await get_kong_client().get_enabled_plugins()
    if response.get("error"):
        raise HTTPException(502, "Could not load plugins from Kong")
    plugins = response.get("enabled_plugins")
    if plugins is None and isinstance(response.get("data"), dict):
        plugins = response["data"].get("enabled_plugins")
    if not isinstance(plugins, list) or any(not isinstance(name, str) for name in plugins):
        raise HTTPException(502, "Invalid enabled plugins response from Kong")

    ranks = preferred_plugin_ranks()
    return {
        "enabled_plugins": sorted(set(plugins), key=lambda name: (ranks.get(name, len(ranks)), name)),
        "preferred_plugins": list(ranks),
    }


@router.get("/route-inventory/{service_id}")
async def route_inventory(service_id: UUID, current_user: dict = Depends(get_current_admin)):
    client = get_kong_client()
    routes, plugins = await gather(
        list_entities(client, f"/services/{service_id}/routes"),
        list_entities(client, "/plugins"),
        return_exceptions=True,
    )
    if isinstance(routes, BaseException):
        raise routes
    if isinstance(plugins, HTTPException):
        return {"routes": routes, "plugins": None}
    if isinstance(plugins, BaseException):
        raise plugins
    route_ids = {route["id"] for route in routes}
    summaries = [
        {key: plugin[key] for key in ("id", "name", "enabled", "route")}
        for plugin in plugins if (plugin.get("route") or {}).get("id") in route_ids
    ]
    ranks = preferred_plugin_ranks()
    summaries.sort(key=lambda plugin: ranks.get(plugin["name"], len(ranks)))
    return {"routes": routes, "plugins": summaries}


@router.api_route("/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def kong_proxy(
    path: str,
    request: Request,
    current_user: dict = Depends(get_current_admin)
):
    """
    Proxy all requests to Kong Admin API.
    
    This endpoint requires authentication. All requests are forwarded
    to Kong Admin API with the same method, path, query params, and body.
    
    Args:
        path: Kong API path (e.g., services, routes/123, plugins)
        request: FastAPI request object
        current_user: Authenticated user (injected by dependency)
        
    Returns:
        Response from Kong Admin API
    """
    client = get_kong_client()
    method = request.method
    if any(part in {".", ".."} for part in path.split("/")) or any(
        char in path for char in "\\?#"
    ) or any(ord(char) < 32 for char in path):
        raise HTTPException(400, "Invalid Kong API path")
    
    # Get body for POST/PUT/PATCH
    body = None
    if method in ["POST", "PUT", "PATCH"]:
        try:
            body = await request.json()
        except ValueError:
            raise HTTPException(400, "Expected a JSON request body")
    
    # Get query params
    params = dict(request.query_params)
    
    if method == "GET":
        response = await client.request(method, f"/{path}", params=params or None)
    else:
        async with kong_write_lock:
            response = await client.request(method, f"/{path}", body=body, params=params or None)

    # Check for connection errors
    if response.get("error") and response.get("status") == 502:
        raise HTTPException(
            status_code=502,
            detail=response.get("details", {}).get("message", "Kong Admin API unavailable")
        )
    
    return response


@router.get("/", summary="Kong Status")
async def kong_status(current_user: dict = Depends(get_current_admin)):
    """
    Get Kong node status.
    
    Returns Kong version, configuration, and available plugins.
    """
    client = get_kong_client()
    return await client.get_status()
