-- Migration 0005 : Multi-OAuth (Google, Microsoft, ORCID) & table user_identities
-- 1. Rend users.email nullable tout en conservant UNIQUE COLLATE NOCASE (requis pour ORCID sans email).
--    Sauvegarde et restaure explicitement toutes les tables enfants pour rester 100 % sans perte
--    sur Cloudflare D1 où PRAGMA foreign_keys=ON reste actif et déclenche ON DELETE CASCADE lors de DROP TABLE.
-- 2. Crée la table user_identities et backfill les utilisateurs Google existants depuis oauth_accounts.

PRAGMA defer_foreign_keys = ON;

CREATE TABLE _bak_users_refs AS SELECT id, approved_by, revoked_by FROM users;
CREATE TABLE _bak_oauth_accounts AS SELECT * FROM oauth_accounts;
CREATE TABLE _bak_sessions AS SELECT * FROM sessions;
CREATE TABLE _bak_admin_audit_log AS SELECT * FROM admin_audit_log;
CREATE TABLE _bak_user_secrets AS SELECT * FROM user_secrets;
CREATE TABLE _bak_reviews AS SELECT * FROM reviews;
CREATE TABLE _bak_review_articles AS SELECT * FROM review_articles;
CREATE TABLE _bak_review_rob_evaluations AS SELECT * FROM review_rob_evaluations;

CREATE TABLE users_new (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE COLLATE NOCASE,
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
  request_note TEXT,
  locale TEXT NOT NULL DEFAULT 'fr'
    CHECK (locale IN ('fr', 'en')),
  fast_model TEXT,
  reasoning_model TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

INSERT INTO users_new (
  id, email, display_name, role, status, approved_by, approved_at,
  revoked_by, revoked_at, status_note, request_note, locale,
  fast_model, reasoning_model, created_at, updated_at
)
SELECT
  id, email, display_name, role, status, approved_by, approved_at,
  revoked_by, revoked_at, status_note, request_note, locale,
  fast_model, reasoning_model, created_at, updated_at
FROM users;

DROP TABLE users;
ALTER TABLE users_new RENAME TO users;
CREATE INDEX IF NOT EXISTS idx_users_status_created ON users(status, created_at DESC);

UPDATE users
   SET approved_by = (SELECT b.approved_by FROM _bak_users_refs b WHERE b.id = users.id),
       revoked_by = (SELECT b.revoked_by FROM _bak_users_refs b WHERE b.id = users.id);

INSERT OR IGNORE INTO oauth_accounts SELECT * FROM _bak_oauth_accounts;
INSERT OR IGNORE INTO sessions SELECT * FROM _bak_sessions;
INSERT OR IGNORE INTO admin_audit_log SELECT * FROM _bak_admin_audit_log;
INSERT OR IGNORE INTO user_secrets SELECT * FROM _bak_user_secrets;
INSERT OR IGNORE INTO reviews SELECT * FROM _bak_reviews;
INSERT OR IGNORE INTO review_articles SELECT * FROM _bak_review_articles;
INSERT OR IGNORE INTO review_rob_evaluations SELECT * FROM _bak_review_rob_evaluations;

DROP TABLE _bak_review_rob_evaluations;
DROP TABLE _bak_review_articles;
DROP TABLE _bak_reviews;
DROP TABLE _bak_user_secrets;
DROP TABLE _bak_admin_audit_log;
DROP TABLE _bak_sessions;
DROP TABLE _bak_oauth_accounts;
DROP TABLE _bak_users_refs;

CREATE TABLE IF NOT EXISTS user_identities (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('google', 'microsoft', 'orcid')),
  provider_sub TEXT NOT NULL,
  email TEXT,
  display_name TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (provider, provider_sub)
);
CREATE INDEX IF NOT EXISTS idx_user_identities_user ON user_identities(user_id);

INSERT OR IGNORE INTO user_identities (id, user_id, provider, provider_sub, email, display_name, created_at)
SELECT
  lower(hex(randomblob(16))),
  o.user_id,
  o.provider,
  o.provider_user_id,
  u.email,
  u.display_name,
  COALESCE(datetime(o.created_at / 1000, 'unixepoch'), CURRENT_TIMESTAMP)
FROM oauth_accounts o
INNER JOIN users u ON u.id = o.user_id
WHERE o.provider IN ('google', 'microsoft', 'orcid');
