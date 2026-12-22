import 'server-only';

import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import nodemailer from 'nodemailer';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

import { buildPanelSelections } from './panel-selections.mjs';
import { resolveSentVariantId, signedVariantFields } from './signed-variant.mjs';
import { htmlToPlainText } from './email-plain-text.mjs';
import {
  CUSTOM_MESSAGE_PLACEHOLDER,
  customMessageToHtml,
  resolveCustomMessage,
  resolveCustomSubject,
} from './email-custom-message.mjs';
import {
  ATTACHMENT_LIMITS,
  detectAttachmentType,
  normalizeAttachmentFilename,
} from './email-attachments.mjs';
import {
  formatRecipientEmails,
  parseRecipientEmails,
  validateRecipientEmails,
} from './email-recipients.mjs';
import { DEFAULT_SALUTATION } from './civilite.mjs';
import {
  buildCheckmarkSegments,
  drawAtAnchor,
  toPdfPoints,
  topMmToPdfY,
} from './pdf-signature-anchors.mjs';

import {
  getClientFullName,
  getClientGreetingName,
  getClientJobSiteFullName,
  sanitizeClientData,
} from '@/lib/client-cloud';
import {
  getFirebaseAdminDb,
  getFirebaseAdminStorage,
  isFirebaseAdminConfigured,
} from '@/lib/firebase/admin';
import {
  getPaymentMilestones,
  getQuoteValidityEndDate,
  normalizeQuoteSettings,
} from '@/lib/quote-settings.mjs';
import { markQuoteCommissionDossierSold } from '@/lib/commission-service';
import { isKnownClientType } from '@/lib/client-type.mjs';
import { buildPartnerDefaultDeliveryMessage } from '@/lib/partner/partner-profile.mjs';
import { isPoseLine } from '@/lib/line-nature.mjs';
import { getTaxRegimeValidation } from '@/lib/tax-regime.mjs';
import {
  DEFAULT_SIGNATURE_EXPIRY_DAYS,
  buildSignatureAttachmentHref,
  buildSignatureDocumentHref,
  buildSignaturePageHref,
  getQuoteNumberDisplay,
  normalizeQuoteSignatureStatus,
} from '@/lib/quote-signature';

const SESSION_COLLECTION = 'quoteSignatureSessions';
const STORAGE_ROOT = 'quote-signatures';
// Zone de transit des PDF téléversés en morceaux AVANT l'envoi : l'hébergement
// limite chaque requête HTTP à ~4,5 Mo, un devis multi-variantes (comparatif +
// un PDF signable par variante) ne peut donc pas voyager en une seule requête.
const STAGING_ROOT = 'quote-signature-uploads';
const STAGED_UPLOAD_ID_PATTERN = /^up_[a-f0-9]{32}$/;
const STAGED_UPLOAD_MAX_CHUNKS = 24;
const STAGED_CHUNK_MAX_BYTES = 3 * 1024 * 1024;
const STAGED_PDF_MAX_BYTES = 25 * 1024 * 1024;
const STAGED_UPLOAD_TTL_MS = 24 * 60 * 60 * 1000;
const SESSION_SOURCE = 'SignatureDevisAPI-adapted';
const DEFAULT_FROM_NAME = 'SARANGE';
const PDF_CONTENT_TYPE = 'application/pdf';
const SUPPORT_PHONE = '09 86 71 34 44';
const COMPANY_ADDRESS = '5 rue Gaspard Monge, 77380 Combs-la-Ville';
const COMPANY_SITE_URL = 'https://www.sarange.fr';
const COMPANY_CONTACT_EMAIL = 'contact@sarange.fr';
const BANK_IBAN = 'FR76 1010 7002 2500 0170 5433 705';
const BANK_BIC = 'BREDFRPPXXX';

let smtpTransportPromise = null;

const createHttpError = (message, statusCode = 400) =>
  Object.assign(new Error(message), { statusCode });

const normalizeEnv = (value) =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : '';

const ensureServerConfig = ({ requireEmail = false, requirePublicUrl = false } = {}) => {
  if (!isFirebaseAdminConfigured()) {
    throw createHttpError(
      "La signature de devis n'est pas configurée. Vérifiez les variables Firebase Admin.",
      503
    );
  }

  if (requireEmail) {
    const smtpConfig = getSmtpConfig();
    if (!smtpConfig.host || !smtpConfig.port || !smtpConfig.fromEmail) {
      throw createHttpError(
        "La signature de devis n'est pas configurée. Vérifiez la configuration SMTP.",
        503
      );
    }
  }

  if (requirePublicUrl && !getPublicBaseUrl()) {
    throw createHttpError(
      "La signature de devis n'est pas configurée. Renseignez QUOTE_SIGNATURE_BASE_URL.",
      503
    );
  }
};

export const getPublicBaseUrl = () =>
  normalizeEnv(process.env.QUOTE_SIGNATURE_BASE_URL || process.env.NEXT_PUBLIC_APP_URL).replace(
    /\/+$/,
    ''
  );

