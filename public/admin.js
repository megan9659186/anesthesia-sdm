/* SDM 後台：統計圖表依 config.json 自動產生，換主題不用改程式 */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const strip = s => String(s ?? '').replace(/\*\*/g, '').replace(/<br\s*\/?>/g, ' ');
  const pct = (n, d) => d ? Math.round(n / d * 100) : 0;
  const labelOf = (opts, v) => Array.isArray(v) ? v.map(x => labelOf(opts, x)).join('、') : (opts || []).find(o => o.value === v)?.label ?? v ?? '';
  const PALETTE = ['#1565A8', '#E08A00', '#1B7F4B', '#8E44AD', '#C0392B', '#7F8C8D'];
  const fmtTime = iso => new Date(iso).toLocaleString('zh-TW', { hour12: false });

  let cfg, rows = [];

  const api = (u, o) => fetch(u, o).then(r => { if (!r.ok) throw new Error(r.status); return r; });

  async function init() {
    const mods = await api('/api/admin/modules').then(r => r.json());
    $('#mod').innerHTML = mods.map(m => `<option value="${esc(m.id)}">${esc(strip(m.title))}（${m.count}）${m.enabled ? '' : '［停用］'}</option>`).join('');
    const last = (() => { try { return localStorage.getItem('sdm:admin:mod'); } catch (e) { return null; } })();
    if (last && mods.some(m => m.id === last)) $('#mod').value = last;
    $('#mod').onchange = () => { try { localStorage.setItem('sdm:admin:mod', $('#mod').value); } catch (e) {} load(); };
    $('#reload').onclick = load;
    $('#report').onclick = () => {
      const q = new URLSearchParams({ module: $('#mod').value });
      if ($('#from').value) q.set('from', $('#from').value);
      if ($('#to').value) q.set('to', $('#to').value);
      location.href = `/api/admin/report.xlsx?${q}`;
    };
    $('#csv').onclick = () => { location.href = `/api/admin/export.csv?module=${encodeURIComponent($('#mod').value)}`; };
    $('#dlgClose').onclick = () => $('#dlg').close();
    api('/api/admin/me').then(r => r.json()).then(m => { $('#me').textContent = m.user; });
    $('#logBtn').onclick = showLog;
    load();
  }

  async function load() {
    const id = $('#mod').value; if (!id) return;
    $('#open').href = `/sdm/${id}`;
    const q = new URLSearchParams({ module: id });
    if ($('#from').value) q.set('from', $('#from').value);
    if ($('#to').value) q.set('to', $('#to').value);
    [cfg, rows] = await Promise.all([
      api(`/api/modules/${id}`).then(r => r.json()),
      api(`/api/admin/responses?${q}`).then(r => r.json())
    ]);
    $('#draftWarn').innerHTML = cfg.draft ? '<div class="warn">此主題目前標示為「草稿」，病人端會顯示草稿提示。正式上線前請把 config.json 的 "draft" 改為 false。</div>' : '';
    renderKpis(); renderCharts(); renderTable();
  }

  const stepsOf = t => cfg.steps.filter(s => s.type === t);
  const A = (r, s) => r.answers?.[s.id] || {};
  const allOptions = s => [...cfg.options, ...(s?.extraChoices || [])];

  function renderKpis() {
    const n = rows.length;
    const durs = rows.map(r => r.duration_sec).filter(x => x > 0 && x < 7200);
    const avgDur = durs.length ? Math.round(durs.reduce((a, b) => a + b, 0) / durs.length / 60 * 10) / 10 : '—';
    const done = rows.filter(r => r.discussed_at), nd = done.length;
    // 小測驗：舊的 quiz 頁，或滿意度（guide）裡有 answer 的題目
    const gq = cfg.steps.find(s => s.type === 'guide' && s.questions.some(q => q.answer));
    const quiz = stepsOf('quiz')[0] || (gq && { ...gq, questions: gq.questions.filter(q => q.answer) });
    const qr = quiz?.audience === 'staff' ? done : quiz?.audience === 'survey' ? rows.filter(r => r.survey_at) : rows;
    const avgQuiz = quiz && qr.length ? (qr.reduce((a, r) => a + quiz.questions.filter(q => A(r, quiz)[q.id] === q.answer).length, 0) / qr.length).toFixed(1) + ` / ${quiz.questions.length}` : '—';
    const dec = stepsOf('decision')[0];
    const dr = dec?.audience === 'staff' ? done : rows;
    const k = [['填寫份數', n], ['平均填寫時間（分）', avgDur], ['認知平均答對', avgQuiz]];
    if (cfg.survey?.followUpDays != null) {  // 隔天問卷：lost to follow-up 比例 = lost ÷（已填 + lost），期限內待填的不算
      const st = x => rows.filter(r => r.followup?.status === x).length, d = st('done'), l = st('lost');
      k.push(['隔天問卷已填', d], ['隔天問卷待填（期限內）', st('pending')], ['lost to follow-up', d + l ? `${l}（${pct(l, d + l)}%）` : '—']);
    }
    if (dec) for (const o of allOptions(dec)) k.push([`共同決定「${strip(o.short || o.name)}」`, dr.length ? `${pct(dr.filter(r => A(r, dec).choice === o.id).length, dr.length)}%` : '—']);
    const chk = stepsOf('checklist')[0];
    if (chk?.threshold) k.push(['高風險比例', `${pct(rows.filter(r => (A(r, chk).checked || []).length >= chk.threshold).length, n)}%`]);
    $('#kpis').innerHTML = k.map(([l, v]) => `<div class="kpi"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`).join('');
  }

  const barRows = (items, total) => items.map(([lab, cnt, extra]) =>
    `<div class="bar-row"><div class="lab" title="${esc(lab)}">${esc(lab)}</div><div class="bar"><i style="width:${pct(cnt, total)}%"></i></div><div class="num">${extra ?? `${cnt}（${pct(cnt, total)}%）`}</div></div>`).join('');

  function stackRows(items, scale) {
    const legend = `<div class="legend">${scale.map((s, i) => `<span><b style="background:${PALETTE[i % PALETTE.length]}"></b>${esc(s.label)}</span>`).join('')}</div>`;
    return legend + items.map(([lab, counts, total]) => `<div style="margin:8px 0"><div style="font-size:13px">${esc(lab)}</div>
      <div class="stack" title="${scale.map((s, i) => `${s.label} ${counts[i]}`).join('、')}">${scale.map((s, i) => `<i style="width:${pct(counts[i], total)}%;background:${PALETTE[i % PALETTE.length]}"></i>`).join('')}</div>
      <div class="muted" style="font-size:12px">${scale.map((s, i) => `${esc(s.label)} ${counts[i]}`).join('　')}</div></div>`).join('');
  }

  function renderCharts() {
    const total = rows.length, out = [];
    for (const s of cfg.steps) {
      // 醫護討論項目（audience: staff）只統計已完成討論者
      const rs = s.audience === 'staff' ? rows.filter(r => r.discussed_at) : s.audience === 'survey' ? rows.filter(r => r.survey_at) : rows, n = rs.length;
      const tag = s.audience === 'staff' ? `（已討論 ${n} 人）` : s.audience === 'survey' ? `（已填 ${n} 人）` : '';
      if (s.type === 'result' && s.outcomes) out.push(panel('病人端結果', barRows(Object.entries(s.outcomes).map(([k, o]) => [strip(o.chip || o.title), rs.filter(r => A(r, s).outcome === k).length]), n)));
      else if (s.type === 'result') {
        const nm = id => strip(cfg.options.find(o => o.id === id)?.name || id);
        out.push(panel('病人端結果', barRows([[`可考慮：${nm(s.suitable.option)}`, rs.filter(r => A(r, s).suitable === true).length], [`建議：${nm(s.other.option)}`, rs.filter(r => A(r, s).suitable === false && !A(r, s).excluded).length], ...(s.excluded ? [['有排除條件（醫師評估）', rs.filter(r => A(r, s).excluded).length]] : [])], n)));
      }
      if (s.type === 'guide') {
        const numeric = q => (q.choices || s.choices || []).every(c => typeof c.value === 'number');
        const nq = s.questions.filter(q => q.type !== 'slider' && numeric(q)), yq = s.questions.filter(q => q.type !== 'slider' && !numeric(q) && !q.answer && (q.choices || s.choices || []).some(c => c.value === 'yes'));
        const sq = s.questions.filter(q => q.type === 'slider');
        // 拉條：各格人數（-2 … +2）
        if (sq.length) out.push(panel(`在意的事（左右拉條）${tag}`, stackRows(sq.map(q => [`${strip(q.left.text)} ↔ ${strip(q.right.text)}`, [-2, -1, 0, 1, 2].map(v => rs.filter(r => A(r, s)[q.id] === v).length), n]),
          [{ label: '非常同意左邊' }, { label: '有點同意左邊' }, { label: '差不多' }, { label: '有點同意右邊' }, { label: '非常同意右邊' }])));
        const aq = s.questions.filter(q => q.answer);
        if (aq.length) out.push(panel(`小測驗（各題答對率）${tag}`, barRows(aq.map(q => [strip(q.reportLabel || q.text), rs.filter(r => A(r, s)[q.id] === q.answer).length]), n)));
        const maxOf = q => Math.max(...(q.choices || s.choices).map(c => c.value));
        if (nq.length) out.push(panel(`${strip(s.title)}（平均分數）${tag}`, barRows(nq.map(q => {
          const v = rs.map(r => A(r, s)[q.id]).filter(x => typeof x === 'number'), avg = v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
          return [strip(q.reportLabel || q.text), avg / maxOf(q) * 5, `${v.length ? avg.toFixed(2) : '—'} / ${maxOf(q)}`];
        }), 5)));
        // 滿意度的其他選擇題（例如使用哪一種藥物、下次是否選一樣）：各選項人數
        if (s.audience === 'survey') for (const q of s.questions.filter(q => q.type !== 'slider' && !numeric(q) && !q.answer && !(q.choices || s.choices || []).some(c => c.value === 'yes')))
          out.push(panel(`${strip(q.reportLabel || q.text)}${tag}`, barRows((q.choices || s.choices).map(c => [strip(c.label), rs.filter(r => { const v = A(r, s)[q.id]; return Array.isArray(v) ? v.includes(c.value) : v === c.value; }).length]), n)));
        if (yq.length) out.push(panel(`${strip(s.title)}（回答「是」的比例）${tag}`, barRows(yq.map(q => [strip(q.short || q.text), rs.filter(r => A(r, s)[q.id] === 'yes').length]), n)));
      }
      if (s.type === 'decision') {
        out.push(panel('最後共同決定' + tag, barRows(allOptions(s).map(o => [strip(o.name), rs.filter(r => A(r, s).choice === o.id).length]), n)));
        if (s.readiness) out.push(panel('決策準備度（回答「是」的比例）' + tag, barRows(s.readiness.items.map(it => [it.text, rs.filter(r => A(r, s).readiness?.[it.id] === s.readiness.choices[0].value).length]), n)));
      }
      if (s.type === 'checklist') {
        const items = s.items.map(it => [it.text, rs.filter(r => (A(r, s).checked || []).includes(it.id)).length]).sort((a, b) => b[1] - a[1]);
        out.push(panel(`${strip(s.title)}（各項勾選率）`, barRows(items, n)));
      }
      if (s.type === 'quiz') out.push(panel(`${strip(s.title)}（各題答對率）${tag}`, barRows(s.questions.map((q, i) => [`${i + 1}. ${strip(q.text)}`, rs.filter(r => A(r, s)[q.id] === q.answer).length]), n)));
      if (s.type === 'preference') out.push(panel(strip(s.title) + tag, stackRows(s.items.map(it => [strip(it.text), s.scale.map(sc => rs.filter(r => A(r, s)[it.id] === sc.value).length), n]), s.scale)));
      if (s.type === 'form') {
        const scales = s.fields.filter(f => f.type === 'scale');
        if (scales.length) out.push(panel(`${strip(s.title)}（平均分數）`, barRows(scales.map(f => {
          const v = rs.map(r => A(r, s)[f.id]).filter(x => typeof x === 'number');
          const avg = v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0;
          return [strip(f.label), avg, `${v.length ? avg.toFixed(2) : '—'} / ${f.max ?? 5}`];
        }), Math.max(...scales.map(f => f.max ?? 5)))));
        for (const f of s.fields.filter(f => (f.type === 'radio' || f.type === 'checkbox') && !f.sensitive)) {
          out.push(panel(strip(f.label), barRows(f.options.map(o => [o.label, rs.filter(r => { const v = A(r, s)[f.id]; return Array.isArray(v) ? v.includes(o.value) : v === o.value; }).length]), n)));
        }
      }
    }
    $('#charts').innerHTML = total ? out.join('') : '<div class="panel muted">尚無資料</div>';
  }
  const panel = (t, body) => `<div class="panel"><h2>${esc(t)}</h2>${body}</div>`;

  // 表格欄：時間、回條、個資欄（姓名等）、主要結果
  function renderTable() {
    const basic = cfg.steps.find(s => s.type === 'form');
    const idCols = (basic?.fields || []).filter(f => f.sensitive || ['age', 'sex'].includes(f.id)).slice(0, 4);
    const dec = stepsOf('decision')[0], quiz = stepsOf('quiz')[0], chk = stepsOf('checklist')[0];
    const fuOn = cfg.survey?.followUpDays != null;
    const head = ['填寫時間', '回條編號', ...idCols.map(f => f.label), chk && '風險項數', quiz && '答對', dec && '決定', fuOn && '隔天問卷', ''].filter(x => x !== undefined && x !== null && x !== false);
    $('#cnt').textContent = `共 ${rows.length} 筆`;
    $('#tbl').innerHTML = `<thead><tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map((r, i) => `<tr>
      <td>${esc(fmtTime(r.created_at))}</td><td>${esc(r.receipt)}</td>
      ${idCols.map(f => `<td>${esc(labelOf(f.options, A(r, basic)[f.id]))}</td>`).join('')}
      ${chk ? `<td>${(A(r, chk).checked || []).length}</td>` : ''}
      ${quiz ? `<td>${quiz.questions.filter(q => A(r, quiz)[q.id] === q.answer).length}/${quiz.questions.length}</td>` : ''}
      ${dec ? `<td>${esc(strip(allOptions(dec).find(o => o.id === A(r, dec).choice)?.short || allOptions(dec).find(o => o.id === A(r, dec).choice)?.name || ''))}</td>` : ''}
      ${fuOn ? `<td>${fuCell(r.followup)}</td>` : ''}
      <td>${fuOn ? `<a class="link" href="/survey/${encodeURIComponent(r.id)}?slip=1" target="_blank">🖨 問卷 QR</a>　` : ''}<button class="link" data-view="${i}">詳細</button>　<button class="link del" data-del="${esc(r.id)}">刪除</button></td></tr>`).join('')}</tbody>`;
    $('#tbl').onclick = async e => {
      const v = e.target.dataset.view, d = e.target.dataset.del;
      if (v != null) showDetail(rows[v]);
      if (d && confirm('確定刪除這筆資料？刪除後無法復原。')) { await api(`/api/admin/responses/${d}`, { method: 'DELETE' }); load(); }
    };
  }

  // 隔天問卷狀態：已填／待填（期限）／lost to follow-up
  const md = iso => { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(iso || ''); return m ? `${Number(m[1])}/${Number(m[2])}` : ''; };
  const fuCell = f => !f ? '' : f.status === 'done' ? '<span class="st ok">已填</span>' : f.status === 'lost' ? '<span class="st bad">lost to follow-up</span>' : `<span class="st wait">待填（至 ${esc(md(f.deadline))}）</span>`;

  function showDetail(r) {
    const kv = (k, v) => `<div class="kv"><div class="muted">${esc(strip(k))}</div><div>${esc(v ?? '')}</div></div>`;
    let html = kv('填寫時間', fmtTime(r.created_at)) + (r.followup ? kv('隔天問卷', `${{ done: '已填', pending: '待填', lost: 'lost to follow-up' }[r.followup.status]}（檢查日 ${r.followup.date}，期限 ${r.followup.deadline}）`) : '') + kv('花費時間', r.duration_sec ? `${Math.round(r.duration_sec / 60)} 分鐘` : '') + kv('來源', r.source) + kv('模組版本', r.module_version);
    for (const s of cfg.steps) {
      const a = A(r, s);
      if (s.type === 'form') for (const f of s.fields) { const v = a[f.id]; if (f.type === 'consent') { html += kv(f.reportLabel || '同意個資蒐集', v === true ? '同意' : '未同意'); continue; } html += kv(f.label, Array.isArray(v) ? v.map(x => labelOf(f.options, x)).join('、') : labelOf(f.options, v)); }
      if (s.type === 'checklist') html += kv(s.title, (a.checked || []).map(id => s.items.find(i => i.id === id)?.text).join('、') || '（無）');
      if (s.type === 'quiz') for (const q of s.questions) html += kv(q.text, `${labelOf(s.choices, a[q.id])} ${a[q.id] === q.answer ? '✔' : '✘'}`);
      if (s.type === 'preference') for (const it of s.items) html += kv(it.text, labelOf(s.scale, a[it.id]));
      if (s.type === 'guide' && s.audience === 'survey') for (const q of s.questions) if (a[q.id] != null) html += kv(`［問卷］${q.reportLabel || q.short || q.text}`, strip(labelOf(q.choices || s.choices, a[q.id])));
      if (s.type === 'decision') {
        html += kv('最後決定', allOptions(s).find(o => o.id === a.choice)?.name);
        for (const it of (s.readiness?.items || [])) html += kv(it.text, labelOf(s.readiness.choices, a.readiness?.[it.id]));
      }
    }
    $('#dlgTitle').textContent = `回條 ${r.receipt}`;
    $('#dlgBody').innerHTML = html;
    $('#dlg').showModal();
  }

  // 後台操作紀錄（誰查看、匯出、刪除了資料）
  async function showLog() {
    const log = await api('/api/admin/log').then(r => r.json());
    $('#dlgTitle').textContent = '後台操作紀錄（最近 500 筆）';
    $('#dlgBody').innerHTML = log.length ? `<table><thead><tr><th>時間</th><th>帳號</th><th>動作</th><th>內容</th><th>IP</th></tr></thead><tbody>${log.map(l =>
      `<tr><td>${esc(fmtTime(l.at))}</td><td>${esc(l.user)}</td><td>${esc(l.action)}</td><td>${esc(l.detail)}</td><td>${esc(l.ip)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">尚無紀錄</p>';
    $('#dlg').showModal();
  }

  init().catch(e => { document.querySelector('main').innerHTML = `<p>無法載入（${esc(e.message)}），請重新整理並輸入帳密。</p>`; });
})();
