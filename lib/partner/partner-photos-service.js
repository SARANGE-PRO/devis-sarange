import 'server-only';

import crypto from 'node:crypto';

import { FieldValue } from 'firebase-admin/firestore';

import { getFirebaseAdminStorage } from '@/lib/firebase/admin';
import { describeActor, loadOwnedDossier, toIso } from '@/lib/partner/partner-quote-service';
import { loadOwnedRequest } from '@/lib/partner/partner-request-service';

/**
 * Photos de chantier d'un devis partenaire (fenêtres, existant, coffres…),
 * prises par le partenaire chez le client et lues par SARANGE dans
 * l'administration. Fichiers dans Firebase Storage sous
 * `partner-dossiers/{quoteId}/`, liste dans `partnerDossiers/{quoteId}.photos`.
 * Jamais d'URL publique : chaque image passe par la route, après contrôle
 * d'appartenance (le partenaire de ce devis, ou un administrateur).
 * `kind: 'request'` : mêmes règles pour une demande de devis complémentaire
 * (`partnerRequests/{id}.photos`, fichiers sous `partner-requests/{id}/`).
 */

const STORAGE_ROOTS = { quote: 'partner-dossiers', request: 'partner-requests' };
const MAX_PHOTOS = 40;
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
const MAX_BASE64_LENGTH = Math.ceil((MAX_PHOTO_BYTES * 4) / 3) + 16;

const createHttpError = (message, statusCode) => Object.assign(new Error(message), { statusCode });

const detectImageType = (buffer) => {
  if (buffer.length > 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'image/jpeg';
  if (buffer.length > 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (buffer.length > 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
};

/** Devis ou demande du partenaire (404 sinon) et son dossier Storage. */
const loadOwner = async ({ kind = 'quote', quoteId, partnerId, actor }) => {
  if (kind === 'request') {
    const owner = await loadOwnedRequest({ requestId: quoteId, partnerId, actor });
    return { ...owner, root: STORAGE_ROOTS.request };
  }
  const owner = await loadOwnedDossier({ quoteId, partnerId, actor });
  return { ...owner, root: STORAGE_ROOTS.quote };
};

const EXTENSIONS = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

const toPublicPhoto = (photo) => ({
  id: photo.id,
  caption: photo.caption || '',
  createdAt: toIso(photo.createdAt),
  size: Number(photo.size || 0),
});

export const listPartnerPhotos = async ({ partnerId, decodedToken, access, quoteId, kind }) => {
  const actor = describeActor(decodedToken, access);
  const { data } = await loadOwner({ kind, quoteId, partnerId, actor });
  return { photos: (Array.isArray(data.photos) ? data.photos : []).map(toPublicPhoto) };
};

export const addPartnerPhoto = async ({ partnerId, decodedToken, access, quoteId, kind, dataBase64, caption }) => {
  const actor = describeActor(decodedToken, access);
  const { ref, data, root } = await loadOwner({ kind, quoteId, partnerId, actor });
  const photos = Array.isArray(data.photos) ? data.photos : [];
  if (photos.length >= MAX_PHOTOS) throw createHttpError(`${MAX_PHOTOS} photos au maximum par dossier.`, 400);

  const encoded = String(dataBase64 || '').replace(/^data:[^,]*,/, '');
  if (!encoded || encoded.length > MAX_BASE64_LENGTH) throw createHttpError('Photo trop lourde (3 Mo au maximum).', 400);
  const buffer = Buffer.from(encoded, 'base64');
  const contentType = detectImageType(buffer);
  if (!contentType) throw createHttpError('Format de photo non reconnu (JPEG, PNG ou WebP).', 400);

  const id = `ph_${crypto.randomBytes(8).toString('hex')}`;
  const path = `${root}/${ref.id}/${id}.${EXTENSIONS[contentType]}`;
  await getFirebaseAdminStorage().bucket().file(path).save(buffer, {
    resumable: false,
    contentType,
    metadata: { cacheControl: 'private, max-age=0' },
  });

  const photo = {
    id,
    path,
    contentType,
    size: buffer.length,
    caption: String(caption ?? '').replace(/\s+/g, ' ').trim().slice(0, 120),
    createdAt: new Date().toISOString(),
    by: actor.email,
  };
  await ref.set({ photos: FieldValue.arrayUnion(photo), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  return { photo: toPublicPhoto(photo) };
};

export const readPartnerPhoto = async ({ partnerId, decodedToken, access, quoteId, kind, photoId }) => {
  const actor = describeActor(decodedToken, access);
  const { data } = await loadOwner({ kind, quoteId, partnerId, actor });
  const photo = (Array.isArray(data.photos) ? data.photos : []).find((entry) => entry?.id === String(photoId || ''));
  if (!photo?.path) throw createHttpError('Photo introuvable.', 404);
  const [buffer] = await getFirebaseAdminStorage().bucket().file(photo.path).download();
  return { buffer, contentType: photo.contentType || 'image/jpeg' };
};

export const deletePartnerPhoto = async ({ partnerId, decodedToken, access, quoteId, kind, photoId }) => {
  const actor = describeActor(decodedToken, access);
  const { ref, data } = await loadOwner({ kind, quoteId, partnerId, actor });
  const photos = Array.isArray(data.photos) ? data.photos : [];
  const photo = photos.find((entry) => entry?.id === String(photoId || ''));
  if (!photo) throw createHttpError('Photo introuvable.', 404);
  await ref.set({ photos: photos.filter((entry) => entry !== photo), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
  try {
    await getFirebaseAdminStorage().bucket().file(photo.path).delete();
  } catch (error) {
    console.error('Suppression Storage de la photo partenaire impossible :', error);
  }
  return { ok: true };
};
