// The /rattle page: which of Charter's rules Rattle has checked, and which are still plain TypeScript.
// The rows are docs/rattle-checks.json, served at /v1/rattle-checks. Every value is escaped here.
import { esc } from './format.js';

export interface Check {
  id: string;
  rule: string;
  state: 'proved' | 'rattle' | 'typescript' | 'by_hand';
  kind?: number;
  setting?: string;
  spec?: string;
  source: string;
  says: string;
  doesNotSay?: string;
}

export const REPO_BLOB = 'https://github.com/drew-dot-com/charter/blob/main/';

export const CLOSING =
  "Rattle is a research preview from Anthropic, and its authors say not to use it to verify untrusted code. Charter is not affiliated with Anthropic. A rule on this page was checked for the numbers the program is sent; the records behind those numbers are kept by TypeScript until that row moves up. No proof here says anything about speed, timing, or Rattle's own bugs.";

const SECTIONS: { state: Check['state']; heading: string }[] = [
  { state: 'proved', heading: 'Rules Rattle has checked' },
  { state: 'rattle', heading: 'Rattle, with no proof' },
  { state: 'typescript', heading: 'Still TypeScript' },
  { state: 'by_hand', heading: 'Done by hand' },
];

function renderRow(c: Check, commit: string): string {
  const parts = [`<h3>${esc(c.rule)}</h3>`, `<p>${esc(c.says)}</p>`];
  if (c.doesNotSay) parts.push(`<p>${esc(c.doesNotSay)}</p>`);
  if (c.state === 'proved') {
    if (!c.spec) throw new Error(`rattle-checks: proved row "${c.id}" has no spec link`);
    parts.push(
      `<p><a href="${esc(REPO_BLOB + c.spec)}">${esc(c.spec)}</a>, checked by the Rattle binary built at commit <code>${esc(commit)}</code>.</p>`,
    );
  }
  return `<li>${parts.join('')}</li>`;
}

export function renderChecks(rows: Check[], commit = ''): string {
  const out: string[] = [];
  for (const s of SECTIONS) {
    const mine = rows.filter((r) => r.state === s.state);
    if (mine.length === 0) continue;
    out.push(`<section><h2>${esc(s.heading)}</h2><ul class="checks">${mine.map((r) => renderRow(r, commit)).join('')}</ul></section>`);
  }
  out.push(`<p>${esc(CLOSING)}</p>`);
  return out.join('');
}

if (typeof document !== 'undefined') {
  const out = document.getElementById('checks');
  if (out) {
    const commit = out.dataset.commit ?? '';
    fetch('/v1/rattle-checks')
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
      .then((rows: Check[]) => {
        out.innerHTML = renderChecks(rows, commit);
      })
      .catch(() => {
        out.innerHTML = '<p>The list could not be loaded. Try again in a minute.</p>';
      });
  }
}
