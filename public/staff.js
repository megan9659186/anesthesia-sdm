/* 醫護討論：病人清單。點選病人進入 /staff/r/<id>，帶病人完成討論頁面並儲存共同決定。 */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const strip = s => String(s ?? '').replace(/\*\*/g, '');
  const labelOf = (opts, v) => (opts || []).find(o => o.value === v)?.label ?? v ?? '';
  const getJson = u => fetch(u).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };

  let cfg, rows = [], filter = 'todo';

  async function init() {
    const [me, mods] = await Promise.all([getJson('/api/staff/me'), getJson('/api/modules')]);
    $('#me').textContent = me.user; $('#adminLink').hidden = !me.admin;
    $('#mod').innerHTML = mods.map(m => `<option value="${esc(m.id)}">${esc(strip(m.title))}</option>`).join('');
    const last = store.get('sdm:staff:mod'); if (last && mods.some(m => m.id === last)) $('#mod').value = last;
    $('#mod').onchange = () => { store.set('sdm:staff:mod', $('#mod').value); load(); };
    $('#days').onchange = load;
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
    load();
  }

  async function load() {
    const id = $('#mod').value;
    [cfg, rows] = await Promise.all([getJson(`/api/modules/${id}`), getJson(`/api/staff/list?module=${encodeURIComponent(id)}&days=${$('#days').value}`)]);
    draw();
  }

  function draw() {
    const basic = cfg.steps.find(s => s.type === 'form' && s.audience !== 'staff');
    const chk = cfg.steps.find(s => s.type === 'checklist');
    const dec = cfg.steps.find(s => s.type === 'decision');
    const field = id => basic?.fields.find(f => f.id === id);
    const q = $('#q').value.trim().toLowerCase();
    // 檢查日期比對（一律換成 YYYY-MM-DD）：今天、明天、後天、指定日期
    const ex = $('#exam').value;
    const isoOf = (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const dayIso = n => { const d = new Date(); d.setDate(d.getDate() + n); return isoOf(d.getFullYear(), d.getMonth() + 1, d.getDate()); };
    const target = ex === 'pick' ? isoOf($('#py').value, $('#pm').value, $('#pd').value) : /^\d+$/.test(ex) ? dayIso(Number(ex)) : null;
    const examOk = r => { const v = examIso(r); return ex === 'all' || (ex === 'none' ? !v : v === target); };
    const list = rows.filter(examOk).filter(r => filter === 'all' || (filter === 'done') === !!r.discussed_at)
      .filter(r => { const b = r.answers[basic?.id] || {}; return !q || r.receipt.toLowerCase().includes(q) || String(b.name || '').toLowerCase().includes(q) || String(b.idLast4 || '') === q; });
    const todo = rows.filter(r => !r.discussed_at).length;
    $('#cnt').textContent = `共 ${rows.length} 筆，待討論 ${todo} 筆`;
    $('#list').innerHTML = list.length ? list.map(r => {
      const b = r.answers[basic?.id] || {};
      const n = chk ? (r.answers[chk.id]?.checked || []).length : 0;
      const high = chk?.threshold && n >= chk.threshold;
      const time = new Date(r.created_at).toLocaleString('zh-TW', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const opt = dec && r.answers[dec.id]?.choice ? [...cfg.options, ...(dec.extraChoices || [])].find(o => o.id === r.answers[dec.id].choice) : null;
      const exam = b.examDate ? `檢查 ${examText(r)}${b.examTime ? ' ' + labelOf(field('examTime')?.options, b.examTime) : ''}` : '';
      return `<a class="row" href="/staff/r/${encodeURIComponent(r.id)}">
        <div class="who">${esc(b.name || '（未填姓名）')}　<span class="muted" style="font-weight:400;font-size:16px">${esc([b.age != null ? b.age + ' 歲' : '', labelOf(field('sex')?.options, b.sex)].filter(Boolean).join('・'))}</span></div>
        ${r.discussed_at ? '<span class="chip done">已討論</span>' : '<span class="chip todo">待討論</span>'}
        <div class="meta">${b.idLast4 ? `<span>身分證後四碼 ${esc(b.idLast4)}</span>` : ''}<span>回條 ${esc(r.receipt)}</span><span>填寫 ${esc(time)}</span>${exam ? `<span>${esc(exam)}</span>` : ''}
          ${chk ? `<span class="chip ${high ? 'risk' : ''}" style="${high ? '' : 'background:var(--bg)'}">風險 ${n} 項${high ? '・高風險' : ''}</span>` : ''}
          ${opt ? `<span>決定：${esc(strip(opt.short || opt.name))}（${esc(r.discussed_by || '')}）</span>` : ''}</div>
      </a>`;
    }).join('') : `<div class="empty">${filter === 'todo' ? '目前沒有待討論的病人' : '沒有符合的資料'}</div>`;
  }

  // 檢查日期：新格式 YYYY-MM-DD；舊格式「月/日」視為填寫當年
  function examIso(r) {
    const basic = cfg.steps.find(s => s.type === 'form' && s.audience !== 'staff');
    const v = String(r.answers[basic?.id]?.examDate || '');
    if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    const m = v.match(/^(\d{1,2})\/(\d{1,2})$/);
    return m ? `${new Date(r.created_at).getFullYear()}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : '';
  }
  const examText = r => examIso(r).split('-').map(Number).join('/');

  init().catch(e => { $('#list').innerHTML = `<div class="empty">無法載入（${esc(e.message)}），請重新整理並輸入帳號密碼。</div>`; });
})();
