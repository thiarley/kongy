from unittest.mock import AsyncMock
from uuid import uuid4

from app.config import settings
from app.kong.client import get_kong_client


def test_plugin_catalog_prioritizes_only_available_plugins(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "KONGY_PREFERRED_PLUGINS", ["custom-auth", "key-auth", "missing", "custom-auth"])
    monkeypatch.setattr(get_kong_client(), "get_enabled_plugins", AsyncMock(return_value={
        "enabled_plugins": ["rate-limiting", "cors", "key-auth", "custom-auth", "cors"]
    }))

    response = client.get("/api/kong/plugin-catalog", headers=auth_headers)
    assert response.status_code == 200
    assert response.json()["enabled_plugins"] == ["custom-auth", "key-auth", "cors", "rate-limiting"]


def test_plugin_catalog_defaults_to_alphabetical_order(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "KONGY_PREFERRED_PLUGINS", [])
    monkeypatch.setattr(get_kong_client(), "get_enabled_plugins", AsyncMock(return_value={
        "data": {"enabled_plugins": ["rate-limiting", "cors"]}
    }))

    response = client.get("/api/kong/plugin-catalog", headers=auth_headers)
    assert response.status_code == 200
    assert response.json() == {"enabled_plugins": ["cors", "rate-limiting"], "preferred_plugins": []}


def test_route_inventory_pins_associated_plugins(client, auth_headers, monkeypatch):
    service_id = str(uuid4())
    route_id = str(uuid4())
    monkeypatch.setattr(settings, "KONGY_PREFERRED_PLUGINS", ["custom-auth"])
    monkeypatch.setattr(get_kong_client(), "request", AsyncMock(side_effect=[
        {"data": [{"id": route_id}]},
        {"data": [
            {"id": str(uuid4()), "name": name, "enabled": True, "route": {"id": route_id}}
            for name in ["rate-limiting", "custom-auth", "cors"]
        ]},
    ]))

    response = client.get(f"/api/kong/route-inventory/{service_id}", headers=auth_headers)
    assert response.status_code == 200
    assert [plugin["name"] for plugin in response.json()["plugins"]] == ["custom-auth", "rate-limiting", "cors"]
