export type SubscriptionKind = 'chatgpt_subscription' | 'codex_subscription';
export interface SubscriptionStatus {
  account: string;
  state: 'connected' | 'disconnected' | 'login_required';
  email?: string | null;
  name?: string | null;
  plan?: string | null;
}
export type SubscriptionLogoutOutcome = 'not_connected' | 'revoked_and_cleared' | 'remote_unconfirmed_cleared';
export type SubscriptionLoginEvent = {authorizeUrl: string} | {status: SubscriptionStatus} | {error: string};
