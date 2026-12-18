// SUGGESTION TUNING (S7) e2e, shared by rules-iphone.spec.ts (desktop, phone, iphone) and rules-webkit-iphone.spec.ts
// (Safari's engine): a rules proposal in the inbox (its changes, Show full list, Propose → "Agent is revising…" →
// the agent's reply and what it changed, Couldn't revise · Try again, a usage wait, Approve, Dismiss), the weekly
// review replacing a waiting proposal, Settings → Suggestion rules (the pending proposal, one list with where each
// rule applies, a hand edit that becomes yours, the version history with Revert), the Activity row with Undo, and
// an open panel covering the To do and inbox buttons with their badges. The runner is faked: the test is the agent
// (a propose token through MCP, like the runner's), so nothing here needs Claude.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { addTask, api, day, deleteMade, press } from './due';
import { openMap, T } from './place-drag';
import { badgesUnder, shot, todo } from './todo';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type A = any;

const touch = () => !!test.info().project.use.hasTouch;
const stamp = () => `${test.info().project.name} ${Date.now()}`;

/** A propose-scope token standing in for the runner: only the agent that proposed a rules change may revise it. */
async function tuner(page: Page): Promise<string> {
  const tok = await api(page, 'POST', '/tokens', { name: `e2e tuner ${stamp()}`, scope: 'propose' });
  return tok.secret as string;
}

/** One MCP tool call as that agent; returns the tool's JSON answer (throws on a tool error). */
export async function mcp(page: Page, secret: string, name: string, args: Record<string, unknown> = {}): Promise<A> {
  return page.evaluate(
    async ([secret, name, args]) => {
      const r = await fetch('/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${secret}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      const t = await r.text();
      const line = t.trim().startsWith('{') ? t : (t.split('\n').find((l) => l.startsWith('data:')) ?? '').slice(5);
      const json = JSON.parse(line);
      if (json.error) throw new Error(`${name}: ${JSON.stringify(json.error)}`);
      const text = json.result?.content?.[0]?.text ?? '';
      if (json.result?.isError) throw new Error(`${name}: ${text}`);
      try {
        return JSON.parse(text);
      } catch {
        return text;
      }
    },
    [secret, name, args] as const,
  );
}

/** Three decisions to cite: notes the agent proposes and the user dismisses. */
async function decisions(page: Page, secret: string, n = 3): Promise<string[]> {
  const world = await api(page, 'GET', '/world');
  const parentId = world.places.find((p: A) => p.name === 'Spotter').id;
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const r = await mcp(page, secret, 'propose', { op: { op: 'create_node', node: { kind: 'note', title: `rules e2e decision ${stamp()} ${i}`, parentId } }, reason: 'e2e' });
    await api(page, 'POST', `/suggestions/${r.suggestionId}/dismiss`);
    ids.push(r.suggestionId);
  }
  return ids;
}

const mine = new Map<string, string>(); // proposal id → the agent's token
/** Files a rules proposal that adds one rule (for chat imports), backed by three dismissals; returns its id. */
async function fileRules(page: Page, secret: string, text: string): Promise<string> {
  await clearRules(page);
  const cur = await api(page, 'GET', '/rules');
  const evidence = await decisions(page, secret);
  const op = {
    op: 'set_rules',
    baseVersion: cur.version,
    rules: [...cur.rules, { id: 'new-1', text, applies: ['extract'], origin: 'tune' }],
    changes: [{ ruleId: 'new-1', kind: 'add', why: 'You dismissed every one of these', evidence, source: 'decisions' }],
  };
  const r = await mcp(page, secret, 'propose', { op, reason: 'Weekly review of 3 new approvals and dismissals' });
  expect(r.proposed, JSON.stringify(r)).toBe(true);
  mine.set(r.suggestionId, secret);
  return r.suggestionId as string;
}

/** Leaves no rules proposal waiting (one at a time), finishing any revision first. */
async function clearRules(page: Page) {
  const list = await api(page, 'GET', '/suggestions?state=pending');
  for (const s of list.suggestions.filter((x: A) => x.op.op === 'set_rules')) {
    const secret = mine.get(s.id);
    if (secret && (s.revision?.state === 'queued' || s.revision?.state === 'working')) {
      if (s.revision.state === 'queued') await mcp(page, secret, 'claim_revision').catch(() => undefined);
      await mcp(page, secret, 'fail_revision', { id: s.id, error: 'e2e cleanup' }).catch(() => undefined);
    }
    await api(page, 'POST', `/suggestions/${s.id}/dismiss`);
  }
}

