"""Run the real --demo server and exercise the workspace in a fresh local Chromium profile."""

import argparse
import asyncio
import base64
import json
import os
import re
import shutil
import sys
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path

from aiohttp import ClientSession


ROOT = Path(__file__).resolve().parents[1]


@asynccontextmanager
async def process(*args):
    child = await asyncio.create_subprocess_exec(
        *args, cwd=ROOT, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT
    )
    try:
        yield child
    finally:
        if child.returncode is None:
            child.terminate()
        await child.wait()


async def banner(child, pattern):
    lines = []
    async with asyncio.timeout(45):
        while line := await child.stdout.readline():
            lines.append(line.decode(errors="replace").rstrip())
            if match := re.search(pattern, lines[-1]):
                return match.group(1)
    raise RuntimeError("\n".join(lines[-12:]))


class Page:
    def __init__(self, connection):
        self.connection = connection
        self.sequence = 0
        self.loaded = set()

    async def receive(self):
        frame = await self.connection.receive_json()
        if frame.get("method") == "Page.lifecycleEvent" and frame["params"]["name"] == "DOMContentLoaded":
            self.loaded.add(frame["params"]["loaderId"])
        return frame

    async def command(self, method, **params):
        self.sequence += 1
        await self.connection.send_json({"id": self.sequence, "method": method, "params": params})
        async with asyncio.timeout(50):
            while True:
                result = await self.receive()
                if result.get("id") == self.sequence:
                    if "error" in result:
                        raise RuntimeError(result["error"])
                    return result["result"]

    async def check(self, script):
        result = await self.command(
            "Runtime.evaluate", expression="(async()=>{" + COMMON + script + "})()",
            awaitPromise=True, returnByValue=True, userGesture=True,
        )
        if "exceptionDetails" in result:
            raise AssertionError(result["result"].get("description", result))
        return result["result"].get("value")

    async def navigate(self, url):
        navigation = await self.command("Page.navigate", url=url)
        async with asyncio.timeout(30):
            while navigation["loaderId"] not in self.loaded:
                await self.receive()

    async def box(self, selector):
        return await self.check("const r=$(" + json.dumps(selector) +
                                ").getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2,w:r.width,h:r.height}")

    async def drag(self, start, end):
        for kind, point in [("mouseMoved", start), ("mousePressed", start), ("mouseMoved", end), ("mouseReleased", end)]:
            await self.command("Input.dispatchMouseEvent", type=kind, x=point["x"], y=point["y"], button="left",
                               buttons=0 if kind == "mouseReleased" else 1, clickCount=0 if kind == "mouseMoved" else 1)

    async def screenshot(self, directory, name):
        if directory:
            directory.mkdir(parents=True, exist_ok=True)
            image = await self.command("Page.captureScreenshot", format="png")
            (directory / name).write_bytes(base64.b64decode(image["data"]))


COMMON = """
const $ = selector => document.querySelector(selector);
const get = async path => (await fetch(path)).json();
const check = (test, detail) => { if (!test) throw Error(detail); };
const until = async (predicate, detail) => {
  const end = Date.now() + 30000;
  while (Date.now() < end) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error(detail + ' · ' + (document.querySelector('.client-error:not([hidden])')?.innerText || document.body.innerText.slice(-1000)));
};
const edit = (selector, value) => {
  const input = $(selector);
  check(!input.disabled && !input.readOnly, 'Input unavailable: ' + selector);
  input.value = value;
  input.dispatchEvent(new Event('input', {bubbles: true}));
};
"""


