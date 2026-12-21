-- MeSHcraft Studio — Schéma initial Cloudflare D1 (SQLite)
-- Migration 0001 : Authentification OAuth2 PKCE, approbation admin, coffre AES-256-GCM & revues découpées (< 2 Mo/ligne)

-- 1. Utilisateurs, rôles, approbation admin & préférences
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user'
    CHECK (role IN ('user', 'admin')),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'revoked')),
  approved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  approved_at INTEGER,
  revoked_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  revoked_at INTEGER,
  status_note TEXT,
  locale TEXT NOT NULL DEFAULT 'fr'
    CHECK (locale IN ('fr', 'en')),
  fast_model TEXT,
  reasoning_model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_users_status_created ON users(status, created_at DESC);

-- 2. Comptes OAuth liés (1 provider_user_id -> 1 user, zéro fusion silencieuse sur collision email)
CREATE TABLE IF NOT EXISTS oauth_accounts (
  provider TEXT NOT NULL CHECK (provider IN ('google', 'github')),
  provider_user_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, provider_user_id)
);
CREATE INDEX IF NOT EXISTS idx_oauth_user ON oauth_accounts(user_id);

-- 3. Sessions serveur (révocation instantanée via DELETE)
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions(expires_at);

-- 4. Journal d'audit des décisions administrateurs (approbation / refus / révocation)
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id TEXT PRIMARY KEY,
  admin_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  target_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('approve', 'reject', 'revoke', 'promote_admin')),
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit_log(created_at DESC);

-- 5. Coffre-fort zéro-egress (AES-256-GCM + AAD = user_id:provider ; strictement OpenAI & HeTOP)
CREATE TABLE IF NOT EXISTS user_secrets (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('openai', 'hetop')),
  ciphertext_b64 TEXT NOT NULL,
  iv_b64 TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider)
);

-- 6. Revues (protocole, PICO, AST, équations, audit PRESS, PROSPERO ; << 2 Mo/ligne)
-- IMPORTANT : toujours écrire via INSERT ... ON CONFLICT(user_id, id) DO UPDATE (JAMAIS INSERT OR REPLACE)
CREATE TABLE IF NOT EXISTS reviews (
  id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  schema_version INTEGER NOT NULL DEFAULT 2,
  title TEXT NOT NULL,
  wizard_step INTEGER NOT NULL DEFAULT 1,
  summary_json TEXT NOT NULL,
  protocol_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_user_updated ON reviews(user_id, updated_at DESC);

-- 7. Notices de screening (1 ligne = 1 CanonicalStudyRecord ~3 Ko ; sync en delta uniquement)
CREATE TABLE IF NOT EXISTS review_articles (
  user_id TEXT NOT NULL,
  review_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  status TEXT NOT NULL,
  record_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, review_id, record_id),
  FOREIGN KEY (user_id, review_id) REFERENCES reviews(user_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_review_articles_order ON review_articles(user_id, review_id, position);

-- 8. Évaluations RoB 2 / ROBINS-I / AMSTAR 2 (1 ligne = 1 étude ~0,7 Ko ; sync en delta uniquement)
CREATE TABLE IF NOT EXISTS review_rob_evaluations (
  user_id TEXT NOT NULL,
  review_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  evaluation_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, review_id, record_id),
  FOREIGN KEY (user_id, review_id) REFERENCES reviews(user_id, id) ON DELETE CASCADE
);
