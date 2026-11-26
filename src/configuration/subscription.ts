import type {SubscriptionKind, SubscriptionLoginEvent, SubscriptionLogoutOutcome, SubscriptionStatus} from '../../shared/subscription.js';
import {api, request} from '../api.js';
import {icon, node} from '../dom.js';

type Login = {session: string; provider: string; revision: string; kind: SubscriptionKind; create?: boolean};
export interface SubscriptionAttempt {
  address: Promise<string | null>;
  result: Promise<SubscriptionStatus>;
  cancel(): void;
}

async function authorize(login: Login, present: (url: string) => void, signal: AbortSignal, endpoint:(path:string)=>string) {
  const response = await request(endpoint('/api/subscription/login'), 'POST', {...login, presentation:'link'}, signal);
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) throw new Error('The sign-in connection closed before a result was received.');
      buffer += value;
      let end: number;
      while ((end = buffer.indexOf('\n')) !== -1) {
        const event: SubscriptionLoginEvent = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if ('error' in event) throw new Error(event.error);
        if ('status' in event) return event.status;
        present(event.authorizeUrl);
      }
    }
  } finally { reader.releaseLock(); }
}

export function subscriptionLogin(root: HTMLElement, login: Login, bound: boolean, pending: Map<string, SubscriptionAttempt>, finished: (connected: boolean) => Promise<void>, endpoint=(path:string)=>path) {
  const service = login.kind === 'codex_subscription' ? 'Codex' : 'ChatGPT';
  const button = node('button', 'subscription-login'), status = node('span', 'subscription-state');
  const profile = node('div','subscription-profile');
  const label = node('span', '', 'Sign in with ' + service), link = node('a', 'subscription-link', 'Open sign-in page ↗');
  const cancel = node('button', 'config-text-action', 'Cancel sign-in');
  cancel.type = 'button';
  cancel.hidden = true;
  link.hidden = true;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  let signInTab: Window | null = null;
  function openTab() {
    signInTab = window.open('about:blank', '_blank');
    if (signInTab) {
      // Keep the opener so the browser permits returning from the validated OAuth page.
      signInTab.document.title = 'Echidna sign-in';
      signInTab.document.body.textContent = 'Preparing your sign-in link…';
    }
    return signInTab;
  }
  link.onclick = event => {
    if (event.button || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (signInTab && !signInTab.closed) { signInTab.focus(); return; }
    const tab = openTab();
    if (tab) tab.location.replace(link.href);
  };
  button.type = 'button';
  button.append(icon('persona'), label, node('span', 'subscription-arrow', '↗'));
  button.lastElementChild!.setAttribute('aria-hidden', 'true');
  status.setAttribute('role', 'status');
  root.append(profile, button, link, cancel, status);
  const key = JSON.stringify([login.provider, login.kind, login.revision]);
  let connected = false, uncertain = false;
  const show = ({state, account, name, email, plan}: SubscriptionStatus) => {
    uncertain = false;
    connected = state === 'connected';
    label.textContent = connected ? 'Sign out' : 'Sign in with ' + service;
    button.lastElementChild!.textContent = connected ? '↪' : '↗';
    button.classList.toggle('is-connected',connected);
    profile.replaceChildren();
    if (connected) {
      if (name) profile.append(node('strong','',name));
      if (email) profile.append(node('span','',email));
      if (plan) profile.append(node('span','subscription-plan','Plan · ' + plan));
    }
    profile.hidden = !profile.childElementCount;
    status.textContent = (state === 'connected' ? 'Signed in' : state === 'login_required' ? 'Sign-in required' : 'Signed out') + ' · ' + account;
  };
  const failed = (error: unknown) => { status.textContent = error instanceof Error ? error.message : String(error); };
  const readStatus = () => api<SubscriptionStatus>(endpoint('/api/subscription?' + new URLSearchParams({session:login.session,provider:login.provider})));
  async function reconcile(error?:unknown) {
    button.disabled = true;
    try {
      show(await readStatus());
      if(error)status.textContent += ' · ' + (error instanceof Error?error.message:String(error));
    } catch(cause) {
      uncertain = true;
      profile.hidden = true;
      label.textContent = 'Refresh account status';
      failed(cause);
      if(error)status.textContent = (error instanceof Error?error.message:String(error)) + ' ' + status.textContent;
    } finally { button.disabled = false; }
  }
  async function follow(attempt: SubscriptionAttempt, reload = false) {
    let connected = false;
    button.disabled = true;
    cancel.hidden = false;
    cancel.onclick = () => attempt.cancel();
    status.textContent = 'Preparing sign-in…';
    void attempt.address.then(url => {
      if (!url) return;
      link.href = url;
      link.hidden = false;
      status.textContent = 'Complete sign-in in your browser…';
    });
    try {
      const status = await attempt.result;
      show(status);
      connected = status.state === 'connected';
    }
    catch (error) { failed(error); }
    finally {
      link.removeAttribute('href'); link.hidden = true; cancel.hidden = true; button.disabled = false;
      if (reload) {
        signInTab?.close();
        try { await finished(connected); } catch (error) { failed(error); }
        finally { pending.delete(key); }
      }
    }
  }
  const active = pending.get(key);
  if (active) void follow(active);
  else if (bound) {
    button.disabled = true;
    status.textContent = 'Reading account status…';
    void readStatus()
      .then(show, failed).finally(() => { button.disabled = false; });
  }
  button.onclick = () => {
    if (uncertain) { void reconcile(); return; }
    if (connected) {
      button.disabled = true;
      status.textContent = 'Signing out…';
      void api<{outcome:SubscriptionLogoutOutcome}>(endpoint('/api/subscription/logout'),'POST',{
        session:login.session,provider:login.provider,revision:login.revision,
      }).then(({outcome}) => {
        show({account:login.provider,state:'disconnected'});
        status.textContent = outcome === 'remote_unconfirmed_cleared'
          ? 'Signed out locally. Remote revocation could not be confirmed.' : 'Signed out. Local credentials cleared.';
      },error=>reconcile(error)).finally(() => { button.disabled = false; });
      return;
    }
    const tab = openTab();
    const controller = new AbortController();
    let reveal!: (url: string | null) => void, navigated = false;
    const address = new Promise<string | null>(resolve => { reveal = resolve; });
    const result = authorize(login, url => {
      reveal(url);
      if (tab && !tab.closed) { tab.location.replace(url); navigated = true; }
    }, controller.signal,endpoint).catch(error => {
      if (controller.signal.aborted) throw new Error('Sign-in canceled. You can try again.', {cause:error});
      throw error;
    }).finally(() => {
      reveal(null);
      if (!navigated) tab?.close();
    });
    const attempt = {address, result, cancel:() => controller.abort()};
    pending.set(key, attempt);
    void follow(attempt, true);
  };
}
