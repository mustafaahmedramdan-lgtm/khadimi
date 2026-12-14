'use strict';
/* Khadimi quick local tools: no network, no eval. */
(function (root) {
  function calculate(expression) {
    const input = String(expression || '').trim();
    if (!input) throw new Error('اكتب عملية حسابية الأول، مثال: (12 + 8) * 3');
    if (input.length > 200) throw new Error('العملية طويلة قوي. قصّرها شوية.');
    if (!/^[0-9+\-*/%().,\s]+$/.test(input)) {
      throw new Error('الحاسبة بتقبل أرقام و + - * / % وأقواس بس.');
    }
    const src = input.replace(/,/g, '.').replace(/\s+/g, '');
    let pos = 0;
    const peek = () => src[pos] || '';
    function parseExpression() {
      let value = parseTerm();
      while (peek() === '+' || peek() === '-') {
        const op = src[pos++];
        const right = parseTerm();
        value = op === '+' ? value + right : value - right;
      }
      return value;
    }
    function parseTerm() {
      let value = parseFactor();
      while (peek() === '*' || peek() === '/' || peek() === '%') {
        const op = src[pos++];
        const right = parseFactor();
        if ((op === '/' || op === '%') && right === 0) throw new Error('مينفعش نقسم على صفر.');
        value = op === '*' ? value * right : op === '/' ? value / right : value % right;
      }
      return value;
    }
    function parseFactor() {
      if (peek() === '+') { pos++; return parseFactor(); }
      if (peek() === '-') { pos++; return -parseFactor(); }
      if (peek() === '(') {
        pos++;
        const value = parseExpression();
        if (peek() !== ')') throw new Error('في قوس مش مقفول. راجع العملية.');
        pos++;
        return value;
      }
      const match = src.slice(pos).match(/^(?:\d+(?:\.\d*)?|\.\d+)/);
      if (!match) throw new Error('في حاجة مش مفهومة في العملية. راجع الأرقام والعلامات.');
      pos += match[0].length;
      return Number(match[0]);
    }
    const result = parseExpression();
    if (pos !== src.length) throw new Error('في حاجة زيادة في آخر العملية. راجعها.');
    if (!Number.isFinite(result)) throw new Error('النتيجة كبيرة قوي أو مش صالحة.');
    return Math.round(result * 1e12) / 1e12;
  }

  const UNITS = {
    length: { label: 'طول', units: { mm: ['ملليمتر', 0.001], cm: ['سنتيمتر', 0.01], m: ['متر', 1], km: ['كيلومتر', 1000], inch: ['بوصة', 0.0254], foot: ['قدم', 0.3048], mile: ['ميل', 1609.344] } },
    mass: { label: 'وزن', units: { g: ['جرام', 0.001], kg: ['كيلو', 1], ton: ['طن', 1000], pound: ['رطل', 0.45359237], ounce: ['أونصة', 0.028349523125] } },
    volume: { label: 'حجم', units: { ml: ['ملليلتر', 0.001], liter: ['لتر', 1], gallon: ['جالون أمريكي', 3.785411784] } },
    data: { label: 'بيانات', units: { byte: ['بايت', 1], kb: ['كيلوبايت', 1024], mb: ['ميجابايت', 1024 ** 2], gb: ['جيجابايت', 1024 ** 3], tb: ['تيرابايت', 1024 ** 4] } },
    time: { label: 'وقت', units: { second: ['ثانية', 1], minute: ['دقيقة', 60], hour: ['ساعة', 3600], day: ['يوم', 86400], week: ['أسبوع', 604800] } },
    temperature: { label: 'حرارة', units: { c: ['درجة مئوية', 1], f: ['فهرنهايت', 1], k: ['كلفن', 1] } },
  };

  function convertUnit(category, value, from, to) {
    const group = UNITS[category];
    const n = Number(value);
    if (!group || !group.units[from] || !group.units[to]) throw new Error('اختار نوع التحويل والوحدتين صح.');
    if (!Number.isFinite(n)) throw new Error('اكتب رقم صحيح الأول.');
    let result;
    if (category === 'temperature') {
      const celsius = from === 'c' ? n : from === 'f' ? (n - 32) * 5 / 9 : n - 273.15;
      result = to === 'c' ? celsius : to === 'f' ? celsius * 9 / 5 + 32 : celsius + 273.15;
    } else {
      result = n * group.units[from][1] / group.units[to][1];
    }
    if (!Number.isFinite(result)) throw new Error('النتيجة كبيرة قوي أو مش صالحة.');
    return Math.round(result * 1e10) / 1e10;
  }

  function textStats(text) {
    const value = String(text || '');
    const words = value.trim() ? value.trim().split(/\s+/).filter(Boolean).length : 0;
    const sentences = value.split(/[.!؟?]+/).map((s) => s.trim()).filter(Boolean).length;
    return {
      words,
      characters: [...value].length,
      charactersNoSpaces: [...value.replace(/\s/g, '')].length,
      sentences,
      readingMinutes: words ? Math.max(1, Math.ceil(words / 180)) : 0,
    };
  }

  function generatePassword(length = 20, symbols = true, randomValues) {
    const size = Math.min(64, Math.max(12, Math.floor(Number(length) || 20)));
    const groups = [
      'abcdefghijkmnopqrstuvwxyz',
      'ABCDEFGHJKLMNPQRSTUVWXYZ',
      '23456789',
      ...(symbols ? ['!@#$%^&*()-_=+[]{}'] : []),
    ];
    const alphabet = groups.join('');
    const random = randomValues || ((array) => root.crypto.getRandomValues(array));
    const pick = (chars) => {
      const limit = Math.floor(256 / chars.length) * chars.length;
      const byte = new Uint8Array(1);
      do { random(byte); } while (byte[0] >= limit);
      return chars[byte[0] % chars.length];
    };
    const chars = groups.map(pick);
    while (chars.length < size) chars.push(pick(alphabet));
    for (let i = chars.length - 1; i > 0; i--) {
      const byte = new Uint8Array(1);
      random(byte);
      const j = byte[0] % (i + 1);
      [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
  }

  const api = { calculate, convertUnit, textStats, generatePassword, UNITS };
  root.KhadimiQuickTools = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