const buildAbsoluteUrl = (path) => {
  const baseUrl = getPublicBaseUrl();
  if (!baseUrl) return path;
  return `${baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
};

const getSmtpConfig = () => ({
  host: normalizeEnv(process.env.SMTP_HOST),
  port: Number.parseInt(process.env.SMTP_PORT || '', 10) || 0,
  secure: normalizeEnv(process.env.SMTP_SECURE).toLowerCase() === 'true',
  user: normalizeEnv(process.env.SMTP_USER),
  pass: normalizeEnv(process.env.SMTP_PASS),
  fromEmail: normalizeEnv(process.env.QUOTE_SIGNATURE_FROM_EMAIL),
  fromName: normalizeEnv(process.env.QUOTE_SIGNATURE_FROM_NAME) || DEFAULT_FROM_NAME,
  internalEmail: normalizeEnv(process.env.QUOTE_SIGNATURE_INTERNAL_EMAIL),
  replyTo: normalizeEnv(process.env.QUOTE_SIGNATURE_REPLY_TO),
});

const getSignatureExpiryDays = () => {
  const value = Number.parseInt(
    process.env.QUOTE_SIGNATURE_EXPIRY_DAYS ||
    process.env.NEXT_PUBLIC_QUOTE_SIGNATURE_EXPIRY_DAYS ||
    '',
    10
  );
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_SIGNATURE_EXPIRY_DAYS;
};

const getSmtpTransport = async () => {
  if (!smtpTransportPromise) {
    smtpTransportPromise = Promise.resolve().then(() => {
      const config = getSmtpConfig();
      return nodemailer.createTransport({
        host: config.host,
        port: config.port,
        secure: config.secure,
        auth:
          config.user && config.pass
            ? {
              user: config.user,
              pass: config.pass,
            }
            : undefined,
      });
    });
  }

  return smtpTransportPromise;
};

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const formatPercentLabel = (value) => {
  const numeric = Number(value || 0);
  return Number.isInteger(numeric) ? String(numeric) : numeric.toFixed(2).replace(/\.?0+$/, '');
};

const quoteIncludesMeasurementVisit = (quoteData) =>
  Array.isArray(quoteData?.payload?.cartItems) &&
  quoteData.payload.cartItems.some(isPoseLine);

// Modalités de règlement de l'acompte, en complément de « selon les modalités
// du devis : … ».
const getDepositSettlementNotice = (hasMeasurementVisit) =>
  hasMeasurementVisit
    ? 'par virement à la commande, ou par chèque ou virement lors de la prise de cotes'
    : 'par virement bancaire à la commande';

// Échéancier transmis par le client au moment de l'envoi : celui du PDF
// (ventilation fabrication/pose comprise). Sanitizé avant persistance.
const sanitizePaymentMilestones = (raw) =>
  (Array.isArray(raw) ? raw : [])
    .map((milestone) => ({
      id: normalizeEnv(milestone?.id),
      label: normalizeEnv(milestone?.label),
      percent: Number(milestone?.percent) || 0,
      amountTTC: Number(milestone?.amountTTC) || 0,
      dueLabel: normalizeEnv(milestone?.dueLabel),
    }))
    .filter((milestone) => milestone.label && Number.isFinite(milestone.amountTTC));

const buildPaymentModel = (quoteData, totalTTC, providedMilestones = null) => {
  const settings = normalizeQuoteSettings(quoteData?.payload?.quoteSettings || {});
  // Priorité aux échéances calculées avec le PDF (exactes, ventilation
  // comprise) ; à défaut, recalcul depuis les réglages (fiable pour les modes
  // standard/personnalisé — l'acompte reste correct dans tous les cas).
  const sanitizedProvided = sanitizePaymentMilestones(providedMilestones);
  const milestones = sanitizedProvided.length
    ? sanitizedProvided
    : getPaymentMilestones(settings, totalTTC);
  const depositMilestone = milestones[0] || null;

  return {
    settings,
    milestones,
    depositPercent: Number(depositMilestone?.percent || 0),
    depositAmount: Number(depositMilestone?.amountTTC || 0),
    depositDueLabel: depositMilestone?.dueLabel || '',
    hasKnownTotal: Number(totalTTC || 0) > 0,
  };
};

const buildSignatureLink = (session) =>
  session.deliveryMode === 'signature' ? buildAbsoluteUrl(buildSignaturePageHref(session.id)) : '';

const formatCurrency = (value) =>
  new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
  }).format(Number(value || 0));

// Fuseau horaire de référence : le serveur (Vercel) tourne en UTC, on force
// donc l'heure de Paris pour que les dates affichées correspondent à l'heure
// réelle du client (ex. signature à 16h00 et non 14h00 UTC).
const DISPLAY_TIME_ZONE = 'Europe/Paris';

const formatDateLabel = (value) =>
  new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'medium',
    timeZone: DISPLAY_TIME_ZONE,
  }).format(value instanceof Date ? value : new Date(value));

const formatDateTimeLabel = (value) =>
  new Intl.DateTimeFormat('fr-FR', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: DISPLAY_TIME_ZONE,
  }).format(value instanceof Date ? value : new Date(value));

const getDisplayQuoteNumber = (value) => getQuoteNumberDisplay(value) || normalizeEnv(value);

const getEscapedDisplayQuoteNumber = (value) => escapeHtml(getDisplayQuoteNumber(value));

// Formule d'adresse du destinataire des e-mails (« M. DUPONT Jean »,
// « Mme & M. DUPONT »), figée à l'envoi depuis la civilité de la fiche client
// (lib/civilite.mjs). Sessions antérieures sans formule : nom complet d'alors,
// puis repli neutre. Le nom complet reste l'identité (signature, notifications).
const getRecipientGreetingName = (session) =>
  normalizeEnv(session?.recipient?.salutation) ||
  normalizeEnv(session?.recipient?.fullName) ||
  DEFAULT_SALUTATION;

const getResponsiveEmailLayout = ({ preheaderText = '', contentHtml = '' }) => `<!DOCTYPE html>
<html lang="fr" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="X-UA-Compatible" content="IE=edge">
  <meta name="format-detection" content="telephone=no, date=no, address=no, email=no">
  <title>SARANGE</title>
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;600;700;800&display=swap" rel="stylesheet">
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
  <style type="text/css">
    /* Inter (charte) quand la messagerie la charge, Helvetica/Arial sinon. */
    body, table, td, p, a { font-family: Inter, 'Helvetica Neue', Helvetica, Arial, sans-serif; }
    /* Téléphone : marges réduites, bouton pleine largeur, carte récapitulative
       en une colonne, repère d'en-tête masqué. */
    @media only screen and (max-width: 480px) {
      .sg-content { padding: 24px 16px !important; }
      .sg-block { padding: 16px 14px !important; }
      .sg-card td { padding-left: 12px !important; padding-right: 12px !important; }
      .sg-card .sg-card-label { display: block !important; width: auto !important; padding-bottom: 0 !important; border-top: 1px solid #e2e8f0 !important; }
      .sg-card .sg-card-value { display: block !important; padding-top: 2px !important; border-top: 0 !important; }
      .sg-btn a { display: block !important; }
      .sg-step-indent { width: 32px !important; }
      .sg-header-kicker { display: none !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; width: 100%; word-break: break-word; -webkit-font-smoothing: antialiased; background-color: #f1f5f9;">
  <div style="display: none; max-height: 0px; overflow: hidden; mso-hide: all; font-size: 1px; color: #f1f5f9; line-height: 1px;">
    ${preheaderText}&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;&nbsp;&zwnj;
  </div>
  <table width="100%" border="0" cellpadding="0" cellspacing="0" bgcolor="#f1f5f9" style="padding: 20px 0;">
    <tr>
      <td align="center" valign="top">
        <table width="100%" border="0" cellpadding="0" cellspacing="0" style="max-width: 600px; width: 100%; background-color: #ffffff; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden; color: #0f172a;">
          ${contentHtml}
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

const getBulletproofEmailButton = (link, text, colorCode = '#f97316') => `
  <table width="100%" class="sg-btn" border="0" cellspacing="0" cellpadding="0" style="margin: 26px 0 0;">
    <tr>
      <td align="center">
        <a href="${link}" target="_blank" style="display: inline-block; background-color: ${colorCode}; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 16px; padding: 15px 32px; border-radius: 10px; text-align: center;">${text}</a>
      </td>
    </tr>
  </table>`;

// Logo texte à gauche, repère du mail à droite (numéro de devis, « Relance »,
// « Devis signé », « Notification interne »), masqué sur téléphone.
const getEmailHeaderHtml = ({ accentColor = '#f97316', kicker = '', notificationLabel = '' } = {}) => {
  const label = kicker || notificationLabel;
  return `
  <tr>
    <td bgcolor="#0f172a" style="padding: 26px 28px; border-bottom: 4px solid ${accentColor};">
      <table width="100%" border="0" cellpadding="0" cellspacing="0">
        <tr>
          <td valign="middle" style="color: #ffffff; font-size: 26px; font-weight: 800; letter-spacing: -1px; line-height: 1;">SARANGE<span style="color: ${accentColor};">.</span>
            <div style="color: #94a3b8; font-size: 11px; font-weight: 600; letter-spacing: 2px; text-transform: uppercase; margin-top: 8px;">Menuiseries sur-mesure</div>
          </td>
          ${label
            ? `<td class="sg-header-kicker" valign="middle" align="right" style="color: #cbd5e1; font-size: 13px; font-weight: 600; white-space: nowrap;">${escapeHtml(label)}</td>`
            : ''}
        </tr>
      </table>
    </td>
  </tr>`;
};

const getEmailFooterHtml = () => `
  <tr>
    <td bgcolor="#f8fafc" style="border-top: 1px solid #e2e8f0; padding: 22px 28px; text-align: center; font-size: 12px; color: #94a3b8; line-height: 1.8;">
      <strong style="color: #64748b;">SARANGE</strong> · ${escapeHtml(COMPANY_ADDRESS)}<br>
      <a href="${COMPANY_SITE_URL}" style="color: #64748b; text-decoration: underline;">sarange.fr</a> · <a href="mailto:${COMPANY_CONTACT_EMAIL}" style="color: #64748b; text-decoration: underline;">${COMPANY_CONTACT_EMAIL}</a> · ${SUPPORT_PHONE}<br>
      © ${new Date().getFullYear()} SARANGE
    </td>
  </tr>`;

/* ─── Blocs de contenu partagés par les e-mails client ─────────────────── */

const getGreetingHtml = (session) =>
  `<h2 style="margin: 0 0 16px; color: #0f172a; font-size: 20px; font-weight: 700;">Bonjour ${escapeHtml(getRecipientGreetingName(session))},</h2>`;

const getParagraphHtml = (html) =>
  `<p style="margin: 0 0 14px; font-size: 16px; line-height: 1.6; color: #475569;">${html}</p>`;

const getSmallNoteHtml = (html) =>
  `<p style="margin: 10px 0 0; font-size: 13px; line-height: 1.6; color: #64748b; text-align: center;">${html}</p>`;

// Toujours « L'équipe SARANGE » : l'entreprise parle d'une seule voix, jamais
// de signature nominative.
/**
 * Devis vendu par un partenaire (espace /partenaire) : son nom et son adresse
 * sont portés par la session. Le client lit « votre conseiller » dans chaque
 * e-mail ; ses réponses vont au conseiller (reply-to, voir sendMail).
 */
const getSessionPartner = (session) => {
  const partner = session?.partner;
  if (!partner || typeof partner !== 'object') return null;
  const name = normalizeEnv(partner.name);
  const email = normalizeEnv(partner.email);
  const phone = normalizeEnv(partner.phone);
  return name || email ? { id: normalizeEnv(partner.id), name, email, ...(phone ? { phone } : {}) } : null;
};

const getAdvisorHtml = (session) => {
  const partner = getSessionPartner(session);
  if (!partner?.name) return '';
  const phoneHtml = partner.phone
    ? `, joignable au <a href="tel:${escapeHtml(partner.phone.replace(/[^\d+]/g, ''))}" style="color: #0f172a; font-weight: 700; text-decoration: none;">${escapeHtml(partner.phone)}</a>`
    : '';
  return `
  <p style="margin: 18px 0 0; font-size: 15px; line-height: 1.6; color: #475569;">Votre conseiller : <strong style="color: #0f172a;">${escapeHtml(partner.name)}</strong>${phoneHtml}${partner.email ? `. Pour toute question, répondez simplement à cet e-mail : il lui parviendra directement.` : '.'}</p>`;
};

// Objet du projet dans les relances : les devis partenaires portent sur des
// volets roulants, pas sur des menuiseries.
const getProjectNoun = (session) => (getSessionPartner(session) ? 'volets roulants' : 'menuiseries');
const getContactPhone = (session) => getSessionPartner(session)?.phone || SUPPORT_PHONE;

const getSignoffHtml = () => `
  <p style="margin: 28px 0 0; font-size: 16px; line-height: 1.6; color: #475569;">Bien cordialement,</p>
  <p style="margin: 4px 0 0; font-size: 16px; color: #0f172a; font-weight: 700;">L’équipe SARANGE</p>
  <p style="margin: 2px 0 0; font-size: 14px; color: #64748b;">Atelier et pose à Combs-la-Ville · ${SUPPORT_PHONE}</p>`;

/** Carte récapitulative : lignes [libellé, valeur HTML]. */
const getSummaryCardHtml = (rows, { title = '' } = {}) => `
  <table width="100%" class="sg-card" border="0" cellpadding="0" cellspacing="0" style="border: 1px solid #e2e8f0; border-radius: 10px; background-color: #f8fafc; margin: 22px 0; border-collapse: separate;">
    ${title ? `<tr><td colspan="2" style="padding: 12px 18px 6px; font-size: 11px; letter-spacing: 1.5px; text-transform: uppercase; color: #64748b; font-weight: 700;">${escapeHtml(title)}</td></tr>` : ''}
    ${rows
      .map(
        ([label, value]) => `
    <tr>
      <td class="sg-card-label" width="42%" valign="top" style="padding: 9px 18px; font-size: 13px; color: #64748b; border-top: 1px solid #e2e8f0;">${escapeHtml(label)}</td>
      <td class="sg-card-value" valign="top" style="padding: 9px 18px; font-size: 14px; color: #0f172a; font-weight: 700; border-top: 1px solid #e2e8f0;">${value}</td>
    </tr>`
      )
      .join('')}
  </table>`;

const getStepsHtml = (items, { accentColor = '#f97316' } = {}) =>
  items
    .map(
      (item, index) => `
  <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-bottom: ${index < items.length - 1 ? 14 : 0}px;">
    <tr>
      <td class="sg-step-indent" width="36" valign="top">
        <div style="width: 24px; height: 24px; border-radius: 12px; background-color: ${accentColor}; color: #ffffff; text-align: center; line-height: 24px; font-size: 13px; font-weight: 700;">${index + 1}</div>
      </td>
      <td valign="top" style="font-size: 15px; line-height: 1.55; color: #334155;">${item}</td>
    </tr>
  </table>`
    )
    .join('');

const getBlockHtml = (title, innerHtml, { accentColor = '#f97316' } = {}) => `
  <div class="sg-block" style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-left: 4px solid ${accentColor}; border-radius: 8px; padding: 22px; margin: 26px 0;">
    <h3 style="margin: 0 0 16px; color: #0f172a; font-size: 16px; font-weight: 700;">${escapeHtml(title)}</h3>
    ${innerHtml}
  </div>`;

const getBankCardHtml = ({ reference, amount = '', dueLabel = '' }) => `
  <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border: 1px dashed #cbd5e1; border-radius: 10px; background-color: #ffffff; margin: 14px 0 0;">
    <tr>
      <td style="padding: 14px 16px 6px; font-size: 11px; letter-spacing: 1.5px; text-transform: uppercase; color: #64748b; font-weight: 700;">Virement · BRED Banque Populaire</td>
    </tr>
    <tr>
      <td style="padding: 0 16px 14px;">
        <table width="100%" border="0" cellpadding="0" cellspacing="0" style="font-size: 14px; color: #0f172a;">
          <tr><td style="padding: 6px 0; color: #64748b; width: 36%;">IBAN</td><td style="padding: 6px 0; font-family: 'Courier New', monospace; font-weight: 700; letter-spacing: 0.3px;">${escapeHtml(BANK_IBAN)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">BIC</td><td style="padding: 6px 0; font-weight: 700;">${escapeHtml(BANK_BIC)}</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Bénéficiaire</td><td style="padding: 6px 0; font-weight: 700;">SARANGE</td></tr>
          <tr><td style="padding: 6px 0; color: #64748b;">Référence</td><td style="padding: 6px 0; font-weight: 700;">${escapeHtml(reference)}</td></tr>
          ${amount ? `<tr><td style="padding: 6px 0; color: #64748b;">Montant</td><td style="padding: 6px 0; font-weight: 700;">${escapeHtml(amount)}</td></tr>` : ''}
          ${dueLabel ? `<tr><td style="padding: 6px 0; color: #64748b;">Échéance</td><td style="padding: 6px 0; font-weight: 700;">${escapeHtml(dueLabel)}</td></tr>` : ''}
        </table>
      </td>
    </tr>
  </table>`;

const getCheckBadgeHtml = (color = '#16a34a') => `
  <div style="text-align: center; margin: 0 0 22px;">
    <div style="display: inline-block; width: 52px; height: 52px; border-radius: 26px; background-color: ${color}; color: #ffffff; font-size: 28px; line-height: 52px; font-weight: 800;">&#10003;</div>
  </div>`;

const formatLongDateLabel = (value) =>
  new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: DISPLAY_TIME_ZONE }).format(
    value instanceof Date ? value : new Date(value)
  );

// Fin de validité de l'offre : date d'émission + durée de validité (jours ou
// mois ; sessions antérieures au choix : 1 mois).
const getQuoteValidUntil = (session) =>
  getQuoteValidityEndDate(coerceDate(session?.quote?.issueDate), session?.quote);

const getDepositDueLabel = (session) =>
  session?.quote?.hasMeasurementVisit === true
    ? 'À la commande ou lors de la prise de cotes'
    : 'À la commande';

/** Lignes de la carte « Votre devis en bref ». */
const getQuoteSummaryRows = (session, { withDeposit = true, withSite = true } = {}) => {
  const payment = session.quote?.payment || {};
  const totalTTC = Number(session.quote?.totalTTC || 0);
  const depositAmount = Number(payment.depositAmount || 0);
  const depositPercent = Number(payment.depositPercent || 0);
  const variantsMode = session.variantsMode === true;
  const validUntil = getQuoteValidUntil(session);
  const rows = [['Devis', `n°${getEscapedDisplayQuoteNumber(session.quote?.number)}`]];
  if (variantsMode) {
    rows.push(['Montant', 'Selon la configuration retenue à la signature']);
  } else if (totalTTC > 0) {
    rows.push(['Montant', `${escapeHtml(formatCurrency(totalTTC))} TTC`]);
    if (withDeposit && depositAmount > 0) {
      rows.push([
        'Acompte à la commande',
        `${escapeHtml(formatCurrency(depositAmount))}${depositPercent > 0 ? ` <span style="font-weight: 400; color: #64748b;">(${escapeHtml(formatPercentLabel(depositPercent))} %)</span>` : ''}`,
      ]);
    }
  }
  if (validUntil) rows.push(['Offre valable jusqu’au', escapeHtml(formatLongDateLabel(validUntil))]);
  if (withSite && session.recipient?.chantierAddress) rows.push(['Chantier', escapeHtml(session.recipient.chantierAddress)]);
  return rows;
};

const getRichReminderDefinition = (session, level) => {
  const quoteNumber = getDisplayQuoteNumber(session.quote?.number);
  const quoteNumberHtml = getEscapedDisplayQuoteNumber(session.quote?.number);
  const totalTTC = Number(session.quote?.totalTTC || 0);
  const amountLabel = session.variantsMode !== true && totalTTC > 0 ? formatCurrency(totalTTC) : '';
  const issueDate = coerceDate(session.quote?.issueDate);
  const validUntil = getQuoteValidUntil(session);
  const greeting = getGreetingHtml(session);
  const projectNoun = getProjectNoun(session);

  if (Number(level) === 1) {
    return {
      subject: `👋 Avez-vous pu consulter votre devis n°${quoteNumber} ?`,
      preheader: `${issueDate ? `Envoyé le ${formatLongDateLabel(issueDate)}, votre` : 'Votre'} devis${amountLabel ? ` de ${amountLabel} TTC` : ''} reste consultable et signable en ligne.`,
      kicker: `Relance · Devis n°${quoteNumber}`,
      accentColor: '#f97316',
      buttonLabel: 'Consulter et signer mon devis',
      contentHtml: `
        ${greeting}
        ${getParagraphHtml(`Je me permets de revenir vers vous au sujet du devis${issueDate ? ` envoyé le ${escapeHtml(formatLongDateLabel(issueDate))}` : ''} pour vos ${projectNoun}. Avez-vous pu en prendre connaissance ?`)}
        ${getParagraphHtml('Si un point mérite d’être ajusté, dimensions, finitions, options ou échéancier, dites-le-nous : nous mettons le devis à jour rapidement.')}
        ${getSummaryCardHtml(getQuoteSummaryRows(session, { withDeposit: false, withSite: false }))}`,
    };
  }

  if (Number(level) === 2) {
    const validUntilHtml = validUntil ? escapeHtml(formatLongDateLabel(validUntil)) : '';
    return {
      subject: `📅 Votre devis n°${quoteNumber} : planning et délais`,
      preheader: validUntil
        ? `Pour tenir les délais et le tarif indiqués, une validation avant le ${formatLongDateLabel(validUntil)} est préférable.`
        : 'Pour tenir les délais et le tarif indiqués, une validation rapide est préférable.',
      kicker: `Relance · Devis n°${quoteNumber}`,
      accentColor: '#ea580c',
      buttonLabel: 'Valider mon devis',
      contentHtml: `
        ${greeting}
        ${getParagraphHtml(`Nous revenons vers vous concernant votre projet de ${projectNoun}.`)}
        ${getParagraphHtml(
          `Nos plannings de fabrication à Combs-la-Ville et d’intervention de nos poseurs se remplissent. Pour vous garantir les délais et le tarif indiqués au devis, il est préférable de le valider${validUntilHtml ? ` avant le <strong>${validUntilHtml}</strong>, date de fin de validité de l’offre` : ' rapidement'}.`
        )}
        ${getParagraphHtml(`S’il vous manque un élément pour décider, un appel suffit : <strong>${escapeHtml(getContactPhone(session))}</strong>.`)}
        ${getSummaryCardHtml(getQuoteSummaryRows(session, { withSite: false }))}`,
    };
  }

  if (Number(level) === 3) {
    const expiresAt = coerceDate(session.expiresAt);
    return {
      subject: `🏡 Votre projet de ${projectNoun} est-il repoussé ?`,
      preheader: `Sans retour de votre part, nous classons votre devis n°${quoteNumber}. Il reste consultable via votre lien personnel.`,
      kicker: `Devis n°${quoteNumber}`,
      accentColor: '#64748b',
      buttonLabel: 'Revoir mon devis',
      contentHtml: `
        ${greeting}
        ${getParagraphHtml(`Sans nouvelles de votre part, nous imaginons que votre projet de ${projectNoun} n’est plus d’actualité pour le moment. C’est fréquent sur un projet d’habitat, et tout à fait normal.`)}
        ${getParagraphHtml(
          `Nous classons donc votre devis n°${quoteNumberHtml}. Il reste consultable et signable via votre lien personnel${expiresAt ? ` jusqu’au <strong>${escapeHtml(formatLongDateLabel(expiresAt))}</strong>` : ''}, et nous pourrons l’actualiser si votre projet redémarre, même dans plusieurs mois.`
        )}`,
    };
  }

  return null;
};

const timestampToIso = (value) => {
  if (!value) return null;

  const date =
    typeof value?.toDate === 'function'
      ? value.toDate()
      : value instanceof Date
        ? value
        : new Date(value);

  return Number.isNaN(date.getTime()) ? null : date.toISOString();
};

const coerceDate = (value) => {
  const iso = timestampToIso(value);
  return iso ? new Date(iso) : null;
};

// toPdfPoints / topMmToPdfY / resolveAnchorPage : voir lib/pdf-signature-anchors.mjs
// (module pur importé ci-dessus, testé indépendamment).

// pdf-lib (polices standard) encode en WinAnsi et LÈVE une erreur sur un caractère
// non encodable. On normalise la typographie courante puis on remplace tout ce qui
// sort de l'ASCII imprimable + Latin-1 — afin qu'un tampon ne casse JAMAIS la signature.
const toPdfSafeText = (value) =>
  String(value ?? '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/…/g, '...')
    .replace(/ /g, ' ')
    .replace(/[^\t\n\r\x20-\x7E\xA0-\xFF]/g, '?');

// Nom de fichier sûr (stockage, pièce jointe) : les accents sont retirés AVANT
// le filtrage, sinon « GÉRARD » devenait « G-RARD » dans le PDF envoyé au client.
const normalizeFilename = (filename, fallback = 'devis.pdf') => {
  const nextValue = String(filename || fallback).trim() || fallback;
  const safeName = nextValue
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[Œœ]/g, (match) => (match === 'Œ' ? 'OE' : 'oe'))
    .replace(/[Ææ]/g, (match) => (match === 'Æ' ? 'AE' : 'ae'))
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/-(\.[a-zA-Z0-9]+)$/, '$1')
    .replace(/^-+/, '');
  return safeName || fallback;
};

const buildStoragePath = (sessionId, type, filename) =>
  `${STORAGE_ROOT}/${sessionId}/${type}/${normalizeFilename(filename)}`;

const buildSessionId = () => `qs_${crypto.randomBytes(16).toString('hex')}`;

const addDays = (date, days) => {
  const nextDate = new Date(date);
  nextDate.setDate(nextDate.getDate() + days);
  return nextDate;
};

const parseDataUrl = (value) => {
  const match = /^data:([^;]+);base64,(.+)$/i.exec(String(value || ''));
  if (!match) {
    throw createHttpError('Signature invalide.', 400);
  }

  return {
    contentType: match[1].toLowerCase(),
    buffer: Buffer.from(match[2], 'base64'),
  };
};

const parsePdfBuffer = (base64Value) => {
  if (typeof base64Value !== 'string' || !base64Value.trim()) {
    throw createHttpError('Le PDF source est manquant.', 400);
  }

  try {
    return Buffer.from(base64Value, 'base64');
  } catch {
    throw createHttpError('Le PDF source est invalide.', 400);
  }
};

const readSessionDocumentRef = (db, sessionId) => db.collection(SESSION_COLLECTION).doc(sessionId);

const readQuoteDocumentRef = (db, userId, quoteId) =>
  db.collection('users').doc(userId).collection('quotes').doc(quoteId);

const uploadPdfBuffer = async (path, buffer, contentType = PDF_CONTENT_TYPE) => {
  const bucket = getFirebaseAdminStorage().bucket();
  const file = bucket.file(path);

  await file.save(buffer, {
    resumable: false,
    metadata: {
      contentType,
      cacheControl: 'private, max-age=0, no-store',
    },
  });

  return path;
};

const downloadPdfBuffer = async (path) => {
  const bucket = getFirebaseAdminStorage().bucket();
  const [buffer] = await bucket.file(path).download();
  return buffer;
};

// Destinataires d'une session : le client, puis les adresses supplémentaires
// saisies à l'envoi (même liste pour les relances et la confirmation).
const getRecipientEmails = (session) =>
  [session?.recipient?.email, ...(session?.recipient?.additionalEmails || [])].filter(Boolean);

// Pièces jointes supplémentaires conservées avec la session : rejointes aux
// relances, proposées au téléchargement sur la page de signature.
const downloadExtraAttachments = async (session) =>
  Promise.all(
    (session?.document?.extraAttachments || [])
      .filter((entry) => entry?.path)
      .map(async (entry) => ({
        filename: entry.filename,
        content: await downloadPdfBuffer(entry.path),
        contentType: entry.contentType || 'application/octet-stream',
      }))
  );

/* -------------------------------------------------------------------------- */
/*  Uploads en morceaux (staging) — contournement de la limite ~4,5 Mo/requête */
/* -------------------------------------------------------------------------- */

// Le chemin est TOUJOURS préfixé par l'uid authentifié : un utilisateur ne peut
// ni lire ni écraser l'upload d'un autre, quel que soit l'uploadId fourni.
const buildStagedChunkPath = (userId, uploadId, chunkIndex) =>
  `${STAGING_ROOT}/${userId}/${uploadId}/part-${String(chunkIndex).padStart(5, '0')}`;

export const stageQuoteDeliveryPdfChunk = async ({
  userId,
  uploadId,
  chunkIndex,
  totalChunks,
  chunkBase64,
}) => {
  ensureServerConfig();

  if (!STAGED_UPLOAD_ID_PATTERN.test(String(uploadId || ''))) {
    throw createHttpError("Identifiant d'upload invalide.", 400);
  }

  const total = Number(totalChunks);
  const index = Number(chunkIndex);

  if (!Number.isInteger(total) || total < 1 || total > STAGED_UPLOAD_MAX_CHUNKS) {
    throw createHttpError('Découpage du PDF invalide.', 400);
  }

  if (!Number.isInteger(index) || index < 0 || index >= total) {
    throw createHttpError('Morceau de PDF invalide.', 400);
  }

  if (typeof chunkBase64 !== 'string' || !chunkBase64.trim()) {
    throw createHttpError('Morceau de PDF manquant.', 400);
  }

  const buffer = Buffer.from(chunkBase64, 'base64');
  if (!buffer.length) {
    throw createHttpError('Morceau de PDF invalide.', 400);
  }

  if (buffer.length > STAGED_CHUNK_MAX_BYTES) {
    throw createHttpError('Morceau de PDF trop volumineux.', 413);
  }

  const bucket = getFirebaseAdminStorage().bucket();
  await bucket.file(buildStagedChunkPath(userId, uploadId, index)).save(buffer, {
    resumable: false,
    metadata: {
      contentType: 'application/octet-stream',
      cacheControl: 'private, max-age=0, no-store',
      metadata: { totalChunks: String(total) },
    },
  });

  return { ok: true, uploadId, chunkIndex: index, totalChunks: total };
};

// Réassemble un PDF téléversé en morceaux. Vérifie l'exhaustivité (aucun trou),
// la taille totale et la signature %PDF avant de rendre le buffer.
const readStagedQuoteDeliveryFile = async (userId, uploadId, { requirePdf = true } = {}) => {
  if (!STAGED_UPLOAD_ID_PATTERN.test(String(uploadId || ''))) {
    throw createHttpError('Le PDF source est manquant.', 400);
  }

  const bucket = getFirebaseAdminStorage().bucket();
  const prefix = `${STAGING_ROOT}/${userId}/${uploadId}/`;
  const [files] = await bucket.getFiles({ prefix });

  if (!files.length) {
    throw createHttpError("Le PDF téléversé est introuvable. Relancez l'envoi du devis.", 400);
  }

  const sortedFiles = files.slice().sort((a, b) => a.name.localeCompare(b.name));
  const expectedTotal = Number(sortedFiles[0]?.metadata?.metadata?.totalChunks || 0);
  const isComplete =
    Number.isInteger(expectedTotal) &&
    expectedTotal >= 1 &&
    sortedFiles.length === expectedTotal &&
    sortedFiles.every((file, index) => file.name === buildStagedChunkPath(userId, uploadId, index));

  if (!isComplete) {
    throw createHttpError("Le PDF téléversé est incomplet. Relancez l'envoi du devis.", 400);
  }

  const buffers = [];
  for (const file of sortedFiles) {
    const [buffer] = await file.download();
    buffers.push(buffer);
  }

  const pdfBuffer = Buffer.concat(buffers);

  if (pdfBuffer.length > STAGED_PDF_MAX_BYTES) {
    throw createHttpError(
      'Le PDF du devis dépasse 25 Mo : réduisez le poids des photos avant envoi.',
      413
    );
  }

  if (requirePdf && pdfBuffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw createHttpError('Le PDF source est invalide.', 400);
  }

  return pdfBuffer;
};

const readStagedQuoteDeliveryPdf = (userId, uploadId) =>
  readStagedQuoteDeliveryFile(userId, uploadId, { requirePdf: true });

// Nettoyage best-effort après envoi : supprime les uploads consommés et purge
// les restes de plus de 24 h (envois abandonnés). Ne fait jamais échouer l'envoi.
const cleanupStagedQuoteDeliveryUploads = async (userId, uploadIds) => {
  const bucket = getFirebaseAdminStorage().bucket();

  for (const uploadId of (uploadIds || []).filter(Boolean)) {
    try {
      await bucket.deleteFiles({ prefix: `${STAGING_ROOT}/${userId}/${uploadId}/`, force: true });
    } catch (error) {
      console.warn('[cleanupStagedQuoteDeliveryUploads] Upload non purgé', {
        uploadId,
        message: error?.message,
      });
    }
  }

  try {
    const [files] = await bucket.getFiles({ prefix: `${STAGING_ROOT}/${userId}/` });
    const cutoff = Date.now() - STAGED_UPLOAD_TTL_MS;
    for (const file of files) {
      const createdAt = new Date(file.metadata?.timeCreated || 0).getTime();
      if (createdAt && createdAt < cutoff) {
        try {
          await file.delete();
        } catch {
          // Ignoré : la purge repassera au prochain envoi.
        }
      }
    }
  } catch (error) {
    console.warn('[cleanupStagedQuoteDeliveryUploads] Purge des uploads périmés impossible', {
      message: error?.message,
    });
  }
};

const buildRecipientModel = (quoteData) => {
  if (!quoteData) {
    console.error('[buildRecipientModel] quoteData is null/undefined');
    return {
      fullName: 'Client',
      salutation: DEFAULT_SALUTATION,
      email: '',
      phone: '',
      address: '',
      chantierFullName: 'Client',
      chantierAddress: '',
    };
  }

  const clientData = sanitizeClientData(quoteData?.payload?.clientData || {});
  const fullName = getClientFullName(clientData) || 'Client';
  // Formule des e-mails, distincte de l'identité : voir getRecipientGreetingName.
  const salutation = getClientGreetingName(clientData);
  const chantierFullName = getClientJobSiteFullName(clientData) || fullName;
  const chantierAddress = clientData.memeAdresseChantier
    ? [clientData.adresse, clientData.codePostal, clientData.ville].filter(Boolean).join(', ')
    : [clientData.adresseChantier, clientData.codePostalChantier, clientData.villeChantier]
      .filter(Boolean)
      .join(', ');

  const model = {
    fullName,
    salutation,
    email: clientData.email || '',
    phone: clientData.telephone || '',
    address: [clientData.adresse, clientData.codePostal, clientData.ville]
      .filter(Boolean)
      .join(', '),
    chantierFullName,
    chantierAddress,
  };

  console.info('[buildRecipientModel] Created:', {
    fullName: model.fullName,
    hasEmail: !!model.email,
    hasAddress: !!model.address,
  });

  return model;
};

const buildQuoteModel = (quoteData, pdfInfo) => {
  if (!quoteData) {
    console.error('[buildQuoteModel] quoteData is null/undefined', { pdfInfo });
    throw createHttpError('Données du devis introuvables.', 400);
  }

  const issueDate =
    timestampToIso(pdfInfo?.issueDate || quoteData?.quoteIssuedAt) || new Date().toISOString();
  const quoteNumber =
    normalizeEnv(pdfInfo?.quoteNumber) ||
    normalizeEnv(quoteData?.quoteNumber) ||
    normalizeEnv(quoteData?.signatureWorkflow?.quoteNumber);

  if (!quoteNumber) {
    console.error('[buildQuoteModel] quoteNumber not found', {
      pdfInfoNumber: pdfInfo?.quoteNumber,
      quoteDataNumber: quoteData?.quoteNumber,
      workflowNumber: quoteData?.signatureWorkflow?.quoteNumber,
      quoteDataKeys: Object.keys(quoteData || {}),
    });
    throw createHttpError('Le numéro du devis est manquant.', 400);
  }

  const totalTTC = Number(pdfInfo?.totalTTC ?? quoteData?.totalTTC ?? 0);
  const hasMeasurementVisit =
    quoteIncludesMeasurementVisit(quoteData) ||
    Number(pdfInfo?.quantityWithPose || quoteData?.quantityWithPose || 0) > 0;
  const payment = buildPaymentModel(quoteData, totalTTC, pdfInfo?.paymentMilestones);

  const model = {
    title: normalizeEnv(quoteData?.title) || 'Devis sans titre',
    number: quoteNumber,
    reference: normalizeEnv(
      quoteData?.referenceDevis ||
        quoteData?.payload?.reference ||
        quoteData?.payload?.clientData?.referenceDevis
    ),
    issueDate,
    totalHT: Number(pdfInfo?.totalHT ?? quoteData?.totalHT ?? 0),
    totalTTC,
    tvaRate: Number(pdfInfo?.tvaRate ?? quoteData?.tvaRate ?? 0),
    productCount: Number(quoteData?.productCount || quoteData?.payload?.cartItems?.length || 0),
    hasMeasurementVisit,
    payment,
    // Durée de validité de l'offre : reprise des conditions commerciales du devis
    // pour que le badge de la page de signature reste cohérent avec le PDF.
    // validityDays renseigné = durée en jours (prime sur validityMonths).
    validityMonths: payment.settings.validityMonths,
    validityDays: payment.settings.validityDays,
  };

  console.info('[buildQuoteModel] Created:', {
    number: model.number,
    totalTTC: model.totalTTC,
    hasPayment: !!model.payment,
  });

  return model;
};

// `buildPanelSelections(cartItems)` est défini dans lib/panel-selections.mjs (module pur
// partagé serveur/client) : couleur = libellé exact du devis (marketingFinition).

// Normalise les choix de panneaux remontés par l'iframe (event PANEL_SELECTED) avant
// persistance Firestore — aucune valeur `undefined`, clés = lineId des sélections.
const normalizePanelChoices = (raw) => {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  Object.entries(raw).forEach(([lineId, choice]) => {
    const key = normalizeEnv(lineId);
    if (!key || !choice || typeof choice !== 'object') return;
    // `image` est un nom de fichier du catalogue ; on n'accepte qu'un motif strict
    // (pas de chemin/URL) car il sera ensuite récupéré côté serveur — anti path-traversal/SSRF.
    const rawImage = normalizeEnv(choice.image);
    const image = /^[A-Za-z0-9_-]+\.(jpe?g|png)$/i.test(rawImage) ? rawImage : '';
    out[key] = {
      gamme: normalizeEnv(choice.gamme),
      panelName: normalizeEnv(choice.panelName),
      panelRef: normalizeEnv(choice.panelRef),
      image,
      croisillon: normalizeEnv(choice.croisillon ?? choice.croisillonChoisi),
      couleur: normalizeEnv(choice.couleur ?? choice.couleurChoisie),
      legendeVitrage: normalizeEnv(choice.legendeVitrage),
      plusValueTotaleHT: Number(choice.plusValueTotaleHT) || 0,
    };
  });
  return out;
};

const buildSessionPayload = ({
  existingSession,
  sessionId,
  userId,
  quoteId,
  deliveryMode,
  quoteData,
  pdfInfo,
  originalPdfPath,
  originalFilename,
  variants,
  sentVariantId = '',
  extraAttachments,
  customSubject = '',
  customMessage = '',
  now,
}) => {
  const recipient = buildRecipientModel(quoteData);
  const quote = buildQuoteModel(quoteData, pdfInfo);

  // Variantes : on conserve les nouvelles si fournies, sinon celles existantes
  // (cas d'une relance sans régénération). Mono-option => null (comportement actuel).
  const documentVariants =
    Array.isArray(variants) && variants.length > 0
      ? variants
      : existingSession?.document?.variants || null;
  const variantsMode = Array.isArray(documentVariants) && documentVariants.length > 1;

  return {
    id: sessionId,
    version: 1,
    source: SESSION_SOURCE,
    userId,
    quoteId,
    deliveryMode,
    variantsMode,
    status: normalizeQuoteSignatureStatus(existingSession?.status || 'draft'),
    createdAt: coerceDate(existingSession?.createdAt) || now,
    updatedAt: now,
    sentAt: coerceDate(existingSession?.sentAt),
    viewedAt: coerceDate(existingSession?.viewedAt),
    signedAt: coerceDate(existingSession?.signedAt),
    refusedAt: coerceDate(existingSession?.refusedAt),
    expiredAt: coerceDate(existingSession?.expiredAt),
    expiresAt: deliveryMode === 'signature' ? addDays(now, getSignatureExpiryDays()) : null,
    lastError: null,
    lastEmailError: null,
    emailMessageId: null,
    recipient,
    quote,
    // Objet et message personnels (résolus ensuite contre le gabarit par
    // applyCustomEmailTexts : null = gabarit inchangé).
    customSubject: normalizeEnv(customSubject) || null,
    customMessage: typeof customMessage === 'string' && customMessage.trim() ? customMessage : null,
    // Portes à panneau décoratif à personnaliser avant signature (peut être vide).
    panelSelections: buildPanelSelections(quoteData?.payload?.cartItems),
    document: {
      originalPdfPath,
      originalFilename,
      signedPdfPath: existingSession?.document?.signedPdfPath || null,
      signedFilename: existingSession?.document?.signedFilename || null,
      signatureAnchors:
        pdfInfo?.signatureAnchors || existingSession?.document?.signatureAnchors || null,
      variants: documentVariants,
      // Devis à options envoyé en une seule : l'option dont le PDF est issu,
      // reprise comme option signée (lib/signed-variant.mjs).
      sentVariantId: resolveSentVariantId({
        payload: quoteData?.payload,
        sentVariantId,
        multiVariantSend: variantsMode,
      }),
      // Pièces jointes supplémentaires (PDF, JPG, PNG) conservées avec la session.
      extraAttachments: Array.isArray(extraAttachments)
        ? extraAttachments
        : existingSession?.document?.extraAttachments || [],
    },
    signature: {
      signerName: existingSession?.signature?.signerName || null,
      signerIp: existingSession?.signature?.signerIp || null,
      userAgent: existingSession?.signature?.userAgent || null,
      acceptReducedVat: existingSession?.signature?.acceptReducedVat ?? null,
      panelChoices: existingSession?.signature?.panelChoices || null,
    },
    reminders: {
      count: Number(existingSession?.reminders?.count || 0),
      lastLevel: Number(existingSession?.reminders?.lastLevel || 0) || null,
      lastSentAt: coerceDate(existingSession?.reminders?.lastSentAt),
    },
  };
};

const buildQuoteWorkflowSummary = (session, overrides = {}) => {
  const status = normalizeQuoteSignatureStatus(overrides.status || session.status);
  return {
    sessionId: session.id,
    status,
    deliveryMode: overrides.deliveryMode || session.deliveryMode || null,
    signingUrl:
      (overrides.deliveryMode || session.deliveryMode) === 'signature'
        ? buildAbsoluteUrl(buildSignaturePageHref(session.id))
        : null,
    originalPdfPath: session.document?.originalPdfPath || null,
    originalFilename: session.document?.originalFilename || null,
    signedPdfPath: session.document?.signedPdfPath || null,
    signedFilename: session.document?.signedFilename || null,
    signedPdfAvailable: Boolean(session.document?.signedPdfPath),
    sentAt: session.sentAt || null,
    viewedAt: session.viewedAt || null,
    signedAt: session.signedAt || null,
    refusedAt: session.refusedAt || null,
    expiredAt: session.expiredAt || null,
    expiresAt: session.expiresAt || null,
    quoteNumber: session.quote?.number || null,
    issueDate: session.quote?.issueDate || null,
    totalHT: Number(session.quote?.totalHT || 0),
    totalTTC: Number(session.quote?.totalTTC || 0),
    variantsMode: session.variantsMode === true,
    variantCount: Array.isArray(session.document?.variants)
      ? session.document.variants.length
      : null,
    selectedVariantId: session.signature?.selectedVariantId || null,
    selectedVariantName: session.signature?.selectedVariantName || null,
    selectedVariantTotalTTC:
      session.signature?.selectedVariantTotalTTC != null
        ? Number(session.signature.selectedVariantTotalTTC)
        : null,
    recipientEmail: session.recipient?.email || null,
    recipientName: session.recipient?.fullName || null,
    reducedVatRequired: session.document?.signatureAnchors?.reducedVatRequired === true,
    needsResend: overrides.needsResend === true,
    lastKnownStatus: overrides.lastKnownStatus || status,
    lastError: overrides.lastError || session.lastError || null,
    lastReminderLevel: session.reminders?.lastLevel || null,
    lastReminderAt: session.reminders?.lastSentAt || null,
    syncedAt: overrides.syncedAt || session.updatedAt || null,
  };
};

const persistSession = async (session) => {
  const db = getFirebaseAdminDb();
  await readSessionDocumentRef(db, session.id).set(session, { merge: true });
};

const persistQuoteWorkflow = async (quoteRef, session, overrides = {}) => {
  const nextUpdatedAt = overrides.updatedAt || new Date();
  await quoteRef.set(
    {
      status: normalizeQuoteSignatureStatus(overrides.status || session.status),
      quoteNumber: session.quote?.number || null,
      quoteIssuedAt: coerceDate(session.quote?.issueDate),
      signatureWorkflow: buildQuoteWorkflowSummary(session, {
        ...overrides,
        syncedAt: nextUpdatedAt,
      }),
      updatedAt: nextUpdatedAt,
    },
    { merge: true }
  );
};

/**
 * `session` (facultatif) : e-mail adressé au CLIENT d'une session. Pour un
 * devis de partenaire, l'expéditeur reste l'adresse SARANGE habituelle mais
 * s'affiche « SARANGE – votre conseiller <nom> », les réponses vont au
 * conseiller, et le conseiller comme SARANGE reçoivent une copie cachée de
 * chaque étape (envoi, relances, signature).
 */
const sendMail = async ({ to, subject, html, attachments = [], session = null }) => {
  const config = getSmtpConfig();
  const transporter = await getSmtpTransport();
  const partner = getSessionPartner(session);
  const fromName = partner?.name ? `SARANGE – votre conseiller ${partner.name}` : config.fromName;
  const bcc = partner
    ? [...new Set([partner.email, config.internalEmail].filter(Boolean))]
    : [];

  return transporter.sendMail({
    from: fromName ? `"${fromName.replace(/"/g, '')}" <${config.fromEmail}>` : config.fromEmail,
    to,
    ...(bcc.length ? { bcc } : {}),
    replyTo: partner?.email || config.replyTo || undefined,
    subject,
    html,
    attachments,
  });
};

/**
 * Devis partenaire : prévient le conseiller qu'il se passe quelque chose sur
 * son devis (client qui l'ouvre, le signe ou le refuse). E-mail court adressé
 * au conseiller seul, jamais bloquant pour le parcours du client.
 * Ouverture dans les 3 minutes qui suivent l'envoi : c'est le conseiller qui
 * fait signer sur place, rien à signaler.
 */
const PARTNER_VIEW_NOTICE_DELAY_MS = 3 * 60 * 1000;
const PARTNER_EVENT_TEXTS = {
  viewed: { emoji: '👀', verb: 'vient d’ouvrir', accent: '#4f46e5' },
  signed: { emoji: '✍️', verb: 'a signé', accent: '#059669' },
  refused: { emoji: '⚠️', verb: 'a refusé', accent: '#dc2626' },
};

const notifyPartnerOfEvent = async ({ session, event }) => {
  const partner = getSessionPartner(session);
  const texts = PARTNER_EVENT_TEXTS[event];
  if (!partner?.email || !texts) return;
  if (event === 'viewed') {
    const sentAt = coerceDate(session.sentAt);
    const viewedAt = coerceDate(session.viewedAt) || new Date();
    if (sentAt && viewedAt.getTime() - sentAt.getTime() < PARTNER_VIEW_NOTICE_DELAY_MS) return;
  }
  const clientName = session.recipient?.fullName || 'Votre client';
  const quoteNumber = getDisplayQuoteNumber(session.quote?.number);
  const reason = event === 'refused' ? normalizeEnv(session.signature?.refusalReason) : '';
  const spaceUrl = `${getPublicBaseUrl()}/partenaire`;
  try {
    await sendMail({
      to: partner.email,
      subject: `${texts.emoji} ${clientName} ${texts.verb} le devis n°${quoteNumber}`,
      html: getResponsiveEmailLayout({
        preheaderText: `${clientName} ${texts.verb} le devis n°${quoteNumber}.`,
        contentHtml: `
          ${getEmailHeaderHtml({ accentColor: texts.accent, kicker: `Espace partenaire · Devis n°${quoteNumber}` })}
          <tr>
            <td class="sg-content" style="padding: 34px 28px;">
              ${getParagraphHtml(`<strong>${escapeHtml(clientName)}</strong> ${texts.verb} le devis n°${escapeHtml(quoteNumber)}${
                event === 'signed' ? '. SARANGE prend la suite : demande de virement, métrage et fabrication.' : '.'
              }`)}
              ${reason ? getParagraphHtml(`Motif indiqué : ${escapeHtml(reason)}`) : ''}
              ${getBulletproofEmailButton(spaceUrl, 'Ouvrir mon espace partenaire', texts.accent)}
            </td>
          </tr>
          ${getEmailFooterHtml({ compact: true })}
        `,
      }),
    });
  } catch {
    // Information du conseiller seulement : jamais bloquant.
  }
};

/**
 * Demande de devis complémentaire d'un partenaire : prévient SARANGE
 * (QUOTE_SIGNATURE_INTERNAL_EMAIL). Réponse directe possible au partenaire.
 * `rows` : [libellé, valeur texte].
 */
export const sendPartnerRequestNotification = async ({ subject, intro, rows = [], replyTo = '' }) => {
  const config = getSmtpConfig();
  if (!config.internalEmail) return false;
  const transporter = await getSmtpTransport();
  const adminUrl = `${getPublicBaseUrl()}/partenaires-admin`;
  await transporter.sendMail({
    from: config.fromName ? `"${config.fromName.replace(/"/g, '')}" <${config.fromEmail}>` : config.fromEmail,
    to: config.internalEmail,
    ...(replyTo ? { replyTo } : {}),
    subject,
    html: getResponsiveEmailLayout({
      preheaderText: intro,
      contentHtml: `
        ${getEmailHeaderHtml({ accentColor: '#0f172a', kicker: 'Espace partenaire · Devis complémentaire' })}
        <tr>
          <td class="sg-content" style="padding: 34px 28px;">
            ${getParagraphHtml(escapeHtml(intro))}
            ${getSummaryCardHtml(rows.map(([label, value]) => [label, escapeHtml(value).replace(/\n/g, '<br>')]))}
            ${getBulletproofEmailButton(adminUrl, 'Ouvrir l’administration partenaires', '#0f172a')}
          </td>
        </tr>
        ${getEmailFooterHtml()}
      `,
    }),
  });
  return true;
};

const buildDeliveryEmailHtml = ({ session }) => {
  const signatureLink = buildSignatureLink(session);
  const expiresAt = coerceDate(session.expiresAt);
  const quoteNumber = getDisplayQuoteNumber(session.quote?.number);
  const hasMeasurementVisit = session.quote?.hasMeasurementVisit === true;
  const depositAmount = Number(session.quote?.payment?.depositAmount || 0);
  const totalTTC = Number(session.quote?.totalTTC || 0);
  const validUntil = getQuoteValidUntil(session);
  const preheaderText = [
    `Devis n°${quoteNumber}`,
    session.variantsMode !== true && totalTTC > 0 ? `${formatCurrency(totalTTC)} TTC` : '',
    validUntil ? `offre valable jusqu’au ${formatLongDateLabel(validUntil)}` : '',
  ]
    .filter(Boolean)
    .join(' · ')
    .concat(signatureLink ? '. Consultez-le et signez-le en ligne.' : '. Votre devis est en pièce jointe.');

  const stepsHtml = signatureLink
    ? getStepsHtml([
        '<strong>Consultez et signez le devis en ligne</strong> depuis le bouton ci-dessous. Vous recevez aussitôt votre exemplaire signé par e-mail.',
        `<strong>Réglez l’acompte</strong> selon les modalités du devis : ${getDepositSettlementNotice(hasMeasurementVisit)}. Les coordonnées bancaires vous sont rappelées dans l’e-mail de confirmation.`,
      ])
    : getStepsHtml([
        '<strong>Retournez-nous le devis daté et signé</strong>, avec la mention « Bon pour accord », en réponse à cet e-mail ou par courrier.',
        `<strong>Réglez l’acompte${session.variantsMode !== true && depositAmount > 0 ? ` de ${escapeHtml(formatCurrency(depositAmount))}` : ''}</strong> selon les modalités du devis : ${getDepositSettlementNotice(hasMeasurementVisit)}.`,
      ]) +
      // Sans signature en ligne, la signature se fait souvent sur papier : les
      // coordonnées bancaires restent dans ce premier e-mail.
      getBankCardHtml({
        reference: `Devis n°${quoteNumber}`,
        amount: session.variantsMode !== true && depositAmount > 0 ? formatCurrency(depositAmount) : '',
        dueLabel: getDepositDueLabel(session),
      });

  return getResponsiveEmailLayout({
    preheaderText,
    contentHtml: `
      ${getEmailHeaderHtml({ kicker: `Devis n°${quoteNumber}` })}
      <tr>
        <td class="sg-content" style="padding: 34px 28px;">
          ${getGreetingHtml(session)}
          ${customMessageToHtml(session.customMessage || buildDefaultDeliveryMessage(session), {
            paragraphStyle: 'margin: 0 0 14px; font-size: 16px; line-height: 1.6; color: #475569;',
          })}
          ${getSummaryCardHtml(getQuoteSummaryRows(session), { title: 'Votre devis en bref' })}
          ${session.variantsMode === true
            ? getParagraphHtml('Le montant total et l’acompte correspondront à la <strong>configuration que vous retiendrez</strong> au moment de la signature.')
            : ''}
          ${getBlockHtml('Pour valider votre commande', stepsHtml)}
          ${signatureLink ? getBulletproofEmailButton(signatureLink, 'Consulter et signer mon devis') : ''}
          ${signatureLink
            ? getSmallNoteHtml(`Lien personnel et sécurisé${expiresAt ? `, actif jusqu’au <strong>${escapeHtml(formatLongDateLabel(expiresAt))}</strong>` : ''}. Le devis au format PDF est joint à cet e-mail.`)
            : getParagraphHtml(`Une question, un ajustement à prévoir ? Répondez simplement à cet e-mail ou appelez-nous au <strong>${SUPPORT_PHONE}</strong>.`)}
          ${getAdvisorHtml(session)}
          ${getSignoffHtml()}
        </td>
      </tr>
      ${getEmailFooterHtml()}
    `,
  });
};

const buildSignedConfirmationHtml = ({ session }) => {
  const quoteNumber = getDisplayQuoteNumber(session.quote?.number);
  const hasMeasurementVisit = session.quote?.hasMeasurementVisit === true;
  const depositAmount = Number(session.quote?.payment?.depositAmount || 0);
  const depositPercent = Number(session.quote?.payment?.depositPercent || 0);
  const depositLabel =
    depositAmount > 0
      ? `de ${escapeHtml(formatCurrency(depositAmount))}${depositPercent > 0 ? ` (${escapeHtml(formatPercentLabel(depositPercent))} %)` : ''}`
      : 'prévu au devis';

  const steps = [
    `<strong>Règlement de l’acompte ${depositLabel}</strong>, ${getDepositSettlementNotice(hasMeasurementVisit)}.` +
      getBankCardHtml({
        reference: `Devis n°${quoteNumber}`,
        amount: depositAmount > 0 ? formatCurrency(depositAmount) : '',
        dueLabel: getDepositDueLabel(session),
      }),
    hasMeasurementVisit
      ? '<strong>Prise de cotes.</strong> Notre technicien vous contacte sous quelques jours pour fixer le rendez-vous de métré à votre domicile. La fabrication démarre après ce métré et la réception de l’acompte.'
      : '<strong>Lancement en fabrication.</strong> Vos dimensions étant validées, la fabrication sur-mesure démarre à réception de l’acompte. Nous vous tenons informé de la date de livraison.',
  ];

  return getResponsiveEmailLayout({
    preheaderText: `Votre devis signé est joint. Prochaine étape : l’acompte, puis ${hasMeasurementVisit ? 'la prise de cotes' : 'la fabrication'}.`,
    contentHtml: `
      ${getEmailHeaderHtml({ accentColor: '#16a34a', kicker: 'Devis signé' })}
      <tr>
        <td class="sg-content" style="padding: 34px 28px;">
          ${getCheckBadgeHtml()}
          <h2 style="margin: 0 0 22px; text-align: center; color: #0f172a; font-size: 24px; font-weight: 800;">Votre devis est signé</h2>
          ${getGreetingHtml(session)}
          ${getParagraphHtml(
            `Nous avons bien reçu votre signature électronique pour le devis <strong>n°${getEscapedDisplayQuoteNumber(session.quote?.number)}</strong>${session.signedAt ? `, le ${escapeHtml(formatDateTimeLabel(session.signedAt))}` : ''}. Vous trouverez votre exemplaire signé en pièce jointe. Toute l’équipe SARANGE vous remercie pour votre confiance.`
          )}
          ${session.signature?.selectedVariantName
            ? `<div style="background-color: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 10px; padding: 14px 16px; margin: 0 0 22px;">
                 <p style="margin: 0; color: #065f46; font-size: 15px;">Configuration retenue : <strong>${escapeHtml(session.signature.selectedVariantName)}</strong>${
                   session.signature.selectedVariantTotalTTC
                     ? ` · <strong>${escapeHtml(formatCurrency(session.signature.selectedVariantTotalTTC))} TTC</strong>`
                     : ''
                 }</p>
               </div>`
            : ''}
          ${getBlockHtml('La suite de votre projet', getStepsHtml(steps, { accentColor: '#16a34a' }), { accentColor: '#16a34a' })}
          ${getParagraphHtml(`Une question ? Répondez à cet e-mail ou appelez-nous au <strong>${SUPPORT_PHONE}</strong>.`)}
          ${getAdvisorHtml(session)}
          ${getSignoffHtml()}
        </td>
      </tr>
      ${getEmailFooterHtml()}
    `,
  });
};

// Récapitulatif « panneaux décoratifs choisis » pour la notification interne SARANGE.
// Met en évidence toute plus-value à facturer (avenant) quand le panneau choisi dépasse
// le standard inclus au devis. Renvoie '' si le devis ne comporte aucune porte à panneau.
const buildPanelChoicesEmailHtml = (session) => {
  const selections = Array.isArray(session.panelSelections) ? session.panelSelections : [];
  if (!selections.length) return '';
  const choices = session.signature?.panelChoices || {};
  let totalSupplement = 0;
  const rows = selections
    .map((selection) => {
      const choice = choices[selection.lineId] || {};
      const panel =
        choice.panelName ||
        [choice.gamme, choice.panelRef].filter(Boolean).join(' ') ||
        'Non renseigné';
      const couleur = choice.couleur || selection.colorLabel || '';
      const croisillon = choice.croisillon || '';
      const supplement = Number(choice.plusValueTotaleHT) || 0;
      totalSupplement += supplement;
      const door =
        [selection.productLabel, selection.repere].filter(Boolean).join(' - ') || 'Porte';
      const bits = [panel, couleur, croisillon ? `croisillons ${croisillon}` : '']
        .filter(Boolean)
        .join(' · ');
      const supplementHtml =
        supplement > 0
          ? `<span style="color:#b45309;font-weight:bold;white-space:nowrap;">+${escapeHtml(formatCurrency(supplement))} HT</span>`
          : `<span style="color:#16a34a;">inclus</span>`;
      return `
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#0f172a;font-size:14px;font-weight:bold;width:38%;vertical-align:top;">${escapeHtml(door)}</td>
          <td style="padding:8px 0;border-bottom:1px solid #e2e8f0;color:#334155;font-size:14px;">${escapeHtml(bits)} — ${supplementHtml}</td>
        </tr>`;
    })
    .join('');
  const totalHtml =
    totalSupplement > 0
      ? `<p style="margin:12px 0 0;padding:10px 12px;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;color:#b45309;font-size:14px;font-weight:bold;">⚠️ Supplément panneaux à facturer (avenant) : +${escapeHtml(formatCurrency(totalSupplement))} HT</p>`
      : '';
  return `
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:8px;padding:20px;margin-top:20px;">
      <h3 style="margin:0 0 10px;color:#0f172a;font-size:16px;">🚪 Panneaux décoratifs choisis</h3>
      <table style="width:100%;border-collapse:collapse;">${rows}</table>
      ${totalHtml}
    </div>`;
};

const buildInternalSignatureHtml = ({ session, type }) => {
  const isSigned = type === 'signe';
  const isRefused = type === 'refuse';
  const accentColor = isSigned ? '#3b82f6' : isRefused ? '#ef4444' : '#64748b';
  const eventDate = isSigned ? session.signedAt : isRefused ? session.refusedAt : session.updatedAt;
  const dashboardUrl = buildAbsoluteUrl('/devis');
  const quoteNumber = getDisplayQuoteNumber(session.quote?.number);
  const quoteNumberHtml = getEscapedDisplayQuoteNumber(session.quote?.number);

  return getResponsiveEmailLayout({
    preheaderText: isSigned
      ? `Nouveau devis signé par ${session.recipient?.fullName || 'un client'}.`
      : `Le devis n°${quoteNumber} a été refusé par le client.`,
    contentHtml: `
      ${getEmailHeaderHtml({
      accentColor,
      subtitle: '',
      notificationLabel: 'NOTIFICATION',
      padding: '20px',
    })}
      <tr>
        <td style="padding: 30px;">
          <h2 style="margin-top: 0; color: #0f172a; font-size: 20px; border-bottom: 1px solid #e2e8f0; padding-bottom: 15px;">
            ${isSigned ? '✍️ Nouvelle signature reçue !' : '⚠️ Refus du devis enregistré'}
          </h2>
          <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 20px; margin-top: 20px;">
            <table style="width: 100%; border-collapse: collapse;">
              <tr>
                <td style="padding: 12px 0; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 15px; width: 35%;">Client</td>
                <td style="padding: 12px 0; border-bottom: 1px solid #e2e8f0; color: #0f172a; font-size: 16px; font-weight: bold;">${escapeHtml(session.recipient?.fullName || 'Client')}</td>
              </tr>
              <tr>
                <td style="padding: 12px 0; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 15px;">Email</td>
                <td style="padding: 12px 0; border-bottom: 1px solid #e2e8f0; color: #0f172a; font-size: 15px;"><a href="mailto:${escapeHtml(session.recipient?.email || '')}" style="color: ${accentColor}; text-decoration: none;">${escapeHtml(session.recipient?.email || 'Non renseigné')}</a></td>
              </tr>
              <tr>
                <td style="padding: 12px 0; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 15px;">Devis N°</td>
                <td style="padding: 12px 0; border-bottom: 1px solid #e2e8f0; color: #f97316; font-size: 18px; font-weight: bold;">${quoteNumberHtml}</td>
              </tr>
              ${session.signature?.selectedVariantName
        ? `
                    <tr>
                      <td style="padding: 12px 0; border-bottom: 1px solid #e2e8f0; color: #64748b; font-size: 15px;">Configuration</td>
                      <td style="padding: 12px 0; border-bottom: 1px solid #e2e8f0; color: #0f172a; font-size: 15px; font-weight: bold;">${escapeHtml(session.signature.selectedVariantName)}${
            session.signature.selectedVariantTotalTTC
              ? ` — ${escapeHtml(formatCurrency(session.signature.selectedVariantTotalTTC))} TTC`
              : ''
          }</td>
                    </tr>
                  `
        : ''
      }
              <tr>
                <td style="padding: 12px 0; ${session.signature?.refusalReason ? 'border-bottom: 1px solid #e2e8f0;' : ''} color: #64748b; font-size: 15px;">Date</td>
                <td style="padding: 12px 0; ${session.signature?.refusalReason ? 'border-bottom: 1px solid #e2e8f0;' : ''} color: #0f172a; font-size: 15px;">${escapeHtml(formatDateTimeLabel(eventDate || new Date()))}</td>
              </tr>
              ${session.signature?.refusalReason
        ? `
                    <tr>
                      <td style="padding: 12px 0; color: #64748b; font-size: 15px;">Motif</td>
                      <td style="padding: 12px 0; color: #0f172a; font-size: 15px;">${escapeHtml(session.signature.refusalReason)}</td>
                    </tr>
                  `
        : ''
      }
            </table>
          </div>

          ${isSigned ? buildPanelChoicesEmailHtml(session) : ''}

          <table width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 20px;">
            <tr>
              <td width="50%" align="center" style="padding-right: 5px;">
                <a href="mailto:${escapeHtml(session.recipient?.email || '')}?subject=Suite%20%C3%A0%20votre%20devis%20SARANGE" style="background-color: #f1f5f9; color: #334155; padding: 12px 0; width: 100%; text-decoration: none; border-radius: 6px; font-size: 14px; display: inline-block; border: 1px solid #cbd5e1; text-align: center;">✉️ Envoyer un email</a>
              </td>
              <td width="50%" align="center" style="padding-left: 5px;">
                ${getBulletproofEmailButton(dashboardUrl, 'Accéder au suivi des devis →', accentColor).replace('margin: 26px 0 0;', 'margin: 0;')}
              </td>
            </tr>
          </table>
        </td>
      </tr>
      ${getEmailFooterHtml({ compact: true })}
    `,
  });
};

const buildReminderEmailHtml = ({ session, level }) => {
  const reminder = getRichReminderDefinition(session, level);
  if (!reminder) {
    throw createHttpError('Niveau de relance invalide.', 400);
  }

  const signatureLink = buildSignatureLink(session);

  return {
    subject: reminder.subject,
    html: getResponsiveEmailLayout({
      preheaderText: reminder.preheader,
      contentHtml: `
        ${getEmailHeaderHtml({ accentColor: reminder.accentColor, kicker: reminder.kicker })}
        <tr>
          <td class="sg-content" style="padding: 34px 28px;">
            ${reminder.contentHtml}
            ${signatureLink ? getBulletproofEmailButton(signatureLink, reminder.buttonLabel, reminder.accentColor) : ''}
            ${getSmallNoteHtml('Le devis au format PDF reste joint à cet e-mail.')}
            ${getAdvisorHtml(session)}
            ${getSignoffHtml()}
          </td>
        </tr>
        ${getEmailFooterHtml()}
      `,
    }),
    level: Number(level),
  };
};

const buildDefaultDeliveryEmailSubject = (session) =>
  session.deliveryMode === 'signature'
    ? `📝 Votre devis SARANGE n°${getDisplayQuoteNumber(session.quote.number)}`
    : `📄 Votre devis SARANGE n°${getDisplayQuoteNumber(session.quote.number)}`;

const buildDeliveryEmailSubject = (session) =>
  session.customSubject || buildDefaultDeliveryEmailSubject(session);

// Introduction du gabarit, en texte : proposée telle quelle à la modification
// dans la fenêtre de vérification.
// Introduction du gabarit, en texte : proposée telle quelle à la modification
// dans la fenêtre de vérification.
const buildDefaultDeliveryMessage = (session) =>
  getSessionPartner(session)
    ? buildPartnerDefaultDeliveryMessage({ withSignatureLink: session.deliveryMode === 'signature' })
    : [
    session.deliveryMode === 'signature'
      ? 'Comme convenu, voici votre devis pour vos menuiseries sur-mesure. Vous le trouverez en pièce jointe, et vous pouvez aussi le consulter et le signer en ligne, en deux minutes, depuis le bouton ci-dessous.'
      : 'Comme convenu, voici votre devis pour vos menuiseries sur-mesure, en pièce jointe au format PDF.',
    'Nos menuiseries sont fabriquées dans notre atelier de Combs-la-Ville et posées par nos propres équipes, sans intermédiaire.',
  ].join('\n\n');

// Objet et message saisis : conservés seulement s'ils diffèrent du gabarit.
const applyCustomEmailTexts = (session, { customSubject, customMessage } = {}) => ({
  ...session,
  customSubject: resolveCustomSubject(customSubject, buildDefaultDeliveryEmailSubject(session)),
  customMessage: resolveCustomMessage(customMessage, buildDefaultDeliveryMessage(session)),
});

const toPublicSessionResponse = (session, { active = true } = {}) => {
  if (!session) {
    throw createHttpError('Session non trouvée.', 404);
  }

  return {
    sessionId: session.id,
    active,
    status: normalizeQuoteSignatureStatus(session.status),
    deliveryMode: session.deliveryMode,
    quote: {
      title: session.quote?.title || 'Devis',
      number: session.quote?.number || '',
      reference: session.quote?.reference || '',
      issueDate: timestampToIso(session.quote?.issueDate) || session.quote?.issueDate || null,
      totalHT: Number(session.quote?.totalHT || 0),
      totalTTC: Number(session.quote?.totalTTC || 0),
      tvaRate: Number(session.quote?.tvaRate || 0),
      // Sessions créées avant l'introduction du choix : 1 mois (ancien comportement).
      validityMonths: Number(session.quote?.validityMonths || 1),
      validityDays: Number(session.quote?.validityDays) > 0 ? Number(session.quote.validityDays) : null,
    },
    recipient: {
      fullName: session.recipient?.fullName || 'Client',
      email: session.recipient?.email || '',
      phone: session.recipient?.phone || '',
      address: session.recipient?.address || '',
      chantierFullName: session.recipient?.chantierFullName || '',
      chantierAddress: session.recipient?.chantierAddress || '',
    },
    sentAt: timestampToIso(session.sentAt),
    viewedAt: timestampToIso(session.viewedAt),
    signedAt: timestampToIso(session.signedAt),
    refusedAt: timestampToIso(session.refusedAt),
    expiredAt: timestampToIso(session.expiredAt),
    expiresAt: timestampToIso(session.expiresAt),
    lastReminderLevel: session.reminders?.lastLevel || null,
    lastReminderAt: timestampToIso(session.reminders?.lastSentAt),
    requiresReducedVatAck:
      session.variantsMode === true && Array.isArray(session.document?.variants)
        ? session.document.variants.some(
            (variant) => variant?.signatureAnchors?.reducedVatRequired === true
          )
        : session.document?.signatureAnchors?.reducedVatRequired === true,
    variantsMode: session.variantsMode === true,
    variants:
      session.variantsMode === true && Array.isArray(session.document?.variants)
        ? session.document.variants.map((variant) => ({
            id: variant.id,
            name: variant.name || '',
            totalTTC: Number(variant.totalTTC || 0),
            requiresReducedVatAck: variant?.signatureAnchors?.reducedVatRequired === true,
            panelSelections: Array.isArray(variant.panelSelections) ? variant.panelSelections : [],
          }))
        : [],
    selectedVariantId: session.signature?.selectedVariantId || null,
    selectedVariantName: session.signature?.selectedVariantName || null,
    // Portes à panneau décoratif : sélections à effectuer + choix déjà enregistrés.
    panelSelections: Array.isArray(session.panelSelections) ? session.panelSelections : [],
    panelChoices: session.signature?.panelChoices || null,
    // Pièces jointes supplémentaires de l'envoi (téléchargeables par le client).
    attachments: (session.document?.extraAttachments || []).map((entry, index) => ({
      index,
      filename: entry.filename || `piece-jointe-${index + 1}`,
      size: Number(entry.size || 0),
      contentType: entry.contentType || '',
      url: buildSignatureAttachmentHref(session.id, index),
    })),
    originalDocumentUrl: buildSignatureDocumentHref(session.id, 'original'),
    signedDocumentUrl: session.document?.signedPdfPath
      ? buildSignatureDocumentHref(session.id, 'signed')
      : null,
    signingUrl: buildAbsoluteUrl(buildSignaturePageHref(session.id)),
  };
};

const loadSessionContext = async (sessionId) => {
  ensureServerConfig();
  const db = getFirebaseAdminDb();
  const sessionRef = readSessionDocumentRef(db, sessionId);
  const sessionSnapshot = await sessionRef.get();

  if (!sessionSnapshot.exists) {
    throw createHttpError('Lien de signature introuvable.', 404);
  }

  let session = {
    id: sessionSnapshot.id,
    ...sessionSnapshot.data(),
  };

  // Fallback pour les anciennes sessions sans userId/quoteId
  // On essaie de récupérer ces infos depuis le document de signature lui-même
  // ou depuis une recherche dans la collection des quotes
  if (!session.userId || !session.quoteId) {
    console.warn('Session missing userId/quoteId, attempting recovery:', {
      sessionId: session.id,
      hasUserId: !!session.userId,
      hasQuoteId: !!session.quoteId,
    });

    // Essayer de trouver l'utilisateur et le devis via la quote number si disponible
    if (session.quote?.number) {
      // Chercher dans les quotes existantes
      const quotesSnapshot = await db
        .collectionGroup('quotes')
        .where('quoteNumber', '==', session.quote.number)
        .limit(1)
        .get();

      if (!quotesSnapshot.empty) {
        const quoteDoc = quotesSnapshot.docs[0];
        const userId = quoteDoc.ref.parent.parent.id; // Récupérer l'ID utilisateur du parent

        session = {
          ...session,
          userId,
          quoteId: quoteDoc.id,
        };

        console.info('Session recovered:', { sessionId: session.id, userId, quoteId: quoteDoc.id });
      }
    }

    // Si toujours pas d'userId/quoteId, erreur
    if (!session.userId || !session.quoteId) {
      console.error('Session cannot be recovered:', {
        sessionId: session.id,
        quoteNumber: session.quote?.number,
      });
      throw createHttpError(
        'Les données de session sont incomplètes et ne peuvent pas être récupérées. Veuillez renvoyer le devis.',
        400
      );
    }
  }

  try {
    const quoteRef = readQuoteDocumentRef(db, session.userId, session.quoteId);
    const quoteSnapshot = await quoteRef.get();
    const quoteData = quoteSnapshot.exists ? quoteSnapshot.data() : null;
    const isActive = Boolean(quoteData?.signatureWorkflow?.sessionId === session.id);

    return {
      db,
      session,
      sessionRef,
      quoteRef,
      quoteData,
      isActive,
    };
  } catch (error) {
    console.error('Error loading quote context:', {
      sessionId: session.id,
      userId: session.userId,
      quoteId: session.quoteId,
      error: error?.message,
      stack: error?.stack,
    });
    throw error;
  }
};

const maybeExpireSession = async (context) => {
  const expiresAt = coerceDate(context.session?.expiresAt);
  const status = normalizeQuoteSignatureStatus(context.session?.status);

  if (!expiresAt || !['sent', 'viewed'].includes(status) || expiresAt.getTime() > Date.now()) {
    return context;
  }

  const now = new Date();
  const nextSession = {
    ...context.session,
    status: 'expired',
    expiredAt: now,
    updatedAt: now,
  };

  await persistSession(nextSession);

  if (context.isActive) {
    await persistQuoteWorkflow(context.quoteRef, nextSession, {
      status: 'expired',
      updatedAt: now,
    });
  }

  return {
    ...context,
    session: nextSession,
  };
};

const markSessionViewed = async (context) => {
  const status = normalizeQuoteSignatureStatus(context.session?.status);
  if (!context.isActive || context.session?.deliveryMode !== 'signature' || status !== 'sent') {
    return context;
  }

  const now = new Date();
  const nextSession = {
    ...context.session,
    status: 'viewed',
    viewedAt: now,
    updatedAt: now,
  };

  await persistSession(nextSession);
  await persistQuoteWorkflow(context.quoteRef, nextSession, {
    status: 'viewed',
    updatedAt: now,
  });
  await notifyPartnerOfEvent({ session: nextSession, event: 'viewed' });

  return {
    ...context,
    session: nextSession,
  };
};

const assertSessionCanBeSigned = (context) => {
  if (!context.isActive) {
    throw createHttpError("Ce lien de signature n'est plus actif.", 409);
  }

  if (context.session.deliveryMode !== 'signature') {
    throw createHttpError("Ce devis n'est pas disponible pour signature.", 409);
  }

  const status = normalizeQuoteSignatureStatus(context.session.status);
  if (status === 'signed') {
    throw createHttpError('Ce devis est déjà signé.', 409);
  }
  if (status === 'refused') {
    throw createHttpError('Ce devis a déjà été refusé.', 409);
  }
  if (status === 'expired') {
    throw createHttpError('Le lien de signature a expiré.', 410);
  }
};

const buildSignedPdfFilename = (originalFilename) => {
  const sanitized = normalizeFilename(originalFilename, 'devis.pdf');
  return sanitized.replace(/\.pdf$/i, '') + '-SIGNE.pdf';
};

const PANEL_IMAGE_NAME_RE = /^[A-Za-z0-9_-]+\.(jpe?g|png)$/i;

// Récupère le visuel pleine résolution d'un panneau. On lit d'ABORD le fichier sur le
// disque (public/selecteur-panneaux) : fiable en local et indépendant du réseau ; à
// défaut on tente une récupération HTTP (asset servi en statique). Tolérant : renvoie
// null en cas d'échec (le PDF affichera « visuel indisponible » sans bloquer la signature).
const fetchPanelImage = async (imageFile) => {
  if (!imageFile || !PANEL_IMAGE_NAME_RE.test(imageFile)) return null;
  const isPng = /\.png$/i.test(imageFile);

  try {
    const filePath = path.join(process.cwd(), 'public', 'selecteur-panneaux', imageFile);
    const buffer = await readFile(filePath);
    if (buffer?.length) return { buffer, isPng };
  } catch {
    // Fichier indisponible sur le disque (ex. dossier non tracé en prod) -> repli réseau.
  }

  try {
    const response = await fetch(buildAbsoluteUrl(`/selecteur-panneaux/${imageFile}`));
    if (!response.ok) return null;
    const arrayBuffer = await response.arrayBuffer();
    return { buffer: Buffer.from(arrayBuffer), isPng };
  } catch {
    return null;
  }
};

// Page « Vos panneaux décoratifs sélectionnés » ajoutée au PDF signé : pour chaque porte,
// le visuel du panneau retenu + ses caractéristiques (panneau, couleur, croisillons,
// éventuel supplément). Permet au client de retrouver son choix sans rouvrir le catalogue.
const drawPanelVisualsPage = async (pdfDocument, regularFont, { entries, quoteNumber, signedAt }) => {
  if (!Array.isArray(entries) || entries.length === 0) return;
  const boldFont = await pdfDocument.embedFont(StandardFonts.HelveticaBold);
  const base = pdfDocument.getPage(0).getSize();
  const margin = 46;
  const contentW = base.width - margin * 2;
  const ink = rgb(0.06, 0.09, 0.16); // slate-900
  const muted = rgb(0.42, 0.45, 0.52); // slate-500
  const brand = rgb(0.976, 0.451, 0.086); // orange-500 (#f97316)
  const border = rgb(0.886, 0.91, 0.941); // slate-200
  const supplementColor = rgb(0.7, 0.33, 0.04);
  const imgBoxW = 150;
  const imgBoxH = 185;
  const lineH = 15;
  let page = pdfDocument.addPage([base.width, base.height]);
  let y = base.height - margin;

  // En-tête : titre adapté (singulier / pluriel) + filet orange + sous-titre.
  const heading =
    entries.length > 1
      ? 'Vos panneaux décoratifs sélectionnés'
      : 'Votre panneau décoratif sélectionné';
  page.drawText(toPdfSafeText(heading), { x: margin, y: y - 15, size: 16, font: boldFont, color: ink });
  page.drawRectangle({ x: margin, y: y - 24, width: 48, height: 3, color: brand });
  page.drawText(
    toPdfSafeText(`Devis ${quoteNumber || ''} - signé le ${formatDateLabel(signedAt)}`.trim()),
    { x: margin, y: y - 38, size: 9, font: regularFont, color: muted }
  );
  y -= 56;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    // Détail affiché SOUS le visuel (la photo ne reflète pas toujours la couleur des
    // croisillons) : panneau (gamme + numéro), couleur, croisillons, supplément éventuel.
    const captionLines = [{ text: `Panneau : ${entry.panelLabel || ''}`, font: boldFont, color: ink }];
    if (entry.couleur) captionLines.push({ text: `Couleur : ${entry.couleur}`, font: regularFont, color: ink });
    if (entry.croisillon) captionLines.push({ text: `Croisillons : ${entry.croisillon}`, font: regularFont, color: ink });
    if (entry.supplementText) {
      captionLines.push({ text: `Supplément : ${entry.supplementText}`, font: boldFont, color: supplementColor });
    }

    const blockHeight = 22 + imgBoxH + 16 + captionLines.length * lineH + 24;
    if (y - blockHeight < margin) {
      page = pdfDocument.addPage([base.width, base.height]);
      y = base.height - margin;
    }

    // Intitulé de la porte (repère) avec une petite barre d'accent orange.
    page.drawRectangle({ x: margin, y: y - 13, width: 3.5, height: 13, color: brand });
    page.drawText(toPdfSafeText(entry.door || 'Porte'), {
      x: margin + 10,
      y: y - 12,
      size: 12,
      font: boldFont,
      color: ink,
    });
    const imgTop = y - 22;

    // Visuel récupéré (encadré), ou cadre « indisponible ».
    let embedded = null;
    if (entry.imageBuffer) {
      try {
        embedded = entry.imageIsPng
          ? await pdfDocument.embedPng(entry.imageBuffer)
          : await pdfDocument.embedJpg(entry.imageBuffer);
      } catch {
        embedded = null;
      }
    }
    let drawnHeight = imgBoxH;
    if (embedded) {
      const scale = Math.min(imgBoxW / embedded.width, imgBoxH / embedded.height);
      const w = embedded.width * scale;
      const h = embedded.height * scale;
      drawnHeight = h;
      // Cadre : rectangle gris légèrement plus grand, puis le visuel par-dessus (= bordure 1pt).
      page.drawRectangle({ x: margin - 1, y: imgTop - h - 1, width: w + 2, height: h + 2, color: border });
      page.drawImage(embedded, { x: margin, y: imgTop - h, width: w, height: h });
    } else {
      page.drawRectangle({
        x: margin,
        y: imgTop - imgBoxH,
        width: imgBoxW,
        height: imgBoxH,
        color: rgb(0.97, 0.98, 0.99),
        borderColor: border,
        borderWidth: 1,
      });
      page.drawText(toPdfSafeText('Visuel indisponible'), {
        x: margin + 14,
        y: imgTop - imgBoxH / 2,
        size: 9,
        font: regularFont,
        color: muted,
      });
    }

    // Détail sous le visuel.
    let cy = imgTop - drawnHeight - 16;
    captionLines.forEach((line) => {
      page.drawText(toPdfSafeText(line.text), {
        x: margin,
        y: cy,
        size: 10.5,
        font: line.font,
        color: line.color,
      });
      cy -= lineH;
    });

    // Filet de séparation entre deux panneaux.
    y = cy - 8;
    if (index < entries.length - 1) {
      page.drawRectangle({ x: margin, y, width: contentW, height: 0.6, color: border });
      y -= 18;
    }
  }
};

