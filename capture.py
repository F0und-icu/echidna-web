"""Invocation-scoped observation of Echidna's API-key Responses POSTs."""

import asyncio
import io
import ipaddress
import secrets
import tempfile
import threading
import tomllib
from concurrent.futures import Future
from contextlib import ExitStack, contextmanager
from dataclasses import dataclass
from functools import partial
from os import environ
from pathlib import Path

import aiohttp
from aiohttp import web
import tomli_w
from yarl import URL


_DISPLAY_HEADERS = {"accept", "content-type", "content-length", "user-agent", "accept-encoding"}
_RESPONSE_HEADERS = {"content-type", "content-length", "content-encoding", "retry-after"}


def display_headers(headers):
    return {key.lower(): value for key, value in headers.items() if key.lower() in _DISPLAY_HEADERS}


@dataclass(frozen=True)
class _Route:
    provider: str
    roles: tuple[str, ...]
    endpoint: URL
    proxy: URL | None
    timeout: aiohttp.ClientTimeout
    token: str


def _bypass_proxy(host, exclusions):
    try:
        address = ipaddress.ip_address(host)
    except ValueError:
        for entry in exclusions:
            domain = entry.lower().removeprefix(".")
            if domain and (domain == "*" or host == domain or host.endswith("." + domain)):
                return True
        return False
    for entry in exclusions:
        try:
            network = ipaddress.ip_network(entry, strict=False)
        except ValueError:
            continue
        if address in network:
            return True
    return False


def _proxy_for(endpoint, env):
    # The harness's reqwest build selects proxies from the environment only.
    # Its matcher gives uppercase variables precedence and disables proxies in CGI.
    def value(name):
        return env.get(name, env.get(name.lower(), ""))

    if "REQUEST_METHOD" in env:
        return None
    exclusions = [entry.strip() for entry in value("NO_PROXY").split(",")]
    # These are also bypassed in the Web-launched CLI, including its offline demo.
    if _bypass_proxy(endpoint.raw_host, exclusions + ["127.0.0.1", "localhost", "::1"]):
        return None
    for candidate in (value(endpoint.scheme.upper() + "_PROXY"), value("ALL_PROXY")):
        if not candidate:
            continue
        try:
            proxy = URL(candidate if "://" in candidate else "http://" + candidate)
            if not proxy.raw_host:
                continue
            if proxy.scheme in {"http", "https"} and proxy.port is not None:
                return proxy.with_path("/")
        except ValueError:
            continue
        if proxy.scheme.startswith("socks"):
            raise ValueError("Raw request capture supports HTTP and HTTPS proxies.")
    return None


