/**
 * Types partagés pour Cloudflare Pages Functions (Auth OAuth2 PKCE, D1, Admin & Préférences).
 */

export type OAuthProvider = 'google' | 'github';
export type UserRole = 'user' | 'admin';
export type UserStatus = 'pending' | 'approved' | 'rejected' | 'revoked';
export type LocalePreference = 'fr' | 'en';

export interface Env {
  readonly DB?: D1Database;
  readonly ADMIN_EMAILS?: string;
  readonly APP_ORIGIN?: string;
  readonly ALLOWED_ORIGIN?: string;
  readonly VAULT_MASTER_KEY?: string;
  readonly GOOGLE_CLIENT_ID?: string;
  readonly GOOGLE_CLIENT_SECRET?: string;
  readonly GITHUB_CLIENT_ID?: string;
  readonly GITHUB_CLIENT_SECRET?: string;
}

export interface AuthenticatedUser {
  readonly id: string;
  readonly email: string;
  readonly displayName: string;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly statusNote: string | null;
  readonly requestNote: string | null;
  readonly locale: LocalePreference;
  readonly fastModel: string | null;
  readonly reasoningModel: string | null;
}

export interface PagesFunctionData extends Record<string, unknown> {
  user?: AuthenticatedUser | null;
  sessionIdHash?: string | null;
}

export interface UserDbRow {
  readonly id: string;
  readonly email: string;
  readonly display_name: string;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly approved_by: string | null;
  readonly approved_at: number | null;
  readonly revoked_by: string | null;
  readonly revoked_at: number | null;
  readonly status_note: string | null;
  readonly request_note?: string | null;
  readonly locale: LocalePreference;
  readonly fast_model: string | null;
  readonly reasoning_model: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

export type AuthErrorCode =
  | 'session_invalid'
  | 'account_pending'
  | 'account_rejected'
  | 'account_revoked'
  | 'admin_required'
  | 'forbidden_origin';