/**
 * ─────────────────────────────────────────────────────────────────────────
 * ATTENTION — bug récurrent déjà corrigé deux fois : un élément rattaché à un
 * repère (`signatureAnchors.xxx`) dessiné sur la mauvaise page. Un devis
 * répartit son contenu sur un nombre de pages VARIABLE (nombre de lignes,
 * échéancier, CGV) : la case de certification TVA réduite, un tampon de
 * panneau, ou tout futur repère peuvent très bien vivre sur une page
 * DIFFÉRENTE de celle du bloc « Bon pour accord ».
 *
 * `signaturePage`/`signaturePageHeight` ci-dessous ne concernent QUE ce
 * bloc « Bon pour accord » (mention, date, cadre de signature) : ils
 * partagent tous le même `signatureAnchors.pageNumber` car ils sont capturés
 * ensemble dans `drawSignatureSection` (lib/pdf-generator.js). Pour TOUT
 * AUTRE repère, ne jamais réutiliser `signaturePage` directement — passer
 * par `drawAtAnchor` (lib/pdf-signature-anchors.mjs), qui résout la page
 * PROPRE au repère et rend l'erreur impossible plutôt que de compter sur la
 * vigilance de qui relit ce fichier.
 * ─────────────────────────────────────────────────────────────────────────
 */
