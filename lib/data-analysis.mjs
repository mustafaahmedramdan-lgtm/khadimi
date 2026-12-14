import { httpError, truncate } from './utils.mjs';
import { extractXlsx, xmlEscape } from './office.mjs';

/* Local, deterministic CSV/XLSX analysis. No eval, no model, no network.
 * XLSX formulas are not evaluated: only stored cell values are read. */

export function parseCsv(text) {
  const input = String(text || '').replace(/^\uFEFF/, '');
  if (!input.trim()) throw httpError(400, 'ملف البيانات فاضي. اختار ملف CSV أو XLSX فيه صف عناوين وبيانات.');
  const firstLine = input.split(/\r?\n/, 1)[0] || '';
  const delimiter = ['\t', ';', ','].sort((a, b) =>
    firstLine.split(b).length - firstLine.split(a).length)[0];
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
    if (rows.length > 20000) throw httpError(400, 'البيانات أكبر من حد التحليل المحلي (20 ألف صف). قسّم الملف وحاول تاني.');
  }
  if (quoted) throw httpError(400, 'ملف CSV فيه علامة تنصيص مش مقفولة. صلّح الملف وحاول تاني.');
  row.push(cell);
  rows.push(row);
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const clean = String(value ?? '').trim()
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[%٪]/g, '')
    .replace(/,/g, '')
    .replace(/\s+/g, '');
  if (!clean || !/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(clean)) return null;
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}
const round = (n) => Number.isFinite(n) ? Number(n.toFixed(6)) : null;
function median(sorted) {
  if (!sorted.length) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function correlation(xs, ys) {
  if (xs.length < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0; let dx = 0; let dy = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); dx += (x - mx) ** 2; dy += (ys[i] - my) ** 2; });
  return dx && dy ? round(num / Math.sqrt(dx * dy)) : null;
}

