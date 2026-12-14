import AxeBuilder from '@axe-core/playwright';
import type { Page, TestInfo } from '@playwright/test';

export const WCAG21_AA = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

export type Impact = 'critical' | 'serious' | 'moderate' | 'minor';

export interface A11yViolation {
  id: string;
  impact: Impact | null;
  help: string;
  helpUrl: string;
  description: string;
  tags: string[];
  nodes: { target: string; html: string; failureSummary: string }[];
}

export interface A11yReport {
  route: string;
  url: string;
  project: string;
  violations: A11yViolation[];
  passes: number;
  incomplete: number;
}

export interface AuditOptions {
  /** Selectors excluded from the scan (third-party widgets, known-accepted debt). */
  exclude?: string[];
  /** Only scan inside these selectors. */
  include?: string[];
  /** Rule ids disabled for this audit. */
  disableRules?: string[];
  tags?: string[];
}

/**
 * Runs an axe-core WCAG 2.1 AA audit and attaches a structured `a11y-violations` JSON report
 * (impact, rule id, DOM target, HTML snippet, remediation) consumed by the Reports UI.
 */
export async function auditA11y(page: Page, testInfo: TestInfo, route: string, opts: AuditOptions = {}): Promise<A11yReport> {
  let builder = new AxeBuilder({ page }).withTags(opts.tags ?? WCAG21_AA);
  for (const sel of opts.include ?? []) builder = builder.include(sel);
  for (const sel of opts.exclude ?? []) builder = builder.exclude(sel);
  if (opts.disableRules?.length) builder = builder.disableRules(opts.disableRules);
  const results = await builder.analyze();

  const report: A11yReport = {
    route,
    url: page.url(),
    project: testInfo.project.name,
    passes: results.passes.length,
    incomplete: results.incomplete.length,
    violations: results.violations.map((v) => ({
      id: v.id,
      impact: (v.impact ?? null) as Impact | null,
      help: v.help,
      helpUrl: v.helpUrl,
      description: v.description,
      tags: v.tags,
      nodes: v.nodes.map((n) => ({
        target: n.target.map(String).join(' '),
        html: n.html,
        failureSummary: n.failureSummary ?? '',
      })),
    })),
  };
  await testInfo.attach('a11y-violations', { body: JSON.stringify(report, null, 2), contentType: 'application/json' });
  return report;
}

/** One-line-per-node summary used as the assertion message, so failures are readable in any reporter. */
export function formatViolations(report: A11yReport): string {
  if (!report.violations.length) return 'no violations';
  return report.violations
    .map((v) => `[${(v.impact ?? 'n/a').toUpperCase()}] ${v.id} (${v.nodes.length} node${v.nodes.length > 1 ? 's' : ''}): ${v.help}\n` +
      v.nodes.slice(0, 5).map((n) => `    → ${n.target}`).join('\n'))
    .join('\n');
}