const applySignatureToPdf = async ({
  originalPdfBuffer,
  signatureDataUrl,
  signatureAnchors,
  signedAt,
  signerName,
  acceptReducedVat,
  panelStampEntries = [],
  quoteNumber = '',
}) => {
  if (!signatureAnchors?.signatureBox || !Number.isFinite(Number(signatureAnchors.pageNumber))) {
    throw createHttpError('Les reperes de signature du devis sont indisponibles.', 500);
  }

  const pdfDocument = await PDFDocument.load(originalPdfBuffer);
  const signatureImage = parseDataUrl(signatureDataUrl);
  const embeddedImage =
    signatureImage.contentType === 'image/jpeg' || signatureImage.contentType === 'image/jpg'
      ? await pdfDocument.embedJpg(signatureImage.buffer)
      : await pdfDocument.embedPng(signatureImage.buffer);
  const regularFont = await pdfDocument.embedFont(StandardFonts.Helvetica);
  const italicFont = await pdfDocument.embedFont(StandardFonts.HelveticaOblique);

  // Page du bloc « Bon pour accord » UNIQUEMENT — voir l'avertissement ci-dessus.
  const pageIndex = Math.max(0, Number(signatureAnchors.pageNumber) - 1);
  const signaturePage = pdfDocument.getPage(pageIndex);
  const signaturePageHeight = signaturePage.getHeight();

  signaturePage.drawText('Lu et approuve, bon pour accord', {
    x: toPdfPoints(signatureAnchors.agreementMention?.x || 0),
    y: topMmToPdfY(signaturePageHeight, signatureAnchors.agreementMention?.y || 0),
    size: 11,
    font: italicFont,
    color: rgb(0.1, 0.13, 0.2),
  });

  signaturePage.drawText(formatDateLabel(signedAt), {
    x: toPdfPoints(signatureAnchors.dateLine?.valueX || 0),
    y: topMmToPdfY(signaturePageHeight, signatureAnchors.dateLine?.valueY || 0),
    size: 10,
    font: italicFont,
    color: rgb(0.1, 0.13, 0.2),
  });

  const signatureBox = signatureAnchors.signatureBox;
  const innerPadding = Number(signatureBox.padding || 4);
  const signatureAreaTop = Number(signatureBox.y || 0) + 10;
  const signatureAreaLeft = Number(signatureBox.x || 0) + innerPadding;
  const signatureAreaWidth = Math.max(8, Number(signatureBox.width || 0) - innerPadding * 2);
  const signatureAreaHeight = Math.max(8, Number(signatureBox.height || 0) - 15);

  const scaledImage = embeddedImage.scale(1);
  const ratio = scaledImage.width / scaledImage.height || 1;
  let imageWidth = toPdfPoints(signatureAreaWidth);
  let imageHeight = imageWidth / ratio;
  const maxHeight = toPdfPoints(signatureAreaHeight);

  if (imageHeight > maxHeight) {
    imageHeight = maxHeight;
    imageWidth = imageHeight * ratio;
  }

  const imageX =
    toPdfPoints(signatureAreaLeft) + (toPdfPoints(signatureAreaWidth) - imageWidth) / 2;
  const imageY =
    signaturePageHeight -
    toPdfPoints(signatureAreaTop + signatureAreaHeight) +
    (toPdfPoints(signatureAreaHeight) - imageHeight) / 2;

  signaturePage.drawImage(embeddedImage, {
    x: imageX,
    y: imageY,
    width: imageWidth,
    height: imageHeight,
  });

  if (signerName) {
    signaturePage.drawText(String(signerName).trim(), {
      x: toPdfPoints(Number(signatureBox.x || 0) + innerPadding),
      y:
        signaturePageHeight -
        toPdfPoints(Number(signatureBox.y || 0) + Number(signatureBox.height || 0) - 3),
      size: 8,
      font: regularFont,
      color: rgb(0.2, 0.23, 0.3),
    });
  }

  // La case à cocher TVA réduite peut se trouver sur une AUTRE page que la
  // zone de signature (échéancier ou CGV plus longs selon le devis) : on
  // passe TOUJOURS par drawAtAnchor, qui résout et dessine sur SA page —
  // jamais sur `signaturePage` (voir l'avertissement en tête de fonction).
  if (acceptReducedVat && signatureAnchors.reducedVatCheckbox) {
    const checkbox = signatureAnchors.reducedVatCheckbox;
    drawAtAnchor(pdfDocument, checkbox, signaturePage, (checkboxPage, checkboxPageHeight) => {
      const segments = buildCheckmarkSegments(checkboxPageHeight, checkbox);
      segments.forEach((segment) => {
        checkboxPage.drawLine({ ...segment, thickness: 1.2, color: rgb(0.1, 0.13, 0.2) });
      });
    });
  }

  // Tampon des panneaux décoratifs choisis :
  //  1) tampon « collé à la ligne » à la position mémorisée (si repère dispo) ;
  //  2) page récapitulative AVEC VISUELS (image + caractéristiques) — le client garde
  //     ainsi une trace de chaque panneau choisi sans rouvrir le catalogue.
  // Isolé dans un try/catch : un souci de tampon ne doit JAMAIS empêcher la signature
  // (les choix restent enregistrés en base).
  if (Array.isArray(panelStampEntries) && panelStampEntries.length > 0) {
    try {
      const lineAnchors = Array.isArray(signatureAnchors.panelLineAnchors)
        ? signatureAnchors.panelLineAnchors
        : [];
      const anchorByLine = new Map(
        lineAnchors.filter((anchor) => anchor && anchor.lineId).map((anchor) => [anchor.lineId, anchor])
      );
      const inkColor = rgb(0.1, 0.13, 0.2);

      // 1) Tampon inline, à la position exacte de la ligne porte. Repère par
      // ligne : chacun porte SON pageNumber (l'échéancier/les CGV peuvent
      // pousser des lignes sur des pages différentes) — drawAtAnchor est le
      // seul point de résolution, pas de fallback ici (pas de page "à
      // défaut" sensée pour un tampon de ligne : on omet plutôt que risquer
      // le mauvais endroit).
      panelStampEntries.forEach((entry) => {
        const anchor = anchorByLine.get(entry.lineId);
        drawAtAnchor(pdfDocument, anchor, null, (target, targetHeight) => {
          const size = Math.max(6, Number(anchor.fontSizePt) || 7.8);
          const maxWidth = toPdfPoints(
            Number(anchor.maskWidthMm) || Number(anchor.maxWidthMm) || 60
          );
          const xPt = toPdfPoints(Number(anchor.xMm) || 0);
          const baselinePt = topMmToPdfY(targetHeight, Number(anchor.yMm) || 0);
          // Masque blanc sur la mention « au choix sur catalogue » avant d'écrire le choix.
          target.drawRectangle({
            x: xPt - 1,
            y: baselinePt - size * 0.3,
            width: maxWidth + 2,
            height: size * 1.2,
            color: rgb(1, 1, 1),
          });
          let text = toPdfSafeText(entry.inlineValue);
          while (text.length > 4 && regularFont.widthOfTextAtSize(text, size) > maxWidth) {
            text = text.slice(0, -1);
          }
          target.drawText(text, {
            x: xPt,
            y: baselinePt,
            size,
            font: regularFont,
            color: inkColor,
          });
        });
      });

      // 2) Page récapitulative avec visuels des panneaux choisis.
      await drawPanelVisualsPage(pdfDocument, regularFont, {
        entries: panelStampEntries,
        quoteNumber,
        signedAt,
      });
    } catch (panelError) {
      console.error('[applySignatureToPdf] Tampon panneaux non appliqué', {
        message: panelError?.message,
      });
    }
  }

  return Buffer.from(await pdfDocument.save());
};