export function analyzeRows(rows, { name = 'بيانات', chartType = 'bar' } = {}) {
  const cleanRows = (Array.isArray(rows) ? rows : [])
    .slice(0, 20001)
    .map((r) => (Array.isArray(r) ? r : [r]).slice(0, 50));
  if (cleanRows.length < 2) throw httpError(400, 'البيانات محتاجة صف عناوين وصف بيانات واحد على الأقل.');
  const width = Math.max(...cleanRows.map((r) => r.length));
  const headers = Array.from({ length: width }, (_, i) =>
    String(cleanRows[0][i] ?? '').trim() || `عمود ${i + 1}`);
  const dataRows = cleanRows.slice(1).map((r) =>
    Array.from({ length: width }, (_, i) => r[i] ?? ''));
  const columns = headers.map((header, index) => {
    const values = dataRows.map((r) => r[index]);
    const missing = values.filter((v) => String(v ?? '').trim() === '').length;
    const numbers = values.map(toNumber).filter((n) => n !== null);
    const nonMissing = values.length - missing;
    const isNumeric = numbers.length >= 2 && numbers.length >= nonMissing * 0.7;
    if (isNumeric) {
      const sorted = [...numbers].sort((a, b) => a - b);
      const mean = numbers.reduce((a, b) => a + b, 0) / numbers.length;
      const variance = numbers.reduce((sum, n) => sum + (n - mean) ** 2, 0) / numbers.length;
      return {
        name: header, type: 'numeric', count: numbers.length, missing,
        min: round(sorted[0]), max: round(sorted[sorted.length - 1]),
        mean: round(mean), median: round(median(sorted)), stdDev: round(Math.sqrt(variance)),
        sum: round(numbers.reduce((a, b) => a + b, 0)),
      };
    }
    const counts = new Map();
    for (const value of values) {
      const key = String(value ?? '').trim();
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
    return {
      name: header, type: 'category', count: nonMissing, missing,
      unique: counts.size,
      top: [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([value, count]) => ({ value: truncate(value, 80), count })),
    };
  });
  const numericIndexes = columns.map((c, i) => c.type === 'numeric' ? i : -1).filter((i) => i >= 0);
  let chart = null;
  if (numericIndexes.length) {
    const valueIndex = numericIndexes[numericIndexes.length - 1];
    const labelIndex = headers.findIndex((_, i) => i !== valueIndex);
    const points = dataRows.slice(0, 30).map((row, i) => ({
      label: labelIndex >= 0 ? truncate(String(row[labelIndex] ?? `صف ${i + 1}`), 40) : `صف ${i + 1}`,
      value: toNumber(row[valueIndex]),
    })).filter((p) => p.value !== null);
    if (points.length) {
      chart = {
        type: chartType === 'line' ? 'line' : 'bar',
        title: headers[valueIndex],
        points,
        svg: chartSvg(points, headers[valueIndex], chartType === 'line' ? 'line' : 'bar'),
      };
    }
  }
  let corr = null;
  if (numericIndexes.length >= 2) {
    const [a, b] = numericIndexes;
    const pairs = dataRows.map((r) => [toNumber(r[a]), toNumber(r[b])])
      .filter(([x, y]) => x !== null && y !== null);
    corr = {
      columns: [headers[a], headers[b]],
      value: correlation(pairs.map((p) => p[0]), pairs.map((p) => p[1])),
      pairs: pairs.length,
      note: 'الارتباط وصف إحصائي بس، ومش دليل إن حاجة سببت التانية.',
    };
  }
  const insights = [
    `البيانات فيها ${dataRows.length} صف و${headers.length} عمود.`,
    ...columns.filter((c) => c.type === 'numeric').slice(0, 4).map((c) =>
      `عمود «${c.name}»: المتوسط ${c.mean}، الوسيط ${c.median}، من ${c.min} إلى ${c.max}، وقيم ناقصة ${c.missing}.`),
    ...columns.filter((c) => c.type === 'category' && c.top?.length).slice(0, 3).map((c) =>
      `أكتر قيمة متكررة في «${c.name}» هي «${c.top[0].value}» (${c.top[0].count} مرة).`),
  ];
  return {
    name: truncate(String(name || 'بيانات'), 120),
    rows: dataRows.length,
    columns,
    correlation: corr,
    chart,
    insights,
    note: 'تحليل محلي حتمي على خادم خادمي من غير موديل ومن غير eval. في XLSX بنقرأ القيم المخزنة بس ومش بنحسب الصيغ.',
  };
}

export function chartSvg(points, title, type = 'bar') {
  const width = 720; const height = 360;
  const pad = { top: 42, right: 24, bottom: 64, left: 64 };
  const values = points.map((p) => p.value);
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  if (min === max) { max += 1; min -= 1; }
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const x = (i) => pad.left + (points.length === 1 ? plotW / 2 : (i * plotW) / (points.length - 1));
  const y = (v) => pad.top + ((max - v) / (max - min)) * plotH;
  const zeroY = y(0);
  const label = (text, xx, yy, anchor = 'middle') =>
    `<text x="${xx.toFixed(1)}" y="${yy.toFixed(1)}" text-anchor="${anchor}" font-size="12" fill="#334155">${xmlEscape(text)}</text>`;
  let body = '';
  if (type === 'line') {
    body += `<polyline fill="none" stroke="#0f766e" stroke-width="3" points="${points.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ')}"/>`;
    body += points.map((p, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="4" fill="#0f766e"><title>${xmlEscape(p.label)}: ${p.value}</title></circle>`).join('');
  } else {
    const slot = plotW / Math.max(1, points.length);
    const barW = Math.max(6, Math.min(44, slot * 0.62));
    body += points.map((p, i) => {
      const cx = pad.left + slot * i + slot / 2;
      const top = Math.min(y(p.value), zeroY);
      const h = Math.max(1, Math.abs(zeroY - y(p.value)));
      return `<rect x="${(cx - barW / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="4" fill="#0f766e"><title>${xmlEscape(p.label)}: ${p.value}</title></rect>`;
    }).join('');
  }
  const labels = points.map((p, i) => {
    const cx = type === 'line' ? x(i) : pad.left + (plotW / Math.max(1, points.length)) * i + plotW / Math.max(1, points.length) / 2;
    return label(truncate(p.label, 14), cx, height - 38);
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${xmlEscape(title)}">`
    + `<rect width="${width}" height="${height}" fill="#ffffff"/>`
    + label(title, width / 2, 24)
    + `<line x1="${pad.left}" y1="${zeroY.toFixed(1)}" x2="${width - pad.right}" y2="${zeroY.toFixed(1)}" stroke="#94a3b8"/>`
    + `<line x1="${pad.left}" y1="${pad.top}" x2="${pad.left}" y2="${height - pad.bottom}" stroke="#94a3b8"/>`
    + label(String(round(max)), pad.left - 8, pad.top + 4, 'end')
    + label(String(round(min)), pad.left - 8, height - pad.bottom, 'end')
    + body + labels + '</svg>';
}

export function analyzeDataFile(body = {}) {
  const name = String(body.name || 'بيانات').slice(0, 160);
  const format = String(body.format || '').toLowerCase()
    || (name.toLowerCase().endsWith('.xlsx') ? 'xlsx' : 'csv');
  let rows;
  if (format === 'xlsx') {
    const base64 = String(body.dataBase64 || '');
    if (!base64 || base64.length > 9 * 1024 * 1024) throw httpError(400, 'ملف XLSX مطلوب وبحد أقصى حوالي 6MB.');
    const extracted = extractXlsx(Buffer.from(base64, 'base64'));
    rows = extracted.sheets?.[0]?.rows || [];
    if (!rows.length) throw httpError(400, 'ما لقيناش صفوف في أول ورقة من ملف XLSX.');
  } else if (format === 'csv') {
    const text = typeof body.text === 'string' ? body.text
      : Buffer.from(String(body.dataBase64 || ''), 'base64').toString('utf8');
    if (text.length > 6 * 1024 * 1024) throw httpError(400, 'ملف CSV أكبر من 6MB. قسّمه وحاول تاني.');
    rows = parseCsv(text);
  } else {
    throw httpError(400, 'تحليل البيانات بيدعم CSV وXLSX بس دلوقتي.');
  }
  return analyzeRows(rows, { name, chartType: body.chartType });
}
