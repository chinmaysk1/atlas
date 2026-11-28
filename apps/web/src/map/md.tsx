// Light markdown for notes: paragraphs, "- " lists, **bold**, *italic*, `code`. No HTML passes through.
import type { ReactNode } from 'react';

function inline(s: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\*[^*]+\*|_[^_]+_)/g;
  let last = 0, m: RegExpExecArray | null, i = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    const t = m[0], k = `${key}-${i++}`;
    if (t.startsWith('**')) out.push(<strong key={k}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('`')) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else out.push(<em key={k}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

export function Md({ text, empty = 'Add details' }: { text: string; empty?: string }) {
  const blocks: ReactNode[] = [];
  let list: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push(<p key={blocks.length}>{inline(para.join(' '), `p${blocks.length}`)}</p>);
    if (list.length)
      blocks.push(
        <ul key={blocks.length}>
          {list.map((l, i) => (
            <li key={i}>{inline(l, `l${blocks.length}-${i}`)}</li>
          ))}
        </ul>,
      );
    para = [];
    list = [];
  };
  for (const raw of text.split('\n')) {
    const l = raw.trim();
    const li = /^[-*]\s+(.*)/.exec(l);
    if (li) {
      if (para.length) {
        const p = para;
        para = [];
        blocks.push(<p key={blocks.length}>{inline(p.join(' '), `p${blocks.length}`)}</p>);
      }
      list.push(li[1]!);
    } else if (!l) flush();
    else {
      if (list.length) flush();
      para.push(l);
    }
  }
  flush();
  return <div className={`md${blocks.length ? '' : ' empty'}`}>{blocks.length ? blocks : <p>{empty}</p>}</div>;
}
