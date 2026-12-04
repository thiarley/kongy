"""
Integration tests using Testcontainers with Kong.

These tests spin up a real Kong instance using Docker and test
our API against it.
"""
import os
import time
from types import SimpleNamespace

import httpx
import pytest
from testcontainers.core.container import DockerContainer
from testcontainers.core.network import Network
from testcontainers.core.waiting_utils import wait_for_logs
from testcontainers.postgres import PostgresContainer


@pytest.fixture(scope="module")
def kong_container():
    """Use an isolated test stack or an explicitly supplied test Admin API."""
    external_test_url = os.getenv("KONGY_TEST_ADMIN_URL")
    if external_test_url:
        yield SimpleNamespace(get_admin_url=lambda: external_test_url)
        return

    image = os.getenv("KONGY_TEST_IMAGE", "kong:3.9.5")
    environment = {
        "KONG_DATABASE": "postgres", "KONG_PG_HOST": "postgres", "KONG_PG_USER": "postgres",
        "KONG_PG_PASSWORD": "postgres", "KONG_PG_DATABASE": "kong", "KONG_ADMIN_LISTEN": "0.0.0.0:8001",
    }
    with Network() as network, PostgresContainer(
        "postgres:15-alpine", username="postgres", password="postgres", dbname="kong"
    ).with_network(network).with_network_aliases("postgres"):
        migrations = DockerContainer(image).with_network(network).with_command("kong migrations bootstrap")
        kong = DockerContainer(image).with_network(network).with_exposed_ports(8001)
        for name, value in environment.items():
            migrations.with_env(name, value)
            kong.with_env(name, value)
        with migrations:
            wait_for_logs(migrations, "Database is up-to-date", timeout=60)
        with kong:
            url = f"http://{kong.get_container_host_ip()}:{kong.get_exposed_port(8001)}"
            for _ in range(30):
                try:
                    if httpx.get(f"{url}/status", timeout=2).status_code == 200:
                        break
                except httpx.RequestError:
                    pass
                time.sleep(1)
            else:
                pytest.fail("Kong failed to start")
            yield SimpleNamespace(get_admin_url=lambda: url)


