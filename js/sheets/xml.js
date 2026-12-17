// A small, strict XML reader for the parts of an .xlsx file.
//
// General-purpose XML parsers are where spreadsheet imports get hurt: external
// entities that read local files or call out to the network (XXE), and nested
// entity definitions that expand to gigabytes ("billion laughs"). This reader
// has no DTD support at all. A document that declares one is refused, and the
// only entities it knows are the five XML predefines and numeric character
// references. It builds a plain tree and nothing else.

export class XmlError extends Error {}

const PREDEFINED = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const MAX_DEPTH = 64;

function decode(s) {
  if (!s.includes('&')) return s;
  return s.replace(/&([^;&\s]{1,10});/g, (m, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X'
        ? parseInt(name.slice(2), 16)
        : parseInt(name.slice(1), 10);
      if (!Number.isInteger(code) || code < 0 || code > 0x10ffff) throw new XmlError('Bad character reference');
      return String.fromCodePoint(code);
    }
    if (!(name in PREDEFINED)) throw new XmlError(`Unknown entity &${name};`);
    return PREDEFINED[name];
  });
}

// Namespace prefixes are dropped: "x:row" and "row" are the same element to
// a spreadsheet, whichever program wrote it.
const local = (name) => name.slice(name.indexOf(':') + 1);

/**
 * Parse a document into { name, attrs, children, text }. Text is only kept
 * for elements whose text the caller asked for (`keepText`), which keeps a
 * sheet of a hundred thousand cells from holding every bit of whitespace.
 */
export function parseXml(xml, { keepText = () => true } = {}) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new XmlError('Documents with a DTD are not accepted');
  const root = { name: '#document', attrs: {}, children: [], text: '' };
  const stack = [root];
  const tagRe = /<(\/?)([A-Za-z_][\w.:-]*)((?:\s+[A-Za-z_][\w.:-]*\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
  const attrRe = /([A-Za-z_][\w.:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let i = 0;
  const n = xml.length;
  while (i < n) {
    const lt = xml.indexOf('<', i);
    const textEnd = lt < 0 ? n : lt;
    if (textEnd > i) {
      const top = stack[stack.length - 1];
      if (top.keep) top.text += decode(xml.slice(i, textEnd));
    }
    if (lt < 0) break;
    i = lt;
    if (xml.startsWith('<?', i)) {
      const end = xml.indexOf('?>', i);
      if (end < 0) throw new XmlError('Unterminated processing instruction');
      i = end + 2;
      continue;
    }
    if (xml.startsWith('<!--', i)) {
      const end = xml.indexOf('-->', i);
      if (end < 0) throw new XmlError('Unterminated comment');
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<![CDATA[', i)) {
      const end = xml.indexOf(']]>', i);
      if (end < 0) throw new XmlError('Unterminated CDATA');
      const top = stack[stack.length - 1];
      if (top.keep) top.text += xml.slice(i + 9, end);
      i = end + 3;
      continue;
    }
    if (xml.startsWith('<!', i)) throw new XmlError('Declarations are not accepted');
    tagRe.lastIndex = i;
    const m = tagRe.exec(xml);
    if (!m) throw new XmlError('Malformed tag');
    i = tagRe.lastIndex;
    const [, closing, rawName, rawAttrs, selfClosing] = m;
    const name = local(rawName);
    if (closing) {
      const top = stack.pop();
      if (!top || top === root || top.name !== name) throw new XmlError('Mismatched tags');
      continue;
    }
    const attrs = {};
    for (const a of rawAttrs.matchAll(attrRe)) attrs[local(a[1])] = decode(a[2] ?? a[3]);
    const parent = stack[stack.length - 1];
    const el = { name, attrs, children: [], text: '', keep: parent.keep || keepText(name) };
    parent.children.push(el);
    if (!selfClosing) {
      if (stack.length > MAX_DEPTH) throw new XmlError('The document is nested too deeply');
      stack.push(el);
    }
  }
  if (stack.length !== 1) throw new XmlError('Unclosed tags');
  return root;
}

/** Direct children with a name. */
export const kids = (el, name) => (el ? el.children.filter((c) => c.name === name) : []);
export const kid = (el, name) => (el ? el.children.find((c) => c.name === name) : undefined);

/** The first descendant with a name, depth first. */
export function find(el, name) {
  if (!el) return undefined;
  for (const c of el.children) {
    if (c.name === name) return c;
    const f = find(c, name);
    if (f) return f;
  }
  return undefined;
}

/** All of an element's text, including its descendants', in document order. */
export function textOf(el) {
  if (!el) return '';
  let s = el.text;
  for (const c of el.children) s += textOf(c);
  return s;
}

const XML_ESC = { '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' };

/** Escape text for XML, dropping characters XML 1.0 cannot carry at all. */
export function escapeXml(s) {
  return String(s)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/[<>&"']/g, (ch) => XML_ESC[ch]);
}