export const createAndSendQuoteDelivery = async ({
  userId,
  quoteId,
  deliveryMode,
  pdfBase64,
  pdfUploadId,
  pdfInfo,
  variants,
  sentVariantId = '',
  customSubject = '',
  customMessage = '',
  extraAttachments = [],
  recipients = [],
  // Devis de partenaire : le devis vit chez le propriétaire SARANGE (`userId`)
  // mais le PDF a été téléversé par le compte du partenaire, dans SA zone de
  // transit (`stagingUserId`). `partner` ({id, name, email}) est conservé
  // avec la session pour tous ses e-mails (voir sendMail).
  stagingUserId = userId,
  partner = null,
}) => {
  console.info('[createAndSendQuoteDelivery] Starting', {
    userId,
    quoteId,
    deliveryMode,
    hasPdfBase64: !!pdfBase64,
    pdfUploadId: pdfUploadId || null,
    pdfInfoKeys: pdfInfo ? Object.keys(pdfInfo) : null,
    variantsCount: Array.isArray(variants) ? variants.length : null,
  });

  ensureServerConfig({
    requireEmail: true,
    requirePublicUrl: deliveryMode === 'signature',
  });

  if (!['email', 'signature'].includes(deliveryMode)) {
    throw createHttpError('Mode d envoi invalide.', 400);
  }

  const db = getFirebaseAdminDb();
  const quoteRef = readQuoteDocumentRef(db, userId, quoteId);
  const quoteSnapshot = await quoteRef.get();

  if (!quoteSnapshot.exists) {
    console.error('[createAndSendQuoteDelivery] Quote not found', { userId, quoteId });
    throw createHttpError('Devis introuvable.', 404);
  }

  const quoteData = quoteSnapshot.data();
  console.info('[createAndSendQuoteDelivery] Loaded quote', {
    quoteId,
    quoteDataKeys: Object.keys(quoteData || {}),
    hasTitle: !!quoteData?.title,
    hasQuoteNumber: !!quoteData?.quoteNumber,
    hasClientData: !!quoteData?.payload?.clientData,
  });
  const existingSessionId = normalizeEnv(quoteData?.signatureWorkflow?.sessionId);
  const existingStatus = normalizeQuoteSignatureStatus(
    quoteData?.signatureWorkflow?.status || quoteData?.status
  );

  if (existingStatus === 'signed' && quoteData?.signatureWorkflow?.needsResend !== true) {
    throw createHttpError('Ce devis est déjà signé. Modifiez-le avant de le renvoyer.', 409);
  }

  // Garde serveur : aucun envoi (et donc aucune signature) tant que le type de
  // client n'a pas été EXPLICITEMENT choisi — jamais déduit du SIRET, du nom
  // ou de l'adresse. Les CGV du PDF en dépendent.
  if (!isKnownClientType(quoteData?.payload?.clientData?.clientType)) {
    throw createHttpError(
      'Type de client à confirmer : choisissez Particulier ou Professionnel sur le devis avant son envoi.',
      400
    );
  }

  // Régime fiscal : un devis en autoliquidation BTP ne part pas sans l'identité
  // fiscale complète du donneur d'ordre, et un taux 0 % hors sous-traitance est
  // refusé — mêmes règles que le récapitulatif, appliquées côté serveur.
  const quoteClientData = quoteData?.payload?.clientData;
  const validatedVariants =
    quoteData?.payload?.variantsMode === true && Array.isArray(quoteData?.payload?.variants)
      ? quoteData.payload.variants
      : [{ cartItems: quoteData?.payload?.cartItems, tvaRate: quoteData?.payload?.tvaRate }];

  validatedVariants.forEach((variant) => {
    const taxValidation = getTaxRegimeValidation({
      clientType: quoteClientData?.clientType,
      tvaRate: variant?.tvaRate,
      cartItems: variant?.cartItems,
      clientData: quoteClientData,
    });

    if (!taxValidation.isValid) {
      throw createHttpError(taxValidation.errors[0], 400);
    }
  });

  const sessionId = existingSessionId || buildSessionId();
  const sessionRef = readSessionDocumentRef(db, sessionId);
  const existingSessionSnapshot = await sessionRef.get();
  const existingSession = existingSessionSnapshot.exists
    ? { id: existingSessionSnapshot.id, ...existingSessionSnapshot.data() }
    : null;

  // Deux canaux d'arrivée du PDF : `pdfUploadId` (téléversé en morceaux, seul
  // canal viable pour les devis lourds/multi-variantes) ou `pdfBase64` inline
  // (conservé pour les clients dont le JS en cache date d'avant ce mécanisme).
  const usedUploadIds = [];
  let pdfBuffer;
  if (normalizeEnv(pdfUploadId)) {
    pdfBuffer = await readStagedQuoteDeliveryPdf(stagingUserId, pdfUploadId);
    usedUploadIds.push(pdfUploadId);
  } else {
    pdfBuffer = parsePdfBuffer(pdfBase64);
  }
  const now = new Date();
  const originalFilename = normalizeFilename(
    pdfInfo?.filename || existingSession?.document?.originalFilename || 'devis.pdf'
  );
  const originalPdfPath = buildStoragePath(sessionId, 'original', originalFilename);

  await uploadPdfBuffer(originalPdfPath, pdfBuffer);

  // Variantes (option A) : on stocke le PDF mono signable de CHAQUE variante,
  // avec ses repères de signature. Le PDF "original" reste le comparatif (vue client).
  let documentVariants = null;
  if (Array.isArray(variants) && variants.length > 1) {
    documentVariants = [];
    for (let index = 0; index < variants.length; index += 1) {
      const variant = variants[index];
      let variantBuffer;
      if (normalizeEnv(variant?.pdfUploadId)) {
        variantBuffer = await readStagedQuoteDeliveryPdf(stagingUserId, variant.pdfUploadId);
        usedUploadIds.push(variant.pdfUploadId);
      } else {
        variantBuffer = parsePdfBuffer(variant?.pdfBase64);
      }
      const variantFilename = normalizeFilename(variant?.filename || `variante-${index + 1}.pdf`);
      const variantPath = buildStoragePath(
        sessionId,
        `variant-${normalizeFilename(String(variant?.id || index + 1))}`,
        variantFilename
      );
      await uploadPdfBuffer(variantPath, variantBuffer);
      documentVariants.push({
        id: normalizeEnv(variant?.id) || `var-${index + 1}`,
        name: normalizeEnv(variant?.name) || `Variante ${index + 1}`,
        totalTTC: Number(variant?.totalTTC || 0),
        totalHT: Number(variant?.totalHT || 0),
        tvaRate: Number(variant?.tvaRate || 0),
        // Réglages d'échéancier + présence de pose : nécessaires pour recalculer
        // l'acompte exact de la variante choisie au moment de la signature.
        quoteSettings: normalizeQuoteSettings(variant?.quoteSettings || {}),
        // Échéancier complet de la variante, tel qu'affiché sur son PDF.
        paymentMilestones: sanitizePaymentMilestones(variant?.paymentMilestones),
        hasMeasurementVisit: variant?.hasMeasurementVisit === true,
        // Portes à panneau décoratif PROPRES à cette variante (couleurs spécifiques) :
        // le client les configure avec la bonne couleur selon la variante choisie.
        panelSelections: Array.isArray(variant?.panelSelections) ? variant.panelSelections : [],
        pdfPath: variantPath,
        filename: variantFilename,
        signatureAnchors: variant?.signatureAnchors || null,
      });
    }
  }

  // Pièces jointes supplémentaires (PDF, JPG, PNG) : type vérifié sur les
  // octets, limites de nombre et de poids, conservées avec la session pour
  // les relances et la page de signature.
  const requestedAttachments = Array.isArray(extraAttachments) ? extraAttachments : [];
  if (requestedAttachments.length > ATTACHMENT_LIMITS.maxFiles) {
    throw createHttpError(`Au plus ${ATTACHMENT_LIMITS.maxFiles} pièces jointes par envoi.`, 400);
  }
  const storedAttachments = [];
  const attachmentPayloads = [];
  let attachmentsBytes = pdfBuffer.length;
  for (const [index, entry] of requestedAttachments.entries()) {
    const label = normalizeEnv(entry?.filename) || `n°${index + 1}`;
    const buffer = await readStagedQuoteDeliveryFile(stagingUserId, entry?.uploadId, { requirePdf: false });
    usedUploadIds.push(entry.uploadId);
    const contentType = detectAttachmentType(buffer);
    if (!contentType) {
      throw createHttpError(`La pièce jointe « ${label} » n'est ni un PDF ni une image JPG/PNG.`, 400);
    }
    if (buffer.length > ATTACHMENT_LIMITS.maxFileBytes) {
      throw createHttpError(`La pièce jointe « ${label} » dépasse 8 Mo.`, 413);
    }
    attachmentsBytes += buffer.length;
    if (attachmentsBytes > ATTACHMENT_LIMITS.maxTotalBytes) {
      throw createHttpError('Devis compris, les pièces jointes dépassent 15 Mo au total.', 413);
    }
    const filename = normalizeAttachmentFilename(entry?.filename, contentType);
    const storagePath = `${STORAGE_ROOT}/${sessionId}/attachment-${index + 1}/${normalizeFilename(
      filename,
      `piece-jointe-${index + 1}`
    )}`;
    await uploadPdfBuffer(storagePath, buffer, contentType);
    storedAttachments.push({ filename, path: storagePath, size: buffer.length, contentType });
    attachmentPayloads.push({ filename, content: buffer, contentType });
  }

  const sessionPayload = applyCustomEmailTexts(
    buildSessionPayload({
      existingSession,
      sessionId,
      userId,
      quoteId,
      deliveryMode,
      quoteData,
      pdfInfo,
      originalPdfPath,
      originalFilename,
      variants: documentVariants,
      sentVariantId,
      extraAttachments: storedAttachments,
      customSubject,
      customMessage,
      now,
    }),
    { customSubject, customMessage }
  );
  // Conseiller partenaire : celui de l'envoi, sinon celui d'un envoi précédent
  // du même devis (un renvoi depuis le bureau garde le conseiller du client).
  sessionPayload.partner = getSessionPartner({ partner }) || getSessionPartner(existingSession) || null;

  // Destinataires saisis dans la fenêtre de vérification : le premier devient
  // le client de la session, les autres reçoivent les mêmes e-mails.
  const recipientList = parseRecipientEmails(recipients);
  if (recipientList.length) {
    const recipientProblem = validateRecipientEmails(recipientList);
    if (recipientProblem) {
      throw createHttpError(recipientProblem, 400);
    }
    sessionPayload.recipient = {
      ...sessionPayload.recipient,
      email: recipientList[0],
      additionalEmails: recipientList.slice(1),
    };
  }

  if (!sessionPayload.recipient.email) {
    throw createHttpError("Aucune adresse email client n'est renseignée sur ce devis.", 400);
  }

  await persistSession(sessionPayload);

  try {
    const deliveryInfo = await sendMail({
      session: sessionPayload,
      to: getRecipientEmails(sessionPayload),
      subject: buildDeliveryEmailSubject(sessionPayload),
      html: buildDeliveryEmailHtml({ session: sessionPayload }),
      attachments: [
        {
          filename: sessionPayload.document.originalFilename,
          content: pdfBuffer,
          contentType: PDF_CONTENT_TYPE,
        },
        ...attachmentPayloads,
      ],
    });

    const sentSession = {
      ...sessionPayload,
      status: 'sent',
      sentAt: now,
      updatedAt: now,
      emailMessageId: deliveryInfo?.messageId || null,
    };

    await persistSession(sentSession);
    await persistQuoteWorkflow(quoteRef, sentSession, {
      status: 'sent',
      needsResend: false,
      updatedAt: now,
    });

    await cleanupStagedQuoteDeliveryUploads(stagingUserId, usedUploadIds);

    return {
      ok: true,
      session: toPublicSessionResponse(sentSession),
    };
  } catch (error) {
    const failedSession = {
      ...sessionPayload,
      status: 'draft',
      updatedAt: now,
      lastError: error.message || 'Envoi impossible.',
    };

    await persistSession(failedSession);
    await persistQuoteWorkflow(quoteRef, failedSession, {
      status: 'draft',
      needsResend: true,
      updatedAt: now,
      lastError: failedSession.lastError,
    });

    throw createHttpError(
      error.message || 'Envoi impossible. Vérifiez la configuration email.',
      502
    );
  }
};

