'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy, ExternalLink, FileUp, Loader2, PackageCheck } from 'lucide-react';

import { useFirebaseAuth } from '@/components/FirebaseProvider';
import { buildPanelStockLink, listStockFinishes } from '@/lib/panel-stock.mjs';
import { PUBLIC_BASE_URL } from '@/lib/public-base-url.mjs';

const formatDay = (iso) => (iso ? iso.split('-').reverse().join('/') : '');

/**
 * Catalogue client « en stock » : choix de la couleur du devis, lien à envoyer,
 * et import de la liste ACBAT (.xlsx) qui l'alimente.
 */
export default function PanelStockSection() {
  const { user } = useFirebaseAuth();
  const inputRef = useRef(null);
  const [stock, setStock] = useState(null);
  const [status, setStatus] = useState('loading'); // loading | idle | importing
  const [error, setError] = useState('');
  const [justImported, setJustImported] = useState(false);
  const [finishKey, setFinishKey] = useState(''); // '' = toutes les couleurs
  const [copied, setCopied] = useState(false);

  const request = async (options = {}) => {
    const idToken = await user.getIdToken();
    const response = await fetch('/api/panel-stock/import', {
      ...options,
      headers: { Authorization: `Bearer ${idToken}` },
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'Une erreur est survenue.');
    return payload.stock;
  };

  useEffect(() => {
    if (!user) return undefined;
    let cancelled = false;
    request()
      .then((value) => !cancelled && setStock(value))
      .catch((requestError) => !cancelled && setError(requestError.message))
      .finally(() => !cancelled && setStatus('idle'));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  const handleFile = async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setStatus('importing');
    setError('');
    setJustImported(false);
    try {
      const body = new FormData();
      body.append('file', file);
      setStock(await request({ method: 'POST', body }));
      setJustImported(true);
      setFinishKey('');
    } catch (importError) {
      setError(importError.message);
    } finally {
      setStatus('idle');
    }
  };

  const items = stock?.items || [];
  const modelCount = new Set(items.map((item) => item.id)).size;
  const finishes = listStockFinishes(items);
  const fullUrl = `${PUBLIC_BASE_URL}${buildPanelStockLink(finishKey)}`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt('Copiez ce lien :', fullUrl);
    }
  };
  const importing = status === 'importing';

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-center gap-2">
          <div className="rounded-xl bg-sky-100 p-2 text-sky-600">
            <PackageCheck size={18} />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-black uppercase tracking-widest text-sky-600">Panneaux en stock · délai court</p>
            <h3 className="text-lg font-bold text-slate-900">
              {status === 'loading'
                ? 'Chargement…'
                : items.length
                  ? `${modelCount} modèle${modelCount > 1 ? 's' : ''} en stock au ${formatDay(stock.stockDate)}`
                  : 'Aucun stock importé'}
            </h3>
          </div>
        </div>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={!user || importing}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-orange-500 px-4 py-2.5 text-sm font-bold text-white transition-colors hover:bg-orange-600 disabled:opacity-60"
        >
          {importing ? <Loader2 size={15} className="animate-spin" /> : <FileUp size={15} />}
          {importing ? 'Import en cours…' : 'Importer le fichier Excel'}
        </button>
        <input ref={inputRef} type="file" accept=".xlsx" onChange={handleFile} className="hidden" />
      </div>

      <p className="mt-3 text-sm text-slate-500">
        Importez la liste envoyée par ACBAT : elle remplace la précédente. Choisissez ensuite la
        couleur du devis, le client ne verra que les modèles disponibles dans cette couleur.
      </p>

      <div aria-live="polite">
        {error && (
          <p className="mt-3 flex items-start gap-2 rounded-xl bg-red-50 px-3 py-2 text-sm text-red-700">
            <AlertTriangle size={16} className="mt-0.5 shrink-0" /> {error}
          </p>
        )}
        {justImported && (
          <p className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-700">
            Stock mis à jour. Le lien client l&apos;affiche dans la minute.
          </p>
        )}
        {stock?.ignored?.length > 0 && (
          <div className="mt-3 rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
            <p className="font-semibold">Lignes non reconnues, absentes du catalogue :</p>
            <ul className="mt-1 list-disc pl-5">
              {stock.ignored.map((line, index) => (
                <li key={`${index}-${line}`}>{line}</li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {items.length > 0 && (
        <div className="mt-5 border-t border-slate-100 pt-5">
          <p id="stock-finish-label" className="text-sm font-semibold text-slate-800">
            Couleur du devis
          </p>
          <div role="group" aria-labelledby="stock-finish-label" className="mt-2 flex flex-wrap gap-2">
            {[{ key: '', label: 'Toutes', modelCount }, ...finishes].map((finish) => {
              const active = finish.key === finishKey;
              return (
                <button
                  key={finish.key || 'all'}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setFinishKey(finish.key);
                    setCopied(false);
                  }}
                  className={`rounded-xl border px-3.5 py-2 text-left text-sm font-semibold transition-colors ${
                    active
                      ? 'border-slate-900 bg-slate-900 text-white'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  {finish.label}
                  <span className={`ml-2 text-xs font-medium ${active ? 'text-slate-300' : 'text-slate-500'}`}>
                    {finish.modelCount} modèle{finish.modelCount > 1 ? 's' : ''}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-center">
            <p className="min-w-0 flex-1 truncate rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 font-mono text-xs text-slate-500">
              {fullUrl}
            </p>
            <a
              href={fullUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-600 transition-colors hover:bg-slate-50"
            >
              <ExternalLink size={15} />
              Ouvrir
            </a>
            <button
              type="button"
              onClick={handleCopy}
              className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-bold text-white transition-colors ${
                copied ? 'bg-emerald-600' : 'bg-slate-900 hover:bg-slate-800'
              }`}
            >
              {copied ? <Check size={15} /> : <Copy size={15} />}
              {copied ? 'Copié !' : 'Copier le lien client'}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
