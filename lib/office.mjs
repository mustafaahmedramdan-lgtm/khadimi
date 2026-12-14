import { createZip, parseZip } from './zip.mjs';
import { decodeEntities, httpError } from './utils.mjs';

/* OOXML import/export without dependencies.
 * Import: basic text/cells extraction from docx/xlsx/pptx (ZIP+XML).
 * Export: simple, structurally valid docx/xlsx/pptx with RTL paragraphs.
 * This is intentionally basic: no styles fidelity, images, charts,
 * formulas evaluation, or tracked changes. STATUS.md says so explicitly. */

export function xmlEscape(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
    // strip XML-1.0-invalid control chars (keep tab/newline)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '');
}

function xmlText(s) {
  return decodeEntities(String(s).replace(/<[^>]*>/g, ''));
}

/* ---------------- Import ---------------- */

export function extractDocx(buffer) {
  const files = parseZip(buffer);
  const doc = files.get('word/document.xml');
  if (!doc) throw httpError(400, 'ليس ملف DOCX صالحًا (لا يوجد word/document.xml)');
  const xml = doc.toString('utf8');
  const paragraphs = [];
  for (const p of xml.split(/<w:p[\s>]/).slice(1)) {
    const parts = [];
    for (const m of p.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)) parts.push(xmlText(m[1]));
    for (const m of p.matchAll(/<w:tab\s*\/>/g)) void m;
    const line = parts.join('');
    paragraphs.push(line);
  }
  // Tables: cells already appear as paragraphs in document order.
  const text = paragraphs.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return {
    kind: 'docx', text,
    meta: { paragraphs: paragraphs.length },
    warnings: text ? [] : ['لم يُستخرج نص من المستند (قد يكون صورًا أو محتوى غير نصي).'],
  };
}

function columnIndex(ref) {
  const letters = String(ref).match(/^[A-Z]+/i)?.[0] || '';
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function extractXlsx(buffer) {
  const files = parseZip(buffer);
  const workbook = files.get('xl/workbook.xml');
  if (!workbook) throw httpError(400, 'ليس ملف XLSX صالحًا (لا يوجد xl/workbook.xml)');
  const shared = [];
  const sharedXml = files.get('xl/sharedStrings.xml')?.toString('utf8') || '';
  for (const si of sharedXml.split(/<si>/).slice(1)) {
    const parts = [...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1]));
    shared.push(parts.join(''));
  }
  const sheetNames = [...workbook.toString('utf8').matchAll(/<sheet[^>]*name="([^"]*)"/g)]
    .map((m) => decodeEntities(m[1]));
  const sheetFiles = [...files.keys()]
    .filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));

  const outSheets = [];
  sheetFiles.forEach((name, idx) => {
    const xml = files.get(name).toString('utf8');
    const rows = [];
    for (const rowMatch of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const cells = [];
      for (const c of rowMatch[1].matchAll(/<c\s+([^>]*)>([\s\S]*?)<\/c>|<c\s+([^>]*)\/>/g)) {
        const attrs = c[1] || c[3] || '';
        const inner = c[2] || '';
        const ref = attrs.match(/r="([A-Z]+\d+)"/i)?.[1] || '';
        const type = attrs.match(/t="([^"]+)"/)?.[1] || '';
        let value = '';
        if (type === 's') {
          const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
          value = shared[Number(v)] ?? '';
        } else if (type === 'inlineStr') {
          value = [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1])).join('');
        } else if (type === 'str' || type === 'e') {
          value = xmlText(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] || '');
        } else if (type === 'b') {
          value = inner.includes('<v>1</v>') ? 'TRUE' : 'FALSE';
        } else {
          value = xmlText(inner.match(/<v>([\s\S]*?)<\/v>/)?.[1] || '');
        }
        const col = ref ? columnIndex(ref) : cells.length;
        while (cells.length < col) cells.push('');
        cells[col] = value;
      }
      rows.push(cells);
    }
    outSheets.push({ name: sheetNames[idx] || `Sheet${idx + 1}`, rows });
  });

  const text = outSheets.map((s) => [
    `## ورقة: ${s.name}`,
    ...s.rows.map((r) => r.join('\t')),
  ].join('\n')).join('\n\n').trim();
  return {
    kind: 'xlsx', text, sheets: outSheets,
    meta: { sheets: outSheets.map((s) => ({ name: s.name, rows: s.rows.length })) },
    warnings: [
      'استخراج خلايا أساسي: القيم المخزنة فقط، بلا تقييم صيغ (formulas) ولا تنسيق ولا رسوم.',
      ...(text ? [] : ['لم تُستخرج خلايا من الملف.']),
    ],
  };
}