/* ─── Aperçus AVANT envoi (vérification par l'utilisateur) ───────────────── */
// Mêmes contrôles, mêmes gabarits et même destinataire que l'envoi réel, mais
// rien n'est enregistré ni envoyé : la modale de confirmation affiche
// exactement ce qui partira.

const PREVIEW_SESSION_ID = 'apercu';
const PREVIEW_LINK_PLACEHOLDER = '[lien de signature personnel, créé à l’envoi]';

const buildPreviewDocumentVariants = (variants) =>
  Array.isArray(variants) && variants.length > 1
    ? variants.map((variant, index) => ({
        id: normalizeEnv(variant?.id) || `var-${index + 1}`,
        name: normalizeEnv(variant?.name) || `Variante ${index + 1}`,
        totalTTC: Number(variant?.totalTTC || 0),
        totalHT: Number(variant?.totalHT || 0),
        tvaRate: Number(variant?.tvaRate || 0),
        quoteSettings: normalizeQuoteSettings(variant?.quoteSettings || {}),
        paymentMilestones: sanitizePaymentMilestones(variant?.paymentMilestones),
        hasMeasurementVisit: variant?.hasMeasurementVisit === true,
        panelSelections: Array.isArray(variant?.panelSelections) ? variant.panelSelections : [],
        pdfPath: null,
        filename: normalizeFilename(variant?.filename || `variante-${index + 1}.pdf`),
        signatureAnchors: variant?.signatureAnchors || null,
      }))
    : null;

