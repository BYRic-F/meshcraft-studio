/**
 * E-mails transactionnels via l'API Brevo v3 (`POST /v3/smtp/email`).
 *
 * Règles de sûreté :
 * - No-op avec log diagnostic (`skipped:`) si `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`
 *   ou la liste des destinataires est absente (sans jamais exposer `BREVO_API_KEY`).
 * - Échappement HTML strict des champs utilisateur.
 * - Timeout borné (`4 000 ms` via `AbortController`, évite le piège `AbortSignal.timeout` en Workers)
 *   et `try/catch` intégral : ne lève JAMAIS d'exception vers les flux OAuth ou admin.
 */

import type { Env, OAuthProvider } from './types';

export interface PendingUserAlertInfo {
  readonly id: string;
  readonly displayName: string;
  readonly email: string | null;
  readonly createdAtIso?: string;
}

export interface ApprovedUserEmailParams {
  readonly email: string;
  readonly name?: string | null;
  readonly replyToEmail?: string | null;
  readonly origin?: string | null;
}

interface BrevoRecipient {
  readonly email: string;
  readonly name?: string;
}

interface BrevoSendParams {
  readonly logPrefix: string;
  readonly apiKey: string;
  readonly senderEmail: string;
  readonly to: readonly BrevoRecipient[];
  readonly subject: string;
  readonly htmlContent: string;
  readonly textContent?: string;
  readonly replyToEmail?: string | null;
}

const BREVO_SMTP_EMAIL_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const BREVO_TIMEOUT_MS = 4000;
const DEFAULT_APP_ORIGIN = 'https://meshcraft-studio.pages.dev';

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeBrevoLogText(text: string, apiKey: string): string {
  return text
    .replaceAll(apiKey, '[REDACTED]')
    .replace(/xkeysib-[a-zA-Z0-9-]+/g, '[REDACTED]')
    .slice(0, 300);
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

function resolveAppOriginUrl(env: Env, overrideOrigin?: string | null): string {
  const candidates = [
    overrideOrigin,
    ...(env.APP_ORIGIN ? env.APP_ORIGIN.split(',') : [])
  ];
  for (const candidate of candidates) {
    const trimmed = typeof candidate === 'string' ? candidate.trim() : '';
    if (!trimmed) continue;
    try {
      return new URL(trimmed).origin;
    } catch {
      // Ignore malformed origin candidate
    }
  }
  return DEFAULT_APP_ORIGIN;
}

async function postBrevoTransactionalEmail(params: BrevoSendParams): Promise<boolean> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), BREVO_TIMEOUT_MS);

  try {
    const payload: Record<string, unknown> = {
      sender: {
        name: 'MeSHcraft Studio',
        email: params.senderEmail
      },
      to: params.to,
      subject: params.subject,
      htmlContent: params.htmlContent
    };

    if (params.textContent) {
      payload.textContent = params.textContent;
    }

    const replyTo = params.replyToEmail?.trim();
    if (replyTo && replyTo.includes('@')) {
      payload.replyTo = { email: replyTo };
    }

    const response = await fetch(BREVO_SMTP_EMAIL_ENDPOINT, {
      method: 'POST',
      headers: {
        'api-key': params.apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'MeSHcraft-Studio/1.0'
      },
      body: JSON.stringify(payload),
      signal: controller.signal
    });

    console.log(`${params.logPrefix} status:`, response.status);

    if (!response.ok) {
      const errBody = await response.text().catch(() => '');
      const sanitizedErr = sanitizeBrevoLogText(errBody, params.apiKey);
      console.error(`${params.logPrefix} error:`, response.status, sanitizedErr);
      return false;
    }

    return true;
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const sanitizedMsg = sanitizeBrevoLogText(rawMsg, params.apiKey);
    console.error(`${params.logPrefix} error:`, sanitizedMsg);
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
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
  if (!apiKey) {
    console.warn('[brevo-alert] skipped:', 'missing_api_key');
    return;
  }

  const senderEmail = env.BREVO_SENDER_EMAIL?.trim();
  if (!senderEmail) {
    console.warn('[brevo-alert] skipped:', 'missing_sender_email');
    return;
  }

  let recipients: string[];
  try {
    recipients = await resolveAdminAlertRecipients(env, db);
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    console.error('[brevo-alert] error:', sanitizeBrevoLogText(rawMsg, apiKey));
    return;
  }

  if (recipients.length === 0) {
    console.warn('[brevo-alert] skipped:', 'no_recipients');
    return;
  }

  const displayNameSafe = escapeHtml(newUser.displayName || 'Utilisateur');
  const providerSafe = escapeHtml(provider);
  const emailDisplay = newUser.email
    ? escapeHtml(newUser.email)
    : provider === 'orcid'
      ? 'Aucun email (compte ORCID)'
      : 'Aucun email vérifié';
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

  await postBrevoTransactionalEmail({
    logPrefix: '[brevo-alert]',
    apiKey,
    senderEmail,
    to: recipients.map((email) => ({ email })),
    subject: "[MeSHcraft Studio] Nouvelle demande d'accès",
    htmlContent
  });
}