export function extractPptx(buffer) {
  const files = parseZip(buffer);
  const slideFiles = [...files.keys()]
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
  if (!slideFiles.length) throw httpError(400, 'ليس ملف PPTX صالحًا (لا شرائح ppt/slides)');
  const slides = slideFiles.map((name, idx) => {
    const xml = files.get(name).toString('utf8');
    const paragraphs = [];
    for (const p of xml.split(/<a:p>/).slice(1)) {
      const parts = [...p.matchAll(/<a:t>([\s\S]*?)<\/a:t>/g)].map((m) => xmlText(m[1]));
      if (parts.length) paragraphs.push(parts.join(''));
    }
    return { number: idx + 1, paragraphs };
  });
  const text = slides.map((s) => [`## شريحة ${s.number}`, ...s.paragraphs].join('\n')).join('\n\n').trim();
  return {
    kind: 'pptx', text,
    meta: { slides: slides.length },
    warnings: text ? [] : ['لم يُستخرج نص من الشرائح (قد تكون صورًا).'],
  };
}

/* ---------------- Export ---------------- */

const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function contentLines(content) {
  return String(content ?? '').replace(/\r\n/g, '\n').split('\n');
}

export function createDocx(title, content) {
  const lines = contentLines(content);
  const paras = [];
  const para = (text, { heading = false, bullet = false } = {}) => {
    const size = heading ? 36 : 24;
    const bold = heading ? '<w:b/><w:bCs/>' : '';
    const prefix = bullet ? '• ' : '';
    return '<w:p><w:pPr><w:bidi/><w:jc w:val="right"/>' +
      (heading ? '<w:pStyle w:val="Heading1"/>' : '') +
      `</w:pPr><w:r><w:rPr>${bold}<w:rtl/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>` +
      `<w:t xml:space="preserve">${xmlEscape(prefix + text)}</w:t></w:r></w:p>`;
  };
  if (title) paras.push(para(title, { heading: true }));
  for (const line of lines) {
    if (/^#{1,3}\s+/.test(line)) paras.push(para(line.replace(/^#{1,3}\s+/, ''), { heading: true }));
    else if (/^\s*[-*]\s+/.test(line)) paras.push(para(line.replace(/^\s*[-*]\s+/, ''), { bullet: true }));
    else paras.push(para(line.replace(/\*\*/g, '')));
  }
  const documentXml = XML_DECL +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${paras.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>` +
    '<w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>';
  return createZip([
    {
      name: '[Content_Types].xml',
      data: XML_DECL + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    },
    { name: 'word/document.xml', data: documentXml },
    {
      name: 'word/styles.xml',
      data: XML_DECL + '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>' +
        '<w:pPr><w:bidi/></w:pPr><w:rPr><w:b/><w:bCs/><w:rtl/></w:rPr></w:style></w:styles>',
    },
    {
      name: 'word/_rels/document.xml.rels',
      data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    },
  ]);
}

function columnLetters(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) { const r = (n - 1) % 26; out = String.fromCharCode(65 + r) + out; n = Math.floor((n - 1) / 26); }
  return out;
}

export function rowsFromContent(content) {
  return contentLines(content)
    .filter((l) => l.trim() !== '')
    .map((l) => (l.includes('\t') ? l.split('\t') : [l.replace(/^#{1,3}\s+/, '').replace(/\*\*/g, '')]));
}

export function createXlsx(title, rows) {
  const safeRows = (Array.isArray(rows) && rows.length ? rows : [['لا بيانات']])
    .slice(0, 5000).map((r) => (Array.isArray(r) ? r : [r]).slice(0, 50));
  const sheetRows = safeRows.map((row, ri) => {
    const cells = row.map((cell, ci) => {
      const ref = `${columnLetters(ci)}${ri + 1}`;
      if (typeof cell === 'number' && Number.isFinite(cell)) return `<c r="${ref}"><v>${cell}</v></c>`;
      if (typeof cell === 'boolean') return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`;
      return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell ?? '')}</t></is></c>`;
    }).join('');
    return `<row r="${ri + 1}">${cells}</row>`;
  }).join('');
  const sheetName = xmlEscape(String(title || 'البيانات').slice(0, 31) || 'البيانات');
  return createZip([
    {
      name: '[Content_Types].xml',
      data: XML_DECL + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      data: XML_DECL + '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets><sheet name="${sheetName}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    },
    {
      name: 'xl/worksheets/sheet1.xml',
      data: XML_DECL + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<sheetViews><sheetView workbookViewId="0" rightToLeft="1"/></sheetViews>' +
        `<sheetData>${sheetRows}</sheetData></worksheet>`,
    },
  ]);
}

export function createCsv(rows) {
  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // BOM so Excel opens Arabic UTF-8 correctly.
  return Buffer.from('\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n'), 'utf8');
}

/* Minimal PPTX: title slide + content slides chunked by lines. */
function pptxTextBox(id, name, x, y, cx, cy, paragraphs, fontSize, bold) {
  const paras = paragraphs.map((text) =>
    `<a:p><a:pPr rtl="1" algn="r"><a:defRPr sz="${fontSize}"/></a:pPr>` +
    `<a:r><a:rPr lang="ar-EG" sz="${fontSize}"${bold ? ' b="1"' : ''}>` +
    '<a:latin typeface="Calibri"/><a:cs typeface="Calibri"/></a:rPr>' +
    `<a:t>${xmlEscape(text)}</a:t></a:r></a:p>`).join('');
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
    `<p:txBody><a:bodyPr wrap="square"><a:normAutofit/></a:bodyPr><a:lstStyle/>${paras}</p:txBody></p:sp>`;
}
function pptxSlide(title, lines) {
  const shapes = [
    pptxTextBox(2, 'Title', 457200, 274638, 8229600, 1143000, [title], 3200, true),
    ...(lines.length ? [pptxTextBox(3, 'Body', 457200, 1600200, 8229600, 4114800, lines, 1800, false)] : []),
  ].join('');
  return XML_DECL +
    '<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
    'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
    `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/>' +
    '<a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>' +
    `${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
}

export function createPptx(title, content) {
  const lines = contentLines(content)
    .map((l) => l.replace(/^#{1,3}\s+/, '').replace(/^\s*[-*]\s+/, '• ').replace(/\*\*/g, ''))
    .filter((l) => l.trim() !== '');
  const slides = [{ title: title || 'عرض تقديمي', lines: [] }];
  for (let i = 0; i < lines.length; i += 8) {
    slides.push({ title: title || 'عرض تقديمي', lines: lines.slice(i, i + 8) });
  }
  const slideOverrides = slides.map((_, i) =>
    `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`).join('');
  const slideIds = slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 2}"/>`).join('');
  const presRels = [
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>',
    ...slides.map((_, i) =>
      `<Relationship Id="rId${i + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${i + 1}.xml"/>`),
  ].join('');

  const entries = [
    {
      name: '[Content_Types].xml',
      data: XML_DECL + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>' +
        '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>' +
        '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>' +
        '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
        `${slideOverrides}</Types>`,
    },
    {
      name: '_rels/.rels',
      data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
    },
    {
      name: 'ppt/presentation.xml',
      data: XML_DECL + '<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
        `<p:sldIdLst>${slideIds}</p:sldIdLst>` +
        '<p:sldSz cx="9144000" cy="6858000" type="screen4x3"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>',
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data: XML_DECL + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${presRels}</Relationships>`,
    },
    {
      name: 'ppt/slideMasters/slideMaster1.xml',
      data: XML_DECL + '<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">' +
        '<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
        '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>' +
        '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>' +
        '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
        '<p:txStyles><p:titleStyle><a:lvl1pPr rtl="1" algn="r"><a:defRPr sz="3200"/></a:lvl1pPr></p:titleStyle>' +
        '<p:bodyStyle><a:lvl1pPr rtl="1" algn="r"><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle>' +
        '<p:otherStyle><a:lvl1pPr rtl="1" algn="r"><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>',
    },
    {
      name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>',
    },
    {
      name: 'ppt/slideLayouts/slideLayout1.xml',
      data: XML_DECL + '<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
        'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank">' +
        '<p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
        '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld>' +
        '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>',
    },
    {
      name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>',
    },
    {
      name: 'ppt/theme/theme1.xml',
      data: XML_DECL + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Office Theme">' +
        '<a:themeElements><a:clrScheme name="Office">' +
        '<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1><a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
        '<a:dk2><a:srgbClr val="1F497D"/></a:dk2><a:lt2><a:srgbClr val="EEECE1"/></a:lt2>' +
        '<a:accent1><a:srgbClr val="4F81BD"/></a:accent1><a:accent2><a:srgbClr val="C0504D"/></a:accent2>' +
        '<a:accent3><a:srgbClr val="9BBB59"/></a:accent3><a:accent4><a:srgbClr val="8064A2"/></a:accent4>' +
        '<a:accent5><a:srgbClr val="4BACC6"/></a:accent5><a:accent6><a:srgbClr val="F79646"/></a:accent6>' +
        '<a:hlink><a:srgbClr val="0000FF"/></a:hlink><a:folHlink><a:srgbClr val="800080"/></a:folHlink></a:clrScheme>' +
        '<a:fontScheme name="Office"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface="Calibri"/></a:majorFont>' +
        '<a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface="Calibri"/></a:minorFont></a:fontScheme>' +
        '<a:fmtScheme name="Office"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
        '<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"/></a:gs>' +
        '<a:gs pos="100000"><a:schemeClr val="phClr"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>' +
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>' +
        '<a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>' +
        '<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln>' +
        '<a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>' +
        '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle>' +
        '<a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>' +
        '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill>' +
        '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst>' +
        '</a:fmtScheme></a:themeElements></a:theme>',
    },
  ];
  slides.forEach((slide, i) => {
    entries.push({ name: `ppt/slides/slide${i + 1}.xml`, data: pptxSlide(slide.title, slide.lines) });
    entries.push({
      name: `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      data: XML_DECL + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>',
    });
  });
  return createZip(entries);
}
