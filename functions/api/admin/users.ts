/**
 * Liste des utilisateurs pour les administrateurs (`GET /api/admin/users`).
 * Protégée par `_middleware.ts` (`status === 'approved'` et `role === 'admin'`).
 *
 * Expose en une seule requête SQL (sans N+1) :
 * - `request_note` (contexte saisi par l'utilisateur en attente),
 * - `last_login_at` (horodatage de la dernière session enregistrée),
 * - `reviews_count` (nombre de revues actives sauvegardées hors brouillon interne).
 */

import { isRootAdminEmail, jsonResponse } from '../../_shared/auth';
import type { Env, PagesFunctionData, UserRole, UserStatus } from '../../_shared/types';

interface AdminUserRow {
  readonly id: string;
  readonly email: string | null;
  readonly display_name: string;
  readonly role: UserRole;
  readonly status: UserStatus;
  readonly status_note: string | null;
  readonly request_note: string | null;
  readonly approved_at: number | null;
  readonly revoked_at: number | null;
  readonly created_at: number;
  readonly updated_at: number;
  readonly providers_csv: string | null;
  readonly last_login_at: number | null;
  readonly reviews_count: number | null;
}

export const onRequestGet: PagesFunction<Env, string, PagesFunctionData> = async (context) => {
  const { env, data } = context;
  if (!env.DB || !data.user) {
    return jsonResponse({ error: 'admin_required', message: 'Accès administrateur requis.' }, 403);
  }

  const result = await env.DB.prepare(
    `SELECT u.id, u.email, u.display_name, u.role, u.status, u.status_note, u.request_note,
            u.approved_at, u.revoked_at, u.created_at, u.updated_at,
            GROUP_CONCAT(i.provider, ',') AS providers_csv,
            (SELECT MAX(s.created_at) FROM sessions s WHERE s.user_id = u.id) AS last_login_at,
            (SELECT COUNT(*) FROM reviews r WHERE r.user_id = u.id AND r.id != '__active_draft__') AS reviews_count
       FROM users u
       LEFT JOIN user_identities i ON i.user_id = u.id
      GROUP BY u.id
      ORDER BY CASE u.status
                 WHEN 'pending' THEN 0
                 WHEN 'approved' THEN 1
                 WHEN 'rejected' THEN 2
                 ELSE 3
               END ASC,
               u.created_at DESC`
  ).all<AdminUserRow>();

  const rows = result.results ?? [];
  let pendingCount = 0;

  const users = rows.map((row) => {
    if (row.status === 'pending') {
      pendingCount += 1;
    }
    const providers = row.providers_csv
      ? Array.from(new Set(row.providers_csv.split(',').map((p) => p.trim()).filter(Boolean)))
      : [];
    return {
      id: row.id,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
      status: row.status,
      statusNote: row.status_note ?? null,
      request_note: row.request_note ?? null,
      last_login_at:
        row.last_login_at !== null && row.last_login_at !== undefined
          ? Number(row.last_login_at)
          : null,
      reviews_count: Number(row.reviews_count ?? 0),
      providers,
      approvedAt: row.approved_at ?? null,
      revokedAt: row.revoked_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      isRootAdmin: isRootAdminEmail(row.email, env)
    };
  });

  return jsonResponse({
    users,
    pendingCount,
    currentUserId: data.user.id
  });
};
