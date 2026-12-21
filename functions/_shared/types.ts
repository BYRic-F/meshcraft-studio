/**
 * Types partagés pour Cloudflare Pages Functions (Auth OAuth2 PKCE multi-providers, D1, Admin & Préférences).
 */

export type OAuthProvider = 'google' | 'microsoft' | 'orcid';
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
  readonly MICROSOFT_CLIENT_ID?: string;
  readonly MICROSOFT_CLIENT_SECRET?: string;
  readonly ORCID_CLIENT_ID?: string;
  readonly ORCID_CLIENT_SECRET?: string;
  readonly BREVO_API_KEY?: string;
  readonly BREVO_SENDER_EMAIL?: string;
  readonly ADMIN_ALERT_EMAIL?: string;
}

export interface UserIdentityRecord {
  readonly provider: OAuthProvider;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly createdAt: string;
}

export interface AuthenticatedUser {
  readonly id: string;
  readonly email: string | null;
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
  readonly email: string | null;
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

export interface UserIdentityDbRow {
  readonly id: string;
  readonly user_id: string;
  readonly provider: OAuthProvider;
  readonly provider_sub: string;
  readonly email: string | null;
  readonly display_name: string | null;
  readonly created_at: string;
}

export type AuthErrorCode =
  | 'session_invalid'
  | 'account_pending'
  | 'account_rejected'
  | 'account_revoked'
  | 'admin_required'
  | 'forbidden_origin';
