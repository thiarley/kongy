"""Review and apply route bundles against the current Kong configuration."""

import hashlib
import hmac
import json
from asyncio import Semaphore, gather
from dataclasses import dataclass, field
from typing import Annotated, Any
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, JsonValue

from app.config import settings
from app.kong.client import KongClient, get_kong_client, kong_write_lock
from app.middleware.auth import get_current_admin


router = APIRouter(dependencies=[Depends(get_current_admin)])
Entity = dict[str, JsonValue]
UndoWrites = list[tuple[str, str, Entity | None]]
MAX_ROUTES = 200
MAX_PLUGINS = 500
PLUGIN_SCOPE = ("service", "consumer", "consumer_group")


class ImportBundle(BaseModel):
    service_id: UUID
    routes: Annotated[list[Entity], Field(min_length=1, max_length=MAX_ROUTES)]


class ImportSelection(ImportBundle):
    revision: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    selected: Annotated[set[int], Field(max_length=MAX_ROUTES)]


@dataclass
class RoutePlan:
    label: str
    route: Entity
    plugins: list[Entity]
    current: Entity | None = None
    current_plugins: list[Entity] = field(default_factory=list)
    blocked: str | None = None
    validation_error: str | None = None
    source_id: str | None = None


def entity_payload(entity: Entity, *exclude: str) -> Entity:
    return {
        key: value for key, value in entity.items()
        if key not in {"id", "created_at", "updated_at", "ws_id", *exclude}
    }


def plugin_key(plugin: Entity) -> tuple:
    return (plugin["name"], *(plugin.get(scope, {}).get("id") if plugin.get(scope) else None
                               for scope in PLUGIN_SCOPE))


def route_plan(item: Entity, index: int, service_id: str) -> RoutePlan:
    name, source_id = item.get("name"), item.get("id")
    label = str(name or source_id or f"#{index + 1}")
    route = entity_payload(item, "plugins", "raw", "source", "service")
    route["service"] = {"id": service_id}
    plan = RoutePlan(label, route, [])
    if source_id is not None:
        try:
            plan.source_id = str(UUID(source_id))
        except (ValueError, AttributeError, TypeError):
            plan.blocked = "invalid_route"
            return plan
    if (name is not None and (not isinstance(name, str) or not name.strip())) or (
        name is None and plan.source_id is None
    ):
        plan.blocked = "invalid_route"
        return plan

    plugins = item.get("plugins", [])
    if not isinstance(plugins, list) or len(plugins) > 100:
        plan.blocked = "invalid_plugins"
        return plan

    for plugin in plugins:
        if not isinstance(plugin, dict) or not isinstance(plugin.get("name"), str) or not plugin["name"].strip():
            plan.blocked = "invalid_plugins"
            return plan
        payload = entity_payload(plugin, "route")
        if payload.get("service") is not None:
            payload["service"] = {"id": service_id}
        for scope in ("consumer", "consumer_group"):
            value = payload.get(scope)
            if value is not None:
                try:
                    payload[scope] = {"id": str(UUID(value["id"]))}
                except (KeyError, TypeError, ValueError, AttributeError):
                    plan.blocked = "invalid_plugins"
                    return plan
        plan.plugins.append(payload)

    if len({plugin_key(p) for p in plan.plugins}) != len(plan.plugins):
        plan.blocked = "duplicate_plugins"
    return plan


async def kong_request(client: KongClient, method: str, path: str, **kwargs) -> dict:
    result = await client.request(method, path, **kwargs)
    if result.get("error"):
        code = result.get("status", 502)
        detail = result.get("details")
        message = detail.get("message") if isinstance(detail, dict) else None
        raise HTTPException(code, str(message or "Kong Admin API request failed")[:400])
    return result


async def list_entities(client: KongClient, path: str) -> list[Entity]:
    data = []
    params = {"size": "1000"}
    seen = set()
    while True:
        page = await kong_request(client, "GET", path, params=params)
        if not isinstance(page.get("data"), list):
            raise HTTPException(502, "Invalid list response from Kong")
        data.extend(page["data"])
        if not page.get("next"):
            return data
        offset = page.get("offset") or parse_qs(urlsplit(page["next"]).query).get("offset", [None])[0]
        if not isinstance(offset, str) or offset in seen or len(seen) >= 1000:
            raise HTTPException(502, "Invalid pagination from Kong")
        seen.add(offset)
        params["offset"] = offset


