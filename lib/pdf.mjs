import zlib from 'node:zlib';
import { httpError } from './utils.mjs';

/* Basic text extraction from unencrypted, text-based PDFs.
 * Supports uncompressed and FlateDecode content streams, Tj/TJ/'/"
 * operators, literal and hex strings, WinAnsi bytes, UTF-16BE strings,
 * and ToUnicode CMaps (bfchar/bfrange) which many Arabic PDFs rely on.
 * Scanned/image PDFs have no text layer: they return empty text with an
 * explicit OCR-needed warning. Encrypted PDFs are refused explicitly. */

function decodePdfLiteral(raw) {
  // raw is latin1 text between parentheses, escapes already kept.
  const bytes = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === '\\') {
      const next = raw[++i];
      if (next === undefined) break;
      if (next === 'n') bytes.push(10);
      else if (next === 'r') bytes.push(13);
      else if (next === 't') bytes.push(9);
      else if (next === 'b') bytes.push(8);
      else if (next === 'f') bytes.push(12);
      else if (next === '(' || next === ')' || next === '\\') bytes.push(next.charCodeAt(0));
      else if (next >= '0' && next <= '7') {
        let octal = next;
        for (let k = 0; k < 2 && raw[i + 1] >= '0' && raw[i + 1] <= '7'; k++) octal += raw[++i];
        bytes.push(parseInt(octal, 8) & 0xff);
      } else if (next === '\n') { /* line continuation */ }
      else if (next === '\r') { if (raw[i + 1] === '\n') i++; }
      else bytes.push(next.charCodeAt(0) & 0xff);
    } else {
      bytes.push(ch.charCodeAt(0) & 0xff);
    }
  }
  return Buffer.from(bytes);
}

function decodeBytes(bytes, toUnicode) {
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = '';
    for (let i = 2; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    return out;
  }
  if (toUnicode && toUnicode.size && bytes.length >= 2 && bytes.length % 2 === 0) {
    let out = '';
    let mapped = 0;
    for (let i = 0; i + 1 < bytes.length; i += 2) {
      const code = (bytes[i] << 8) | bytes[i + 1];
      if (toUnicode.has(code)) { out += toUnicode.get(code); mapped++; }
      else if (code >= 32 && code < 127) out += String.fromCharCode(code);
    }
    if (mapped > 0) return out;
  }
  // WinAnsi ≈ latin1 for most bytes; smart quotes etc. are approximated.
  return bytes.toString('latin1');
}

function parseToUnicode(streamText, map) {
  const hexToString = (hex) => {
    const bytes = Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex');
    if (bytes.length % 2 === 0 && bytes.length >= 2) {
      let out = '';
      for (let i = 0; i + 1 < bytes.length; i += 2) out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      return out;
    }
    return bytes.toString('latin1');
  };
  for (const section of streamText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const m of section[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      map.set(parseInt(m[1], 16), hexToString(m[2]));
    }
  }
  for (const section of streamText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of section[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const start = parseInt(m[1], 16);
      const end = parseInt(m[2], 16);
      const base = hexToString(m[3]);
      if (end - start > 4096) continue;
      for (let code = start; code <= end; code++) {
        if (base.length === 1) map.set(code, String.fromCharCode(base.charCodeAt(0) + (code - start)));
        else if (code === start) map.set(code, base);
      }
    }
    // Array form: <lo> <hi> [<..> <..> ...]
    for (const m of section[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*\[([\s\S]*?)\]/g)) {
      const start = parseInt(m[1], 16);
      const values = [...m[3].matchAll(/<([0-9A-Fa-f]+)>/g)].map((v) => hexToString(v[1]));
      values.forEach((v, i) => map.set(start + i, v));
    }
  }
}

