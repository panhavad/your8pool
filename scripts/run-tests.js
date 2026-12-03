'use strict';
// Runs the full test suite (+ npm audit) and writes a Markdown report to test-reports/.
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'test-reports');
fs.mkdirSync(OUT, { recursive: true });
const strip = s => s.replace(/\u001b\[[0-9;]*m/g, '');

const files = fs.readdirSync(path.join(ROOT, 'tests')).filter(f => f.endsWith('.test.js')).map(f => path.join('tests', f));
const started = new Date();
const run = spawnSync(process.execPath, ['--test', '--test-reporter=spec', ...files], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' }, maxBuffer: 64 * 1024 * 1024 });
const out = strip((run.stdout || '') + (run.stderr || ''));
const num = k => { const m = out.match(new RegExp(`ℹ ${k} (\\d+)`)); return m ? Number(m[1]) : 0; };
const summary = { tests: num('tests'), pass: num('pass'), fail: num('fail'), skipped: num('skipped'), duration: num('duration_ms') };

// Group results by suite file
const perFile = {};
for (const f of files) {
  const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
  const names = [...src.matchAll(/^test\('([^']+)'/gm)].map(m => m[1]);
  perFile[f] = names.map(n => ({ name: n, ok: out.includes('✔ ' + n), fail: out.includes('✖ ' + n) }));
}

let audit = { ran: false };
const a = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['audit', '--omit=dev', '--json'], { cwd: ROOT, encoding: 'utf8', shell: process.platform === 'win32' });
try {
  const j = JSON.parse(a.stdout || '{}');
  const v = (j.metadata && j.metadata.vulnerabilities) || {};
  audit = { ran: true, ...v };
} catch { audit = { ran: false, error: strip(a.stderr || '').slice(0, 300) }; }

const stamp = started.toISOString().replace(/[:.]/g, '-').slice(0, 19);
const status = summary.fail === 0 && run.status === 0 ? 'PASSED' : 'FAILED';
let md = `# Your8Pool test report\n\n- **Date:** ${started.toISOString()}\n- **Node:** ${process.version}\n- **Result:** ${status === 'PASSED' ? '✅' : '❌'} **${status}** - ${summary.pass}/${summary.tests} passed, ${summary.fail} failed, ${summary.skipped} skipped (${(summary.duration / 1000).toFixed(1)} s)\n\n`;
md += `## Suites\n\n| Suite | Passed | Failed |\n|---|---|---|\n`;
for (const [f, list] of Object.entries(perFile)) md += `| \`${f.replace(/\\/g, '/')}\` | ${list.filter(t => t.ok).length} | ${list.filter(t => t.fail).length} |\n`;
md += `\n## Security checks\n\n`;
md += audit.ran ? `- \`npm audit --omit=dev\`: critical ${audit.critical || 0}, high ${audit.high || 0}, moderate ${audit.moderate || 0}, low ${audit.low || 0}\n` : `- \`npm audit\` could not run: ${audit.error || 'unknown'}\n`;
md += `- Automated security tests: see \`tests/security.test.js\` (${(perFile['tests' + path.sep + 'security.test.js'] || []).filter(t => t.ok).length} passed)\n\n`;
md += `## Test cases\n\n`;
for (const [f, list] of Object.entries(perFile)) {
  md += `### ${path.basename(f)}\n\n`;
  for (const t of list) md += `- ${t.ok ? '✅' : t.fail ? '❌' : '⚪'} ${t.name}\n`;
  md += '\n';
}
if (summary.fail) md += `## Failure output\n\n\`\`\`\n${out.slice(out.indexOf('✖ failing tests')).slice(0, 20000)}\n\`\`\`\n`;

fs.writeFileSync(path.join(OUT, `test-report-${stamp}.md`), md);
fs.writeFileSync(path.join(OUT, 'latest.md'), md);
fs.writeFileSync(path.join(OUT, 'latest-raw.txt'), out);
fs.writeFileSync(path.join(OUT, 'latest.json'), JSON.stringify({ date: started.toISOString(), status, summary, audit }, null, 2));
console.log(out.split('\n').filter(l => /^[✔✖ℹ]/.test(l.trim())).slice(-12).join('\n'));
console.log(`\nReport: test-reports/test-report-${stamp}.md  (${status})`);
process.exit(status === 'PASSED' ? 0 : 1);
