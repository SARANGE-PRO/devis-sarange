import { inflateRawSync } from 'node:zlib';

/**
 * Lecture minimale d'un classeur .xlsx (serveur uniquement, sans dépendance) :
 * renvoie les lignes de TOUTES les feuilles sous forme de tableaux de textes.
 * Suffit aux listes simples envoyées par les fournisseurs (stock ACBAT).
 */

const MAX_ENTRY_BYTES = 20 * 1024 * 1024;

const readZipEntries = (buffer) => {
  const minOffset = Math.max(0, buffer.length - 22 - 0xffff);
  let end = -1;
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("Ce fichier n'est pas un classeur Excel .xlsx.");

  const entries = new Map();
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < count; i += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Classeur Excel illisible.');
    const nameLength = buffer.readUInt16LE(offset + 28);
    entries.set(buffer.toString('utf8', offset + 46, offset + 46 + nameLength), {
      method: buffer.readUInt16LE(offset + 10),
      size: buffer.readUInt32LE(offset + 20),
      localOffset: buffer.readUInt32LE(offset + 42),
    });
    offset += 46 + nameLength + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32);
  }
  return entries;
};

const readZipText = (buffer, entry) => {
  const start =
    entry.localOffset +
    30 +
    buffer.readUInt16LE(entry.localOffset + 26) +
    buffer.readUInt16LE(entry.localOffset + 28);
  const data = buffer.subarray(start, start + entry.size);
  if (entry.method === 0) return data.toString('utf8');
  if (entry.method !== 8) throw new Error('Classeur Excel illisible.');
  return inflateRawSync(data, { maxOutputLength: MAX_ENTRY_BYTES }).toString('utf8');
};

const decodeXml = (text) =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');

const readTextNodes = (xml) =>
  [...xml.matchAll(/<(?:\w+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?t>/g)]
    .map((match) => decodeXml(match[1]))
    .join('');

export const readXlsxRows = (input) => {
  const buffer = Buffer.from(input);
  try {
    const entries = readZipEntries(buffer);
    const sheets = [...entries.keys()]
      .filter((name) => /^xl\/worksheets\/[^/]+\.xml$/.test(name))
      .sort();
    if (!sheets.length) throw new Error("Ce fichier n'est pas un classeur Excel .xlsx.");

    const sharedEntry = entries.get('xl/sharedStrings.xml');
    const shared = sharedEntry
      ? [...readZipText(buffer, sharedEntry).matchAll(/<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g)].map(
          (match) => readTextNodes(match[1])
        )
      : [];

    return sheets.flatMap((name) =>
      [
        ...readZipText(buffer, entries.get(name)).matchAll(
          /<(?:\w+:)?row\b[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g
        ),
      ].map((row) =>
        [...(row[1] || '').matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)].map(
          ([, attributes, content = '']) => {
            if (/\bt="inlineStr"/.test(attributes)) return readTextNodes(content).trim();
            const value = content.match(/<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1] ?? '';
            if (/\bt="s"/.test(attributes)) return (shared[Number(value)] ?? '').trim();
            return decodeXml(value).trim();
          }
        )
      )
    );
  } catch (error) {
    if (error instanceof RangeError || error?.code) {
      throw new Error('Classeur Excel illisible.', { cause: error });
    }
    throw error;
  }
};
