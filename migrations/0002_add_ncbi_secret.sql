-- Migration 0002 : Ajout du fournisseur 'ncbi' dans le coffre serveur user_secrets
-- Reconstruction sûre SQLite pour étendre la contrainte CHECK (provider IN ('openai', 'hetop', 'ncbi'))

CREATE TABLE user_secrets_new (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('openai', 'hetop', 'ncbi')),
  ciphertext_b64 TEXT NOT NULL,
  iv_b64 TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider)
);

INSERT INTO user_secrets_new (user_id, provider, ciphertext_b64, iv_b64, key_version, updated_at)
SELECT user_id, provider, ciphertext_b64, iv_b64, key_version, updated_at
  FROM user_secrets;

DROP TABLE user_secrets;

ALTER TABLE user_secrets_new RENAME TO user_secrets;