const rows = (page: Page, where: '.tray' | '.settings', id: string) => {
  const row = page.locator(`${where} [data-rules="${id}"]`);
  return {
    row,
    approve: row.getByRole('button', { name: 'Approve', exact: true }),
    propose: row.getByRole('button', { name: 'Propose', exact: true }),
    dismiss: row.getByRole('button', { name: 'Dismiss', exact: true }),
    full: row.getByRole('button', { name: /^(Show|Hide) full list$/ }),
    box: row.getByRole('textbox', { name: 'Tell the agent what to change' }),
    send: row.getByRole('button', { name: 'Send', exact: true }),
    status: row.getByRole('status'),
    change: (n: number | string) => row.locator('.rp-chg li', { has: page.locator('.rp-h', { hasText: new RegExp(`rule ${n}\\b`) }) }),
  };
};

async function openTray(page: Page) {
  const panel = page.locator('.tray.open .panel');
  if (!(await panel.isVisible())) await press(page.getByRole('button', { name: 'Suggestions and activity' }));
  await expect(panel).toBeVisible(T);
}
async function openRulesPage(page: Page) {
  if (!(await page.locator('.settings.open').count())) await press(page.getByRole('button', { name: 'Settings', exact: true }));
  await expect(page.locator('.settings.open .panel')).toBeVisible(T);
  await press(page.locator('.settings').getByRole('button', { name: 'Suggestion rules' }));
  await expect(page.getByRole('dialog', { name: 'Suggestion rules' })).toBeVisible(T);
  await expect(page.locator('.rs .nt-none', { hasText: 'Loading' })).toHaveCount(0, T);
  await page.waitForTimeout(350); // done sliding in
}
const closeSettings = async (page: Page) => {
  await press(page.locator('.settings .panel').getByRole('button', { name: 'Close' }));
  await expect(page.locator('.settings.open')).toHaveCount(0);
};
const rulesNow = (page: Page) => api(page, 'GET', '/rules');
/** The rule's number in the active list (what the page shows). */
const numberOf = async (page: Page, text: string) => (await rulesNow(page)).rules.findIndex((r: A) => r.text === text) + 1;

