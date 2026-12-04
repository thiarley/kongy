"""Copy a route or its attached plugins within a single service."""

from asyncio import gather
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StringConstraints

from app.kong.client import KongClient, get_kong_client, kong_write_lock
from app.kong.route_import import RoutePlan, apply_route, entity_payload, kong_request, list_entities, write_route_plugins
from app.middleware.auth import get_current_admin


router = APIRouter(dependencies=[Depends(get_current_admin)])


class RouteSource(BaseModel):
    service_id: UUID
    source_id: UUID


class CopyRoutePlugins(RouteSource):
    target_id: UUID
    plugin_ids: Annotated[set[UUID], Field(min_length=1, max_length=500)]
    overwrite: bool = False


class CloneRoute(RouteSource):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=255)]
    paths: list[str] | None = None
    hosts: list[str] | None = None
    methods: list[str] | None = None
    tags: list[str] | None = None
    protocols: list[str] | None = None
    strip_path: bool | None = None
    preserve_host: bool | None = None
    plugin_ids: Annotated[set[UUID] | None, Field(max_length=500)] = None


async def route_in_service(client: KongClient, service_id: UUID, route_id: UUID) -> dict:
    route = await kong_request(client, "GET", f"/routes/{route_id}")
    if (route.get("service") or {}).get("id") != str(service_id):
        raise HTTPException(409, "route_copy_wrong_service")
    return route


async def route_plugins(client: KongClient, route_id: UUID) -> list[dict]:
    return await list_entities(client, f"/routes/{route_id}/plugins")


@router.post("/route-copy/plugins")
async def copy_route_plugins(data: CopyRoutePlugins):
    if data.source_id == data.target_id:
        raise HTTPException(422, "route_copy_same_route")
    async with kong_write_lock:
        client = get_kong_client()
        await route_in_service(client, data.service_id, data.source_id)
        target = await route_in_service(client, data.service_id, data.target_id)
        source_plugins, current = await gather(
            route_plugins(client, data.source_id), route_plugins(client, data.target_id)
        )
        selected = {str(plugin_id) for plugin_id in data.plugin_ids}
        plugins = [entity_payload(plugin, "route") for plugin in source_plugins if plugin["id"] in selected]
        if len(plugins) != len(selected):
            raise HTTPException(409, "route_copy_plugins_changed")
        return await write_route_plugins(
            client, str(data.target_id), plugins, current, [],
            label=target.get("name") or str(data.target_id), overwrite=data.overwrite,
        )


@router.post("/route-copy/clone")
async def clone_route(data: CloneRoute):
    async with kong_write_lock:
        client = get_kong_client()
        source = await route_in_service(client, data.service_id, data.source_id)
        source_plugins = await route_plugins(client, data.source_id)
        if "plugin_ids" in data.model_fields_set and data.plugin_ids is not None:
            selected = {str(plugin_id) for plugin_id in data.plugin_ids}
            plugins = [entity_payload(plugin, "route") for plugin in source_plugins if plugin["id"] in selected]
            if len(plugins) != len(selected):
                raise HTTPException(409, "route_copy_plugins_changed")
        else:
            plugins = [entity_payload(plugin, "route") for plugin in source_plugins]

        payload = entity_payload(source)
        payload["name"] = data.name
        for field in ("paths", "hosts", "methods", "tags"):
            if field in data.model_fields_set:
                payload[field] = getattr(data, field) or None
        for field in ("protocols", "strip_path", "preserve_host"):
            if field in data.model_fields_set and getattr(data, field) is not None:
                payload[field] = getattr(data, field)
        return await apply_route(client, RoutePlan(data.name, payload, plugins))