export const previewQuoteDelivery = async ({
  userId,
  quoteId,
  deliveryMode,
  pdfInfo,
  variants,
  customSubject = '',
  customMessage = '',
  extraAttachments = [],
  recipients = [],
}) => {
  ensureServerConfig({
    requireEmail: true,
    requirePublicUrl: deliveryMode === 'signature',
  });

  if (!['email', 'signature'].includes(deliveryMode)) {
    throw createHttpError('Mode d envoi invalide.', 400);
  }

  const db = getFirebaseAdminDb();
  const quoteSnapshot = await readQuoteDocumentRef(db, userId, quoteId).get();
  if (!quoteSnapshot.exists) {
    throw createHttpError('Devis introuvable.', 404);
  }
  const quoteData = quoteSnapshot.data();

  const existingSessionId = normalizeEnv(quoteData?.signatureWorkflow?.sessionId);
  const existingStatus = normalizeQuoteSignatureStatus(
    quoteData?.signatureWorkflow?.status || quoteData?.status
  );
  if (existingStatus === 'signed' && quoteData?.signatureWorkflow?.needsResend !== true) {
    throw createHttpError('Ce devis est déjà signé. Modifiez-le avant de le renvoyer.', 409);
  }
  if (!isKnownClientType(quoteData?.payload?.clientData?.clientType)) {
    throw createHttpError(
      'Type de client à confirmer : choisissez Particulier ou Professionnel sur le devis avant son envoi.',
      400
    );
  }

  const quoteClientData = quoteData?.payload?.clientData;
  const validatedVariants =
    quoteData?.payload?.variantsMode === true && Array.isArray(quoteData?.payload?.variants)
      ? quoteData.payload.variants
      : [{ cartItems: quoteData?.payload?.cartItems, tvaRate: quoteData?.payload?.tvaRate }];
  validatedVariants.forEach((variant) => {
    const taxValidation = getTaxRegimeValidation({
      clientType: quoteClientData?.clientType,
      tvaRate: variant?.tvaRate,
      cartItems: variant?.cartItems,
      clientData: quoteClientData,
    });
    if (!taxValidation.isValid) {
      throw createHttpError(taxValidation.errors[0], 400);
    }
  });

  let existingSession = null;
  if (existingSessionId) {
    const existingSnapshot = await readSessionDocumentRef(db, existingSessionId).get();
    existingSession = existingSnapshot.exists
      ? { id: existingSnapshot.id, ...existingSnapshot.data() }
      : null;
  }

  const isNewSession = !existingSession;
  const now = new Date();
  const originalFilename = normalizeFilename(
    pdfInfo?.filename || existingSession?.document?.originalFilename || 'devis.pdf'
  );
  const session = applyCustomEmailTexts(
    buildSessionPayload({
      existingSession,
      sessionId: existingSession?.id || PREVIEW_SESSION_ID,
      userId,
      quoteId,
      deliveryMode,
      quoteData,
      pdfInfo,
      originalPdfPath: existingSession?.document?.originalPdfPath || null,
      originalFilename,
      variants: buildPreviewDocumentVariants(variants),
      extraAttachments: [],
      now,
    }),
    { customSubject, customMessage }
  );

  const recipientList = parseRecipientEmails(recipients);
  if (!session.recipient.email && !recipientList.length) {
    throw createHttpError("Aucune adresse email client n'est renseignée sur ce devis.", 400);
  }

  const link = buildSignatureLink(session);
  const defaultMessage = buildDefaultDeliveryMessage(session);
  let text = htmlToPlainText(buildDeliveryEmailHtml({ session }));
  // Même mail avec un repère à la place du message : la fenêtre de
  // vérification y insère le texte saisi au fil de la frappe.
  let textTemplate = htmlToPlainText(
    buildDeliveryEmailHtml({ session: { ...session, customMessage: CUSTOM_MESSAGE_PLACEHOLDER } })
  );
  if (isNewSession && link) {
    text = text.split(link).join(PREVIEW_LINK_PLACEHOLDER);
    textTemplate = textTemplate.split(link).join(PREVIEW_LINK_PLACEHOLDER);
  }

  return {
    kind: 'quote-delivery',
    deliveryMode,
    to: recipientList.length ? formatRecipientEmails(recipientList) : session.recipient.email,
    recipientName: session.recipient.fullName || '',
    subject: buildDeliveryEmailSubject(session),
    defaultSubject: buildDefaultDeliveryEmailSubject(session),
    defaultMessage,
    message: session.customMessage || defaultMessage,
    text,
    textTemplate,
    attachments: [
      { filename: originalFilename },
      ...(Array.isArray(extraAttachments) ? extraAttachments : []).map((entry) => ({
        filename: normalizeEnv(entry?.filename) || 'piece-jointe',
        size: Number(entry?.size || 0),
      })),
    ],
    link: isNewSession ? '' : link,
    linkIsNew: isNewSession && Boolean(link),
    expiresAt: timestampToIso(session.expiresAt),
    quoteNumber: session.quote?.number || '',
  };
};

export const previewQuoteSignatureReminder = async ({ sessionId, reminderLevel }) => {
  ensureServerConfig({
    requireEmail: true,
    requirePublicUrl: true,
  });

  const { session } = await loadSessionContext(sessionId);

  if (session.deliveryMode !== 'signature') {
    throw createHttpError("Ce devis n'est pas configure pour la signature en ligne.", 409);
  }
  const status = normalizeQuoteSignatureStatus(session.status);
  if (status === 'signed') {
    throw createHttpError('Ce devis est déjà signé.', 409);
  }
  if (status === 'refused') {
    throw createHttpError('Ce devis a déjà été refusé.', 409);
  }
  if (!session.recipient?.email) {
    throw createHttpError("Aucune adresse email client n'est renseignée sur ce devis.", 400);
  }

  const reminder = buildReminderEmailHtml({ session, level: reminderLevel });

  return {
    kind: 'quote-reminder',
    level: reminder.level,
    to: formatRecipientEmails(getRecipientEmails(session)),
    recipientName: session.recipient?.fullName || '',
    subject: reminder.subject,
    text: htmlToPlainText(reminder.html),
    attachments: [
      ...(session.document?.originalFilename ? [{ filename: session.document.originalFilename }] : []),
      ...(session.document?.extraAttachments || []).map((entry) => ({
        filename: entry.filename,
        size: Number(entry.size || 0),
      })),
    ],
    link: buildSignatureLink(session),
    linkIsNew: false,
    expiresAt: timestampToIso(session.expiresAt),
    quoteNumber: session.quote?.number || '',
  };
};

