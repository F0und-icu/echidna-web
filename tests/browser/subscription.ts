import assert from 'node:assert/strict';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import type {Page} from 'playwright-core';
import type {SessionSettingsDoc} from '../../shared/settings.js';
import type {SubscriptionLoginEvent} from '../../shared/subscription.js';
import {resourceFixture,state} from './support.ts';

declare global {
  interface Window {
    loginRequests: unknown[];
    finishLogin: (event: SubscriptionLoginEvent) => void;
  }
}

export async function subscriptionChecks(workspace: Page) {
  const original = await state(workspace);
  assert.ok(original.demo && original.session);
  const context = workspace.context();
  const store = await realpath(await mkdtemp(join(tmpdir(), 'echidna-signin-browser-')));
  const page = await context.newPage();
  const resources=await resourceFixture(page);
  const address = 'https://auth.openai.com/oauth/authorize?state=offline-fixture';
  const protect = 'https://auth.openai.com/**';
  await context.route(protect, route => route.fulfill({contentType:'text/html', body:'Offline authorization page'}));
  await page.addInitScript(url => {
    window.loginRequests = [];
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (input !== '/api/subscription/login') return original(input, init);
      window.loginRequests.push(JSON.parse(String(init?.body)));
      const encoder = new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({start(writer) {
        const emit = (event: SubscriptionLoginEvent) => writer.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        emit({authorizeUrl:url});
        window.finishLogin = event => { emit(event); writer.close(); };
        init?.signal?.addEventListener('abort', () => writer.error(new DOMException('Aborted', 'AbortError')), {once:true});
      }}), {headers:{'content-type':'application/x-ndjson'}}));
    };
  }, address);
  try {
    assert.ok((await workspace.request.post('/api/session', {data:{id:null}})).ok());
    const session = (await state(workspace)).session;
    assert.ok(session && session !== original.session);
    const settings = async (): Promise<SessionSettingsDoc> => (await page.request.get('/api/settings', {params:{session,scope:'resources'}})).json();
    const before = await settings(), status = page.locator('.subscription-state');
    await page.goto('/configuration');
    const modes = page.getByRole('radiogroup', {name:'Credential source'});
    for (const [i, service] of ['Codex','ChatGPT'].entries()) {
      const kind = service === 'Codex' ? 'codex_subscription' : 'chatgpt_subscription';
      await modes.getByRole('radio', {name:service + ' subscription', exact:true}).check();
      const button = page.getByRole('button', {name:'Sign in with ' + service, exact:true});
      await button.waitFor();
      if (i === 1) await page.getByRole('textbox',{name:'Model',exact:true}).fill('unfinished-model-choice');
      assert.equal(await page.getByRole('textbox', {name:/account|auth store path|Base URL/i}).count(), 0);
      assert.equal(await page.evaluate(() => window.loginRequests.length), i);
      if (i === 1) await page.evaluate(() => {
        const open = window.open;
        window.open = () => { window.open = open; return null; };
      });
      const popup = i === 0 ? context.waitForEvent('page') : undefined;
      await button.click();
      await status.getByText('Complete sign-in in your browser…').waitFor();
      assert.ok(await button.isDisabled());
      const link = page.getByRole('link', {name:/Open sign-in page/});
      assert.equal(await link.getAttribute('href'), address);
      assert.deepEqual(await page.evaluate(() => window.loginRequests.at(-1)), {
        session, provider:'primary', revision:before.revision, kind, presentation:'link',
      });
      const tab = popup ? await popup : (await Promise.all([context.waitForEvent('page'),link.click()]))[0];
      await tab.getByText('Offline authorization page').waitFor();
      assert.ok(await tab.evaluate(() => window.opener !== null), 'the official authorization popup can return to its configuration window');
      const closed = tab.waitForEvent('close');
      if (i === 0) {
        await page.getByRole('link', {name:'Billing',exact:true}).click();
        await page.evaluate(() => window.finishLogin({error:'Authorization declined.'}));
        await page.waitForURL('**/configuration');
        await status.getByText('Authorization declined.').waitFor();
        assert.equal((await settings()).revision, before.revision);
      } else {
        // Model the shared binding install, then read the empty store with the real CLI.
        const prefix = ['providers','primary'];
        const configured = await page.request.put('/api/settings', {data:{session,scope:'resources',revision:before.revision, changes:[
          {path:[...prefix,'api_key'],value:null}, {path:[...prefix,'base_url'],value:'https://api.openai.com/v1'},
          {path:[...prefix,kind,'account'],value:'offline'}, {path:[...prefix,kind,'auth_store'],value:store},
        ]}});
        assert.ok(configured.ok(), await configured.text());
        const [next] = await Promise.all([
          page.waitForResponse(r => new URL(r.url()).pathname === '/api/subscription'),
          page.evaluate(() => window.finishLogin({status:{account:'offline',state:'connected'}})),
        ]);
        const accountStatus = await next.json();
        assert.equal(accountStatus.account,'offline');
        assert.equal(accountStatus.state,'disconnected');
        await status.getByText('Signed out · offline').waitFor();
        assert.equal(await page.getByRole('textbox',{name:'Model',exact:true}).inputValue(),'unfinished-model-choice');
        assert.ok(await page.getByRole('button',{name:'Save changes',exact:true}).isEnabled());
      }
      await closed;
      assert.ok(tab.isClosed(), 'the authorization tab closes on the terminal login result');
      assert.ok(await link.isHidden());
    }
    const popup = context.waitForEvent('page');
    await page.getByRole('button', {name:'Sign in with ChatGPT',exact:true}).click();
    const tab = await popup;
    await tab.getByText('Offline authorization page').waitFor();
    const closed = tab.waitForEvent('close');
    await page.getByRole('button', {name:'Cancel sign-in',exact:true}).click();
    await closed;
    await status.getByText('Sign-in canceled. You can try again.').waitFor();
    assert.ok(await page.getByRole('button', {name:'Sign in with ChatGPT',exact:true}).isEnabled());

    let signedIn = true, logoutCalls = 0;
    await page.route('**/api/subscription?*',route=>route.fulfill({json:signedIn
      ? {account:'personal',state:'connected',name:'Fixture <b>User</b>',email:'fixture@example.test',plan:'plus'}
      : {account:'personal',state:'login_required',name:null,email:null,plan:null}}));
    await page.route('**/api/subscription/logout',async route=>{
      assert.deepEqual(route.request().postDataJSON(),{session,provider:'primary',revision:(await settings()).revision});
      logoutCalls++;
      if(logoutCalls===1)return route.fulfill({status:400,json:{error:'Sign-out service unavailable.'}});
      signedIn=false;
      if(logoutCalls===3)return route.fulfill({status:400,json:{error:'Sign-out response lost after local cleanup.'}});
      return route.fulfill({json:{outcome:'remote_unconfirmed_cleared'}});
    });
    await page.reload();
    await page.getByText('fixture@example.test',{exact:true}).waitFor();
    assert.equal(await page.locator('.subscription-profile b').count(),0,'account claims render as text');
    assert.equal(await page.getByRole('button',{name:'Sign in again',exact:true}).count(),0);
    const logout=page.getByRole('button',{name:'Sign out',exact:true});
    await logout.click();
    await status.getByText('Sign-out service unavailable.').waitFor();
    assert.ok(await logout.isEnabled());
    assert.equal(await page.locator('.subscription-profile').innerText(),'Fixture <b>User</b>\nfixture@example.test\nPlan · plus');
    await logout.click();
    await status.getByText('Signed out locally. Remote revocation could not be confirmed.').waitFor();
    assert.ok(await page.locator('.subscription-profile').isHidden());
    assert.ok(await page.getByRole('button',{name:'Sign in with ChatGPT',exact:true}).isEnabled());
    await page.reload();
    await status.getByText('Sign-in required · personal').waitFor();
    assert.ok(await page.locator('.subscription-profile').isHidden());
    signedIn=true;
    await page.reload();
    await page.getByRole('button',{name:'Sign out',exact:true}).click();
    await status.getByText('Sign-out response lost after local cleanup.',{exact:false}).waitFor();
    assert.ok(await page.locator('.subscription-profile').isHidden());
    assert.ok(await page.getByRole('button',{name:'Sign in with ChatGPT',exact:true}).isEnabled());
    assert.equal(logoutCalls,3,'status reconciliation does not retry sign-out');
  } finally {
    await page.close();
    await resources.restore();
    await context.unroute(protect);
    try { assert.ok((await workspace.request.post('/api/session', {data:{id:original.session}})).ok()); }
    finally { await rm(store,{recursive:true,force:true}); }
  }
}
