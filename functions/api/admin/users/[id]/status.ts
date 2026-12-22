/**
 * Approbation, refus ou révocation d'un utilisateur (`POST /api/admin/users/:id/status`).
 * Protégée par `_middleware.ts` (`status === 'approved'` et `role === 'admin'`).
 *
 * Garde-fous anti-lockout :
 * - Interdit de modifier son propre statut.
 * - Interdit de refuser ou révoquer un administrateur racine listé dans `ADMIN_EMAILS`.
 * - Interdit de révoquer le dernier administrateur actif.
 * - Sur `reject` ou `revoke` : suppression immédiate et atomique de toutes les sessions en D1.
 */

import { isRootAdminEmail, jsonResponse, resolveCanonicalOrigin } from '../../../../_shared/auth';
import { sendUserApprovedEmail } from '../../../../_shared/email';
import type { Env, PagesFunctionData, UserDbRow, UserStatus } from '../../../../_shared/types';

type AdminAction = 'approve' | 'reject' | 'revoke';

interface AdminStatusBody {
  readonly action?: unknown;
  readonly note?: unknown;
}

function isValidAdminAction(value: unknown): value is AdminAction {
  return value === 'approve' || value === 'reject' || value === 'revoke';
}

export const onRequestPost: PagesFunction<Env, 'id', PagesFunctionData> = async (context) => {
  const { request, env, params, data } = context;
  const currentAdmin = data.user;
  if (!env.DB || !currentAdmin || currentAdmin.role !== 'admin') {
    return jsonResponse({ error: 'admin_required', message: 'Droits administrateur requis.' }, 403);
  }

  const targetUserId = typeof params.id === 'string' ? params.id.trim() : '';
  if (!targetUserId) {
    return jsonResponse({ error: 'invalid_user_id', message: 'Identifiant utilisateur manquant.' }, 400);
  }

  let body: AdminStatusBody;
  try {
    body = (await request.json()) as AdminStatusBody;
  } catch {
    return jsonResponse({ error: 'invalid_json', message: 'Corps JSON invalide.' }, 400);
  }

  if (!isValidAdminAction(body?.action)) {
    return jsonResponse(
      { error: 'invalid_action', message: 'Action attendue : approve, reject ou revoke.' },
      400
    );
  }

  const action: AdminAction = body.action;
  const note =
    typeof body.note === 'string' && body.note.trim().length > 0
      ? body.note.trim().slice(0, 300)
      : null;

  // Garde-fou 1 : interdiction de modifier son propre statut
  if (targetUserId === currentAdmin.id) {
    return jsonResponse(
      { error: 'cannot_modify_self', message: 'Un administrateur ne peut pas modifier son propre statut.' },
      400
    );
  }

  const targetUser = await env.DB.prepare(
    `SELECT id, email, display_name, role, status, approved_by, approved_at,
            revoked_by, revoked_at, status_note, locale, fast_model, reasoning_model,
            created_at, updated_at
       FROM users WHERE id = ?1 LIMIT 1`
  )
    .bind(targetUserId)
    .first<UserDbRow>();

  if (!targetUser) {
    return jsonResponse({ error: 'user_not_found', message: 'Utilisateur introuvable.' }, 404);
  }

  if (action === 'reject' || action === 'revoke') {
    // Garde-fou 2 : protection des administrateurs racines (ADMIN_EMAILS)
    if (isRootAdminEmail(targetUser.email, env)) {
      return jsonResponse(
        {
          error: 'cannot_revoke_root_admin',
          message: 'Un administrateur racine configuré dans ADMIN_EMAILS ne peut pas être révoqué depuis l’interface.'
        },
        403
      );
    }

    // Garde-fou 3 : impossible de révoquer le dernier administrateur actif
    if (targetUser.role === 'admin' && targetUser.status === 'approved') {
      const countRow = await env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM users WHERE role = 'admin' AND status = 'approved'`
      ).first<{ readonly cnt: number }>();
      if ((countRow?.cnt ?? 0) <= 1) {
        return jsonResponse(
          {
            error: 'cannot_revoke_last_admin',
            message: 'Impossible de révoquer le dernier administrateur actif.'
          },
          400
        );
      }
    }
  }

  const previousStatus: UserStatus = targetUser.status;
  const now = Date.now();
  const auditId = crypto.randomUUID();
  const nextStatus: UserStatus =
    action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'revoked';

  if (action === 'approve') {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE users
            SET status = 'approved',
                approved_by = ?1,
                approved_at = ?2,
                revoked_by = NULL,
                revoked_at = NULL,
                status_note = ?3,
                updated_at = ?2
          WHERE id = ?4`
      ).bind(currentAdmin.id, now, note, targetUserId),
      env.DB.prepare(
        `INSERT INTO admin_audit_log (id, admin_user_id, target_user_id, action, note, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
      ).bind(auditId, currentAdmin.id, targetUserId, action, note, now)
    ]);
  } else {
    await env.DB.batch([
      env.DB.prepare(
        `UPDATE users
            SET status = ?1,
                revoked_by = ?2,
                revoked_at = ?3,
                status_note = ?4,
                updated_at = ?3
          WHERE id = ?5`
      ).bind(nextStatus, currentAdmin.id, now, note, targetUserId),
      env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?1`).bind(targetUserId),
      env.DB.prepare(
        `INSERT INTO admin_audit_log (id, admin_user_id, target_user_id, action, note, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`
      ).bind(auditId, currentAdmin.id, targetUserId, action, note, now)
    ]);
  }

  let emailSent = false;
  if (
    previousStatus !== 'approved' &&
    nextStatus === 'approved' &&
    typeof targetUser.email === 'string' &&
    targetUser.email.trim().includes('@')
  ) {
    const mailOutcome = await sendUserApprovedEmail(env, {
      email: targetUser.email,
      name: targetUser.display_name,
      replyToEmail: currentAdmin.email,
      origin: resolveCanonicalOrigin(request, env)
    });
    emailSent = mailOutcome.sent;
  }

  return jsonResponse({
    ok: true,
    emailSent,
    user: {
      id: targetUser.id,
      email: targetUser.email,
      displayName: targetUser.display_name,
      role: targetUser.role,
      status: nextStatus,
      statusNote: note
    }
  });
};
