-- Migration 0004 : Persistance de l'état de validation des clés API dans user_secrets
-- Colonne nullable : NULL tant que la clé n'a pas passé avec succès le test de connexion serveur.

ALTER TABLE user_secrets ADD COLUMN validated_at TEXT;
