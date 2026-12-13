import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FitJob } from './jobs.js';
import { runJob, sshAccess, sshArgs, type ExecResult, type RunDeps } from './run.js';

const LEASE = 'a'.repeat(32);
const OK: ExecResult = { code: 0, stdout: '', stderr: '' };
const REPORT = 'FITREPORT base=180 peak=400 after=200 disk0=500 disk1=600 code=0 secs=30\nFITOUTPUT\nok\n';

function job(over: Partial<FitJob> = {}): FitJob {
  return { id: 'j1', status: 'running', as: 'tenant', createdAt: 0, script: 'echo hi', retries: 0, ...over };
}

function deps(answer: (cmd: string, args: string[], input?: string) => ExecResult | undefined): { d: RunDeps; calls: { cmd: string; args: string[]; input?: string }[] } {
  const calls: { cmd: string; args: string[]; input?: string }[] = [];
  let t = 0;
  const d: RunDeps = {
    exec: async (cmd, args, opts) => {
      calls.push({ cmd, args, ...(opts.input !== undefined ? { input: opts.input } : {}) });
      return answer(cmd, args, opts.input) ?? OK;
    },
    workDir: mkdtempSync(join(tmpdir(), 'fit-run-')),
    x402: 'charter-x402',
    proxyCommand: 'node /x/charter-fit.mjs socks %h %p',
    now: () => t,
    sleep: async (ms) => void (t += ms),
    log: () => {},
  };
  return { d, calls };
}

const happy = (cmd: string, args: string[]): ExecResult | undefined => {
  if (cmd === 'charter-x402' && args[0] === 'open') return { code: 0, stdout: `2026 home open\n{"leaseId":"${LEASE}","paidThrough":1}\n`, stderr: '' };
  if (cmd === 'charter-x402' && args[0] === 'status') return { code: 0, stdout: JSON.stringify({ state: 'running', access: { ssh: { host: '37.27.86.235', port: 22007, user: 'tenant' } } }, null, 2), stderr: '' };
  if (cmd === 'ssh' && args.at(-1) === 'sh -s') return { code: 0, stdout: REPORT, stderr: '' };
  return undefined;
};

test('a run opens a home with a fresh key, copies the script in, runs the harness and reads the report', async () => {
  const { d, calls } = deps(happy);
  const r = await runJob(job(), d);
  assert.equal(r.kind, 'done');
  assert.equal(r.kind === 'done' && r.report.verdict, 'fits');
  assert.deepEqual(calls.map((c) => `${c.cmd} ${c.cmd === 'ssh' ? c.args.at(-1) : c.args[0]}`), [
    'ssh-keygen -q', 'charter-x402 open', 'charter-x402 status', 'ssh true', 'ssh umask 077 && cat > "$HOME/fit-script"', 'ssh sh -s',
  ]);
  const put = calls[4]!;
  assert.equal(put.input, 'echo hi');
  assert.ok(put.args.includes('tenant@37.27.86.235'));
  assert.ok(put.args.includes('ProxyCommand=node /x/charter-fit.mjs socks %h %p'));
  // The key is gone once the run is over.
  assert.equal(existsSync(join(d.workDir, 'j1')), false);
});

test('a root job logs in as root', async () => {
  const { d, calls } = deps(happy);
  await runJob(job({ as: 'root' }), d);
  assert.ok(calls.at(-1)!.args.includes('root@37.27.86.235'));
});

test('a refused open is no_home, with no SSH tried', async () => {
  const { d, calls } = deps((cmd, args) => (cmd === 'charter-x402' && args[0] === 'open' ? { code: 1, stdout: '', stderr: 'open refused 503: {"error":"busy"}' } : undefined));
  const r = await runJob(job(), d);
  assert.equal(r.kind, 'no_home');
  assert.ok(r.kind === 'no_home' && r.reason.includes('busy'));
  assert.equal(calls.some((c) => c.cmd === 'ssh'), false);
});

test('a home that never gets an address, or never takes a login, is no_home', async () => {
  const a = deps((cmd, args) => (cmd === 'charter-x402' && args[0] === 'status' ? { code: 0, stdout: '{"state":"running","access":null}', stderr: '' } : happy(cmd, args)));
  assert.equal((await runJob(job(), a.d)).kind, 'no_home');
  const b = deps((cmd, args) => (cmd === 'ssh' ? { code: 255, stdout: '', stderr: 'refused' } : happy(cmd, args)));
  assert.equal((await runJob(job(), b.d)).kind, 'no_home');
});

test('a home that drops during the run is done with the verdict box_lost: the buyer got a measurement attempt', async () => {
  const { d } = deps((cmd, args) => (cmd === 'ssh' && args.at(-1) === 'sh -s' ? { code: null, stdout: '', stderr: '' } : happy(cmd, args)));
  const r = await runJob(job(), d);
  assert.equal(r.kind === 'done' && r.report.verdict, 'box_lost');
});

test('sshAccess refuses a host that could read as an option, and a bad port', () => {
  assert.deepEqual(sshAccess({ ssh: { host: 'h.example', port: 22001 } }), { host: 'h.example', port: 22001 });
  for (const bad of [null, {}, { ssh: { host: '-oProxyCommand=x', port: 22 } }, { ssh: { host: 'a b', port: 22 } }, { ssh: { host: 'h', port: '22' } }, { ssh: { host: 'h', port: 0 } }, { ssh: { host: 'h;rm', port: 22 } }]) {
    assert.equal(sshAccess(bad), undefined);
  }
});

test('ssh never uses an agent, a config file or forwarding', () => {
  const args = sshArgs({ host: 'h', port: 22001, user: 'tenant', keyFile: '/k' }, 'true');
  for (const o of ['IdentitiesOnly=yes', 'IdentityAgent=none', 'ForwardAgent=no', 'ClearAllForwardings=yes', 'BatchMode=yes']) assert.ok(args.includes(o));
  assert.equal(args[args.indexOf('-F') + 1], '/dev/null');
  assert.equal(args.some((x) => x.startsWith('ProxyCommand=')), false);
});