const reactivateExpiredSession = async (context) => {
  const status = normalizeQuoteSignatureStatus(context.session?.status);
  if (status !== 'expired') {
    return context;
  }

  const now = new Date();
  const nextStatus = context.session.viewedAt ? 'viewed' : 'sent';
  const nextSession = {
    ...context.session,
    status: nextStatus,
    expiredAt: null,
    expiresAt: addDays(now, getSignatureExpiryDays()),
    updatedAt: now,
  };

  await persistSession(nextSession);

  if (context.isActive) {
    await persistQuoteWorkflow(context.quoteRef, nextSession, {
      status: nextStatus,
      updatedAt: now,
    });
  }

  return {
    ...context,
    session: nextSession,
  };
};

export const sendQuoteSignatureReminder = async ({ sessionId, reminderLevel }) => {
  ensureServerConfig({
    requireEmail: true,
    requirePublicUrl: true,
  });

  let context = await loadSessionContext(sessionId);
  context = await maybeExpireSession(context);

  if (!context.isActive) {
    throw createHttpError("Ce lien de signature n'est plus actif. Modifiez puis renvoyez le devis.", 409);
  }

  if (context.session.deliveryMode !== 'signature') {
    throw createHttpError("Ce devis n'est pas configure pour la signature en ligne.", 409);
  }

  const status = normalizeQuoteSignatureStatus(context.session.status);
  if (status === 'signed') {
    throw createHttpError('Ce devis est déjà signé.', 409);
  }
  if (status === 'refused') {
    throw createHttpError('Ce devis a déjà été refusé.', 409);
  }

  context = await reactivateExpiredSession(context);

  const originalPdfPath = context.session.document?.originalPdfPath;
  const originalFilename = context.session.document?.originalFilename;
  if (!originalPdfPath || !originalFilename) {
    throw createHttpError("Le PDF d'origine du devis est introuvable.", 404);
  }

  const reminder = buildReminderEmailHtml({
    session: context.session,
    level: reminderLevel,
  });
  if (!context.session.recipient?.email) {
    throw createHttpError("Aucune adresse email client n'est renseignée sur ce devis.", 400);
  }
  const pdfBuffer = await downloadPdfBuffer(originalPdfPath);

  await sendMail({
    session: context.session,
    to: getRecipientEmails(context.session),
    subject: reminder.subject,
    html: reminder.html,
    attachments: [
      {
        filename: originalFilename,
        content: pdfBuffer,
        contentType: PDF_CONTENT_TYPE,
      },
      ...(await downloadExtraAttachments(context.session)),
    ],
  });

  const now = new Date();
  const nextStatus =
    normalizeQuoteSignatureStatus(context.session.status) === 'draft'
      ? 'sent'
      : normalizeQuoteSignatureStatus(context.session.status);
  const remindedSession = {
    ...context.session,
    status: nextStatus,
    sentAt: context.session.sentAt || now,
    updatedAt: now,
    reminders: {
      count: Number(context.session.reminders?.count || 0) + 1,
      lastLevel: reminder.level,
      lastSentAt: now,
    },
  };

  await persistSession(remindedSession);
  await persistQuoteWorkflow(context.quoteRef, remindedSession, {
    status: nextStatus,
    updatedAt: now,
  });

  return {
    ok: true,
    level: reminder.level,
    session: toPublicSessionResponse(remindedSession),
  };
};

export const getQuoteSignatureSession = async (sessionId) => {
  let context = await loadSessionContext(sessionId);
  context = await maybeExpireSession(context);

  if (context.session.deliveryMode === 'signature') {
    context = await markSessionViewed(context);
  }

  return toPublicSessionResponse(context.session, {
    active: context.isActive,
  });
};

/**
 * Aperçu d'un lien de signature pour les métadonnées de partage (WhatsApp,
 * SMS, e-mail). Lecture SANS effet de bord : contrairement à
 * getQuoteSignatureSession, la session n'est jamais marquée « consultée »
 * (le robot d'aperçu n'est pas le client) ni expirée en base.
 */
export const getQuoteSignatureLinkPreview = async (sessionId) => {
  const { session } = await loadSessionContext(sessionId);
  const status = normalizeQuoteSignatureStatus(session.status);
  const expiresAt = timestampToIso(session.expiresAt);
  const expiresAtMs = expiresAt ? new Date(expiresAt).getTime() : NaN;
  const pastExpiry = Number.isFinite(expiresAtMs) && expiresAtMs < Date.now();

  return {
    deliveryMode: session.deliveryMode || 'signature',
    status: pastExpiry && ['sent', 'viewed'].includes(status) ? 'expired' : status,
    quoteNumber: session.quote?.number || '',
    quoteTitle: session.quote?.title || '',
    totalTTC: Number(session.quote?.totalTTC || 0),
    recipientName: getRecipientGreetingName(session),
    variantsMode: session.variantsMode === true,
    expiresAt,
  };
};

export const getQuoteSignatureDocument = async (sessionId, type = 'original') => {
  let context = await loadSessionContext(sessionId);
  context = await maybeExpireSession(context);

  const normalizedType = type === 'signed' ? 'signed' : 'original';
  const pdfPath =
    normalizedType === 'signed'
      ? context.session.document?.signedPdfPath
      : context.session.document?.originalPdfPath;
  const filename =
    normalizedType === 'signed'
      ? context.session.document?.signedFilename
      : context.session.document?.originalFilename;

  if (!pdfPath || !filename) {
    throw createHttpError('Le document demande est introuvable.', 404);
  }

  return {
    buffer: await downloadPdfBuffer(pdfPath),
    filename,
    contentType: PDF_CONTENT_TYPE,
  };
};

/**
 * Pièce jointe supplémentaire d'un envoi, servie sur la page de signature.
 */
export const getQuoteSignatureAttachment = async (sessionId, index) => {
  const { session } = await loadSessionContext(sessionId);
  const entries = Array.isArray(session.document?.extraAttachments) ? session.document.extraAttachments : [];
  const entry = Number.isInteger(index) && index >= 0 ? entries[index] : null;
  if (!entry?.path) {
    throw createHttpError('Pièce jointe introuvable.', 404);
  }

  return {
    buffer: await downloadPdfBuffer(entry.path),
    filename: entry.filename || `piece-jointe-${index + 1}`,
    contentType: entry.contentType || 'application/octet-stream',
  };
};

export const signQuoteSignatureSession = async ({
  sessionId,
  signatureDataUrl,
  signerName,
  acceptReducedVat,
  selectedVariantId,
  panelChoices,
  signerIp,
  userAgent,
}) => {
  ensureServerConfig({ requireEmail: true });

  let context = await loadSessionContext(sessionId);
  context = await maybeExpireSession(context);
  assertSessionCanBeSigned(context);

  // Option A : en multi-variantes, on signe le PDF mono de la variante CHOISIE,
  // avec ses propres repères. En mono-option, comportement actuel inchangé.
  const sessionVariants = context.session.document?.variants;
  const variantsMode =
    context.session.variantsMode === true &&
    Array.isArray(sessionVariants) &&
    sessionVariants.length > 1;

  let chosenVariant = null;
  if (variantsMode) {
    chosenVariant = sessionVariants.find((variant) => variant.id === selectedVariantId);
    if (!chosenVariant) {
      throw createHttpError('Veuillez choisir une configuration avant de signer.', 400);
    }
  }

  // Portes à panneau décoratif : un panneau doit être choisi pour CHAQUE porte
  // concernée avant de pouvoir signer (sécurité côté serveur, en plus de l'UI).
  // En multi-variantes, on prend les portes/couleurs de la variante CHOISIE.
  const panelSelections =
    variantsMode && Array.isArray(chosenVariant?.panelSelections)
      ? chosenVariant.panelSelections
      : Array.isArray(context.session.panelSelections)
        ? context.session.panelSelections
        : [];
  let normalizedPanelChoices = null;
  if (panelSelections.length > 0) {
    normalizedPanelChoices = normalizePanelChoices(panelChoices);
    const missing = panelSelections.find(
      (selection) => !normalizedPanelChoices[selection.lineId]
    );
    if (missing) {
      throw createHttpError(
        'Veuillez choisir un panneau pour chaque porte à panneau décoratif avant de signer.',
        400
      );
    }
  }

  const signingAnchors = variantsMode
    ? chosenVariant.signatureAnchors
    : context.session.document?.signatureAnchors;
  const signingPdfPath = variantsMode
    ? chosenVariant.pdfPath
    : context.session.document?.originalPdfPath;
  const signingSourceFilename = variantsMode
    ? chosenVariant.filename
    : context.session.document?.originalFilename;

  if (signingAnchors?.reducedVatRequired === true && acceptReducedVat !== true) {
    throw createHttpError(
      'La mention obligatoire de TVA réduite doit être confirmée avant signature.',
      400
    );
  }

  if (!signingPdfPath) {
    throw createHttpError("Le PDF d'origine du devis est introuvable.", 404);
  }

  // Données de tampon « panneau décoratif » par porte : valeur inline (collée à la ligne)
  // + repli annexe (titre + détails). `lineId` relie le choix au repère mémorisé au PDF.
  const panelStampEntries =
    panelSelections.length > 0 && normalizedPanelChoices
      ? panelSelections.map((selection) => {
          const choice = normalizedPanelChoices[selection.lineId] || {};
          // `panelName` (= id du panneau, ex. « ELA 01 ») contient déjà la gamme :
          // on ne préfixe PAS par `gamme` (sinon « ELA ELA 01 »).
          const panelLabel =
            choice.panelName ||
            [choice.gamme, choice.panelRef].filter(Boolean).join(' ') ||
            'Panneau choisi';
          const couleur = choice.couleur || selection.colorLabel;
          const supplement = Number(choice.plusValueTotaleHT) || 0;
          const supplementText = supplement > 0 ? `+${supplement.toFixed(2)} EUR HT` : '';
          const title =
            [selection.productLabel, selection.repere].filter(Boolean).join(' - ') || 'Porte';
          const details = [`Panneau : ${panelLabel}`];
          if (couleur) details.push(`Couleur : ${couleur}`);
          if (choice.croisillon) details.push(`Croisillons : ${choice.croisillon}`);
          if (supplementText) details.push(`Supplement : ${supplementText}`);
          const inlineBase = [panelLabel, couleur, choice.croisillon].filter(Boolean).join(' - ');
          const inlineValue = supplementText ? `${inlineBase} (${supplementText})` : inlineBase;
          return {
            lineId: selection.lineId,
            inlineValue,
            title,
            details,
            // Champs de la page récapitulative à visuels.
            door: title,
            panelLabel,
            couleur: couleur || '',
            croisillon: choice.croisillon || '',
            supplementText,
            image: choice.image || '',
          };
        })
      : [];

  // Récupération des visuels de panneaux (en parallèle) pour la page récapitulative.
  await Promise.all(
    panelStampEntries.map(async (entry) => {
      const image = await fetchPanelImage(entry.image);
      if (image) {
        entry.imageBuffer = image.buffer;
        entry.imageIsPng = image.isPng;
      }
    })
  );

  const originalPdfBuffer = await downloadPdfBuffer(signingPdfPath);
  const signedAt = new Date();
  const signedPdfBuffer = await applySignatureToPdf({
    originalPdfBuffer,
    signatureDataUrl,
    signatureAnchors: signingAnchors,
    signedAt,
    signerName,
    acceptReducedVat,
    panelStampEntries,
    quoteNumber: getDisplayQuoteNumber(context.session.quote?.number),
  });

  const signedFilename = buildSignedPdfFilename(signingSourceFilename);
  const signedPdfPath = buildStoragePath(sessionId, 'signed', signedFilename);
  await uploadPdfBuffer(signedPdfPath, signedPdfBuffer);

  // Le devis signé reflète la CONFIGURATION CHOISIE : on recale les montants et
  // l'acompte (échéancier de la variante) pour que l'email de confirmation et le
  // suivi affichent les bons chiffres et les bonnes coordonnées de règlement.
  const signedQuote = variantsMode
    ? {
        ...context.session.quote,
        totalTTC: Number(chosenVariant.totalTTC || 0),
        totalHT: Number(chosenVariant.totalHT || 0),
        tvaRate: Number(chosenVariant.tvaRate ?? context.session.quote?.tvaRate ?? 0),
        hasMeasurementVisit: chosenVariant.hasMeasurementVisit === true,
        payment: buildPaymentModel(
          { payload: { quoteSettings: chosenVariant.quoteSettings } },
          Number(chosenVariant.totalTTC || 0),
          chosenVariant.paymentMilestones
        ),
      }
    : context.session.quote;

  const signedSession = {
    ...context.session,
    status: 'signed',
    signedAt,
    viewedAt: context.session.viewedAt || signedAt,
    updatedAt: signedAt,
    quote: signedQuote,
    document: {
      ...context.session.document,
      signedPdfPath,
      signedFilename,
    },
    signature: {
      ...context.session.signature,
      signerName: normalizeEnv(signerName) || context.session.recipient?.fullName || null,
      signerIp: normalizeEnv(signerIp),
      userAgent: normalizeEnv(userAgent),
      acceptReducedVat: Boolean(acceptReducedVat),
      // Option signée, à chaque signature (lue par la facturation).
      ...signedVariantFields(context.session, variantsMode ? chosenVariant : null),
      panelChoices: normalizedPanelChoices,
    },
  };

  await persistSession(signedSession);
  // Devis coché « Vente Ange » : son dossier de commission passe « Vendu ».
  // Best-effort, un échec ici ne doit jamais bloquer la signature.
  try {
    await markQuoteCommissionDossierSold({ quoteId: context.session.quoteId });
  } catch (error) {
    console.error('Dossier de commission non passé en vendu :', error);
  }
  await persistQuoteWorkflow(context.quoteRef, signedSession, {
    status: 'signed',
    updatedAt: signedAt,
  });
  // Lignes facturables figées à la signature pour l'application de
  // facturation (champ invoicingSigned) : ce que le client vient de signer,
  // jamais recalculé ensuite. Best-effort : ne bloque jamais la signature.
  try {
    const { freezeQuoteInvoicing } = await import('@/lib/invoicing-server');
    await freezeQuoteInvoicing(context.quoteRef, { atSignature: true });
  } catch (error) {
    console.error('Lignes de facturation non figées à la signature :', error);
  }

  try {
    await sendMail({
      session: signedSession,
      to: getRecipientEmails(signedSession),
      subject: `🎉 Devis n°${getDisplayQuoteNumber(signedSession.quote.number)} signé : merci pour votre confiance`,
      html: buildSignedConfirmationHtml({ session: signedSession }),
      attachments: [
        {
          filename: signedFilename,
          content: signedPdfBuffer,
          contentType: PDF_CONTENT_TYPE,
        },
      ],
    });
  } catch (error) {
    await persistSession({
      ...signedSession,
      lastEmailError: error.message || 'Notification email impossible.',
    });
  }

  const internalEmail = getSmtpConfig().internalEmail;
  if (internalEmail) {
    try {
      await sendMail({
        to: internalEmail,
        subject: `🚀 CONTRAT SIGNÉ : ${signedSession.recipient?.fullName || 'Client'} (${getDisplayQuoteNumber(signedSession.quote.number)})`,
        html: buildInternalSignatureHtml({ session: signedSession, type: 'signe' }),
        attachments: [
          {
            filename: signedFilename,
            content: signedPdfBuffer,
            contentType: PDF_CONTENT_TYPE,
          },
        ],
      });
    } catch {
      // Keep the workflow successful even if the internal notification fails.
    }
  }
  await notifyPartnerOfEvent({ session: signedSession, event: 'signed' });

  return toPublicSessionResponse(signedSession);
};

export const refuseQuoteSignatureSession = async ({ sessionId, reason = '' }) => {
  ensureServerConfig();

  let context = await loadSessionContext(sessionId);
  context = await maybeExpireSession(context);
  assertSessionCanBeSigned(context);

  const refusedAt = new Date();
  const refusedSession = {
    ...context.session,
    status: 'refused',
    refusedAt,
    updatedAt: refusedAt,
    signature: {
      ...context.session.signature,
      refusalReason: normalizeEnv(reason) || null,
    },
  };

  await persistSession(refusedSession);
  await persistQuoteWorkflow(context.quoteRef, refusedSession, {
    status: 'refused',
    updatedAt: refusedAt,
  });

  const internalEmail = getSmtpConfig().internalEmail;
  if (internalEmail) {
    try {
      await sendMail({
        to: internalEmail,
        subject: `⚠️ Devis refusé : ${refusedSession.recipient?.fullName || 'Client'} (${getDisplayQuoteNumber(refusedSession.quote.number)})`,
        html: buildInternalSignatureHtml({ session: refusedSession, type: 'refuse' }),
      });
    } catch {
      // Keep the refusal even if the internal email fails.
    }
  }
  await notifyPartnerOfEvent({ session: refusedSession, event: 'refused' });

  return toPublicSessionResponse(refusedSession);
};
