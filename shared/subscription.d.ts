export type SubscriptionKind = 'chatgpt_subscription' | 'codex_subscription';
export interface SubscriptionStatus {
  account: string;
  state: 'connected' | 'disconnected' | 'login_required';
}
export type SubscriptionLoginEvent = {authorizeUrl: string} | {status: SubscriptionStatus} | {error: string};