async def build_review(client: KongClient, bundle: ImportBundle):
    service_id = str(bundle.service_id)
    service = await kong_request(client, "GET", f"/services/{service_id}")
    routes = await list_entities(client, "/routes")
    by_id = {route["id"]: route for route in routes}
    by_name = {route["name"]: route for route in routes if route.get("name")}
    plans = []
    identities: dict[tuple, RoutePlan] = {}
    for index, item in enumerate(bundle.routes):
        plan = route_plan(item, index, service_id)
        plans.append(plan)
        if plan.blocked:
            continue

        by_source_id = by_id.get(plan.source_id)
        by_source_name = by_name.get(item.get("name"))
        current = by_source_id or by_source_name
        if by_source_id and by_source_name and by_source_id["id"] != by_source_name["id"]:
            plan.blocked = "identity_mismatch"
        elif current and (current.get("service") or {}).get("id") != service_id:
            plan.blocked = "other_service"
        if plan.blocked:
            continue

        plan.current = current
        keys = []
        if item.get("name"):
            keys.append(("name", item["name"]))
        if plan.source_id:
            keys.append(("id", plan.source_id))
        if current and ("id", current["id"]) not in keys:
            keys.append(("id", current["id"]))
        for key in keys:
            if key in identities:
                identities[key].blocked = plan.blocked = "duplicate_route"
            identities[key] = plan

    if sum(len(plan.plugins) for plan in plans if not plan.blocked) > MAX_PLUGINS:
        raise HTTPException(422, "route_import_plugin_limit")

    limit = Semaphore(8)

    async def verify_plan(plan: RoutePlan):
        if plan.blocked:
            return
        async with limit:
            try:
                await kong_request(client, "POST", "/schemas/routes/validate", body=plan.route)
                route_id = plan.current["id"] if plan.current else plan.source_id or str(uuid4())
                for plugin in plan.plugins:
                    await kong_request(
                        client, "POST", "/schemas/plugins/validate", body={**plugin, "route": {"id": route_id}}
                    )
            except HTTPException as exc:
                if exc.status_code not in {400, 422}:
                    raise
                plan.blocked = "schema_invalid"
                plan.validation_error = exc.detail

            if plan.current and not plan.blocked:
                plan.current_plugins = await list_entities(client, f"/routes/{plan.current['id']}/plugins")
                plan.current_plugins.sort(key=lambda plugin: plugin["id"])

    # Drain all read/validation tasks before releasing the connection lock, even on an upstream failure.
    verification = await gather(*(verify_plan(plan) for plan in plans), return_exceptions=True)
    for result in verification:
        if isinstance(result, BaseException):
            raise result

    snapshot = [client.base_url, service, bundle.routes, [
        [plan.blocked, plan.validation_error, plan.current, plan.current_plugins] for plan in plans
    ]]
    serialized = json.dumps(snapshot, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    revision = hmac.new(settings.SECRET_KEY.encode(), serialized.encode(), hashlib.sha256).hexdigest()
    return service, plans, revision


def changed_fields(before: Entity, after: Entity) -> list[dict[str, Any]]:
    return [
        {"name": key, "before": before.get(key), "after": after.get(key), "omitted": key not in after}
        for key in sorted(before.keys() | after.keys())
        if (key in after and before.get(key) != after[key])
        or (key not in after and before[key] is not None)
    ]


def plugin_changes(plan: RoutePlan):
    existing = {plugin_key(plugin): plugin for plugin in plan.current_plugins}
    changes = []
    for payload in plan.plugins:
        current = existing.pop(plugin_key(payload), None)
        before = entity_payload(current, "route") if current else {}
        # Scope fields can be serialized as explicit nulls by Kong.
        fields = [item["name"] for item in changed_fields(before, payload)]
        before_config = before.get("config") or {}
        after_config = payload.get("config") or {}
        if "config" in fields and isinstance(before_config, dict) and isinstance(after_config, dict):
            fields.remove("config")
            fields.extend(f"config.{item['name']}" for item in changed_fields(before_config, after_config))
        changes.append({"name": payload["name"], "scope": list(plugin_key(payload)[1:]),
                        "status": "update" if current else "create", "fields": fields})
    for plugin in existing.values():
        changes.append({"name": plugin["name"], "scope": list(plugin_key(plugin)[1:]),
                        "status": "remove", "fields": []})
    return changes


@router.post("/route-import/preview")
async def preview_route_import(bundle: ImportBundle):
    async with kong_write_lock:
        service, plans, revision = await build_review(get_kong_client(), bundle)
    return {
        "service": {"id": service["id"], "name": service.get("name")},
        "revision": revision,
        "routes": [
            {
                "label": plan.label,
                "status": "blocked" if plan.blocked else "overwrite" if plan.current else "create",
                "reason": plan.blocked,
                "message": plan.validation_error,
                "fields": changed_fields(entity_payload(plan.current) if plan.current else {}, plan.route),
                "plugins": [] if plan.blocked else plugin_changes(plan),
            }
            for plan in plans
        ]
    }


async def apply_route(client: KongClient, plan: RoutePlan) -> dict:
    route_id = plan.current["id"] if plan.current else plan.source_id or str(uuid4())
    route_path = f"/routes/{route_id}"
    undo: UndoWrites = []
    try:
        if plan.current:
            await kong_request(client, "PUT", route_path, body=plan.route)
            undo.append(("PUT", route_path, entity_payload(plan.current)))
        else:
            await kong_request(client, "POST", "/routes", body={**plan.route, "id": route_id})
            undo.append(("DELETE", route_path, None))
    except HTTPException as exc:
        return await recover_write(client, undo, "route", exc, label=plan.label)

    return await write_route_plugins(client, route_id, plan.plugins, plan.current_plugins, undo,
                                     label=plan.label, remove_missing=True,
                                     status="overwritten" if plan.current else "created")


async def recover_write(client: KongClient, undo: UndoWrites, step: str, error: HTTPException,
                        *, label: str) -> dict:
    # A transport or server error may mean Kong applied the last write before losing the response.
    recovery = "uncertain" if error.status_code >= 500 else "restored" if undo else "unchanged"
    for method, path, body in reversed(undo):
        try:
            await kong_request(client, method, path, body=body)
        except HTTPException:
            recovery = "uncertain"
    return {"label": label, "status": "failed", "step": step,
            "message": error.detail, "recovery": recovery}


async def write_route_plugins(client: KongClient, route_id: str, plugins: list[Entity],
                              current_plugins: list[Entity], undo: UndoWrites,
                              *, label: str, remove_missing: bool = False, overwrite: bool = True,
                              status: str = "copied") -> dict:
    remaining = {plugin_key(plugin): plugin for plugin in current_plugins}
    created = updated = skipped = removed = 0
    step = "plugin"
    try:
        for payload in plugins:
            step = payload["name"]
            current = remaining.pop(plugin_key(payload), None)
            if current and not overwrite:
                skipped += 1
                continue
            body = {**payload, "route": {"id": route_id}}
            if current:
                path = f"/plugins/{current['id']}"
                await kong_request(client, "PUT", path, body=body)
                undo.append(("PUT", path, entity_payload(current)))
                updated += 1
            else:
                plugin_id = str(uuid4())
                await kong_request(client, "POST", "/plugins", body={**body, "id": plugin_id})
                undo.append(("DELETE", f"/plugins/{plugin_id}", None))
                created += 1

        if remove_missing:
            for current in remaining.values():
                step = current["name"]
                path = f"/plugins/{current['id']}"
                await kong_request(client, "DELETE", path)
                undo.append(("PUT", path, entity_payload(current)))
                removed += 1
    except HTTPException as exc:
        return await recover_write(client, undo, step, exc, label=label)

    return {"id": route_id, "label": label, "status": status, "plugins": created + updated,
            "created": created, "updated": updated, "skipped": skipped, "removed": removed}


@router.post("/route-import/apply")
async def apply_route_import(selection: ImportSelection):
    async with kong_write_lock:
        client = get_kong_client()
        _, plans, revision = await build_review(client, selection)
        if not hmac.compare_digest(selection.revision, revision):
            raise HTTPException(409, "route_import_review_changed")
        if any(index < 0 or index >= len(plans) or plans[index].blocked for index in selection.selected):
            raise HTTPException(422, "route_import_invalid_selection")
        results = []
        halted = False
        for index, plan in enumerate(plans):
            if index not in selection.selected:
                result = {"label": plan.label, "status": "ignored"}
            elif halted:
                result = {"label": plan.label, "status": "not_applied"}
            else:
                result = await apply_route(client, plan)
                halted = result.get("recovery") == "uncertain"
            results.append(result)
        return {"routes": results}
