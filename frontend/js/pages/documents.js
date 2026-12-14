// PRD / BRD / FRD upload → requirement analysis → test cases routed to a Web or Mobile project.
import { $, $$, api, html, icon, render, on, busy, empty, fmtAgo, drawer, download, confirmDialog, toast, badge } from '../lib.js';
import { state, can, setProject } from '../state.js';

const isWeb = (p) => p.platforms.includes('web');

export default async function documents(root, ctx) {
  ctx.fill();
  let plans = await api('/testplans').catch(() => []);
  const providers = (await api('/ai/providers').catch(() => [])).filter((x) => x.ready);
  let target = isWeb(state.project) ? 'web' : 'mobile';
  let file = null;

  render(root, html`${ctx.head('Requirement documents', 'Upload a PRD, BRD or FRD. TestForge extracts requirements, flags gaps and generates test cases for the web or mobile app.')}
    <div class="split grow" style="grid-template-columns:minmax(360px,420px) minmax(0,1fr)">
      <section class="card"><div class="card-head">${icon('upload_file', 'sm')}<span class="h-sm">Upload & generate</span></div>
        <div class="card-body col gap-md scroll grow">
          <div class="dropzone" tabindex="0" role="button" data-drop>${icon('cloud_upload', 'lg')}<div class="label-lg" data-fname>Drop a file or click to choose</div><div class="body-sm">PDF, DOCX, XLSX, Markdown or text · up to 20 MB</div><input type="file" hidden accept=".pdf,.docx,.xlsx,.md,.txt,.markdown,.csv" data-file></div>
          <div class="field"><span class="label">These test cases are for a…</span>
            <div class="grid g2"><div class="choice ${target === 'web' ? 'on' : ''}" data-target="web" tabindex="0">${icon('language')}<div class="col" style="gap:0"><b class="label-lg">Web app</b><span class="muted body-sm">Listed under Web testing</span></div></div>
            <div class="choice ${target === 'mobile' ? 'on' : ''}" data-target="mobile" tabindex="0">${icon('smartphone')}<div class="col" style="gap:0"><b class="label-lg">Mobile app</b><span class="muted body-sm">Listed under Mobile testing</span></div></div></div></div>
          <div class="field"><label>Project</label><select class="select" data-project></select><span class="hint" data-phint></span></div>
          <div class="field"><label>Analysis</label><select class="select" data-mode>${providers.length ? html`<option value="ai">AI-assisted (${providers[0].name}) + rules</option>` : ''}<option value="rules">Rules-based only (no AI)</option></select></div>
          <label class="check"><input type="checkbox" data-gen checked> Generate test cases right after analysis</label>
        </div>
        <div class="card-foot"><span class="spacer"></span>${can('run') ? html`<button class="btn primary" data-upload disabled>${icon('auto_awesome', 'sm')} Analyse document</button>` : ''}</div></section>
      <section class="card"><div class="card-head">${icon('folder_open', 'sm')}<span class="h-sm grow">Analysed documents</span><span class="muted label-md" data-n></span></div><div class="card-body flush table-wrap grow" data-list></div></section>
    </div>`);

  const drawProjects = () => {
    const list = state.projects.filter((p) => (target === 'web' ? isWeb(p) : !isWeb(p)));
    const sel = $('[data-project]', root);
    render(sel, list.length ? list.map((p) => html`<option value="${p.id}" ${p.id === state.project.id ? 'selected' : ''}>${p.name} (${p.platforms.join(' + ')})</option>`) : html`<option value="">No ${target} project yet</option>`);
    render($('[data-phint]', root), list.length ? '' : html`<a href="#/projects/new">Create a ${target} project</a> first.`);
    $$('[data-target]', root).forEach((c) => c.classList.toggle('on', c.dataset.target === target));
    updateBtn();
  };
  const updateBtn = () => { const b = $('[data-upload]', root); if (b) b.disabled = !file || !$('[data-project]', root).value; };
  const drawList = () => {
    $('[data-n]', root).textContent = `${plans.length}`;
    render($('[data-list]', root), plans.length ? html`<table class="table interactive"><thead><tr><th>Document</th><th>Type</th><th class="num">Requirements</th><th class="num">Draft cases</th><th class="num">Gaps</th><th>By</th><th>When</th><th></th></tr></thead><tbody>
      ${plans.map((d) => html`<tr data-plan="${d.id}"><td class="truncate" style="max-width:280px"><span class="label-lg">${d.doc}</span><div class="muted label-sm truncate">${d.title}</div></td><td>${d.docType}</td><td class="num">${d.requirements}</td><td class="num">${d.cases}</td><td class="num">${d.findings ? badge(String(d.findings), 'flaky') : '0'}</td><td class="muted">${d.createdBy}</td><td class="muted">${fmtAgo(d.createdAt)}</td>
        <td class="actions"><button class="btn sm" data-genfrom="${d.id}">${icon('auto_awesome', 'sm')} Generate</button></td></tr>`)}</tbody></table>`
      : empty('description', 'No documents yet', 'Upload a requirements document to extract requirements and generate test cases.'));
  };
  drawProjects(); drawList();

  const drop = $('[data-drop]', root);
  const pick = (f) => { file = f; $('[data-fname]', root).textContent = f ? `${f.name} · ${(f.size / 1024).toFixed(0)} KB` : 'Drop a file or click to choose'; updateBtn(); };
  drop.onclick = () => $('[data-file]', root).click();
  drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); drop.click(); } };
  $('[data-file]', root).onchange = (e) => pick(e.target.files[0]);
  drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
  drop.ondragleave = () => drop.classList.remove('over');
  drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files[0]); };
  on(root, 'click', '[data-target]', (_e, c) => { target = c.dataset.target; drawProjects(); });
  $('[data-project]', root).onchange = updateBtn;

  /** Generates TCs from an analysed plan into the chosen project, then offers to open it. */
  const generateInto = async (planId, pid, btn) => {
    const p = state.projects.find((x) => x.id === pid);
    const body = providers.length ? { mode: 'document', testPlanId: planId, types: ['regression', 'smoke'].filter((t) => p.testTypes.includes(t)).concat(p.testTypes.includes('regression') ? [] : ['regression']), maxCases: 30, platforms: p.platforms } : { testPlanId: planId, platforms: p.platforms };
    const r = await busy(btn, () => api(`/projects/${pid}/testcases/${providers.length ? 'generate' : 'from-plan'}`, { method: 'POST', body }));
    if (!r) return;
    toast(html`${r.created.length} test case(s) added to <b>${p.name}</b>. <a href="#/repository?status=draft&project=${pid}">Review them</a>`, 'success', 9000);
    if (pid !== state.project.id) setProject(pid);
  };

  const up = $('[data-upload]', root);
  if (up) up.onclick = async () => {
    const pid = $('[data-project]', root).value;
    const mode = $('[data-mode]', root).value;
    const rec = await busy(up, async () => {
      const res = await fetch(`/api/testplans/upload?name=${encodeURIComponent(file.name)}&mode=${mode}`, { method: 'POST', body: file, credentials: 'same-origin' });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || `Upload failed (${res.status})`);
      return d;
    }, (d) => `${d.analysis.stats.requirements} requirements extracted from ${d.doc.name}`);
    if (!rec) return;
    plans = await api('/testplans'); drawList(); pick(null);
    for (const w of rec.warnings ?? []) toast(w, 'info', 8000);
    if ($('[data-gen]', root).checked) await generateInto(rec.id, pid, up);
    else openPlan(rec.id);
  };

  on(root, 'click', '[data-genfrom]', async (e, b) => {
    e.stopPropagation();
    const pid = $('[data-project]', root).value;
    if (!pid) return toast(`Create a ${target} project first.`, 'warning');
    await generateInto(b.dataset.genfrom, pid, b);
  });
  on(root, 'click', 'tr[data-plan]', (e, tr) => { if (!e.target.closest('button')) openPlan(tr.dataset.plan); });

  async function openPlan(id) {
    const tp = await api(`/testplans/${id}`);
    const a = tp.analysis;
    drawer({ wide: true, title: tp.doc.name, subtitle: `${a.docType} · ${a.stats.requirements} requirements · ${a.findings.length} gaps/questions · ${tp.mode}`,
      body: html`<div class="grid g4">${[['Requirements', a.stats.requirements], ['Draft cases', a.stats.cases], ['Gaps & questions', a.findings.length], ['Words', tp.doc.words]].map(([l, v]) => html`<div class="card kpi"><span class="label">${l}</span><span class="value">${v ?? '—'}</span></div>`)}</div>
        ${a.findings.length ? html`<section class="card"><div class="card-head">${icon('help', 'sm warn')}<span class="h-sm">Gaps and open questions for the BA / PO</span></div><div class="card-body flush table-wrap" style="max-height:240px"><table class="table"><thead><tr><th>Req</th><th>Severity</th><th>Issue</th><th>Suggestion</th></tr></thead><tbody>${a.findings.map((f) => html`<tr><td class="mono-sm">${f.requirementId}</td><td>${badge(f.severity)}</td><td>${f.issue}</td><td class="muted">${f.suggestion}</td></tr>`)}</tbody></table></div></section>` : ''}
        <section class="card"><div class="card-head">${icon('list', 'sm')}<span class="h-sm">Requirements</span></div><div class="card-body flush table-wrap" style="max-height:320px"><table class="table"><thead><tr><th>ID</th><th>Priority</th><th>Requirement</th><th>Section</th></tr></thead><tbody>${a.requirements.map((r) => html`<tr><td class="mono-sm">${r.id}</td><td>${r.priority}</td><td>${r.text}</td><td class="muted">${r.section}</td></tr>`)}</tbody></table></div></section>`,
      foot: html`<button class="btn" data-x="xlsx">${icon('table_view', 'sm')} Test plan (Excel)</button><button class="btn" data-x="md">${icon('description', 'sm')} Markdown</button>${can('run') ? html`<button class="btn danger" data-delplan>${icon('delete', 'sm')}</button>` : ''}`,
      onMount: (el, close) => {
        $$('[data-x]', el).forEach((b) => { b.onclick = () => download(`/testplans/${id}/export?format=${b.dataset.x}`).catch((e) => toast(e.message, 'error')); });
        const del = $('[data-delplan]', el);
        if (del) del.onclick = async () => { if (await confirmDialog('Delete this document analysis?', 'Test cases already generated from it stay in their projects.')) { await api(`/testplans/${id}`, { method: 'DELETE' }); plans = plans.filter((x) => x.id !== id); drawList(); close(); } };
      } });
  }
}
