/**
 * Alertes e-mail administrateurs via l'API transactionnelle Brevo (`POST /v3/smtp/email`).
 *
 * Règles de sûreté :
 * - No-op silencieux si `BREVO_API_KEY` ou `BREVO_SENDER_EMAIL` est absent.
 * - Destinataires : `ADMIN_ALERT_EMAIL` (liste CSV) sinon tous les administrateurs approuvés en D1.
 * - Échappement HTML strict des champs utilisateur.
 * - Ne lève JAMAIS d'exception vers le flux d'authentification OAuth.
 */

import type { Env, OAuthProvider } from './types';

export interface PendingUserAlertInfo {
  readonly id: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly createdAtIso?: string;
}

const BREVO_SMTP_EMAIL_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeRecipientEmails(rawList: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of rawList) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim();
    if (!cleaned || !cleaned.includes('@')) continue;
    const lower = cleaned.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(cleaned);
  }
  return out;
}

async function resolveAdminAlertRecipients(env: Env, db: D1Database): Promise<string[]> {
  if (env.ADMIN_ALERT_EMAIL?.trim()) {
    return normalizeRecipientEmails(env.ADMIN_ALERT_EMAIL.split(','));
  }

  const rows = await db
    .prepare(
      `SELECT email
         FROM users
        WHERE role = 'admin' AND status = 'approved' AND email IS NOT NULL`
    )
    .all<{ readonly email: string | null }>();

  return normalizeRecipientEmails((rows.results ?? []).map((row) => row.email));
}

export async function sendAdminPendingUserAlert(
  env: Env,
  db: D1Database,
  newUser: PendingUserAlertInfo,
  provider: OAuthProvider,
  origin: string
): Promise<void> {
  const apiKey = env.BREVO_API_KEY?.trim();
  const senderEmail = env.BREVO_SENDER_EMAIL?.trim();

  if (!apiKey || !senderEmail) {
    return;
  }

  try {
    const recipients = await resolveAdminAlertRecipients(env, db);
    if (recipients.length === 0) {
      return;
    }

    const displayNameSafe = escapeHtml(newUser.displayName || 'Utilisateur');
    const providerSafe = escapeHtml(provider);
    const emailDisplay = newUser.email
      ? escapeHtml(newUser.email)
      : 'Aucun email (compte ORCID)';
    const createdAtUtc = escapeHtml(newUser.createdAtIso ?? new Date().toISOString());
    const cleanOrigin = origin.replace(/\/+$/, '');
    const linkSafe = escapeHtml(cleanOrigin);

    const htmlContent = [
      '<div style="font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a;line-height:1.5;max-width:560px;">',
      '<h2 style="margin:0 0 12px 0;font-size:18px;color:#1e293b;">Nouvelle demande d&#39;acc&egrave;s &mdash; MeSHcraft Studio</h2>',
      '<p style="margin:0 0 12px 0;font-size:14px;color:#334155;">Un nouvel utilisateur vient de cr&eacute;er un compte en attente de validation administrateur :</p>',
      '<table style="border-collapse:collapse;width:100%;font-size:13px;margin:0 0 16px 0;">',
      `<tr><td style="padding:6px 10px;border:1px solid #e2e8f0;background:#f8fafc;font-weight:600;width:170px;">Nom d&#39;affichage</td><td style="padding:6px 10px;border:1px solid #e2e8f0;">${displayNameSafe}</td></tr>`,
      `<tr><td style="padding:6px 10px;border:1px solid #e2e8f0;background:#f8fafc;font-weight:600;">Fournisseur OAuth</td><td style="padding:6px 10px;border:1px solid #e2e8f0;">${providerSafe}</td></tr>`,
      `<tr><td style="padding:6px 10px;border:1px solid #e2e8f0;background:#f8fafc;font-weight:600;">Adresse e-mail</td><td style="padding:6px 10px;border:1px solid #e2e8f0;">${emailDisplay}</td></tr>`,
      `<tr><td style="padding:6px 10px;border:1px solid #e2e8f0;background:#f8fafc;font-weight:600;">Date (UTC)</td><td style="padding:6px 10px;border:1px solid #e2e8f0;">${createdAtUtc}</td></tr>`,
      '</table>',
      `<p style="margin:0;"><a href="${linkSafe}" style="display:inline-block;padding:10px 16px;background:#4f46e5;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:13px;">Ouvrir MeSHcraft Studio pour valider</a></p>`,
      '</div>'
    ].join('');

    const response = await fetch(BREVO_SMTP_EMAIL_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        sender: {
          name: 'MeSHcraft Studio',
          email: senderEmail
        },
        to: recipients.map((email) => ({ email })),
        subject: "[MeSHcraft Studio] Nouvelle demande d'accès",
        htmlContent
      }),
      signal: AbortSignal.timeout(8000)
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      const sanitizedErr = errBody.replaceAll(apiKey, '[REDACTED]').slice(0, 300);
      console.error(
        `[MeSHcraft Alert] Échec envoi e-mail Brevo (HTTP ${response.status}): ${sanitizedErr}`
      );
    }
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitizedMsg = rawMsg.replaceAll(apiKey, '[REDACTED]');
    console.error(`[MeSHcraft Alert] Erreur réseau lors de l'envoi Brevo: ${sanitizedMsg}`);
  }
}