def _routes(config):
    try:
        profile = config["agent_profiles"][config["active_agent_profile"]]
        by_role = {"primary": profile["primary"]}
        if "vision" in profile:
            by_role["vision"] = profile["vision"]
        providers = [(key, config["providers"][key]) for key in dict.fromkeys(by_role.values())]
    except (KeyError, TypeError) as exc:
        raise ValueError("Raw request capture requires a valid active model profile.") from exc
    routes = []
    unavailable = {}
    for key, provider in providers:
        roles = tuple(role for role, provider_id in by_role.items() if provider_id == key)
        if "chatgpt_subscription" in provider or "codex_subscription" in provider:
            unavailable.update((role, key) for role in roles)
            continue
        try:
            base = URL(provider["base_url"])
            if (base.scheme not in {"http", "https"} or not base.host or base.user is not None
                    or base.password is not None or base.query_string or base.fragment):
                raise ValueError
            # Build from the configured path, without resolving redirects or accepting a client-supplied URL.
            endpoint = URL(provider["base_url"].rstrip("/") + "/responses")
            timeout = aiohttp.ClientTimeout(
                total=None, sock_connect=provider.get("connect_timeout_ms", 30000) / 1000,
                sock_read=provider.get("read_timeout_ms", 300000) / 1000,
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("Raw request capture requires an HTTP(S) model URL and valid timeouts.") from exc
        routes.append(_Route(key, roles, endpoint, _proxy_for(endpoint, environ), timeout, secrets.token_urlsafe(32)))
    return routes, unavailable


def _rebase_paths(config, parent):
    # These are the paths Echidna resolves relative to the selected TOML file.
    def rebase(table, field):
        value = table.get(field)
        if value and not Path(value).is_absolute():
            table[field] = str(parent / value)

    rebase(config, "agent_definition")
    for field in ("personal_file", "project_file"):
        rebase(config.get("prompts", {}), field)
    for server in config.get("mcp_servers", {}).values():
        if "command" in server:
            command = server["command"]
            if "/" in command or command in {".", ".."}:
                rebase(server, "command")
            server.setdefault("cwd", str(parent))
            rebase(server, "cwd")


async def _forward(route, client, on_request, request):
    if "Origin" in request.headers or "Sec-Fetch-Mode" in request.headers or request.query_string:
        raise web.HTTPForbidden()
    body = await request.read()
    try:
        raw = body.decode("utf-8")
    except UnicodeDecodeError:
        raise web.HTTPBadRequest(text="Expected UTF-8 Responses JSON.") from None
    visible = display_headers(request.headers)
    on_request({"provider": route.provider, "roles": list(route.roles), "method": "POST", "path": route.endpoint.raw_path,
                "headers": visible, "body": raw})
    headers = dict(visible)
    if "Authorization" in request.headers:
        headers["authorization"] = request.headers["Authorization"]
    try:
        async with client.post(route.endpoint, data=io.BytesIO(body), headers=headers,
                               proxy=route.proxy, timeout=route.timeout, allow_redirects=False) as upstream:
            response = web.StreamResponse(status=upstream.status, reason=upstream.reason, headers={
                k: v for k, v in upstream.headers.items() if k.lower() in _RESPONSE_HEADERS
            })
            await response.prepare(request)
            async for chunk in upstream.content.iter_any():
                await response.write(chunk)
            await response.write_eof()
            return response
    except (aiohttp.ClientError, OSError, TimeoutError):
        # A failed/truncated upstream exchange must remain a transport error to the CLI.
        # Sending a new 502 or terminating a chunked response cleanly changes its retry decision.
        if request.transport is not None:
            request.transport.abort()
        raise web.HTTPBadGateway() from None


@contextmanager
def _listen(routes, on_request):
    ready = Future()
    finished = Future()

    async def serve():
        stop = asyncio.Event()
        loop = asyncio.get_running_loop()
        # Select the proxy explicitly: aiohttp's trust_env also enables netrc
        # credential discovery. Echidna alone supplies the upstream Authorization.
        async with aiohttp.ClientSession(trust_env=False, auto_decompress=False, cookie_jar=aiohttp.DummyCookieJar(),
                                         skip_auto_headers={"User-Agent", "Accept", "Accept-Encoding"}) as client:
            # Echidna owns the input budget. aiohttp's default 1 MiB body limit would reject valid requests.
            app = web.Application(client_max_size=0)
            for route in routes:
                app.router.add_post(f"/{route.token}/responses", partial(_forward, route, client, on_request))
            runner = web.AppRunner(app, access_log=None, handler_cancellation=True,
                                   auto_decompress=False, shutdown_timeout=0.1)
            await runner.setup()
            try:
                await web.TCPSite(runner, "127.0.0.1", 0).start()
                ready.set_result((runner.addresses[0][1], lambda: loop.call_soon_threadsafe(stop.set)))
                await stop.wait()
            finally:
                await runner.cleanup()

    def run():
        try:
            asyncio.run(serve())
        except BaseException as exc:
            if not ready.done():
                ready.set_exception(exc)
            finished.set_exception(exc)
        else:
            finished.set_result(None)

    thread = threading.Thread(target=run, name="echidna-request-capture", daemon=True)
    thread.start()
    try:
        port, stop = ready.result()
        try:
            yield port
        finally:
            stop()
    finally:
        thread.join()
        finished.result()


class Capture:
    """Pass .config to one CLI invocation. on_request runs synchronously on the relay thread."""

    def __init__(self, config_path, on_request):
        self._source = Path(config_path).absolute()
        self._on_request = on_request

    def __enter__(self):
        with self._source.open("rb") as source:
            config = tomllib.load(source)
        routes, self.unavailable = _routes(config)
        with ExitStack() as resources:
            self.config = self._source
            if routes:
                _rebase_paths(config, self._source.parent)
                port = resources.enter_context(_listen(routes, self._on_request))
                for route in routes:
                    config["providers"][route.provider]["base_url"] = f"http://127.0.0.1:{port}/{route.token}"
                directory = resources.enter_context(tempfile.TemporaryDirectory(prefix="echidna-web-capture-"))
                with tempfile.NamedTemporaryFile(dir=directory, suffix=".toml", delete=False) as routed:
                    tomli_w.dump(config, routed)
                    self.config = Path(routed.name)
            self._resources = resources.pop_all()
        return self

    def __exit__(self, *exc):
        return self._resources.__exit__(*exc)
