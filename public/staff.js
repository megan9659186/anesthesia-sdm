/* 醫護討論：病人清單。點選病人進入 /staff/r/<id>，帶病人完成討論頁面並儲存共同決定。
   每 15 秒自動更新：病人送出、病人填完滿意度，都會即時出現並跳出通知。 */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const strip = s => String(s ?? '').replace(/\*\*/g, '');
  const labelOf = (opts, v) => (opts || []).find(o => o.value === v)?.label ?? v ?? '';
  const getJson = u => fetch(u).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };

  let cfg, rows = [], filter = 'todo';
  let known = null, knownSurvey = null;   // 上一次載入時的 ID，用來找出「新進來」的病人與滿意度
  const fresh = new Set();                 // 這次開頁後新進來的，標示「新」
  const REFRESH_SEC = 15;

  async function init() {
    const [me, mods] = await Promise.all([getJson('/api/staff/me'), getJson('/api/modules')]);
    $('#me').textContent = me.user; $('#adminLink').hidden = !me.admin;
    $('#mod').innerHTML = mods.map(m => `<option value="${esc(m.id)}">${esc(strip(m.title))}</option>`).join('');
    const last = store.get('sdm:staff:mod'); if (last && mods.some(m => m.id === last)) $('#mod').value = last;
    $('#mod').onchange = () => { store.set('sdm:staff:mod', $('#mod').value); known = knownSurvey = null; load(); };
    $('#days').onchange = () => load();
    // 指定檢查日期：年／月／日選單（預設今天；年份含去年到後年）
    const now = new Date(), Y = now.getFullYear();
    const opts = (a, cur) => a.map(n => `<option value="${n}"${n === cur ? ' selected' : ''}>${n}</option>`).join('');
    $('#py').innerHTML = opts([Y - 1, Y, Y + 1, Y + 2], Y);
    $('#pm').innerHTML = opts(Array.from({ length: 12 }, (_, i) => i + 1), now.getMonth() + 1);
    const fillDays = keep => { const dim = new Date(Number($('#py').value), Number($('#pm').value), 0).getDate();
      $('#pd').innerHTML = opts(Array.from({ length: dim }, (_, i) => i + 1), Math.min(keep, dim)); };
    fillDays(now.getDate());
    $('#py').onchange = $('#pm').onchange = () => { fillDays(Number($('#pd').value)); draw(); };
    $('#pd').onchange = draw;
    $('#exam').onchange = () => {
      $('#pick').hidden = $('#exam').value !== 'pick';
      // 依檢查日期找人時，填寫期間放寬到近 1 年（病人可能很早就填好）
      if ($('#exam').value !== 'all' && Number($('#days').value) < 365) { $('#days').value = '365'; load(); } else draw();
    };
    $('#q').oninput = draw;
    document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
      filter = b.dataset.f;
      document.querySelectorAll('.tabs button').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
      draw();
    });
    await load();
    setInterval(() => { if (!document.hidden) load(true).catch(() => {}); }, REFRESH_SEC * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load(true).catch(() => {}); });
  }

  async function load(auto = false) {
    const id = $('#mod').value;
    [cfg, rows] = await Promise.all([getJson(`/api/modules/${id}`), getJson(`/api/staff/list?module=${encodeURIComponent(id)}&days=${$('#days').value}${auto ? '&auto=1' : ''}`)]);
    // 找出新送出的病人、新填的滿意度 → 跳通知
    const ids = new Set(rows.map(r => r.id)), sv = new Set(rows.filter(r => r.survey_at).map(r => r.id));
    if (known) {
      for (const r of rows) {
        if (!known.has(r.id)) { fresh.add(r.id); const res = resultOf(r); toast(`🔔 新病人送出：${nameOf(r)}${res ? `（${res.suitable ? '適合新一代藥物，需要討論' : '傳統藥物即可'}）` : ''}`, res?.suitable ? 'warn' : 'info'); }
        else if (sv.has(r.id) && !knownSurvey.has(r.id)) { const sc = surveyScore(r); toast(`⭐ 收到滿意度回饋：${nameOf(r)}${sc ? `（平均 ${sc.avg.toFixed(1)} 分）` : ''}`, 'good'); }
      }
    }
    known = ids; knownSurvey = sv;
    $('#live').textContent = `● 自動更新中（每 ${REFRESH_SEC} 秒）　上次更新 ${new Date().toLocaleTimeString('zh-TW', { hour12: false })}`;
    draw();
  }

  const basicStep = () => cfg.steps.find(s => s.type === 'form' && !s.audience);
  const nameOf = r => r.answers[basicStep()?.id]?.name || '（未填姓名）';
  // 病人端結果（伺服器送出時已算好，存在 answers[result 頁 id]）
  const resultOf = r => { const st = cfg.steps.find(s => s.type === 'result' && !s.audience); return st ? r.answers[st.id] || null : null; };
  // 滿意度：數字題的平均分數
  function surveyScore(r) {
    if (!r.survey_at) return null;
    const v = [];
    for (const s of cfg.steps.filter(s => s.audience === 'survey' && s.type === 'guide'))
      for (const q of s.questions) { const x = r.answers[s.id]?.[q.id]; if (typeof x === 'number' && !q.noAvg) v.push(x); }
    return v.length ? { avg: v.reduce((a, b) => a + b, 0) / v.length } : null;
  }

  function toast(msg, tone = 'info') {
    let box = $('#toasts'); if (!box) { box = document.createElement('div'); box.id = 'toasts'; box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
    const el = document.createElement('div'); el.className = `toast ${tone}`; el.textContent = msg;
    el.onclick = () => el.remove();
    box.appendChild(el); setTimeout(() => el.remove(), 12000);
    try { navigator.vibrate?.(150); } catch (e) {}
  }

  function draw() {
    const basic = basicStep();
    const chk = cfg.steps.find(s => s.type === 'checklist');
    if (filter === 'survey') return drawSurvey();
    const hasSurvey = cfg.steps.some(s => s.audience === 'survey');
    const dec = cfg.steps.find(s => s.type === 'decision');
    const field = id => basic?.fields.find(f => f.id === id);
    const q = $('#q').value.trim().toLowerCase();
    // 檢查日期比對（一律換成 YYYY-MM-DD）：今天、明天、後天、指定日期
    const ex = $('#exam').value;
    const isoOf = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dayIso = n => { const d = new Date(); d.setDate(d.getDate() + n); return isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
    const target = ex === 'pick' ? isoOf($('#py').value, $('#pm').value, $('#pd').value) : /^\d+$/.test(ex) ? dayIso(Number(ex)) : null;
    const examOk = r => { const v = examIso(r); return ex === 'all' || (ex === 'none' ? !v : v === target); };
    const pass = r => filter === 'all' || (filter === 'nosurvey' ? r.discussed_at && !r.survey_at : (filter === 'done') === !!r.discussed_at);
    const list = rows.filter(examOk).filter(pass)
      .filter(r => { const b = r.answers[basic?.id] || {}; return !q || r.receipt.toLowerCase().includes(q) || String(b.name || '').toLowerCase().includes(q) || String(b.idLast4 || '') === q; });
    const todo = rows.filter(r => !r.discussed_at).length;
    const suit = rows.filter(r => !r.discussed_at && resultOf(r)?.suitable).length;
    $('#cnt').textContent = `共 ${rows.length} 筆，待討論 ${todo} 筆${cfg.steps.some(x => x.type === 'result' && !x.audience) ? `（其中適合新一代藥物 ${suit} 筆）` : ''}`;
    document.title = `${todo ? `(${todo}) ` : ''}SDM 醫護討論`;
    const nos = rows.filter(r => r.discussed_at && !r.survey_at).length;
    const nb = document.querySelector('button[data-f=nosurvey]'); if (nb) { nb.hidden = !hasSurvey; nb.textContent = `滿意度未填${nos ? `（${nos}）` : ''}`; }
    if (filter === 'nosurvey') $('#cnt').textContent = `已討論、還沒填滿意度 ${nos} 筆：點進去會出現 QR Code，可請病人補填`;
    $('#list').innerHTML = list.length ? list.map(r => {
      const b = r.answers[basic?.id] || {};
      const n = chk ? (r.answers[chk.id]?.checked || []).length : 0;
      const high = chk?.threshold && n >= chk.threshold;
      const time = new Date(r.created_at).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const opt = dec && r.answers[dec.id]?.choice ? [...cfg.options, ...(dec.extraChoices || [])].find(o => o.id === r.answers[dec.id].choice) : null;
      const exam = b.examDate ? `檢查 ${examText(r)}${b.examTime ? ' ' + labelOf(field('examTime')?.options, b.examTime) : ''}` : '';
      const res = resultOf(r), sc = surveyScore(r);
      const resOpt = res ? cfg.options.find(o => o.id === res.option) : null;
      return `<a class="row${fresh.has(r.id) ? ' fresh' : ''}${r.discussed_at ? ' discussed' : ''}" href="/staff/r/${encodeURIComponent(r.id)}" title="${r.discussed_at ? '已討論，點選可查看內容' : '點選開始討論'}">
        <div class="who"><span class="nm">${esc(b.name || '（未填姓名）')}</span>　<span class="muted" style="font-weight:400;font-size:16px">${esc([b.age != null ? b.age + ' 歲' : '', labelOf(field('sex')?.options, b.sex)].filter(Boolean).join('・'))}</span></div>
        <span class="chips">${fresh.has(r.id) ? '<span class="chip new">新</span>' : ''}${r.discussed_at ? '<span class="chip done">已討論</span>' : '<span class="chip todo">待討論</span>'}${hasSurvey && r.discussed_at ? (r.survey_at ? `<span class="chip sv">⭐ 已回饋${sc ? ` ${sc.avg.toFixed(1)}` : ''}</span>` : '<span class="chip nosv">未回饋</span>') : ''}</span>
        ${res ? `<div class="res-line"><span class="chip ${res.suitable ? 'suit' : 'trad'}">${res.suitable ? '✅ 適合' : '👍 建議'}${esc(strip(resOpt?.short || resOpt?.name || ''))}${res.suitable && !r.discussed_at ? '・需要討論' : ''}</span>${res.costConcern ? '<span class="chip" style="background:var(--warn-soft);color:var(--warn)">💰 費用有困難</span>' : ''}</div>` : ''}
        <div class="meta">${b.idLast4 ? `<span>身分證後四碼 ${esc(b.idLast4)}</span>` : ''}<span>回條 ${esc(r.receipt)}</span><span>填寫 ${esc(time)}</span>${exam ? `<span>${esc(exam)}</span>` : ''}
          ${chk ? `<span class="chip ${high ? 'risk' : ''}" style="${high ? '' : 'background:var(--bg)'}">風險 ${n} 項${high ? '・高風險' : ''}</span>` : ''}
          ${opt ? `<span>決定：${esc(strip(opt.short || opt.name))}（${esc(r.discussed_by || '')}）</span>` : ''}</div>
      </a>`;
    }).join('') : `<div class="empty">${filter === 'todo' ? '目前沒有待討論的病人' : filter === 'nosurvey' ? '已討論的病人都填過滿意度了 👍' : '沒有符合的資料'}</div>`;
  }

  // 「滿意度回饋」分頁：依填寫時間由新到舊，每題分數與建議
  function drawSurvey() {
    const sv = cfg.steps.filter(s => s.audience === 'survey');
    const list = rows.filter(r => r.survey_at).sort((a, b) => (a.survey_at < b.survey_at ? 1 : -1));
    const q = $('#q').value.trim().toLowerCase();
    const shown = list.filter(r => !q || r.receipt.toLowerCase().includes(q) || nameOf(r).toLowerCase().includes(q));
    const all = list.map(surveyScore).filter(Boolean);
    $('#cnt').textContent = `已填滿意度 ${list.length} / ${rows.length} 筆${all.length ? `，平均 ${(all.reduce((a, b) => a + b.avg, 0) / all.length).toFixed(2)} 分（1–5 分）` : ''}`;
    $('#list').innerHTML = shown.length ? shown.map(r => {
      const sc = surveyScore(r);
      const t = new Date(r.survey_at).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const items = [], notes = [];
      for (const s of sv) {
        const a = r.answers[s.id] || {};
        if (s.type === 'guide') for (const qq of s.questions) {
          const c = (qq.choices || s.choices || []).find(x => x.value === a[qq.id]); if (!c) continue;
          const low = typeof c.value === 'number' && c.value <= 2;
          items.push(`<span class="sv-item${low ? ' low' : ''}">${esc(qq.reportLabel || strip(qq.text))}：<b>${esc(c.icon || '')} ${esc(c.label)}</b></span>`);
        }
        if (s.type === 'form') for (const f of s.fields) if (a[f.id]) notes.push(`<div class="sv-note">💬 ${esc(a[f.id])}</div>`);
      }
      return `<a class="row${fresh.has(r.id) ? ' fresh' : ''}" href="/staff/r/${encodeURIComponent(r.id)}">
        <div class="who">${esc(nameOf(r))}</div><span class="chips">${sc ? `<span class="chip sv">⭐ ${sc.avg.toFixed(1)} 分</span>` : ''}</span>
        <div class="meta"><span>回條 ${esc(r.receipt)}</span><span>填寫 ${esc(t)}</span>${r.discussed_by ? `<span>討論：${esc(r.discussed_by)}</span>` : ''}</div>
        <div class="sv-items">${items.join('')}</div>${notes.join('')}
      </a>`;
    }).join('') : '<div class="empty">目前還沒有滿意度回饋</div>';
  }

  // 檢查日期：新格式 YYYY-MM-DD；舊格式「月/日」視為填寫當年
  function examIso(r) {
    const basic = basicStep();
    const v = String(r.answers[basic?.id]?.examDate || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    const m = v.match(/^(\d{1,2})\/(\d{1,2})$/);
    return m ? `${new Date(r.created_at).getFullYear()}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : '';
  }
  const examText = r => examIso(r).split('-').map(Number).join('/');

  init().catch(e => { $('#list').innerHTML = `<div class="empty">無法載入（${esc(e.message)}），請重新整理並輸入帳號密碼。</div>`; });
})();
