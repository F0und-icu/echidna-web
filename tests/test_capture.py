import http.client
import socket
import tempfile
import threading
import tomllib
import unittest
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit
from unittest.mock import patch

from yarl import URL

from capture import Capture, _proxy_for


@contextmanager
def provider(handle, method="POST"):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

    setattr(Handler, "do_" + method, handle)
    with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        thread = threading.Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        thread.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/api/v1/"
        finally:
            server.shutdown()
            thread.join()


def read_config(path):
    with path.open("rb") as file:
        return tomllib.load(file)


class CaptureTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.config = Path(directory.name) / "profile.toml"
        self.captures = []
        self.proxy_env = self.enterContext(patch("capture.environ", {}))

    def configure(self, base):
        self.config.write_text(f'''
            active_agent_profile = "operator"
            agent_definition = "../persona/agent.toml"
            [prompts]
            project_file = "fixture/prompt.md"
            personal_file = "/example/absolute.md"
            [mcp_servers.local]
            command = "./relative/executable"
            args = ["./from-working-directory.py"]
            [mcp_servers.search]
            command = "python3"
            cwd = "relative"
            [agent_profiles.operator]
            primary = "p"
            [providers.p]
            base_url = "{base}"
            api_key = "fixture-example-never-log"
        ''', encoding="utf-8")

    def connect(self, capture):
        base = urlsplit(read_config(capture.config)["providers"]["p"]["base_url"])
        conn = http.client.HTTPConnection(base.hostname, base.port, timeout=4)
        self.addCleanup(conn.close)
        return conn, base.path + "/responses"

    def test_exact_bytes_and_physical_attempts_stream_independently(self):
        upstream = []
        finish = threading.Event()
        first = b"data: first\n\n"
        last = b"data: second\n\n"

        def receive(handler):
            upstream.append((handler.path, handler.headers, handler.rfile.read(int(handler.headers["Content-Length"]))))
            handler.send_response(200)
            handler.send_header("Content-Type", "text/event-stream")
            handler.end_headers()
            handler.wfile.write(first)
            finish.wait(4)
            handler.wfile.write(last)

        # Non-canonical spacing, unicode, escaped newline and >1 MiB.
        body = ('{ "input" : "蛇\\n' + ('x' * 1048576) + '" }\n').encode()
        with provider(receive) as base:
            self.configure(base)
            with Capture(self.config, self.captures.append) as capture:
                for index in range(2):
                    conn, path = self.connect(capture)
                    conn.request("POST", path, body=body, headers={
                        "Content-Type": "application/json", "Accept": "text/event-stream",
                        "Authorization": "Bearer fixture-example-never-log", "Cookie": "private=fixture",
                    })
                    response = conn.getresponse()
                    try:
                        self.assertEqual(response.status, 200)
                        self.assertEqual(response.read(len(first)), first)
                        self.assertEqual(len(self.captures), index + 1)
                    finally:
                        finish.set()
                    self.assertEqual(response.read(), last)
        for (_, headers, upstream_body), capture in zip(upstream, self.captures, strict=True):
            self.assertEqual(upstream_body, body)
            self.assertEqual(headers["Authorization"], "Bearer fixture-example-never-log")
            self.assertIsNone(headers["Cookie"])
            self.assertEqual(capture["body"].encode(), body)
            self.assertEqual(capture["path"], "/api/v1/responses")
            self.assertEqual(capture["method"], "POST")
            self.assertEqual(capture["provider"], "p")
            self.assertEqual(capture["roles"], ["primary"])
            self.assertEqual(capture["headers"]["content-length"], str(len(body)))
            self.assertNotIn("fixture-example-never-log", str(capture))

    def test_private_routed_config_preserves_relative_paths_and_source(self):
        self.configure("https://example.invalid")
        initial = self.config.read_bytes()
        with Capture(self.config, self.captures.append) as capture:
            path = capture.config
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(path.parent.stat().st_mode & 0o777, 0o700)
            cfg = read_config(path)
            parent = self.config.parent
            self.assertEqual(cfg["agent_definition"], str(parent / "../persona/agent.toml"))
            self.assertEqual(cfg["prompts"], {"project_file": str(parent / "fixture/prompt.md"),
                                             "personal_file": "/example/absolute.md"})
            self.assertEqual(cfg["mcp_servers"]["local"], {"command": str(parent / "relative/executable"),
                             "cwd": str(parent), "args": ["./from-working-directory.py"]})
            self.assertEqual(cfg["mcp_servers"]["search"], {"command": "python3", "cwd": str(parent / "relative")})
            conn, _ = self.connect(capture)
            port = conn.port
        self.assertEqual(self.config.read_bytes(), initial)
        self.assertFalse(path.parent.exists())
        with self.assertRaises(OSError):
            socket.create_connection(("127.0.0.1", port), timeout=1)

    def test_subscription_audience_is_preserved(self):
        self.configure("https://example.invalid")
        source = self.config.read_text().replace('api_key = "fixture-example-never-log"',
                                                 'codex_subscription = { account = "a", auth_store = "/unused" }')
        self.config.write_text(source)
        with Capture(self.config, self.captures.append) as capture:
            self.assertEqual(capture.unavailable, {"primary": "p"})
            self.assertEqual(capture.config, self.config)
        self.assertEqual(self.config.read_text(), source)

    def test_mixed_profile_routes_only_eligible_provider(self):
        self.configure("https://primary.invalid")
        source = self.config.read_text().replace('primary = "p"', 'primary = "p"\nvision = "v"') + '''
            [providers.v]
            base_url = "https://subscription.invalid"
            chatgpt_subscription = { account = "a", auth_store = "/unused" }
        '''
        self.config.write_text(source)
        with Capture(self.config, self.captures.append) as capture:
            self.assertEqual(capture.unavailable, {"vision": "v"})
            providers = read_config(capture.config)["providers"]
            self.assertTrue(providers["p"]["base_url"].startswith("http://127.0.0.1:"))
            self.assertEqual(providers["v"], read_config(self.config)["providers"]["v"])

    def test_untrusted_callers_and_status_and_rejected_redirect(self):
        statuses = iter([429, 307])

        def receive(handler):
            handler.rfile.read(int(handler.headers["Content-Length"]))
            handler.send_response(next(statuses))
            handler.send_header("Location", "http://example.invalid/never-called")
            handler.end_headers()
            handler.wfile.write(b"provider response")

        with provider(receive) as base:
            self.configure(base)
            with Capture(self.config, self.captures.append) as capture:
                for suffix, origin, expected in [("", True, 403), ("?upstream=elsewhere", False, 403),
                                                ("/unrouted", False, 404), ("", False, 429), ("", False, 307)]:
                    conn, path = self.connect(capture)
                    conn.request("POST", path + suffix, body=b"{}", headers={"Origin": "http://elsewhere"} if origin else {})
                    response = conn.getresponse()
                    self.assertEqual(response.status, expected)
                    content = response.read()
                    if expected in (429, 307):
                        self.assertIsNone(response.getheader("Location"))
                        self.assertEqual(content, b"provider response")
        self.assertEqual(len(self.captures), 2)

    def test_cleanup_cancels_idle_upstream_before_any_response_headers(self):
        started = threading.Event()
        disconnected = threading.Event()

        def receive(handler):
            handler.rfile.read(int(handler.headers["Content-Length"]))
            started.set()
            handler.connection.settimeout(4)
            if not handler.connection.recv(1):
                disconnected.set()

        with provider(receive) as base:
            self.configure(base)
            with Capture(self.config, self.captures.append) as capture:
                conn, path = self.connect(capture)
                conn.request("POST", path, body=b"{}")
                self.assertTrue(started.wait(3))
            self.assertTrue(disconnected.wait(1))
        self.assertEqual(len(self.captures), 1)

    def test_truncated_upstream_is_not_completed_or_retried(self):
        attempts = []

        def receive(handler):
            attempts.append(handler.rfile.read(int(handler.headers["Content-Length"])))
            handler.send_response(200)
            handler.send_header("Content-Length", "32")
            handler.end_headers()
            handler.wfile.write(b"only a prefix")

        with provider(receive) as base:
            self.configure(base)
            with Capture(self.config, self.captures.append) as capture:
                conn, path = self.connect(capture)
                conn.request("POST", path, body=b"{}")
                with self.assertRaises((http.client.IncompleteRead, http.client.RemoteDisconnected)):
                    conn.getresponse().read()
        self.assertEqual(attempts, [b"{}"])

    def test_client_disconnect_cancels_idle_upstream(self):
        started = threading.Event()
        disconnected = threading.Event()

        def receive(handler):
            handler.rfile.read(int(handler.headers["Content-Length"]))
            started.set()
            handler.connection.settimeout(4)
            if not handler.connection.recv(1):
                disconnected.set()

        with provider(receive) as base:
            self.configure(base)
            with Capture(self.config, self.captures.append) as capture:
                conn, path = self.connect(capture)
                conn.request("POST", path, body=b"{}")
                self.assertTrue(started.wait(3))
                conn.close()
                self.assertTrue(disconnected.wait(2))

    def test_proxy_and_cli_auth_are_separate_without_netrc(self):
        attempts = []

        def receive(handler):
            attempts.append((handler.path, handler.headers["Authorization"], handler.headers["Proxy-Authorization"],
                             handler.rfile.read(int(handler.headers["Content-Length"]))))
            handler.send_response(202)
            handler.end_headers()
            handler.wfile.write(b"accepted by synthetic proxy")

        with provider(receive) as proxy:
            proxy = urlsplit(proxy)
            self.proxy_env.update(HTTP_PROXY=f"http://user:pass@{proxy.netloc}/ignored",
                                  ALL_PROXY="http://127.0.0.1:1")
            self.configure("http://upstream.invalid/v1")
            # Raise if an implementation tries to read either a default or explicit user netrc.
            with patch("netrc.netrc", side_effect=AssertionError("netrc was consulted")) as netrc_read:
                with Capture(self.config, self.captures.append) as capture:
                    for headers in ({"Authorization": "Bearer native-test"}, {}):
                        conn, path = self.connect(capture)
                        conn.request("POST", path, body=b"{ }", headers=headers)
                        response = conn.getresponse()
                        self.assertEqual(response.status, 202)
                        self.assertEqual(response.read(), b"accepted by synthetic proxy")
                netrc_read.assert_not_called()
        self.assertEqual(attempts, [("http://upstream.invalid/v1/responses", auth, "Basic dXNlcjpwYXNz", b"{ }")
                                    for auth in ("Bearer native-test", None)])
        self.assertNotIn("native-test", str(self.captures))
        self.assertNotIn("dXNlcjpwYXNz", str(self.captures))

    def test_https_connect_and_failed_upstream_do_not_imply_provider_receipt(self):
        tunnels = []

        def reject_tunnel(handler):
            tunnels.append((handler.path, handler.headers["Authorization"]))
            handler.send_response(502)
            handler.end_headers()

        with provider(reject_tunnel, method="CONNECT") as proxy:
            self.proxy_env.update(https_proxy=proxy, HTTP_PROXY="http://127.0.0.1:1")
            self.configure("https://unreachable.invalid/api")
            with Capture(self.config, self.captures.append) as capture:
                conn, path = self.connect(capture)
                conn.request("POST", path, body=b'{"try": 1}', headers={"Authorization": "Bearer native-test"})
                with self.assertRaises((http.client.RemoteDisconnected, ConnectionResetError)):
                    conn.getresponse()
        self.assertEqual(tunnels, [("unreachable.invalid:443", None)])
        self.assertEqual([item["body"] for item in self.captures], ['{"try": 1}'])

    def test_all_proxy_and_offline_loopback_bypass(self):
        calls = []

        def echo(handler):
            calls.append(handler.path)
            handler.rfile.read(int(handler.headers["Content-Length"]))
            handler.send_response(200)
            handler.end_headers()

        with provider(echo) as proxy, provider(echo) as local:
            self.proxy_env["ALL_PROXY"] = urlsplit(proxy).netloc
            self.proxy_env["NO_PROXY"] = ".direct.invalid"
            # Resolve only the fixture name to its loopback server. A proxied
            # request would reach the proxy with the full URL as its request target.
            resolve = socket.getaddrinfo
            def fixture_dns(host, *args, **kwargs):
                if host == "fixture.direct.invalid":
                    host = "127.0.0.1"
                return resolve(host, *args, **kwargs)

            with patch("socket.getaddrinfo", fixture_dns):
                direct = local.replace("127.0.0.1", "fixture.direct.invalid")
                for base in ("http://target.invalid", local, direct):
                    self.configure(base)
                    with Capture(self.config, self.captures.append) as capture:
                        conn, path = self.connect(capture)
                        conn.request("POST", path, body=b"{}")
                        response = conn.getresponse()
                        self.assertEqual(response.status, 200)
                        response.read()
        self.assertEqual(calls, ["http://target.invalid/responses", "/api/v1/responses", "/api/v1/responses"])

    def test_reqwest_proxy_environment_matching(self):
        env = {"http_proxy": "http://lower:8040", "HTTP_PROXY": "http://upper:8050", "all_proxy": "http://fallback:8060",
               "NO_PROXY": " .Example.invalid, 192.0.2.0/24, 2001:db8::/32 "}
        for url, expected in [("http://outside.invalid", "upper"), ("https://outside.invalid", "fallback"),
                              ("http://example.invalid", None), ("http://sub.EXAMPLE.invalid", None),
                              ("http://notexample.invalid", "upper"), ("http://192.0.2.10", None),
                              ("http://[2001:db8::1]", None), ("https://[2001:db7::1]", "fallback")]:
            with self.subTest(url=url):
                selected = _proxy_for(URL(url), env)
                self.assertEqual(selected.host if selected else None, expected)
        self.assertIsNone(_proxy_for(URL("https://external.invalid"), {**env, "REQUEST_METHOD": "GET"}))
        self.assertIsNone(_proxy_for(URL("https://external.invalid"), {**env, "NO_PROXY": "*"}))
