/* 醫護討論：病人清單。點選病人進入 /staff/r/<id>，帶病人完成討論頁面並儲存共同決定。
   每 15 秒自動更新（視窗在背景也會更新）：病人送出、病人填完滿意度，都會即時出現並跳出通知。
   提醒：病人填完、還沒有任何醫護人員打開過（viewed_at 為空）→ 頁面上方黃色提醒列、清單標「新填完・未查看」，
   有開「提醒音」時另外發出提示音，視窗在背景時跳出系統通知。 */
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
    setupAlert();
    await load();
    // 背景也繼續更新，才能在醫護人員切到別的視窗時提醒
    setInterval(() => load(true).catch(() => {}), REFRESH_SEC * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) load(true).catch(() => {}); });
  }

  async function load(auto = false) {
    const id = $('#mod').value;
    [cfg, rows] = await Promise.all([getJson(`/api/modules/${id}`), getJson(`/api/staff/list?module=${encodeURIComponent(id)}&days=${$('#days').value}${auto ? '&auto=1' : ''}`)]);
    // 填寫期間以「日曆日」計算：今天 = 今天 0 點以後填的；近 3 天 = 前天 0 點以後（伺服器回傳的是滾動 24 小時，試用版則是全部，這裡再篩一次）
    { const d0 = new Date(); d0.setHours(0, 0, 0, 0); d0.setDate(d0.getDate() - (Number($('#days').value) - 1)); rows = rows.filter(r => new Date(r.created_at) >= d0); }
    // 找出新送出的病人、新填的滿意度 → 跳通知
    const ids = new Set(rows.map(r => r.id)), sv = new Set(rows.filter(r => r.survey_at).map(r => r.id));
    if (known) {
      const arrived = [];
      for (const r of rows) {
        if (!known.has(r.id)) { fresh.add(r.id); arrived.push(r); const res = resultOf(r); toast(`🔔 ${nameOf(r)} 已填完資料${res ? `（${res.suitable ? '可考慮新一代藥物，需要討論' : res.excluded ? '有排除條件，請醫師評估' : '傳統藥物即可'}）` : ''}`, res?.suitable ? 'warn' : 'info', r.id); }
        else if (sv.has(r.id) && !knownSurvey.has(r.id)) { const sc = surveyScore(r); toast(`⭐ 收到滿意度回饋：${nameOf(r)}${sc ? `（平均 ${sc.avg.toFixed(1)} 分）` : ''}`, 'good'); }
      }
      if (arrived.length) ring(arrived);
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

  // 有病人 id 的通知做成連結，點了直接打開該病人；新病人通知停留較久（30 秒）
  function toast(msg, tone = 'info', id = null) {
    let box = $('#toasts'); if (!box) { box = document.createElement('div'); box.id = 'toasts'; box.setAttribute('aria-live', 'polite'); document.body.appendChild(box); }
    const el = document.createElement(id ? 'a' : 'div'); el.className = `toast ${tone}`; el.textContent = msg;
    if (id) { el.href = `/staff/r/${encodeURIComponent(id)}`; el.insertAdjacentHTML('beforeend', '<span class="go">點這裡打開 →</span>'); }
    else el.onclick = () => el.remove();
    box.appendChild(el); setTimeout(() => el.remove(), id ? 30000 : 12000);
    try { navigator.vibrate?.(150); } catch (e) {}
  }

  // ---------- 填完提醒 ----------
  // 未查看：病人已送出、還沒有任何醫護人員打開，也還沒討論（舊資料沒有 viewed_at 欄位，視為已查看）
  const isUnseen = r => r.viewed_at === null && !r.discussed_at;
  const ago = t => { const m = Math.max(0, Math.round((Date.now() - new Date(t)) / 60000));
    return m < 1 ? '剛剛' : m < 60 ? `${m} 分鐘前` : m < 1440 ? `${Math.floor(m / 60)} 小時前` : `${Math.floor(m / 1440)} 天前`; };
  let alertOn = store.get('sdm:staff:alert') === 'on', audio = null;
  function setupAlert() {
    const btn = $('#alertBtn'); if (!btn) return;
    const paint = () => { btn.setAttribute('aria-pressed', String(alertOn)); btn.textContent = alertOn ? '🔔 提醒音：開' : '🔕 提醒音：關'; };
    paint();
    btn.onclick = () => {
      alertOn = !alertOn; store.set('sdm:staff:alert', alertOn ? 'on' : 'off'); paint();
      if (alertOn) {
        beep();  // 按下時試播一次，同時解除瀏覽器的自動播放限制
        try { if (window.Notification && Notification.permission === 'default') Notification.requestPermission().catch(() => {}); } catch (e) {}
        toast('已開啟提醒：病人填完時會發出提示音；視窗在背景時也會跳出系統通知（需允許瀏覽器通知）', 'good');
      }
    };
    // 瀏覽器要求使用者先點過畫面才能播放聲音：第一次點擊時先準備好
    document.addEventListener('pointerdown', () => { if (alertOn) audioCtx(); }, { once: true });
  }
  function audioCtx() {
    try { audio = audio || new (window.AudioContext || window.webkitAudioContext)(); if (audio.state === 'suspended') audio.resume(); } catch (e) { audio = null; }
    return audio;
  }
  function beep() {
    const ctx = audioCtx(); if (!ctx) return;
    [[880, 0], [1320, 0.18]].forEach(([f, t]) => {   // 「叮咚」兩聲
      const o = ctx.createOscillator(), g = ctx.createGain(), at = ctx.currentTime + t;
      o.type = 'sine'; o.frequency.value = f; o.connect(g); g.connect(ctx.destination);
      g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(0.3, at + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, at + 0.45);
      o.start(at); o.stop(at + 0.5);
    });
  }
  function ring(arrived) {
    if (!alertOn) return;
    beep();
    if (!document.hidden) return;
    try {
      if (!window.Notification || Notification.permission !== 'granted') return;
      const names = arrived.map(nameOf).join('、');
      const n = new Notification(`🔔 ${arrived.length} 位病人已填完資料`, { body: `${names}\n點選打開醫護討論頁`, tag: 'sdm-new', renotify: true });
      n.onclick = () => { window.focus(); n.close(); if (arrived.length === 1) { const a = document.createElement('a'); a.href = `/staff/r/${encodeURIComponent(arrived[0].id)}`; document.body.appendChild(a); a.click(); a.remove(); } };
    } catch (e) {}
  }
  // 頁面上方提醒列：列出所有「已填完、還沒有人查看」的病人（不受分頁、搜尋篩選影響）
  function drawAlert() {
    const box = $('#alert'); if (!box) return;
    const list = rows.filter(isUnseen).sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
    box.hidden = !list.length;
    if (!list.length) return;
    box.innerHTML = `<div class="ttl">🔔 ${list.length} 位病人已填完資料，還沒有醫護人員查看</div><div class="who-list">${list.map(r => {
      const res = resultOf(r);
      return `<a href="/staff/r/${encodeURIComponent(r.id)}">${esc(nameOf(r))} <small>${esc(ago(r.created_at))}</small>${res?.suitable ? '<span class="s">・需要討論</span>' : ''}</a>`;
    }).join('')}</div>`;
  }

  function draw() {
    drawAlert();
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
    $('#cnt').textContent = `共 ${rows.length} 筆，待討論 ${todo} 筆${cfg.steps.some(x => x.type === 'result' && !x.audience) ? `（其中可考慮新一代藥物 ${suit} 筆）` : ''}`;
    const unseen = rows.filter(isUnseen).length;
    document.title = `${unseen ? `🔔${unseen} 新填完・` : ''}${todo ? `(${todo}) ` : ''}SDM 醫護討論`;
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
      const unseen = isUnseen(r);
      return `<a class="row${fresh.has(r.id) && !unseen ? ' fresh' : ''}${unseen ? ' unseen' : ''}${r.discussed_at ? ' discussed' : ''}" href="/staff/r/${encodeURIComponent(r.id)}" title="${r.discussed_at ? '已討論，點選可查看內容' : '點選開始討論'}">
        <div class="who"><span class="nm">${esc(b.name || '（未填姓名）')}</span>　<span class="muted" style="font-weight:400;font-size:16px">${esc([b.age != null ? b.age + ' 歲' : '', labelOf(field('sex')?.options, b.sex)].filter(Boolean).join('・'))}</span></div>
        <span class="chips">${unseen ? '<span class="chip unseen">🆕 新填完・未查看</span>' : fresh.has(r.id) ? '<span class="chip new">新</span>' : ''}${r.discussed_at ? '<span class="chip done">已討論</span>' : '<span class="chip todo">待討論</span>'}${hasSurvey && r.discussed_at ? (r.survey_at ? `<span class="chip sv">⭐ 已回饋${sc ? ` ${sc.avg.toFixed(1)}` : ''}</span>` : '<span class="chip nosv">未回饋</span>') : ''}</span>
        ${res ? `<div class="res-line"><span class="chip ${res.suitable ? 'suit' : 'trad'}">${res.suitable ? '✅ 可考慮' : res.excluded ? '🩺 有排除條件・醫師評估' : '👍 建議'}${res.excluded && !res.suitable ? '' : esc(strip(resOpt?.short || resOpt?.name || ''))}${res.suitable && !r.discussed_at ? '・需要討論' : ''}</span>${res.costConcern ? '<span class="chip" style="background:var(--warn-soft);color:var(--warn)">💰 費用有困難</span>' : ''}</div>` : ''}
        <div class="meta">${b.idLast4 ? `<span>身分證後四碼 ${esc(b.idLast4)}</span>` : ''}<span>填寫 ${esc(time)}</span>${exam ? `<span>${esc(exam)}</span>` : ''}${r.viewed_at && r.viewed_by && !r.discussed_at ? `<span>已查看：${esc(r.viewed_by)}</span>` : ''}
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
        <div class="meta"><span>填寫 ${esc(t)}</span>${r.discussed_by ? `<span>討論：${esc(r.discussed_by)}</span>` : ''}</div>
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