async def exercise(page, url, screenshots):
    await page.command("Emulation.setFocusEmulationEnabled", enabled=True)
    await page.command("Emulation.setDeviceMetricsOverride", width=1672, height=941, deviceScaleFactor=1, mobile=False)
    await page.command("Browser.grantPermissions", origin=url.rstrip("/"),
                       permissions=["clipboardReadWrite", "clipboardSanitizedWrite"])
    await page.command("Page.enable")
    await page.command("Page.setLifecycleEventsEnabled", enabled=True)
    await page.navigate(url)
    await page.check("""
      await until(() => $('#connection-status')?.dataset.state === 'connected', 'demo session startup');
      await until(() => $('.chat-entry.assistant') && $('.prompt-message') && $('.usage-column') &&
          $('.memory-status').textContent.includes('Saved locally'), 'initial field notes workspace');
    """)
    await page.screenshot(screenshots, "desktop.png")
    await page.check("""
      const before = await get('/api/state');
      const previous = (before.messages || []).filter(m => m.role === 'assistant').length;
      edit('#message-text', 'Summarize the field notes.');
      $('.composer button').click();
      await until(() => document.querySelectorAll('.chat-entry.assistant').length > previous &&
          $('.conversation-log').textContent.includes('Friday') && !$('#new-session').disabled, 'completed CLI turn');
      await until(() => $('.prompt-message') && $('.usage-column'), 'prompt messages and usage');
      const state = await get('/api/state'), total = state.usage.reduce((n,u)=>n+u.input_tokens+u.output_tokens,0);
      check($('#token-total').title.startsWith(total.toLocaleString('en') + ' tokens'), 'chart totals');
      check(state.messages.some(m => m.role === 'tool' && m.name === 'read_file'), 'fixture exercised a tool');
      const transcript = $('.conversation-log').textContent;
      check(transcript.includes('Summarize the field notes.') && transcript.includes('The next review is on Friday.'), 'conversation text');
      check(!transcript.includes('read_file') && !transcript.includes('[request budget]') &&
          !transcript.includes('response.output_text.delta'), 'conversation omits tool and stream diagnostics');
    """)
    await page.check(r"""
      const getBlocks = () => [...document.querySelectorAll('.prompt-message')].map(element => ({
        role: element.querySelector('h4').textContent,
        text: element.querySelector('pre').textContent,
      }));
      const records = [];
      for (const button of document.querySelectorAll('.request-item')) {
        const detail = await get('/api/request?id=' + encodeURIComponent(button.dataset.id));
        records.push({button, wire: JSON.parse(detail.body)});
      }
      const selector = records.find(({wire}) => wire.instructions.startsWith('Select the task relationship'));
      const primary = records.find(({wire}) => wire.input.some(item => item.type === 'function_call_output'));
      check(selector && primary, 'captured both selector and tool-followup requests');
      selector.button.click();
      await until(() => getBlocks().some(b => b.text.includes('Select the task relationship')), 'selector prompt');
      check(!$('.request-detail').textContent.includes('TASK_CONTEXT_CANDIDATES_V1\n{'), 'candidate payload omitted');
      primary.button.click();
      const persona = 'You are a concise field notes editor.', task = 'Summarize the field notes.';
      check(primary.wire.instructions.includes(persona), 'persona came from the selected request');
      await until(() => getBlocks().some(b => b.text.includes(persona)) && !$('.request-copy').disabled, 'primary prompt');
      const blocks = getBlocks();
      check(blocks.every(b => ['System', 'Developer', 'User', 'Assistant'].includes(b.role)), 'role headings');
      check(blocks.some(b => ['System', 'Developer'].includes(b.role) && b.text.includes(persona)), 'persona role');
      check(blocks.some(b => b.text.includes('Read the field notes and summarize the draft and review date.')), 'work instructions');
      check(blocks.some(b => b.role === 'User' && b.text.includes(task)), 'operator prompt');
      const shown = blocks.map(b => b.role + '\n' + b.text).join('\n\n');
      check(!['"project_snapshot_full"', '"function_call_output"', '"tool_choice"', '"additionalProperties":',
          'TASK_CONTEXT_CANDIDATES_V1\n{', 'Input chat:project-', 'Keep summaries concise.'].some(token => shown.includes(token)),
          'protocol material and retrieved context omitted');
      check(!$('.request-code, .request-headers, [data-tab=headers]') &&
          ![...document.querySelectorAll('.request-detail button')].some(el => /^(Raw body|Headers)$/.test(el.textContent)),
          'prompt-only inspector');
      $('.request-copy').click();
      await until(() => $('.request-copy').textContent === 'Copied', 'copy displayed prompt');
      check(await navigator.clipboard.readText() === shown, 'clipboard matches all displayed role labels and prompt text exactly');
      $('#usage-range').value = '10'; $('#usage-range').dispatchEvent(new Event('change'));
      check(document.querySelectorAll('.usage-column').length <= 10, 'chart range');
    """)
    await page.check("""
      const before = (await get('/api/state')).requests.length;
      edit('#message-text', '/agent');
      $('.composer button').click();
      await until(() => [...document.querySelectorAll('.chat-entry.system')].some(entry =>
          entry.textContent.includes('CLI') && entry.textContent.includes('field-notes-editor')) &&
          !$('#new-session').disabled, 'explicit CLI command has a labelled reply');
      check((await get('/api/state')).requests.length === before, 'local command issued no model request');
    """)
    await page.check("""
      const file = await get('/api/memory?scope=project'), draft = file.text + '\\nBrowser edit';
      await until(() => !$('.memory-page textarea').readOnly, 'writable project memory');
      edit('.memory-page textarea', draft);
      $('[data-scope=agent]').click();
      await until(() => $('.memory-status').textContent === 'Unavailable' || $('.memory-status').textContent === 'Read only', 'agent scope capability');
      check($('.memory-page textarea').readOnly, 'agent scope is read-only');
      $('[data-scope=project]').click();
      await until(() => $('.memory-page textarea').value === draft && !$('.memory-save').disabled, 'project draft recovery');
      const rival = await fetch('/api/memory', {method:'PUT',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({scope:'project',session:$('#session-label').textContent,revision:file.revision,text:file.text+'\\nExternal edit'})});
      check(rival.ok, 'second editor write');
      $('.memory-save').click();
      await until(() => !$('.memory-conflict').hidden, 'conflict');
      check($('.memory-page textarea').value === draft, 'local edits preserved on conflict');
      $('.memory-conflict').open = true; $('[data-resolve=draft]').click(); $('.memory-save').click();
      await until(() => $('.memory-status').textContent.includes('Saved locally'), 'resolved save');
      check((await get('/api/memory?scope=project')).text === draft, 'saved disk content');
      const first = $('#session-label').textContent;
      edit('.memory-page textarea', draft + ' unsaved');
      $('#new-session').click();
      await until(() => $('#session-label').textContent && $('#session-label').textContent !== first &&
          !$('#new-session').disabled && $('.memory-page textarea').value === draft + ' unsaved', 'new session with project draft');
      const previous = [...document.querySelectorAll('.recent-session')].find(b=>b.dataset.id===first);
      check(previous && !previous.disabled, 'previous session available');
      previous.click(); await until(()=>$('#session-label').textContent===first && !$('#new-session').disabled,'restore session');
      await until(()=>$('.memory-page textarea').value === draft + ' unsaved' && !$('.memory-page textarea').readOnly,'restore shared draft');
      edit('.memory-page textarea',draft);
    """)
    await layout_checks(page, url)
    await page.command("Emulation.setDeviceMetricsOverride", width=390, height=844, deviceScaleFactor=1, mobile=True)
    await page.check("""
      await until(() => $('#show-sidebar').getBoundingClientRect().width > 0, 'mobile layout');
      check(document.documentElement.scrollWidth <= innerWidth, 'mobile horizontal overflow');
      $('#show-sidebar').click();
      check($('#show-sidebar').getAttribute('aria-expanded')==='true','mobile drawer');
      $('#collapse-sidebar').click();
      check($('#show-sidebar').getAttribute('aria-expanded')==='false','mobile drawer collapse');
      $('#show-sidebar').click();
      $('[data-view=memory]').click();
      check($('#show-sidebar').getAttribute('aria-expanded')==='false' && !$('#return-overview').hidden,'mobile panel navigation');
      $('#return-overview').click();
    """)
    await page.screenshot(screenshots, "mobile.png")


