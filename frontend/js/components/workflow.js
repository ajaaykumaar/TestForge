// Generate → Validate → Execute → Raise PR stepper shared by Web and Mobile (Android / iOS) sections.
import { html, icon } from '../lib.js';

const STEPS = [['generate', 'Generate test cases', 'auto_awesome'], ['validate', 'Validate cases & scripts', 'fact_check'], ['execute', 'Execute', 'play_circle'], ['pr', 'Raise PR', 'merge']];
export const PLATFORM_LABEL = { web: 'Web', android: 'Android', ios: 'iOS' };

/** Base route for a platform: /web or /mobile/<platform>. */
export const wfBase = (platform) => (platform === 'web' ? '/web' : `/mobile/${platform}`);

export function workflowBar(platform, current) {
  return html`<nav class="stepper" aria-label="${PLATFORM_LABEL[platform]} testing workflow" style="margin-bottom:12px">${STEPS.map(([id, label, ic], i) => html`<a href="#${wfBase(platform)}/${id}" ${id === current ? html`aria-current="step"` : ''}><span class="n">${i + 1}</span>${icon(ic, 'sm')}${label}</a>`)}</nav>`;
}
