// AI accounts: the providers behind test generation, healing and the chat panel. Keys are encrypted secrets;
// one provider is the default, the chat panel can switch between any that are ready.
import { $$, api, html, icon, render, busy, badge, modal, toast } from '../../lib.js';
import { can } from '../../state.js';

export default async function aiTab(el) {
  const admin = can('admin');
  let providers = await api('/ai/providers');

  const draw = () => render(el, html`
    <div class="callout" style="max-width:1280px;margin-bottom:12px">${icon('info')}<span>The default provider is used for generation and healing. The AI chat panel (top right) can use any provider marked <b>Ready</b>. Ollama runs locally and needs no key.</span></div>
    <div class="grid g3" style="max-width:1280px;align-items:start">${providers.map((p) => html`<section class="card" data-p="${p.id}">
      <div class="card-head">${icon('psychology', 'sm')}<span class="h-sm grow truncate" title="${p.name}">${p.name}</span>
        ${p.isDefault ? badge('default', 'info') : ''}${badge(p.ready ? 'ready' : p.enabled ? 'needs key' : 'off', p.ready ? 'pass' : p.enabled ? 'flaky' : '')}
        <label class="switch" title="Enable"><input type="checkbox" data-enable ${p.enabled ? 'checked' : ''} ${admin ? '' : 'disabled'}><span></span></label></div>
      <div class="card-body col gap-sm">
        <div class="field"><label>Model</label><input class="input mono" name="model" value="${p.model ?? ''}" ${admin ? '' : 'disabled'}></div>
        ${p.endpoint !== undefined ? html`<div class="field"><label>Endpoint</label><input class="input mono" name="endpoint" value="${p.endpoint ?? ''}" ${admin ? '' : 'disabled'}></div>` : ''}
        <div class="row gap-xs body-sm">${p.keyless ? html`${icon('lan', 'sm muted')}<span class="muted">No key needed</span>` : p.keyConfigured ? html`${icon('check_circle', 'sm ok')}<span>${p.secretKey} saved</span>` : html`${icon('key_off', 'sm warn')}<span class="muted">${p.secretKey} not set</span>`}</div>
        ${p.keyless ? '' : html`<span class="muted body-sm">${p.keyHelp}</span>`}
        ${admin ? html`<div class="row gap-sm wrap">
          ${p.keyless ? '' : html`<button class="btn sm" data-key>${icon('key', 'sm')} ${p.keyConfigured ? 'Replace key' : 'Add key'}</button>`}
          <button class="btn sm" data-test ${p.enabled ? '' : 'disabled'}>${icon('bolt', 'sm')} Test</button>
          <span class="spacer"></span>
          ${p.isDefault ? '' : html`<button class="btn sm ghost" data-default>Make default</button>`}
          <button class="btn sm primary" data-save>${icon('save', 'sm')} Save</button></div>` : ''}
      </div></section>`)}</div>`);
  const reload = async () => { providers = await api('/ai/providers'); draw(); };
  draw();

  const patch = (id, body) => api(`/ai/providers/${id}`, { method: 'PATCH', body });
  el.addEventListener('change', async (e) => {
    if (!('enable' in e.target.dataset)) return;
    const id = e.target.closest('[data-p]').dataset.p;
    try { await patch(id, { enabled: e.target.checked }); await reload(); } catch (err) { toast(err.message, 'error'); e.target.checked = !e.target.checked; }
  });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    const card = b?.closest('[data-p]');
    if (!card) return;
    const p = providers.find((x) => x.id === card.dataset.p);
    if ('key' in b.dataset) {
      const v = await modal({ title: `${p.name} API key`, subtitle: p.keyHelp, fields: [{ name: 'value', label: p.secretKey, type: 'password', required: true }], submitLabel: 'Save key' });
      if (!v) return;
      await busy(b, () => api('/secrets', { method: 'POST', body: { key: p.secretKey, value: v.value } }), 'Key saved');
      return reload();
    }
    if ('save' in b.dataset) {
      const body = Object.fromEntries($$('input[name]', card).map((i) => [i.name, i.value.trim()]));
      await busy(b, () => patch(p.id, body), 'Saved');
      return reload();
    }
    if ('default' in b.dataset) { await busy(b, () => patch(p.id, { isDefault: true }), `${p.name} is now the default`); return reload(); }
    if ('test' in b.dataset) {
      const r = await busy(b, () => api(`/ai/providers/${p.id}/test`, { method: 'POST' }));
      if (r) toast(r.ok === false ? `Failed: ${r.error ?? 'no response'}` : `${p.name} answered${r.ms ? ` in ${r.ms} ms` : ''}${r.reply ? `: “${String(r.reply).slice(0, 80)}”` : ''}`, r.ok === false ? 'error' : 'success');
    }
  });
}
