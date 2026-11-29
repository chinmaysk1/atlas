// The read-only Canvas client: cookies for the Canvas host only, the `while(1);` guard, pagination,
// and an expired session (redirect to SSO) reported as such.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { Canvas, CanvasAuthError, cookieHeader } from '../src/canvas';

const dir = mkdtempSync(join(tmpdir(), 'atlas-canvas-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const BASE = 'https://canvas.example.edu';

function fakeFetch(routes: Record<string, { status?: number; body?: unknown; link?: string }>) {
  const seen: { url: string; cookie: string | null }[] = [];
  const f = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, cookie: new Headers(init?.headers).get('cookie') });
    const key = Object.keys(routes).find((k) => url.includes(k));
    const r = key ? routes[key]! : { status: 404 };
    return new Response(r.body === undefined ? '' : `while(1);${JSON.stringify(r.body)}`, {
      status: r.status ?? 200,
      headers: r.link ? { link: r.link } : {},
    });
  }) as typeof fetch;
  return { f, seen };
}

describe('canvas client', () => {
  it('sends only the Canvas host’s cookies', () => {
    const file = join(dir, 'cookies.json');
    writeFileSync(
      file,
      JSON.stringify([
        { name: 'canvas_session', value: 's1', domain: 'canvas.example.edu' },
        { name: '_csrf_token', value: 't1', domain: '.canvas.example.edu' },
        { name: 'idp', value: 'nope', domain: 'idp.example.edu' },
      ]),
    );
    expect(cookieHeader(file, BASE)).toBe('canvas_session=s1; _csrf_token=t1');
    writeFileSync(file, JSON.stringify([{ name: 'x', value: 'y', domain: 'other.org' }]));
    expect(() => cookieHeader(file, BASE)).toThrow(CanvasAuthError);
  });

  it('reads planner items (paginated) and announcements into refs', async () => {
    const { f, seen } = fakeFetch({
      '/api/v1/planner/items?': {
        body: [{ plannable_type: 'assignment', plannable_id: 11, plannable: { title: 'HW 3', due_at: '2026-12-01T23:59:00Z', description: '<p>Do <b>it</b>&amp; more</p>' }, context_name: 'CSC 365', course_id: 5, html_url: '/courses/5/assignments/11', submissions: { submitted: false } }],
        link: `<${BASE}/api/v1/planner/items/page2>; rel="next"`,
      },
      '/planner/items/page2': { body: [{ plannable_type: 'quiz', plannable_id: 12, plannable: { title: 'Quiz' }, plannable_date: '2026-12-02T10:00:00Z', course_id: 5, submissions: false }] },
      '/api/v1/courses': { body: [{ id: 5, name: 'CSC 365' }] },
      '/api/v1/announcements': { body: [{ id: 99, title: 'Exam moved', message: '<p>Now on Friday</p>', context_code: 'course_5', html_url: `${BASE}/courses/5/discussion_topics/99` }] },
    });
    const items = await new Canvas(BASE, 'canvas_session=s1', f).upcoming(new Date('2026-11-28T00:00:00Z'), 14, 7);
    expect(items.map((i) => i.ref)).toEqual(['canvas:assignment:11', 'canvas:quiz:12', 'canvas:announcement:99']);
    expect(items[0]).toMatchObject({ title: 'HW 3', url: `${BASE}/courses/5/assignments/11`, excerpt: 'Do it& more', course: 'CSC 365' });
    expect(items[2]).toMatchObject({ course: 'CSC 365', excerpt: 'Now on Friday' });
    expect(seen.every((s) => s.cookie === 'canvas_session=s1')).toBe(true);
    expect(seen.find((s) => s.url.includes('announcements'))!.url).toContain('context_codes%5B%5D=course_5');
  });

  it('a redirect to the login page means the session expired', async () => {
    const { f } = fakeFetch({ '/api/v1/planner/items': { status: 302 } });
    await expect(new Canvas(BASE, 'c=1', f).upcoming(new Date(), 14, 7)).rejects.toThrow(/session expired/);
  });
});

describe('canvas class places', () => {
  it('names a class place from the course: code + short name, without sections or term codes', async () => {
    const { coursePlaceTitle, courseCode, matchCoursePlace } = await import('../src/jobs/canvas');
    expect(coursePlaceTitle('CSC-4553-01 Operating Systems (2268)')).toBe('CSC 4553 Operating Systems');
    expect(coursePlaceTitle('CSC 4184 Online Communities')).toBe('CSC 4184 Online Communities');
    // the real Cal Poly Canvas format: section "S01" + term code after the course code
    expect(coursePlaceTitle('CSC-4553-S01-2268 - Introduction to Operating Systems')).toBe('CSC 4553 Introduction to Operating Systems');
    expect(courseCode('CSC-4553-S01-2268 - Introduction to Operating Systems')).toBe('CSC 4553');
    expect(coursePlaceTitle('csc365')).toBe('CSC 365');
    expect(coursePlaceTitle('UI/UX')).toBe('UI/UX');
    expect(coursePlaceTitle(null)).toBe('Other coursework');
    expect(courseCode('CSC-365-01')).toBe('CSC 365');
    const places = [{ id: 'a', name: 'CSC 365' }, { id: 'b', name: 'UI/UX course' }, { id: 'c', name: 'CSC 4553 Operating Systems' }];
    expect(matchCoursePlace('CSC-365-01 Databases', places)?.id).toBe('a');
    expect(matchCoursePlace('UI/UX', places)?.id).toBe('b');
    expect(matchCoursePlace('CSC 4553', places)?.id).toBe('c');
    expect(matchCoursePlace('CSC 4184 Online Communities', places)).toBeUndefined();
  });
});
