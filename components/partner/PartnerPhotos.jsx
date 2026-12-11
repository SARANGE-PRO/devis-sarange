'use client';

import { useCallback, useEffect, useState } from 'react';
import { Camera, Loader2, Trash2, X } from 'lucide-react';

import { partnerFetch } from '@/components/partner/partner-fetch';

/**
 * Photos de chantier d'un devis : prises avec le téléphone, réduites avant
 * l'envoi (1600 px, JPEG), lues par SARANGE dans l'administration.
 */

const MAX_SIDE = 1600;

const compressImage = async (file) => {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  return canvas.toDataURL('image/jpeg', 0.75);
};

/** Image protégée : chargée avec le jeton du compte, affichée en blob. */
function ProtectedImage({ user, quoteId, kind, photoId, className, onClick }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    let url = '';
    let cancelled = false;
    (async () => {
      try {
        const token = await user.getIdToken();
        const response = await fetch(
          `/api/partner/photos?kind=${kind}&quoteId=${encodeURIComponent(quoteId)}&photoId=${encodeURIComponent(photoId)}`,
          { headers: { Authorization: `Bearer ${token}` }, cache: 'no-store' }
        );
        if (!response.ok) return;
        url = URL.createObjectURL(await response.blob());
        if (!cancelled) setSrc(url);
      } catch {
        // Vignette absente : sans gravité.
      }
    })();
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [user, quoteId, kind, photoId]);
  if (!src) return <div className={`${className} animate-pulse bg-slate-200`} />;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- image privée (blob), pas d'optimisation possible
    <img src={src} alt="" className={className} onClick={onClick} />
  );
}

/** `kind="request"` : photos d'une demande de devis complémentaire (`quoteId` = son identifiant). */
export default function PartnerPhotos({ user, quoteId, kind = 'quote', readOnly = false, title = 'Photos du chantier' }) {
  const [photos, setPhotos] = useState([]);
  const [caption, setCaption] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState('');

  const load = useCallback(async () => {
    if (!quoteId) return;
    try {
      const data = await partnerFetch(user, `/api/partner/photos?kind=${kind}&quoteId=${encodeURIComponent(quoteId)}`);
      setPhotos(data.photos || []);
    } catch (loadError) {
      setError(loadError.message);
    }
  }, [user, quoteId, kind]);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (files) => {
    setError('');
    for (const [index, file] of files.entries()) {
      setBusy(`Envoi ${index + 1}/${files.length}…`);
      try {
        const dataBase64 = await compressImage(file);
        await partnerFetch(user, '/api/partner/photos', { method: 'POST', body: { action: 'add', kind, quoteId, dataBase64, caption } });
      } catch (uploadError) {
        setError(uploadError.message);
        break;
      }
    }
    setCaption('');
    setBusy('');
    await load();
  };

  const remove = async (photoId) => {
    if (!window.confirm('Supprimer cette photo ?')) return;
    setBusy('Suppression…');
    try {
      await partnerFetch(user, '/api/partner/photos', { method: 'POST', body: { action: 'delete', kind, quoteId, photoId } });
      await load();
    } catch (deleteError) {
      setError(deleteError.message);
    } finally {
      setBusy('');
    }
  };

  if (!quoteId) {
    return readOnly ? null : (
      <p className="text-sm text-slate-500">Enregistrez le devis pour pouvoir y joindre des photos du chantier.</p>
    );
  }

  return (
    <div className="space-y-3">
      {title ? <p className="text-sm font-semibold text-slate-700">{title} ({photos.length})</p> : null}
      {photos.length ? (
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
          {photos.map((photo) => (
            <figure key={photo.id} className="relative">
              <ProtectedImage user={user} quoteId={quoteId} kind={kind} photoId={photo.id} onClick={() => setZoom(photo.id)}
                className="aspect-square w-full cursor-zoom-in rounded-lg object-cover" />
              {photo.caption ? <figcaption className="mt-0.5 truncate text-[11px] text-slate-500">{photo.caption}</figcaption> : null}
              {!readOnly ? (
                <button type="button" onClick={() => void remove(photo.id)} title="Supprimer la photo"
                  className="absolute right-1 top-1 inline-flex h-7 w-7 items-center justify-center rounded-full bg-white/90 text-slate-600 shadow">
                  <Trash2 size={13} />
                </button>
              ) : null}
            </figure>
          ))}
        </div>
      ) : readOnly ? (
        <p className="text-sm text-slate-500">Aucune photo.</p>
      ) : null}

      {!readOnly ? (
        <div className="space-y-2">
          <input value={caption} onChange={(event) => setCaption(event.target.value)} maxLength={120}
            placeholder="Légende (facultatif) : ex. fenêtre salon, coffre existant"
            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-base text-slate-900 focus:border-[#0F172A] focus:outline-none" />
          <label className={`inline-flex h-11 cursor-pointer items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 ${busy ? 'opacity-50' : ''}`}>
            {busy ? <Loader2 size={16} className="animate-spin" /> : <Camera size={16} />}
            {busy || 'Prendre ou ajouter des photos'}
            <input type="file" accept="image/*" multiple className="hidden" disabled={Boolean(busy)}
              onChange={(event) => { const files = [...(event.target.files || [])]; event.target.value = ''; if (files.length) void upload(files); }} />
          </label>
        </div>
      ) : null}
      {error ? <p className="text-sm text-red-700">{error}</p> : null}

      {zoom ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4" onClick={() => setZoom('')}>
          <button type="button" className="absolute right-4 top-4 text-white" title="Fermer"><X size={28} /></button>
          <ProtectedImage user={user} quoteId={quoteId} kind={kind} photoId={zoom} className="max-h-full max-w-full rounded-lg object-contain" />
        </div>
      ) : null}
    </div>
  );
}
