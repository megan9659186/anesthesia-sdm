/* SDM 共用引擎：依 /api/modules/<id> 回傳的 config.json 自動產生每一頁。
   支援的頁面類型（step.type）：content / form / checklist / options / compare / quiz / preference / decision / summary
   新增 SDM 主題時不需修改此檔，只要新增 modules/<新主題>/config.json。 */
(() => {
  'use strict';
  const moduleId = window.SDM_MODULE_ID || location.pathname.split('/').filter(Boolean)[1];
  const source = new URLSearchParams(location.search).get('src') || '';
  const STORE_KEY = `sdm:${moduleId}`;
  const $ = s => document.querySelector(s);
  const app = $('#app');

  let cfg, steps, state = { idx: 0, answers: {}, startedAt: new Date().toISOString(), receipt: null };

  // ---------- 小工具 ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // 只允許 **粗體** 與 <br>，其餘一律跳脫，避免設定檔內容造成 XSS
  const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/&lt;br\s*\/?&gt;/g, '<br>');
  const ans = id => (state.answers[id] ??= {});
  const optName = (id, step) => [...cfg.options, ...(step?.extraChoices || [])].find(o => o.id === id)?.name ?? id;
  const labelOf = (opts, v) => (opts || []).find(o => o.value === v)?.label ?? '';
  const save = () => { try { sessionStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {} };
  const load = () => { try { return JSON.parse(sessionStorage.getItem(STORE_KEY)); } catch (e) { return null; } };
  const clear = () => { try { sessionStorage.removeItem(STORE_KEY); } catch (e) {} };

  // ---------- 字體與朗讀 ----------
  let fs = 0;
  try { fs = Number(localStorage.getItem('sdm:fs')) || 0; } catch (e) {}
  const applyFs = () => { document.documentElement.dataset.fs = fs; $('#btnFont').textContent = ['字體 A', '字體 A+', '字體 A++'][fs]; };
  $('#btnFont').onclick = () => { fs = (fs + 1) % 3; applyFs(); try { localStorage.setItem('sdm:fs', fs); } catch (e) {} };
  applyFs();

  const canSpeak = 'speechSynthesis' in window;
  if (!canSpeak) $('#btnRead').hidden = true;
  const stopSpeak = () => { if (canSpeak) speechSynthesis.cancel(); $('#btnRead').setAttribute('aria-pressed', 'false'); };
  // 朗讀：只念該頁 config 的 speak（重點＋填答引導）；沒設定時只念標題與說明
  const plain = s => String(s || '').replace(/\*\*/g, '').replace(/<br\s*\/?>/g, '，');
  $('#btnRead').onclick = () => {
    if (speechSynthesis.speaking) return stopSpeak();
    const s = steps[state.idx];
    const text = plain((state.receipt && s.speakAfterSubmit) || s.speak || `${s.title}。${s.intro || ''}`);
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-TW'; u.rate = 0.75;
    u.onend = u.onerror = stopSpeak;
    $('#btnRead').setAttribute('aria-pressed', 'true');
    speechSynthesis.speak(u);
  };

  // ---------- 內容區塊 ----------
  function renderBlock(b) {
    switch (b.kind) {
      case 'text': return `<p>${md(b.text)}</p>`;
      case 'list': return `<div class="card">${b.title ? `<p><strong>${md(b.title)}</strong></p>` : ''}<ul class="list">${b.items.map(i => `<li>${md(i)}</li>`).join('')}</ul></div>`;
      case 'callout': return `<div class="callout ${esc(b.tone || 'info')}">${b.title ? `<div class="ct">${md(b.title)}</div>` : ''}<div>${md(b.text)}</div></div>`;
      case 'image': return `<figure class="card" style="margin:0 0 14px"><img src="/modules/${moduleId}/assets/${esc(b.src)}" alt="${esc(b.alt || '')}" style="max-width:100%;height:auto">${b.caption ? `<figcaption class="intro">${md(b.caption)}</figcaption>` : ''}</figure>`;
      case 'video': return `<div class="card"><video controls preload="metadata" style="width:100%" src="/modules/${moduleId}/assets/${esc(b.src)}"></video></div>`;
      case 'table':
        if (b.header) return `<div style="overflow-x:auto"><table class="grid"><thead><tr>${b.header.map(h => `<th>${md(h)}</th>`).join('')}</tr></thead><tbody>${b.rows.map(r => `<tr>${r.map(c => `<td>${md(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
        return `<table class="kv"><tbody>${b.rows.map(([k, v]) => `<tr><th>${md(k)}</th><td>${md(v)}</td></tr>`).join('')}</tbody></table>`;
      case 'phases': return b.items.map(ph => `<div class="card phase"><div class="ph-icon" aria-hidden="true">${esc(ph.icon || '•')}</div><div><h3>${md(ph.title)}</h3><ul>${ph.points.map(p => `<li>${md(p)}</li>`).join('')}</ul></div></div>`).join('');
      case 'refs': return `<div class="refs card"><div>${md(b.title || '參考文獻')}</div><ol>${b.items.map(i => `<li>${md(i)}</li>`).join('')}</ol></div>`;
      default: return '';
    }
  }

  // ---------- 各類頁面 ----------
  const R = {};
  R.content = s => s.blocks.map(renderBlock).join('');

  function choiceGroup(name, options, current, { block = false, type = 'radio' } = {}) {
    return `<div class="choices">${options.map(o => {
      const checked = type === 'checkbox' ? (current || []).includes(o.value) : current === o.value;
      return `<label class="choice${block ? ' block' : ''}"><input type="${type}" name="${esc(name)}" value="${esc(o.value)}"${checked ? ' checked' : ''}>${type === 'checkbox' ? '<span class="check-mark"></span>' : ''}<span>${md(o.label)}</span></label>`;
    }).join('')}</div>`;
  }

  R.form = s => {
    const a = ans(s.id);
    return `<div class="card">${s.fields.map(f => {
      const lab = `${md(f.label)}${f.required ? ' <span class="req">*</span>' : ''}${f.sensitive ? '<span class="sens no-speak">個資</span>' : ''}`;
      const v = a[f.id];
      let input;
      if (f.type === 'radio') input = choiceGroup(f.id, f.options, v);
      else if (f.type === 'checkbox') input = choiceGroup(f.id, f.options, v, { type: 'checkbox', block: true });
      else if (f.type === 'scale') {
        const nums = []; for (let i = f.min ?? 1; i <= (f.max ?? 5); i++) nums.push(i);
        input = `<div class="scale" style="grid-template-columns:repeat(${nums.length},1fr)">${nums.map(n => `<label class="choice"><input type="radio" name="${esc(f.id)}" value="${n}"${v === n ? ' checked' : ''}><span>${n}</span></label>`).join('')}</div>
                 <div class="scale-labels no-speak"><span>${esc(f.minLabel || '')}</span><span>${esc(f.maxLabel || '')}</span></div>`;
      }
      else if (f.type === 'textarea') input = `<textarea id="f_${esc(f.id)}" name="${esc(f.id)}" placeholder="${esc(f.placeholder || '')}">${esc(v || '')}</textarea>`;
      else input = `<input id="f_${esc(f.id)}" name="${esc(f.id)}" type="${esc(f.type || 'text')}" value="${esc(v ?? '')}" placeholder="${esc(f.placeholder || '')}"${f.min != null ? ` min="${f.min}"` : ''}${f.max != null ? ` max="${f.max}"` : ''}${f.type === 'number' ? ' inputmode="numeric"' : ''} autocomplete="off">`;
      const isGroup = ['radio', 'checkbox', 'scale'].includes(f.type);
      return `<div class="field" data-field="${esc(f.id)}">${isGroup ? `<div class="flabel">${lab}</div>` : `<label for="f_${esc(f.id)}">${lab}</label>`}${f.help ? `<div class="intro">${md(f.help)}</div>` : ''}${input}</div>`;
    }).join('')}</div>`;
  };
  function bindForm(s) {
    const a = ans(s.id);
    app.querySelectorAll('input, textarea').forEach(el => {
      const f = s.fields.find(x => x.id === el.name); if (!f) return;
      el.addEventListener(el.type === 'radio' || el.type === 'checkbox' ? 'change' : 'input', () => {
        if (f.type === 'checkbox') a[f.id] = [...app.querySelectorAll(`input[name="${f.id}"]:checked`)].map(x => x.value);
        else if (f.type === 'scale') a[f.id] = Number(el.value);
        else if (f.type === 'number') a[f.id] = el.value === '' ? undefined : Number(el.value);
        else a[f.id] = el.value.trim();
        el.closest('.field').classList.remove('invalid');
        save();
      });
    });
  }

  function checklistResult(s) {
    const n = (ans(s.id).checked || []).length;
    const r = s.threshold != null && n >= s.threshold ? s.resultHigh : s.resultLow;
    return { n, high: r === s.resultHigh, r };
  }
  R.checklist = s => {
    const checked = ans(s.id).checked || [];
    const groups = s.groups || [{ id: undefined, title: '' }];
    return groups.map(g => `<div class="card">${g.title ? `<h3 class="group-title">${md(g.title)}</h3>` : ''}
      ${choiceGroup('chk', s.items.filter(i => !g.id || i.group === g.id).map(i => ({ value: i.id, label: i.text })), checked, { type: 'checkbox', block: true })}</div>`).join('')
      + `<div id="chkResult"></div>`;
  };
  function bindChecklist(s) {
    const upd = () => {
      ans(s.id).checked = [...app.querySelectorAll('input[name="chk"]:checked')].map(x => x.value);
      const { n, high, r } = checklistResult(s);
      $('#chkResult').innerHTML = r ? `<div class="result ${high ? 'high' : 'low'}"><div class="rt">${md(r.title)}</div><div>${md(r.text.replace('{n}', n))}</div></div>` : '';
      save();
    };
    app.querySelectorAll('input[name="chk"]').forEach(el => el.addEventListener('change', upd));
    upd();
  }

  R.options = () => `<div class="opts">${cfg.options.map(o => `
    <div class="card opt" style="--c:${esc(o.color || '')}">
      <h3>${md(o.name)}</h3><div class="tag">${md(o.tagline || '')}</div>
      ${o.pros?.length ? `<div class="pc-title">優點</div><ul class="pros">${o.pros.map(p => `<li>${md(p)}</li>`).join('')}</ul>` : ''}
      ${o.cons?.length ? `<div class="pc-title">需要考慮的地方</div><ul class="cons">${o.cons.map(p => `<li>${md(p)}</li>`).join('')}</ul>` : ''}
      ${o.cost ? `<div class="cost">💰 ${md(o.cost)}</div>` : ''}
    </div>`).join('')}</div>`;

  R.compare = s => `<table class="cmp"><thead><tr><th style="background:#55667A">比較項目</th>${cfg.options.map(o => `<th style="background:${esc(o.color)}">${md(o.short || o.name)}</th>`).join('')}</tr></thead>
    <tbody>${s.rows.map(r => `<tr><th scope="row">${md(r.label)}</th>${cfg.options.map(o => `<td class="${r.better === o.id ? 'better' : ''}"><span class="who" style="color:${esc(o.color)}">${md(o.short || o.name)}</span><span>${md(r.values[o.id] ?? '—')}</span></td>`).join('')}</tr>`).join('')}</tbody></table>
    ${s.note ? `<p class="intro" style="margin-top:12px">${md(s.note)}</p>` : ''}`;

  R.quiz = s => {
    const a = ans(s.id);
    return s.questions.map((q, i) => `<div class="card q" data-q="${esc(q.id)}">
      <div class="qt"><span class="qn">${i + 1}.</span>${md(q.text)}</div>
      ${choiceGroup(q.id, s.choices, a[q.id])}
      <div class="fb">${a[q.id] ? quizFeedback(s, q, a[q.id]) : ''}</div></div>`).join('');
  };
  const quizFeedback = (s, q, v) => {
    const ok = v === q.answer;
    return `<div class="feedback ${ok ? 'ok' : 'no'}"><b>${ok ? '✔ 答對了！' : `正確答案是「${esc(labelOf(s.choices, q.answer))}」`}</b>${q.explain ? `<div class="fb-ex">${md(q.explain)}</div>` : ''}</div>`;
  };
  function bindQuiz(s) {
    app.querySelectorAll('.q input').forEach(el => el.addEventListener('change', () => {
      const q = s.questions.find(x => x.id === el.name);
      ans(s.id)[q.id] = el.value;
      const box = el.closest('.q'); box.classList.remove('invalid');
      box.querySelector('.fb').innerHTML = quizFeedback(s, q, el.value);
      save();
    }));
  }

  R.preference = s => {
    const a = ans(s.id);
    return s.items.map((it, i) => `<div class="card q field" data-field="${esc(it.id)}">
      <div class="qt"><span class="qn">${i + 1}.</span>${md(it.text)}</div>${choiceGroup(it.id, s.scale, a[it.id])}</div>`).join('');
  };
  function bindPreference(s) {
    app.querySelectorAll('input').forEach(el => el.addEventListener('change', () => {
      ans(s.id)[el.name] = el.value; el.closest('.field').classList.remove('invalid'); save();
    }));
  }

  // 依「在意的事」與風險勾選，統計傾向哪個選項（僅供參考，不代替決定）
  function computeLean() {
    const tally = Object.fromEntries(cfg.options.map(o => [o.id, 0]));
    for (const s of steps) {
      if (s.type === 'preference') for (const it of s.items) {
        const to = it.leansTo?.[ans(s.id)[it.id]]; if (to in tally) tally[to]++;
      }
      if (s.type === 'checklist') {
        const { r } = checklistResult(s);
        if (r?.leansTo in tally) tally[r.leansTo]++;
      }
    }
    return tally;
  }
  function leanHtml() {
    const t = computeLean(); const total = Object.values(t).reduce((a, b) => a + b, 0);
    if (!total) return '';
    return `<div class="lean"><strong>依照您的回答，您在意的事情比較傾向：</strong>
      <div class="bar">${cfg.options.map(o => `<i style="width:${t[o.id] / total * 100}%;background:${esc(o.color)}"></i>`).join('')}</div>
      <div style="font-size:1rem">${cfg.options.map(o => `<span style="color:${esc(o.color)};font-weight:700">■</span> ${md(o.short || o.name)}：${t[o.id]} 項`).join('　')}</div>
      <div class="intro" style="margin:6px 0 0;font-size:1rem">這只是整理您的想法，最後的決定由您決定，也可以和醫師討論。</div></div>`;
  }

  R.decision = s => {
    const a = ans(s.id);
    const choices = [...cfg.options.map(o => ({ value: o.id, label: o.name })), ...(s.extraChoices || []).map(o => ({ value: o.id, label: o.name }))];
    const rd = s.readiness;
    return leanHtml() + `<div class="card decide field" data-field="choice">${choiceGroup('choice', choices, a.choice, { block: true })}</div>`
      + (rd ? `<h2 class="step-title" style="font-size:1.15rem">${md(rd.title)}</h2>` + rd.items.map(it => `<div class="card q field" data-field="${esc(it.id)}"><div class="qt">${md(it.text)}</div>${choiceGroup('rd_' + it.id, rd.choices, a.readiness?.[it.id])}</div>`).join('') : '');
  };
  function bindDecision(s) {
    app.querySelectorAll('input').forEach(el => el.addEventListener('change', () => {
      const a = ans(s.id);
      if (el.name === 'choice') a.choice = el.value;
      else (a.readiness ??= {})[el.name.slice(3)] = el.value;
      el.closest('.field').classList.remove('invalid'); save();
    }));
  }

  R.summary = s => {
    if (state.receipt) return `<div class="card receipt"><div style="font-size:3rem">✅</div><p>${md(s.afterSubmit || '已送出，謝謝您！')}</p><div>回條編號</div><div class="code">${esc(state.receipt)}</div>${summaryRows()}
      <div class="no-print" style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:16px"><button class="btn ghost" onclick="print()">🖨 列印</button><button class="btn ghost" id="btnRestart">重新填寫（換下一位）</button></div></div>`;
    return `<div class="card">${summaryRows()}</div><div id="submitErr"></div>`;
  };
  function summaryRows() {
    const rows = [];
    for (const s of steps) {
      if (s.type === 'checklist') { const { n, r } = checklistResult(s); rows.push([s.nav || s.title, `勾選 ${n} 項${r ? `（${r.title}）` : ''}`]); }
      if (s.type === 'quiz') { const a = ans(s.id); rows.push([s.nav || s.title, `答對 ${s.questions.filter(q => a[q.id] === q.answer).length} / ${s.questions.length} 題`]); }
      if (s.type === 'decision') rows.push(['我的選擇', ans(s.id).choice ? optName(ans(s.id).choice, s) : '（尚未選擇）']);
    }
    return rows.map(([k, v]) => `<div class="sum-row"><div class="k">${md(k)}</div><div class="v">${md(v)}</div></div>`).join('');
  }

  // ---------- 驗證 ----------
  function validate(s) {
    const missing = [];
    const a = ans(s.id);
    const empty = v => v == null || v === '' || (Array.isArray(v) && !v.length);
    if (s.type === 'form') s.fields.forEach(f => { if (f.required && empty(a[f.id])) missing.push(f.id); });
    if (s.type === 'quiz') s.questions.forEach(q => { if (!a[q.id]) missing.push(q.id); });
    if (s.type === 'preference') s.items.forEach(it => { if (!a[it.id]) missing.push(it.id); });
    if (s.type === 'decision') {
      if (!a.choice) missing.push('choice');
      (s.readiness?.items || []).forEach(it => { if (!a.readiness?.[it.id]) missing.push(it.id); });
    }
    app.querySelectorAll('.invalid').forEach(el => el.classList.remove('invalid'));
    missing.forEach(id => app.querySelector(`[data-field="${id}"], [data-q="${id}"]`)?.classList.add('invalid'));
    if (missing.length) {
      const first = app.querySelector('.invalid');
      first?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showErr(`還有 ${missing.length} 題沒有回答（紅框處）`);
    }
    return !missing.length;
  }
  function showErr(msg) {
    let e = $('#stepErr'); if (!e) { e = document.createElement('p'); e.id = 'stepErr'; e.className = 'err'; app.appendChild(e); }
    e.textContent = msg;
  }

  // ---------- 畫面 ----------
  function render() {
    stopSpeak();
    const s = steps[state.idx];
    const html = R[s.type] ? R[s.type](s) : `<p>未知的頁面類型：${esc(s.type)}</p>`;
    const hero = state.idx === 0 ? `<div class="card" style="background:var(--brand);color:#fff;border:none"><div style="font-size:2rem">${esc(cfg.icon || '')}</div><div style="font-size:1.3rem;font-weight:800;line-height:1.45">${md(cfg.title)}</div><div style="font-size:1.05rem;margin-top:6px">${md(cfg.subtitle || '')}</div>${cfg.estimatedMinutes ? `<div style="font-size:1rem;margin-top:8px">約需 ${cfg.estimatedMinutes} 分鐘</div>` : ''}</div>` : '';
    app.innerHTML = hero + `<h1 class="step-title">${md(s.title)}</h1>${s.intro ? `<p class="intro">${md(s.intro)}</p>` : ''}${html}`;
    ({ form: bindForm, checklist: bindChecklist, quiz: bindQuiz, preference: bindPreference, decision: bindDecision })[s.type]?.(s);
    $('#progress').style.width = `${(state.idx / (steps.length - 1)) * 100}%`;
    $('#stepnav').textContent = `第 ${state.idx + 1} / ${steps.length} 步　${s.nav || ''}`;
    $('#btnPrev').style.visibility = state.idx === 0 || state.receipt ? 'hidden' : 'visible';
    const last = state.idx === steps.length - 1;
    $('#btnNext').textContent = last ? '確認送出' : state.idx === 0 ? '開始' : '下一步';
    document.querySelector('.footer-nav').hidden = !!state.receipt;
    $('#btnRestart')?.addEventListener('click', () => { clear(); location.reload(); });
    window.scrollTo(0, 0);
  }

  async function submit() {
    const btn = $('#btnNext'); btn.disabled = true; btn.textContent = '送出中…';
    try {
      const r = await fetch('/api/responses', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moduleId, answers: state.answers, startedAt: state.startedAt, source })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '送出失敗');
      state.receipt = j.receipt;
      clear();
      render();
    } catch (e) {
      $('#submitErr').innerHTML = `<p class="err">送出失敗，請確認網路後再按一次，或請醫護人員協助。（${esc(e.message)}）</p>`;
      btn.disabled = false; btn.textContent = '確認送出';
    }
  }

  $('#btnPrev').onclick = () => { if (state.idx > 0) { state.idx--; save(); render(); } };
  $('#btnNext').onclick = () => {
    const s = steps[state.idx];
    if (state.idx === steps.length - 1) return submit();
    if (!validate(s)) return;
    state.idx++; save(); render();
  };

  // ---------- 啟動 ----------
  fetch(`/api/modules/${encodeURIComponent(moduleId)}`).then(r => r.ok ? r.json() : Promise.reject(r)).then(c => {
    cfg = c; steps = c.steps;
    document.title = `${c.title}｜醫病共享決策`;
    $('#org').innerHTML = `<b>${esc(c.department || '')} 醫病共享決策</b>${esc(c.hospital || '')}`;
    if (c.logo) { $('#logo').src = /^(data:|https?:)/.test(c.logo) ? c.logo : `/modules/${moduleId}/assets/${c.logo}`; $('#logo').alt = c.hospital || ''; $('#logo').hidden = false; }
    $('#draft').hidden = !c.draft;
    if (c.headerColor) {  // 頁首改成醫院色（深色底配白字）
      document.documentElement.style.setProperty('--header-bg', c.headerColor);
      document.documentElement.style.setProperty('--header-ink', '#fff');
      document.querySelector('.brandbar').classList.add('dark');
    }
    const saved = load();
    if (saved && !saved.receipt && saved.idx < steps.length) state = saved;
    render();
  }).catch(() => { app.innerHTML = '<p class="err">找不到這份決策輔助工具，請洽醫護人員。</p>'; document.querySelector('.footer-nav').hidden = true; });
})();
