// Turns a scanner's SARIF output (CodeQL, Semgrep, any SARIF 2.1.0 tool) into one inbox report.
// One report per scan, not one per finding: a new owner may have one open report per project, and the maintainer
// reads one bundle. Findings below `minSeverity` are dropped; with none left, there is nothing to send (and no fee).
import { LIMITS, SEVERITIES, type Report } from '../../../packages/shared/submission.ts';

type Severity = (typeof SEVERITIES)[number];
const rank = (s: Severity) => SEVERITIES.indexOf(s);

interface Finding { score: number; severity: Severity; security: boolean; rule: string; where: string; message: string }

// CodeQL and others give a CVSS-like "security-severity" score; otherwise the SARIF level decides.
function scoreOf(score: unknown, level: unknown): number {
  const n = Number(score);
  if (score !== undefined && Number.isFinite(n)) return n;
  return level === 'error' ? 7 : level === 'warning' ? 5 : 1;
}
// Scanner fields are untrusted input: cap each one so a single huge field can't push the report past the inbox's limit.
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const severityOf =(n: number): Severity => (n >= 9 ? 'critical' : n >= 7 ? 'high' : n >= 4 ? 'medium' : 'low');

export function findings(sarif: any): { tool: string; list: Finding[] } {
  const list: Finding[] = [];
  const tools = new Set<string>();
  for (const run of Array.isArray(sarif?.runs) ? sarif.runs : []) {
    const driver = run?.tool?.driver ?? {};
    tools.add(cut([driver.name, driver.semanticVersion ?? driver.version].filter(Boolean).join(' ') || 'SARIF tool', 100));
    const rules: any[] = Array.isArray(driver.rules) ? driver.rules : [];
    for (const r of Array.isArray(run?.results) ? run.results : []) {
      const rule = rules[r?.ruleIndex ?? r?.rule?.index] ?? rules.find((x) => x?.id === r?.ruleId) ?? {};
      const props = { ...rule.properties, ...r?.properties };
      const tags: unknown[] = Array.isArray(props.tags) ? props.tags : [];
      const loc = r?.locations?.[0]?.physicalLocation;
      const line = loc?.region?.startLine;
      const score = scoreOf(props['security-severity'], r?.level ?? rule.defaultConfiguration?.level ?? 'warning');
      list.push({
        score,
        severity: severityOf(score),
        security: props['security-severity'] !== undefined || tags.some((t) => String(t).toLowerCase() === 'security'),
        rule: cut(String(r?.ruleId ?? rule.id ?? 'unknown-rule'), 200),
        where: cut(`${loc?.artifactLocation?.uri ?? '(no file)'}${line ? `:${line}` : ''}`, 300),
        message: cut(String(r?.message?.text ?? rule.shortDescription?.text ?? '').replace(/\s+/g, ' ').trim(), 2000),
      });
    }
  }
  list.sort((a, b) => b.score - a.score);
  return { tool: [...tools].join(', '), list };
}

export function sarifToReport(sarif: any, o: { minSeverity?: Severity; ref?: string; source?: string } = {}): Report | null {
  if (o.minSeverity !== undefined && !SEVERITIES.includes(o.minSeverity)) throw new Error(`minimum severity must be one of ${SEVERITIES.join(', ')}`);
  const { tool, list: all } = findings(sarif);
  const list = all.filter((f) => rank(f.severity) >= rank(o.minSeverity ?? 'high'));
  if (!list.length) return null;
  const top = list[0];
  const security = list.some((f) => f.security);
  const head = [
    `${list.length} finding(s) from ${tool} at or above ${o.minSeverity ?? 'high'} severity${all.length > list.length ? ` (${all.length - list.length} lower ones left out)` : ''}.`,
    o.source ? `Scanned: ${cut(o.source, 500)}` : '',
    "Sent unedited by an automated scanner agent, signed by its owner's Concordium account.",
  ].filter(Boolean).join('\n') + '\n\n';
  let description = head;
  for (const [i, f] of list.entries()) {
    const line = `- [${f.severity}] ${f.rule} at ${f.where}: ${f.message}\n`;
    const more = `...and ${list.length - i} more\n`;
    if (description.length + line.length + more.length > LIMITS.descriptionMax) { description += more; break; }
    description += line;
  }
  return {
    kind: security ? 'security' : 'bug',
    severity: top.severity,
    title: `${tool}: ${top.rule} at ${top.where}${list.length > 1 ? ` (+${list.length - 1} more)` : ''}`.slice(0, LIMITS.titleMax),
    description: description.trimEnd(),
    ...(o.ref ? { ref: o.ref } : {}),
  };
}
