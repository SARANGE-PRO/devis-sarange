#!/usr/bin/env node
/**
 * publish-matcom-model.mjs
 * ─────────────────────────────────────────────────────────────────────────────
 * Publie le modèle économique CONFIDENTIEL de l'espace partenaire MAT COM dans
 * Firestore (`partnerModels/matcom`, lecture serveur uniquement : les règles
 * refusent tout accès navigateur par défaut), avec une copie datée dans
 * `partnerModels/matcom/versions/{version}`.
 *
 * Source : MATCOM/matcom-model.private.json, produit sur le poste par
 *   python scripts/partner/extract-matcom.py
 * (dossier MATCOM/ jamais versionné : le dépôt est public).
 *
 * Publication :
 *  1. Dans l'application (recommandé, aucune clé sur le poste) : se connecter
 *     en administrateur sur /partenaire, carte « Modèle de prix confidentiel »,
 *     choisir MATCOM/matcom-model.private.json (route POST /api/partner/model).
 *  2. Depuis le poste avec une clé de compte de service :
 *       node scripts/publish-matcom-model.mjs --key=MATCOM/service-account.json
 *     (les variables Firebase Admin de Vercel sont « sensibles » : `vercel env
 *     pull` les rapporte vides, elles ne servent pas sur un poste).
 *
 * --dry-run : contrôle le fichier et calcule un dossier témoin, sans rien écrire.
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { readFileSync } from 'node:fs';

import { assertPartnerModelMatchesTarif, computePartnerDossier } from '../lib/partner/partner-pricing.mjs';

const PARTNER_ID = 'matcom';
const DRY_RUN = process.argv.includes('--dry-run');
const argValue = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) || '';
const KEY_ARG = argValue('key');
const MODEL_URL = new URL('../MATCOM/matcom-model.private.json', import.meta.url);
const TARIF_URL = new URL('../data/partner/matcom-tarif.json', import.meta.url);

const publishWithServiceAccount = async (model) => {
  const [{ cert, initializeApp }, { FieldValue, getFirestore }] = await Promise.all([
    import('firebase-admin/app'),
    import('firebase-admin/firestore'),
  ]);
  const parsed = JSON.parse(readFileSync(KEY_ARG, 'utf8'));
  const serviceAccount = {
    projectId: parsed.project_id,
    clientEmail: parsed.client_email,
    privateKey: String(parsed.private_key || '').replace(/\\n/g, '\n'),
  };
  const db = getFirestore(initializeApp({ credential: cert(serviceAccount), projectId: serviceAccount.projectId }));
  const reference = db.collection('partnerModels').doc(PARTNER_ID);
  const record = { ...model, publishedBy: 'clé de compte de service', publishedAt: FieldValue.serverTimestamp() };
  const batch = db.batch();
  batch.set(reference, record);
  batch.set(reference.collection('versions').doc(String(model.version)), record);
  await batch.commit();
  return { partnerId: PARTNER_ID, published: true, version: model.version, project: serviceAccount.projectId };
};

const main = async () => {
  const model = JSON.parse(readFileSync(MODEL_URL, 'utf8'));
  const tarif = JSON.parse(readFileSync(TARIF_URL, 'utf8'));
  assertPartnerModelMatchesTarif(model, tarif);

  // Dossier témoin : l'exemple de la proposition commerciale.
  const witness = computePartnerDossier({
    tarif,
    model,
    dossier: { withPose: true, volets: [{ widthMm: 1200, heightMm: 1400, quantity: 3 }] },
  });
  if (witness.partner.amount !== 340.65) {
    throw new Error(`Dossier témoin incohérent : part partenaire ${witness.partner.amount} au lieu de 340,65 €.`);
  }
  console.log(`Modèle ${model.version} : ${Object.keys(model.materialCosts).length} tailles, dossier témoin OK.`);

  if (DRY_RUN) {
    console.log('--dry-run : rien n’a été écrit.');
    return;
  }
  if (KEY_ARG) {
    console.log('Publié :', await publishWithServiceAccount(model));
    return;
  }
  throw new Error('Indiquez --key=<clé de compte de service>, ou publiez depuis /partenaire (administrateur).');
};

main().catch((error) => {
  console.error(`ERREUR : ${error.message}`);
  process.exit(1);
});