@pytest.mark.integration
class TestKongIntegration:
    """Integration tests against real Kong instance."""
    
    def test_kong_is_healthy(self, kong_container):
        """Test that Kong is running and healthy."""
        admin_url = kong_container.get_admin_url()
        response = httpx.get(f"{admin_url}/status")
        assert response.status_code == 200
    
    def test_create_service(self, kong_container):
        """Test creating a service in Kong."""
        admin_url = kong_container.get_admin_url()
        
        # Create service
        response = httpx.post(
            f"{admin_url}/services",
            json={
                "name": "test-service",
                "url": "http://httpbin.org"
            }
        )
        assert response.status_code == 201
        
        data = response.json()
        assert data["name"] == "test-service"
        assert "id" in data
        
        # Cleanup
        httpx.delete(f"{admin_url}/services/{data['id']}")
    
    def test_create_route(self, kong_container):
        """Test creating a route in Kong."""
        admin_url = kong_container.get_admin_url()
        
        # First create a service
        svc_response = httpx.post(
            f"{admin_url}/services",
            json={
                "name": "route-test-service",
                "url": "http://httpbin.org"
            }
        )
        service_id = svc_response.json()["id"]
        
        # Create route
        route_response = httpx.post(
            f"{admin_url}/routes",
            json={
                "name": "test-route",
                "paths": ["/test"],
                "service": {"id": service_id}
            }
        )
        assert route_response.status_code == 201
        
        route_data = route_response.json()
        assert route_data["name"] == "test-route"
        
        # Cleanup
        httpx.delete(f"{admin_url}/routes/{route_data['id']}")
        httpx.delete(f"{admin_url}/services/{service_id}")
    
    def test_create_plugin(self, kong_container):
        """Test creating a plugin in Kong."""
        admin_url = kong_container.get_admin_url()
        
        # Create global plugin
        response = httpx.post(
            f"{admin_url}/plugins",
            json={
                "name": "cors",
                "config": {
                    "origins": ["*"],
                    "methods": ["GET", "POST"]
                }
            }
        )
        assert response.status_code == 201
        
        plugin_data = response.json()
        assert plugin_data["name"] == "cors"
        
        # Cleanup
        httpx.delete(f"{admin_url}/plugins/{plugin_data['id']}")
    
    def test_create_consumer(self, kong_container):
        """Test creating a consumer in Kong."""
        admin_url = kong_container.get_admin_url()
        
        response = httpx.post(
            f"{admin_url}/consumers",
            json={
                "username": "test-consumer"
            }
        )
        assert response.status_code == 201
        
        consumer_data = response.json()
        assert consumer_data["username"] == "test-consumer"
        
        # Cleanup
        httpx.delete(f"{admin_url}/consumers/{consumer_data['id']}")

    def test_route_import_rechecks_review_and_replaces_route_and_plugins(self, kong_container, client, auth_headers, monkeypatch):
        from uuid import uuid4

        from app.kong.client import get_kong_client

        suffix = uuid4().hex
        url = kong_container.get_admin_url()
        monkeypatch.setattr(get_kong_client(), "base_url", url)

        with httpx.Client(base_url=url) as kong:
            def create(path, data):
                return kong.post(path, json=data).raise_for_status().json()

            def review(bundle):
                return client.post("/api/kong/route-import/preview", json=bundle, headers=auth_headers)

            def apply(bundle, revision, selected):
                return client.post(
                    "/api/kong/route-import/apply",
                    json={**bundle, "revision": revision, "selected": selected}, headers=auth_headers,
                )

            service = create("/services", {"name": f"import-{suffix}", "url": "http://example.internal"})
            other = create("/services", {"name": f"other-{suffix}", "url": "http://example.internal"})
            try:
                route = create("/routes", {"name": f"existing-{suffix}", "service": {"id": service["id"]},
                                           "paths": ["/old"], "hosts": ["old.example"], "strip_path": False})
                ignored = create("/routes", {"name": f"ignored-{suffix}", "service": {"id": service["id"]}, "paths": ["/ignore"]})
                collision = create("/routes", {"name": f"collision-{suffix}", "service": {"id": other["id"]}, "paths": ["/other"]})
                retained = create("/plugins", {
                    "name": "cors", "route": {"id": route["id"]}, "enabled": False,
                    "config": {"origins": ["https://old.example"], "credentials": True},
                })
                removed = create("/plugins", {"name": "request-termination", "route": {"id": route["id"]}})
                bundle = {"service_id": service["id"], "routes": [
                    {"id": route["id"], "name": f"renamed-{suffix}", "paths": ["/new"], "plugins": [
                        {"name": "cors", "enabled": False, "config": {"origins": ["https://new.example"]}}
                    ]},
                    {"name": f"new-{suffix}", "paths": ["/created"]},
                    {"name": ignored["name"], "paths": ["/do-not-apply"]},
                    {"name": collision["name"], "paths": ["/do-not-move"]},
                    {"name": f"invalid-{suffix}", "paths": ["invalid"]},
                ]}
                first = review(bundle).json()
                assert [item["status"] for item in first["routes"]] == ["overwrite", "create", "overwrite", "blocked", "blocked"]
                assert {item["reason"] for item in first["routes"][3:]} == {"other_service", "schema_invalid"}
                assert {item["status"] for item in first["routes"][0]["plugins"]} == {"update", "remove"}
                assert kong.get(f"/routes/{route['id']}").json()["paths"] == ["/old"]

                invalid_selection = apply(bundle, first["revision"], [0, 3])
                assert invalid_selection.status_code == 422
                assert kong.get(f"/routes/{route['id']}").json()["paths"] == ["/old"]

                kong.patch(f"/plugins/{retained['id']}", json={"enabled": True}).raise_for_status()
                assert apply(bundle, first["revision"], [0]).status_code == 409

                second = review(bundle).json()
                assert apply(bundle, second["revision"], []).json()["routes"][0]["status"] == "ignored"
                response = apply(bundle, second["revision"], [0, 1])
                assert response.status_code == 200, response.text
                assert [item["status"] for item in response.json()["routes"]] == [
                    "overwritten", "created", "ignored", "ignored", "ignored"
                ]
                saved = kong.get(f"/routes/{route['id']}").json()
                assert saved["name"] == f"renamed-{suffix}"
                assert saved["paths"] == ["/new"] and saved["hosts"] is None and saved["strip_path"] is True
                plugin = kong.get(f"/plugins/{retained['id']}").json()
                assert plugin["enabled"] is False
                assert plugin["config"]["credentials"] is False
                assert plugin["config"]["origins"] == ["https://new.example"]
                assert kong.get(f"/plugins/{removed['id']}").status_code == 404
                assert kong.get(f"/routes/{ignored['id']}").json()["paths"] == ["/ignore"]
                assert kong.get(f"/routes/{collision['id']}").json()["service"]["id"] == other["id"]
                assert apply(bundle, second["revision"], [0]).status_code == 409
                inventory = client.get(f"/api/kong/route-inventory/{service['id']}", headers=auth_headers).json()
                assert len(inventory["routes"]) == 3
                assert inventory["plugins"] == [{"id": plugin["id"], "name": "cors", "enabled": False, "route": {"id": route["id"]}}]
            finally:
                for destination in (service, other):
                    for item in kong.get(f"/services/{destination['id']}/routes").json()["data"]:
                        kong.delete(f"/routes/{item['id']}").raise_for_status()
                    kong.delete(f"/services/{destination['id']}").raise_for_status()

    def test_copy_plugins_and_clone_route_preserve_configuration(self, kong_container, client, auth_headers, monkeypatch):
        from uuid import uuid4

        from app.kong.client import get_kong_client

        suffix = uuid4().hex
        url = kong_container.get_admin_url()
        monkeypatch.setattr(get_kong_client(), "base_url", url)
        with httpx.Client(base_url=url) as kong:
            def create(path, data):
                return kong.post(path, json=data).raise_for_status().json()

            def copy(action, payload):
                return client.post(f"/api/kong/route-copy/{action}", json=payload, headers=auth_headers)

            service = create("/services", {"name": f"copy-{suffix}", "url": "http://example.internal"})
            other = create("/services", {"name": f"other-{suffix}", "url": "http://example.internal"})
            try:
                def new_route(name, destination, path):
                    return create("/routes", {"name": f"{name}-{suffix}", "paths": [path],
                                               "service": {"id": destination["id"]}, "methods": ["GET"]})
                source = new_route("source", service, "/source")
                target = new_route("target", service, "/target")
                outside = new_route("outside", other, "/outside")
                plugin = create("/plugins", {
                    "name": "request-transformer", "route": {"id": source["id"]}, "enabled": False,
                    "tags": ["copy-test"], "config": {"add": {"headers": ["X-Test:first", "X-Mode:second"]}},
                })
                existing = create("/plugins", {
                    "name": "request-transformer", "route": {"id": target["id"]},
                    "config": {"add": {"headers": ["X-Old:remove"]}},
                })
                unrelated = create("/plugins", {"name": "cors", "route": {"id": target["id"]}})
                common = {"service_id": service["id"], "source_id": source["id"]}
                selection = {**common, "target_id": target["id"], "plugin_ids": [plugin["id"]]}

                assert copy("plugins", {**selection, "target_id": outside["id"]}).status_code == 409
                assert copy("plugins", {**selection, "plugin_ids": [str(uuid4())]}).status_code == 409
                assert copy("plugins", selection).json()["skipped"] == 1
                assert kong.get(f"/plugins/{existing['id']}").json()["enabled"] is True
                copied = copy("plugins", {**selection, "overwrite": True}).json()
                assert copied["status"] == "copied" and copied["updated"] == 1
                updated = kong.get(f"/plugins/{existing['id']}").json()
                assert updated["config"] == plugin["config"]
                assert updated["tags"] == plugin["tags"] and updated["enabled"] is False
                assert kong.get(f"/plugins/{unrelated['id']}").status_code == 200

                assert copy("clone", {**common, "source_id": outside["id"], "name": "outside-copy"}).status_code == 409
                clone = copy("clone", {**common, "name": f"clone-{suffix}", "paths": ["/cloned"]}).json()
                assert clone["status"] == "created" and clone["plugins"] == 1
                route = kong.get(f"/routes/{clone['id']}").json()
                assert route["paths"] == ["/cloned"] and route["methods"] == source["methods"]
                assert route["service"] == {"id": service["id"]}
                cloned_plugin, = kong.get(f"/routes/{clone['id']}/plugins").json()["data"]
                assert cloned_plugin["id"] != plugin["id"] and cloned_plugin["config"] == plugin["config"]
                assert cloned_plugin["enabled"] is False
                assert kong.get(f"/routes/{source['id']}").json()["paths"] == ["/source"]

                duplicate = copy("clone", {**common, "name": source["name"]}).json()
                assert duplicate["status"] == "failed" and duplicate["recovery"] == "unchanged"
            finally:
                for destination in (service, other):
                    for item in kong.get(f"/services/{destination['id']}/routes").json()["data"]:
                        kong.delete(f"/routes/{item['id']}").raise_for_status()
                    kong.delete(f"/services/{destination['id']}").raise_for_status()