function extractStreams(buffer) {
  const latin = buffer.toString('latin1');
  const streams = [];
  let idx = 0;
  for (;;) {
    const start = latin.indexOf('stream', idx);
    if (start < 0) break;
    // Skip 'endstream' occurrences.
    if (latin.slice(start - 3, start) === 'end') { idx = start + 6; continue; }
    let dataStart = start + 6;
    if (latin[dataStart] === '\r' && latin[dataStart + 1] === '\n') dataStart += 2;
    else if (latin[dataStart] === '\n' || latin[dataStart] === '\r') dataStart += 1;
    const end = latin.indexOf('endstream', dataStart);
    if (end < 0) break;
    let dataEnd = end;
    if (latin[dataEnd - 1] === '\n') dataEnd--;
    if (latin[dataEnd - 1] === '\r') dataEnd--;
    const dict = latin.slice(Math.max(0, start - 1024), start);
    const raw = buffer.subarray(dataStart, dataEnd);
    let decoded = null;
    if (/FlateDecode/.test(dict)) {
      try { decoded = zlib.inflateSync(raw, { maxOutputLength: 16 * 1024 * 1024 }); }
      catch {
        try { decoded = zlib.inflateRawSync(raw, { maxOutputLength: 16 * 1024 * 1024 }); }
        catch { decoded = null; }
      }
    } else if (!/\/(DCTDecode|JPXDecode|CCITTFaxDecode|JBIG2Decode|Image)/.test(dict)) {
      decoded = Buffer.from(raw);
    }
    if (decoded) streams.push(decoded.toString('latin1'));
    idx = end + 9;
  }
  return streams;
}

function extractTextFromContent(content, toUnicode) {
  let out = '';
  // Tokenize strings/arrays followed by text operators, plus line moves.
  const tokenRe = /\((?:\\.|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|\[(?:[^\]])*\]|(\b(?:Tj|TJ|Td|TD|ET)\b|T\*|'|")/g;
  let pending = [];
  let m;
  const flush = () => { out += pending.join(''); pending = []; };
  while ((m = tokenRe.exec(content)) !== null) {
    const tok = m[0];
    if (tok.startsWith('(')) {
      pending.push(decodeBytes(decodePdfLiteral(tok.slice(1, -1)), toUnicode));
    } else if (tok.startsWith('<') && m[1] !== undefined) {
      const hex = m[1].replace(/\s/g, '');
      pending.push(decodeBytes(Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex'), toUnicode));
    } else if (tok.startsWith('[')) {
      const inner = tok.slice(1, -1);
      const parts = [];
      for (const sm of inner.matchAll(/\((?:\\.|[^\\()])*\)|<([0-9A-Fa-f\s]+)>|(-?\d+(?:\.\d+)?)/g)) {
        if (sm[0].startsWith('(')) parts.push(decodeBytes(decodePdfLiteral(sm[0].slice(1, -1)), toUnicode));
        else if (sm[0].startsWith('<')) {
          const hex = (sm[1] || '').replace(/\s/g, '');
          parts.push(decodeBytes(Buffer.from(hex.length % 2 ? `${hex}0` : hex, 'hex'), toUnicode));
        } else if (Number(sm[0]) < -120) parts.push(' '); // large TJ gap ≈ word space
      }
      pending.push(parts.join(''));
    } else if (tok === 'Tj' || tok === 'TJ') {
      flush();
    } else if (tok === "'" || tok === '"') {
      out += '\n'; flush();
    } else if (tok === 'Td' || tok === 'TD' || tok === 'T*') {
      flush();
      if (!out.endsWith('\n')) out += '\n';
    } else if (tok === 'ET') {
      flush();
      if (!out.endsWith('\n\n')) out += '\n';
    }
  }
  flush();
  return out;
}

export function extractPdfText(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw httpError(400, 'ليس ملف PDF صالحًا');
  }
  const latinHead = buffer.toString('latin1');
  if (/\/Encrypt\b/.test(latinHead)) {
    throw httpError(415, 'هذا PDF مشفّر/محمي بكلمة سر. فك تشفيره بنفسك أولًا؛ لا أتجاوز حماية الملفات.');
  }
  const pages = (latinHead.match(/\/Type\s*\/Page(?![a-zA-Z])/g) || []).length;
  const streams = extractStreams(buffer);
  const toUnicode = new Map();
  for (const s of streams) {
    if (s.includes('beginbfchar') || s.includes('beginbfrange')) parseToUnicode(s, toUnicode);
  }
  const parts = [];
  for (const s of streams) {
    if (!/\b(BT|Tj|TJ)\b/.test(s)) continue;
    if (s.includes('beginbfchar')) continue;
    const text = extractTextFromContent(s, toUnicode);
    if (text.trim()) parts.push(text);
  }
  const text = parts.join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const warnings = [
    'استخراج نص أساسي من PDF نصي غير مشفر. ترتيب الأعمدة والجداول والخطوط المخصصة قد لا يكون دقيقًا.',
  ];
  if (!text) {
    warnings.push('لم يُعثر على طبقة نص: هذا PDF غالبًا ممسوح ضوئيًا أو صور، ويحتاج OCR في مرحلة لاحقة. لم أخترع نصًا منه.');
  }
  return { kind: 'pdf', text, meta: { pages: pages || null, streams: streams.length }, warnings };
}
