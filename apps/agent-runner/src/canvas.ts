// Read-only Canvas client using the browser session cookies the Canvas keepalive maintains on the VM
// (mounted read-only; this never writes them back). Base URL and cookie file come from the environment.
import { readFileSync } from 'node:fs';

export class CanvasAuthError extends Error {}

interface Cookie {
  name: string;
  value: string;
  domain?: string;
}

export interface CanvasItem {
  /** `canvas:<type>:<id>`, the ref used in sources and suggestions. */
  ref: string;
  type: string;
  id: string;
  title: string;
  course: string | null;
  courseId: number | null;
  due: string | null;
  url: string | null;
  submitted: boolean;
  excerpt: string;
}

export function cookieHeader(file: string, baseUrl: string): string {
  const host = new URL(baseUrl).hostname;
  const all = JSON.parse(readFileSync(file, 'utf8')) as Cookie[];
  const mine = all.filter((c) => {
    const d = (c.domain ?? host).replace(/^\./, '');
    return host === d || host.endsWith(`.${d}`);
  });
  if (!mine.length) throw new CanvasAuthError('no Canvas cookies for that host in the cookie file');
  return mine.map((c) => `${c.name}=${c.value}`).join('; ');
}

function text(html: string | null | undefined): string {
  return (html ?? '')
    .replace(/<(br|\/p|\/div|\/li|\/h\d)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

export class Canvas {
  constructor(
    private baseUrl: string,
    private cookie: string,
    private fetchImpl: typeof fetch = fetch,
  ) {}

  private async get(url: string): Promise<{ data: unknown; next: string | null }> {
    const res = await this.fetchImpl(url.startsWith('http') ? url : `${this.baseUrl}${url}`, {
      headers: { cookie: this.cookie, accept: 'application/json' },
      redirect: 'manual',
    });
    if (res.status === 401 || (res.status >= 300 && res.status < 400))
      throw new CanvasAuthError('the Canvas session expired (the keepalive needs a fresh canvas-mcp login)');
    if (!res.ok) throw new Error(`Canvas ${res.status} for ${url.split('?')[0]}`);
    let body = await res.text();
    if (body.startsWith('while(1);')) body = body.slice('while(1);'.length);
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') ?? '')?.[1] ?? null;
    return { data: body ? JSON.parse(body) : null, next };
  }

  private async all<T>(url: string, maxPages = 10): Promise<T[]> {
    const out: T[] = [];
    let u: string | null = url;
    for (let i = 0; u && i < maxPages; i++) {
      const r: { data: unknown; next: string | null } = await this.get(u);
      out.push(...((r.data as T[]) ?? []));
      u = r.next;
    }
    return out;
  }

  /** Everything due or scheduled in the next `days` days, plus announcements from the last `announcementDays`. */
  async upcoming(now: Date, days: number, announcementDays: number): Promise<CanvasItem[]> {
    const end = new Date(now.getTime() + days * 86_400_000);
    const q = new URLSearchParams({ start_date: now.toISOString(), end_date: end.toISOString(), per_page: '100' });
    type Planner = {
      plannable_type: string;
      plannable_id: number | string;
      plannable_date?: string | null;
      plannable?: { title?: string; name?: string; due_at?: string | null; message?: string; description?: string };
      context_name?: string | null;
      course_id?: number | null;
      html_url?: string | null;
      submissions?: { submitted?: boolean } | false;
    };
    const planner = await this.all<Planner>(`/api/v1/planner/items?${q}`);
    const items: CanvasItem[] = planner
      .filter((p) => p.plannable_type !== 'announcement' && p.plannable_type !== 'planner_note')
      .map((p) => ({
        ref: `canvas:${p.plannable_type}:${p.plannable_id}`,
        type: p.plannable_type,
        id: String(p.plannable_id),
        title: p.plannable?.title ?? p.plannable?.name ?? '(untitled)',
        course: p.context_name ?? null,
        courseId: p.course_id ?? null,
        due: p.plannable?.due_at ?? p.plannable_date ?? null,
        url: p.html_url ? new URL(p.html_url, this.baseUrl).href : null,
        submitted: !!(p.submissions && p.submissions.submitted),
        excerpt: text(p.plannable?.description ?? '').slice(0, 600),
      }));

    const courses = await this.all<{ id: number; name: string }>('/api/v1/courses?enrollment_state=active&per_page=100');
    if (courses.length) {
      const aq = new URLSearchParams({ start_date: new Date(now.getTime() - announcementDays * 86_400_000).toISOString().slice(0, 10), per_page: '100' });
      for (const c of courses) aq.append('context_codes[]', `course_${c.id}`);
      const names = new Map(courses.map((c) => [`course_${c.id}`, c]));
      const anns = await this.all<{ id: number; title: string; message?: string; posted_at?: string; context_code?: string; html_url?: string }>(`/api/v1/announcements?${aq}`);
      for (const a of anns) {
        const c = a.context_code ? names.get(a.context_code) : undefined;
        items.push({
          ref: `canvas:announcement:${a.id}`,
          type: 'announcement',
          id: String(a.id),
          title: a.title,
          course: c?.name ?? null,
          courseId: c?.id ?? null,
          due: null,
          url: a.html_url ?? null,
          submitted: false,
          excerpt: text(a.message).slice(0, 800),
        });
      }
    }
    return items;
  }
}
