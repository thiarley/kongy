from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import HTTPException

from app.kong.route_import import RoutePlan, apply_route, list_entities, route_plan


def test_repeated_plugins_are_blocked_by_scope():
    service_id = str(uuid4())
    p1 = {"name": "cors", "enabled": False}
    p2 = {"name": "cors", "enabled": True}
    assert route_plan({"name": "route", "plugins": [p1, p2]}, 0, service_id).blocked == "duplicate_plugins"
    p2["service"] = {"id": str(uuid4())}
    plan = route_plan({"name": "route", "plugins": [p1, p2]}, 0, service_id)
    assert plan.blocked is None
    assert plan.plugins[1]["service"] == {"id": service_id}


@pytest.mark.asyncio
async def test_pagination_preserves_scope_and_refuses_repeated_offsets():
    client = AsyncMock()
    client.request.side_effect = [
        {"data": [{"id": "1"}], "next": "https://ignore.example/plugins?offset=page"},
        {"data": [{"id": "2"}], "next": None},
    ]
    assert await list_entities(client, "/routes/abc/plugins") == [{"id": "1"}, {"id": "2"}]
    assert client.request.await_args.args == ("GET", "/routes/abc/plugins")
    assert client.request.await_args.kwargs["params"] == {"size": "1000", "offset": "page"}

    client.request.side_effect = [{"data": [], "next": "/plugins?offset=duplicate"}] * 2
    with pytest.raises(HTTPException, match="Invalid pagination"):
        await list_entities(client, "/plugins")


@pytest.mark.asyncio
async def test_import_restores_route_and_updated_plugin_after_a_write_failure():
    existing = {"id": "route-id", "name": "route", "paths": ["/old"]}
    original = {"id": "plugin-id", "name": "cors", "route": {"id": "route-id"}, "enabled": False}
    plan = RoutePlan("route", {"name": "route", "paths": ["/new"]}, [
        {"name": "cors", "enabled": True}, {"name": "rate-limiting"}
    ], existing, [original])
    client = AsyncMock()
    client.request.side_effect = [{}, {}, {"error": True, "status": 400}, {}, {}]
    result = await apply_route(client, plan)
    assert result["status"] == "failed" and result["recovery"] == "restored"
    recovery = client.request.await_args_list[-2:]
    assert recovery[0].args == ("PUT", "/plugins/plugin-id")
    assert recovery[0].kwargs["body"]["enabled"] is False
    assert recovery[1].args == ("PUT", "/routes/route-id")
    assert recovery[1].kwargs["body"]["paths"] == ["/old"]


@pytest.mark.asyncio
async def test_transport_failure_reports_uncertain_recovery():
    plan = RoutePlan("route", {"name": "route", "paths": ["/new"]}, [])
    client = AsyncMock()
    client.request.return_value = {"error": True, "status": 502}
    result = await apply_route(client, plan)
    assert result["status"] == "failed" and result["recovery"] == "uncertain"


@pytest.mark.asyncio
async def test_inventory_can_show_routes_when_plugin_collection_is_unavailable(monkeypatch):
    from app.kong import router

    client = AsyncMock()
    client.request.side_effect = [
        {"data": [{"id": "route-id"}]},
        {"error": True, "status": 403, "details": {"message": "Forbidden"}},
    ]
    monkeypatch.setattr(router, "get_kong_client", lambda: client)
    result = await router.route_inventory(uuid4(), {"role": "admin"})
    assert result == {"routes": [{"id": "route-id"}], "plugins": None}
