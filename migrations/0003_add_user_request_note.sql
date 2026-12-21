-- Migration 0003 : Ajout de la note contextuelle de demande d'accès sur users
-- Colonne optionnelle (NULL par défaut), non destructive pour les comptes existants.

ALTER TABLE users ADD COLUMN request_note TEXT;