async def layout_checks(page, url):
    request = "[data-panel=requests]"
    initial = await page.box(request)
    handle = await page.box(request + " .resize-panel")
    await page.drag(handle, {"x": handle["x"] - 84, "y": handle["y"] + 65})
    sized = await page.box(request)
    assert sized["w"] < initial["w"] - 50 and sized["h"] > initial["h"] + 40, "pointer resize"
    await page.drag(await page.box(request + " .move-panel"), await page.box("[data-panel=usage]"))
    await page.check("""
      check($('#panel-grid').children[0].dataset.panel === 'usage', 'pointer panel reorder');
      $('[data-panel=requests] .expand-panel').click();
      check($('[data-panel=usage]').hidden && !$('#return-overview').hidden, 'expanded request panel');
      $('#return-overview').click();
      $('#add-panel').click(); $('#show-memory').click(); $('#add-panel').click();
      $('#edit-layout').click(); $('#collapse-sidebar').click();
      check(!document.body.classList.contains('editing') && $('#collapse-sidebar').getAttribute('aria-expanded')==='false','done editing and collapsed rail');
    """)
    before = await page.box(request)
    await page.navigate(url)
    await page.check("""
      await until(() => $('#connection-status').dataset.state === 'connected', 'reload');
      check($('#panel-grid').children[0].dataset.panel === 'usage' && $('[data-panel=memory]').hidden, 'restored order and visibility');
      check(!document.body.classList.contains('editing') && $('#collapse-sidebar').getAttribute('aria-expanded')==='false','restored edit mode and rail');
    """)
    after = await page.box(request)
    assert abs(after["w"] - before["w"]) < 2 and abs(after["h"] - before["h"]) < 2, "restored dimensions"
    await page.check("""
      $('#collapse-sidebar').click(); $('#add-panel').click(); $('#reset-layout').click();
      check($('#collapse-sidebar').getAttribute('aria-expanded')==='true' && ! $('[data-panel=memory]').hidden,'expanded rail and reset panels');
    """)