export async function sendUserApprovedEmail(
  env: Env,
  user: ApprovedUserEmailParams
): Promise<{ readonly sent: boolean }> {
  const apiKey = env.BREVO_API_KEY?.trim();
  if (!apiKey) {
    console.warn('[brevo-approval] skipped:', 'missing_api_key');
    return { sent: false };
  }

  const senderEmail = env.BREVO_SENDER_EMAIL?.trim();
  if (!senderEmail) {
    console.warn('[brevo-approval] skipped:', 'missing_sender_email');
    return { sent: false };
  }

  const recipientEmail = user.email?.trim();
  if (!recipientEmail || !recipientEmail.includes('@')) {
    console.warn('[brevo-approval] skipped:', 'missing_recipient');
    return { sent: false };
  }

  const appUrl = resolveAppOriginUrl(env, user.origin);
  const cleanedName = user.name?.trim() || '';
  const greetingText = cleanedName ? `Bonjour ${cleanedName},` : 'Bonjour,';
  const greetingHtml = cleanedName
    ? `Bonjour ${escapeHtml(cleanedName)},`
    : 'Bonjour,';
  const appUrlSafe = escapeHtml(appUrl);

  const replyToEmail =
    normalizeRecipientEmails([
      user.replyToEmail,
      ...(env.ADMIN_ALERT_EMAIL ? env.ADMIN_ALERT_EMAIL.split(',') : []),
      ...(env.ADMIN_EMAILS ? env.ADMIN_EMAILS.split(',') : []),
      senderEmail
    ])[0] ?? null;

  const textContent = [
    greetingText,
    '',
    "Votre demande d'accès à MeSHcraft Studio a été validée par un administrateur.",
    'Vous pouvez dès à présent vous connecter à la plateforme à l’adresse suivante :',
    appUrl,
    '',
    'MeSHcraft Studio'
  ].join('\n');

  const htmlContent = [
    '<div style="font-family:Inter,Segoe UI,Arial,sans-serif;color:#0f172a;line-height:1.6;max-width:560px;">',
    `<p style="margin:0 0 12px 0;font-size:14px;color:#0f172a;">${greetingHtml}</p>`,
    '<p style="margin:0 0 14px 0;font-size:14px;color:#334155;">Votre demande d&#39;acc&egrave;s &agrave; MeSHcraft Studio a &eacute;t&eacute; valid&eacute;e par un administrateur.</p>',
    '<p style="margin:0 0 16px 0;font-size:14px;color:#334155;">Vous pouvez d&egrave;s &agrave; pr&eacute;sent acc&eacute;der &agrave; la plateforme via le lien ci-dessous :</p>',
    `<p style="margin:0 0 18px 0;"><a href="${appUrlSafe}" style="display:inline-block;padding:10px 16px;background:#4f46e5;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:600;font-size:13px;">Acc&eacute;der &agrave; MeSHcraft Studio</a></p>`,
    `<p style="margin:0 0 12px 0;font-size:12px;color:#64748b;">Lien direct : <a href="${appUrlSafe}" style="color:#4f46e5;">${appUrlSafe}</a></p>`,
    '<p style="margin:0;font-size:12px;color:#64748b;">MeSHcraft Studio</p>',
    '</div>'
  ].join('');

  const sent = await postBrevoTransactionalEmail({
    logPrefix: '[brevo-approval]',
    apiKey,
    senderEmail,
    to: [
      cleanedName
        ? { email: recipientEmail, name: cleanedName }
        : { email: recipientEmail }
    ],
    subject: '[MeSHcraft Studio] Votre accès a été validé',
    textContent,
    htmlContent,
    replyToEmail
  });

  return { sent };
}