export function rulesTests() {
  test.describe.configure({ timeout: 300_000 });
  test.afterEach(async ({ page }) => {
    await clearRules(page).catch(() => undefined);
    await deleteMade(page);
  });

  test('a rules proposal: its change and evidence, Show full list, Propose → Agent is revising… → the reply and what it changed; Couldn’t revise · Try again; a usage wait; Dismiss keeps it', async ({ page }) => {
    await openMap(page);
    const secret = await tuner(page);
    const text = `No task to check on a run an agent started (${stamp()}).`;
    const id = await fileRules(page, secret, text);
    const added = (await api(page, 'GET', '/suggestions?state=pending')).suggestions.find((s: A) => s.id === id).op.rules.at(-1);
    const n = (await rulesNow(page)).rules.length + 1;
    await openTray(page);
    const r = rows(page, '.tray', id);
    await expect(r.row).toBeVisible(T);
    await expect(r.row.locator('.st')).toHaveText(/suggestion rules \(v\d+\): 1 (change|starting rule)$/i);
    // the change: added in green, where it applies, why and the decisions behind it
    const c = r.change(n);
    await expect(c.locator('.rp-h')).toHaveText(`Add rule ${n} · Chat imports`);
    await expect(c.locator('ins')).toHaveText(text);
    await expect(c.locator('.rp-why')).toHaveText('You dismissed every one of these · You dismissed 3 of 3');
    // the whole new list
    await press(r.full);
    await expect(r.row.getByRole('list', { name: 'The full list' })).toContainText(text);
    await press(r.full);
    await expect(r.row.getByRole('list', { name: 'The full list' })).toHaveCount(0);
    // Propose: the box, Send only with words in it
    await press(r.propose);
    await expect(r.box).toBeVisible();
    await expect(r.box).toBeFocused();
    await expect(r.send).toBeDisabled();
    await r.box.fill('Make it cover links too, and add one about backtests');
    await expect(r.send).toBeEnabled();
    await expect(r.row).toContainText('5 messages left');
    await page.screenshot({ path: shot('propose-box') });
    await press(r.send);
    // the agent has it: everything waits
    await expect(r.status).toHaveText('Agent is revising… usually about a minute', T);
    await expect(r.row.locator('.rp-thr p.you')).toHaveText('You: Make it cover links too, and add one about backtests');
    await expect(r.box).toHaveCount(0);
    for (const b of [r.approve, r.propose, r.dismiss]) await expect(b).toBeDisabled();
    await page.screenshot({ path: shot('revising') });
    const pushed = await api(page, 'POST', `/suggestions/${id}/approve`);
    expect(pushed?.error ?? pushed?.code ?? JSON.stringify(pushed)).toMatch(/revising/);
    // the fake runner: claims it (still "revising"), then answers with a revised proposal and a reply
    const claim = await mcp(page, secret, 'claim_revision');
    expect(claim.suggestionId).toBe(id);
    await expect(r.status).toHaveText('Agent is revising… usually about a minute');
    const cur = await rulesNow(page);
    const backtests = `No task to check on a backtest you started yourself (${stamp()}).`;
    await mcp(page, secret, 'revise_suggestion', {
      id,
      op: {
        op: 'set_rules',
        baseVersion: cur.version,
        rules: [...cur.rules, { ...added, text: text.replace('agent started', 'agent or a link job started'), applies: ['extract', 'links'] }, { id: 'new-1', text: backtests, applies: ['extract'], origin: 'tune' }],
        changes: [
          { ruleId: added.id, kind: 'add', why: 'You dismissed every one of these', evidence: claim.proposal.changes[0].evidence, source: 'decisions' },
          { ruleId: 'new-1', kind: 'add', why: 'You asked for it', evidence: [], source: 'message' },
        ],
      },
      reply: 'Rule ' + n + ' now covers links too, and I added one about backtests.',
    });
    await expect(r.status).toHaveCount(0, T);
    await expect(r.row.locator('.rp-thr p.agent')).toContainText(`Agent: Rule ${n} now covers links too, and I added one about backtests.`);
    await expect(r.row.locator('.rp-thr .rp-dl ins')).toHaveText(`Added rule ${n + 1}`);
    await expect(r.row.locator('.rp-thr .rp-dl .rp-ed')).toHaveText(`Changed rule ${n}`);
    await expect(r.row.locator('.smeta').first()).toContainText('revised 1×');
    await expect(r.change(n).locator('.rp-h')).toHaveText(`Add rule ${n} · Chat imports · Links · revised`);
    await expect(r.change(n + 1).locator('.rp-why')).toHaveText('You asked for it · You asked for this');
    await expect(r.change(n + 1).locator('ins')).toHaveText(backtests);
    for (const b of [r.approve, r.propose, r.dismiss]) await expect(b).toBeEnabled();
    await page.screenshot({ path: shot('answered') });

    // the agent fails: Couldn't revise · Try again sends the same message back
    await press(r.propose);
    await r.box.fill('Drop the backtests one again');
    await press(r.send);
    await expect(r.status).toHaveText('Agent is revising… usually about a minute', T);
    await mcp(page, secret, 'claim_revision');
    await mcp(page, secret, 'fail_revision', { id, error: 'Could not revise' });
    await expect(r.status).toContainText('Could not revise', T);
    await expect(r.approve).toBeEnabled();
    await page.screenshot({ path: shot('failed') });
    await press(r.status.getByRole('button', { name: 'Try again' }));
    await expect(r.status).toHaveText('Agent is revising… usually about a minute', T);
    // out of Claude usage: the note says when it tries again
    await mcp(page, secret, 'claim_revision');
    const until = new Date(Date.now() + 1500).toISOString();
    await mcp(page, secret, 'release_revision', { id, until, note: 'Out of Claude usage until 3:10 PM, will retry then' });
    await expect(r.status).toHaveText('Out of Claude usage until 3:10 PM, will retry then', T);
    await expect(r.approve).toBeDisabled();
    // after the wait it answers without changing anything (a push back)
    await expect.poll(async () => (await mcp(page, secret, 'claim_revision')).suggestionId ?? null, T).toBe(id);
    const now = (await api(page, 'GET', '/suggestions?state=pending')).suggestions.find((s: A) => s.id === id).op;
    await mcp(page, secret, 'revise_suggestion', { id, op: { ...now, version: undefined }, reply: 'Kept it: you dismissed 4 backtest check-ins. Reply “do it anyway” to drop it.' });
    await expect(r.status).toHaveCount(0, T);
    await expect(r.row.locator('.rp-thr p.agent').last()).toContainText('Kept it');
    await expect(r.row.locator('.rp-thr p.agent').last().locator('.rp-dn')).toHaveText('No change to the rules');
    await expect(r.row.locator('.smeta').first()).toContainText('revised 2×');
    await press(r.propose);
    await expect(r.row.locator('.rp-send')).toContainText('3 messages left'); // two sent (Try again sent the same one)
    await press(r.row.getByRole('button', { name: 'Cancel' }));
    await expect(r.box).toHaveCount(0);

    // Dismiss: gone from the inbox, kept in the history as evidence
    const before = await page.locator('.tray .badge').textContent().catch(() => null);
    await press(r.dismiss);
    await expect(r.row).toHaveCount(0, T);
    await expect(page.locator('.toast', { hasText: 'Dismissed. Kept as evidence for next week' })).toBeVisible();
    if (before && Number(before) > 1) await expect(page.locator('.tray .badge')).toHaveText(String(Number(before) - 1));
    const st = await rulesNow(page);
    expect(st.pendingSuggestionId).toBeNull();
    expect(st.versions[0].state).toBe('dismissed');
    await openRulesPage(page);
    const h = page.getByRole('list', { name: 'Version history' }).locator('li').first();
    await expect(h).toContainText(`v${st.versions[0].version}`);
    await expect(h).toContainText('Dismissed');
    await expect(h.getByRole('button')).toHaveCount(0); // a dismissed version can't be reverted to
  });

  test('Approve: the rules go on (Activity row with Undo); Settings → Suggestion rules: one list with where each applies, Revert, a hand edit is yours', async ({ page }) => {
    await openMap(page);
    const secret = await tuner(page);
    const text = `A status update only when the chat is newer than the project’s last one (${stamp()}).`;
    const v0 = (await rulesNow(page)).version;
    const id = await fileRules(page, secret, text);
    // Settings: the same proposal waits above the list
    await openRulesPage(page);
    const s = rows(page, '.settings', id);
    await expect(s.row).toBeVisible(T);
    await expect(page.locator('.rs').getByRole('list', { name: 'Version history' }).locator('li').first()).toContainText('Waiting for you');
    await page.screenshot({ path: shot('settings-waiting') });
    await press(s.approve);
    await expect(page.locator('.toast', { hasText: /^Suggestion rules v\d+ are on/ })).toBeVisible(T);
    await expect(page.locator('.rs').getByText('Nothing waiting')).toBeVisible();
    const v1 = (await rulesNow(page)).version;
    expect(v1).toBeGreaterThan(v0);
    await expect(page.locator('.rs .pp-h', { hasText: 'All rules' })).toHaveText(`All rules · v${v1} active`);
    const n = await numberOf(page, text);
    const rule = page.locator('.rs-rule').nth(n - 1);
    await expect(rule.locator('p')).toHaveText(`${n}. ${text}`);
    await expect(rule.locator('.rs-lb')).toHaveText('Chat imports');
    const hist = page.getByRole('list', { name: 'Version history' });
    await expect(hist.locator('li').first()).toContainText(`v${v1}`);
    await expect(hist.locator('li').first()).toContainText('Active');
    if (v0) await expect(hist.getByRole('button', { name: `Revert to v${v0}` })).toBeVisible();
    await page.screenshot({ path: shot('settings-approved') });
    await closeSettings(page);

    // Activity: "You updated the suggestion rules (vN)" with Undo
    await openTray(page);
    await press(page.locator('.tray .seg').getByRole('button', { name: 'Activity' }));
    const act = page.locator('.tray .sg', { hasText: `updated the suggestion rules (v${v1})` }).first();
    await expect(act).toBeVisible(T);
    await expect(act.locator('.at')).toHaveText(`You updated the suggestion rules (v${v1})`);
    await page.screenshot({ path: shot('activity') });
    await press(act.getByRole('button', { name: 'Undo' }));
    await expect(act).toContainText('Undone', T);
    await expect.poll(async () => (await rulesNow(page)).version, T).toBe(v0);
    await press(page.locator('.tray .seg').getByRole('button', { name: 'Suggestions' }));

    // Revert to the approved version: it comes back as the next version
    await openRulesPage(page);
    await press(page.getByRole('button', { name: `Revert to v${v1}` }));
    await expect(page.locator('.toast', { hasText: `Back to v${v1}’s rules` })).toBeVisible(T);
    const v2 = (await rulesNow(page)).version;
    expect(v2).toBeGreaterThan(v1);
    await expect(page.locator('.rs .pp-h', { hasText: 'All rules' })).toHaveText(`All rules · v${v2} active`);
    await expect(hist.locator('li').first()).toContainText(`Reverted to v${v1}`);
    await expect(page.locator('.rs-rule p', { hasText: text })).toBeVisible();

    // a hand edit: the pencil, Save; the rule is then yours (the weekly review leaves it alone)
    const m = await numberOf(page, text);
    await press(page.getByRole('button', { name: `Edit rule ${m}` }));
    const box = page.getByRole('textbox', { name: `Rule ${m}` });
    await expect(box).toBeFocused();
    const edited = text.replace('only when', 'only if');
    await box.fill(edited);
    await page.screenshot({ path: shot('hand-edit') });
    await press(page.locator('.rs-edit').getByRole('button', { name: 'Save' }));
    await expect(page.locator('.toast', { hasText: /^Saved as v\d+/ })).toBeVisible(T);
    const after = await rulesNow(page);
    expect(after.rules.find((r: A) => r.text === edited)?.origin).toBe('you');
    const mine2 = page.locator('.rs-rule', { hasText: edited });
    await expect(mine2.locator('.rs-lb')).toHaveText('Chat imports · Yours');
    await press(mine2.getByRole('button', { name: 'More about this' }));
    await expect(mine2.locator('.due-tip')).toHaveText('You wrote or edited this rule. The weekly review won’t change it.');
    await expect(hist.locator('li').first()).toContainText('Edited by you');
    await page.screenshot({ path: shot('settings-yours') });
    if (!touch()) {
      // Esc: back to Settings, then closed
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.locator('.settings.open')).toHaveCount(0);
    } else await closeSettings(page);
  });

  test('an open rules box covers the To do and inbox buttons with their badges (or keeps clear of them); the weekly review replacing a waiting proposal shows only the new one', async ({ page }) => {
    await openMap(page);
    await addTask(page, 'rules for the badge', { dueAt: day(-1).value }, 'Spotter');
    const secret = await tuner(page);
    const a = await fileRules(page, secret, `Rule for the badges (${stamp()}).`);
    await expect(todo(page).badge).toBeVisible(T);
    await expect(page.locator('.tray .badge')).toBeVisible(T);
    // the inbox with the proposal, its Propose box and the whole list open (tall)
    await openTray(page);
    const r = rows(page, '.tray', a);
    await press(r.full);
    await press(r.propose);
    await expect(r.box).toBeVisible();
    await badgesUnder(page, '.tray .panel');
    await page.screenshot({ path: shot('badges-inbox') });
    // the weekly review replaces it: only the new one shows, the badge stays
    const badge = await page.locator('.tray .badge').textContent();
    await mcp(page, secret, 'withdraw_suggestion', { id: a });
    const cur = await rulesNow(page);
    const evidence = await decisions(page, secret);
    const next = `Rule that replaced last week’s (${stamp()}).`;
    const b = (await mcp(page, secret, 'propose', {
      op: { op: 'set_rules', baseVersion: cur.version, rules: [...cur.rules, { id: 'new-1', text: next, applies: ['links'], origin: 'tune' }], changes: [{ ruleId: 'new-1', kind: 'add', why: 'Seen again this week', evidence, source: 'decisions' }] },
      reason: 'Weekly review of 3 new approvals and dismissals',
    })).suggestionId as string;
    mine.set(b, secret);
    await expect(r.row).toHaveCount(0, T);
    const rb = rows(page, '.tray', b);
    await expect(rb.row).toBeVisible(T);
    await expect(page.locator('.tray [data-rules]')).toHaveCount(1);
    await expect(rb.row.locator('ins').first()).toHaveText(next);
    await expect(page.locator('.tray .badge')).toHaveText(badge!);
    // Settings → Suggestion rules (tall on a phone), with a rule being edited
    await openRulesPage(page);
    await expect(rows(page, '.settings', b).row).toBeVisible();
    await expect(page.locator('.tray.open')).toHaveCount(0);
    await badgesUnder(page, '.settings .panel');
    await press(page.getByRole('button', { name: 'Edit rule 1' }).or(page.locator('.rs').getByRole('button', { name: 'Propose', exact: true })).first());
    await badgesUnder(page, '.settings .panel');
    await page.screenshot({ path: shot('badges-settings') });
  });
}

export { clearRules, fileRules, openRulesPage, openTray, rows, tuner };
export type { Locator };