async def run(args):
    chrome = args.chrome or next((p for p in [
        shutil.which("chromium"), shutil.which("google-chrome"), shutil.which("chromium-browser"),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ] if p and os.path.isfile(p)), None)
    if not chrome:
        raise SystemExit("Use --chrome to select an installed Chromium executable.")
    server_args = ["--demo", "--port", "0"]
    if args.binary:
        server_args += ["--binary", str(args.binary.resolve())]
    async with process(sys.executable, "-u", "server.py", *server_args) as server:
        url = await banner(server, r"Echidna Web:\s*(http://127\.0\.0\.1:\d+)")
        with tempfile.TemporaryDirectory(prefix="echidna-web-chromium-") as profile:
            async with process(chrome, "--headless", "--remote-debugging-port=0", "--window-size=1570,890",
                               "--no-first-run", "--disable-background-networking", "--user-data-dir=" + profile,
                               "about:blank") as browser:
                debug = await banner(browser, r"DevTools listening on ws://(127\.0\.0\.1:\d+)")
                async with ClientSession() as http:
                    async with http.get("http://" + debug + "/json/list") as response:
                        tabs = await response.json()
                    target = next(t for t in tabs if t["type"] == "page")
                    async with http.ws_connect(target["webSocketDebuggerUrl"], max_msg_size=16 * 1024**2) as ws:
                        await exercise(Page(ws), url, args.screenshots)
    print("Passed desktop and mobile workspace checks with the offline CLI demo.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, help="Echidna binary supporting JSONL display")
    parser.add_argument("--chrome", help="Chromium executable")
    parser.add_argument("--screenshots", type=Path, help="optional desktop and mobile PNG directory")
    asyncio.run(run(parser.parse_args()))
