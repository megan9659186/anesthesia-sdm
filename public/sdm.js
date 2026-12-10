/* SDM 共用引擎：依 /api/modules/<id> 回傳的 config.json 自動產生每一頁。
   支援的頁面類型（step.type）：content / form / checklist / options / compare / quiz / preference / decision / guide / result / summary
   - guide：一次一題的大按鈕問答（點選後自動跳下一題），適合長者
   - result：依 guide 的回答算出建議結果（例如適合哪一種藥物）；有 rules 時改用「規則表」逐條比對，結果寫在 outcomes
   三種模式：
   - 病人端 /sdm/<主題>：顯示沒有 audience 的頁面，送出後產生回條編號
   - 醫護討論 /staff/r/<填寫ID>：先顯示病人填寫內容，再帶病人走完 audience 為 "staff" 的頁面，儲存討論結果
   - 滿意度 /survey/<填寫ID>：討論後由病人填寫 audience 為 "survey" 的頁面
   audience 為 "reference" 的頁面不單獨出現，只在 result 頁的「想多了解」裡展開
   新增 SDM 主題時不需修改此檔，只要新增 modules/<新主題>/config.json。 */
(() => {
  'use strict';
  const staffId = window.SDM_STAFF_ID || (location.pathname.match(/^\/staff\/r\/([\w-]+)/) || [])[1];
  const STAFF = !!staffId;
  const surveyId = STAFF ? null : window.SDM_SURVEY_ID || (location.pathname.match(/^\/survey\/([\w-]+)/) || [])[1];
  const SURVEY = !!surveyId;
  const surveyUrl = id => window.SDM_SURVEY_URL ? window.SDM_SURVEY_URL(id) : `/survey/${encodeURIComponent(id)}`;
  let moduleId = window.SDM_MODULE_ID || location.pathname.split('/').filter(Boolean)[1];
  const source = new URLSearchParams(location.search).get('src') || '';
  const STORE_KEY = STAFF ? `sdm:staff:${staffId}` : SURVEY ? `sdm:survey:${surveyId}` : `sdm:${moduleId}`;
  let patientRecord = null; // 醫護模式：病人送出的那一筆
  let surveyRec = null;     // 滿意度模式：{ module_id, receipt, done }
  const $ = s => document.querySelector(s);
  const app = $('#app');

  let cfg, steps, state = { idx: 0, answers: {}, startedAt: new Date().toISOString(), receipt: null };

  // ---------- 小工具 ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // 只允許 **粗體** 與 <br>，其餘一律跳脫，避免設定檔內容造成 XSS
  const md = s => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/&lt;br\s*\/?&gt;/g, '<br>');
  // 內建圖示：沒有合適 emoji 的器官圖，config 的 icon 寫 "svg:stomach" 這種格式（舊電腦也能顯示）
  const SVG_ICONS = {
    stomach: '<path d="M27 3v12" stroke="#C2566B" stroke-width="7" stroke-linecap="round" fill="none"/><path d="M27 13c-1 8-9 9-13 16-6 11 0 27 17 28 14 1 24-7 25-19 1-9-6-15-13-12-5 2-7 7-9 3-2-4-1-10-1-16z" fill="#F4A3B1" stroke="#C2566B" stroke-width="3" stroke-linejoin="round"/><path d="M22 34c3 8 10 12 18 11" stroke="#E07A8E" stroke-width="2.5" stroke-linecap="round" fill="none"/>',
    intestine: '<path d="M12 56V20q0-9 9-9h22q9 0 9 9v28q0 7-7 7h-6" stroke="#C2566B" stroke-width="9" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M12 56V20q0-9 9-9h22q9 0 9 9v28q0 7-7 7h-6" stroke="#E9909F" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M22 24q5-6 10 0t10 0M22 33q5-6 10 0t10 0M22 42q5-6 10 0t10 0" stroke="#F4A3B1" stroke-width="5" stroke-linecap="round" fill="none"/>',
  };
  const ico = v => { const m = /^svg:(\w+)$/.exec(v || ''); return m && SVG_ICONS[m[1]] ? `<svg class="svg-ico" viewBox="0 0 64 64" width="1.3em" height="1.3em" aria-hidden="true">${SVG_ICONS[m[1]]}</svg>` : esc(v || ''); };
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
    let text;
    if (SURVEY && state.surveyDone) text = cfg.survey?.thanks || '謝謝您！';
    else if (s.type === 'guide') {
      const q = visibleQs(s)[gpos(s)];
      text = q.type === 'slider'
        ? `${q.text}。左邊：${q.left.text}。右邊：${q.right.text}。比較同意哪一邊，就點那一邊的數字；越靠邊，代表越同意。`
        : `${q.text}。${q.hint || ''}請點選：${(q.choices || s.choices).map(c => c.label).join('、')}。`;
    } else if (s.type === 'result') { const r = computeResult(s); text = resultBox(s, r).speak || ''; }
    else text = (state.receipt && s.speakAfterSubmit) || s.speak || `${s.title}。${s.intro || ''}`;
    text = plain(text);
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
      case 'phases': return b.items.map(ph => `<div class="card phase"><div class="ph-icon" aria-hidden="true">${ico(ph.icon || '•')}</div><div><h3>${md(ph.title)}</h3><ul>${ph.points.map(p => `<li>${md(p)}</li>`).join('')}</ul></div></div>`).join('');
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

  // ---------- 月曆（calendar 欄位）：過去的日期不顯示，可往後翻 maxMonths 個月（預設 6）----------
  const pad2 = n => String(n).padStart(2, '0');
  const isoOf = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const todayIso = () => isoOf(new Date());
  const calView = {};  // 各欄位目前顯示的月份 { y, m }（m 為 0–11）
  function calHtml(f, v) {
    const now = new Date(), t0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const maxM = f.maxMonths ?? 6;
    if (!calView[f.id]) {
      const sel = /^\d{4}-\d{2}-\d{2}$/.test(v || '') && v >= isoOf(t0) ? v.split('-').map(Number) : null;
      calView[f.id] = sel ? { y: sel[0], m: sel[1] - 1 } : { y: t0.getFullYear(), m: t0.getMonth() };
    }
    const { y, m } = calView[f.id];
    const off = (y - t0.getFullYear()) * 12 + (m - t0.getMonth());
    const last = new Date(t0.getFullYear(), t0.getMonth() + maxM + 1, 0);  // 可選的最後一天
    const first = new Date(y, m, 1).getDay(), dim = new Date(y, m + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < first; i++) cells.push('<span class="cal-x"></span>');
    for (let d = 1; d <= dim; d++) {
      const dt = new Date(y, m, d), iso = isoOf(dt);
      if (dt < t0 || dt > last) { cells.push('<span class="cal-x"></span>'); continue; }  // 過去的日期不顯示
      const today = dt.getTime() === t0.getTime();
      cells.push(`<button type="button" class="cal-d${iso === v ? ' on' : ''}${today ? ' today' : ''}${dt.getDay() % 6 === 0 ? ' we' : ''}" data-date="${iso}" aria-label="${y}年${m + 1}月${d}日${today ? '（今天）' : ''}" aria-pressed="${iso === v}"><span>${d}</span>${today ? '<small>今天</small>' : ''}</button>`);
    }
    const wk = '日一二三四五六';
    const picked = v && v >= isoOf(t0) ? (() => { const [a, b, c] = v.split('-').map(Number); return `${a} 年 ${b} 月 ${c} 日（星期${wk[new Date(a, b - 1, c).getDay()]}）`; })() : '';
    return `<div class="cal-head"><button type="button" class="cal-nav" data-nav="-1"${off <= 0 ? ' disabled' : ''} aria-label="上個月">‹</button>
      <div class="cal-title">${y} 年 ${m + 1} 月</div>
      <button type="button" class="cal-nav" data-nav="1"${off >= maxM ? ' disabled' : ''} aria-label="下個月">›</button></div>
      <div class="cal-grid no-speak">${[...wk].map((w, i) => `<span class="cal-w${i % 6 === 0 ? ' we' : ''}">${w}</span>`).join('')}${cells.join('')}</div>
      <div class="cal-picked">${picked ? `已選：<b>${picked}</b>` : '請點選上面的日期'}</div>`;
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
      else if (f.type === 'monthday') {  // 月／日 下拉選單（比手機原生日期選擇器好操作）
        const [mm, dd] = String(v || '/').split('/');
        const opt = (n, cur) => `<option value="${n}"${String(n) === cur ? ' selected' : ''}>${n}</option>`;
        input = `<div class="md-pick"><select name="${esc(f.id)}" data-part="m" aria-label="月"><option value="">－</option>${Array.from({ length: 12 }, (_, i) => opt(i + 1, mm)).join('')}</select><span>月</span>
                 <select name="${esc(f.id)}" data-part="d" aria-label="日"><option value="">－</option>${Array.from({ length: 31 }, (_, i) => opt(i + 1, dd)).join('')}</select><span>日</span></div>`;
      }
      else if (f.type === 'consent') {  // 個資告知＋同意勾選（有 summary 時先顯示一句話，全文收在「看完整說明」裡）
        const box = `<div class="consent-box" tabindex="0" aria-label="個人資料蒐集告知事項">${(f.notice || []).map(t => `<p>${md(t)}</p>`).join('')}</div>`;
        input = (f.summary ? `<p class="consent-sum">${md(f.summary)}</p><details class="consent-more"><summary>點這裡看完整說明</summary>${box}</details>` : box) + `
          <label class="choice block consent-check"><input type="checkbox" name="${esc(f.id)}"${v === true ? ' checked' : ''}><span class="check-mark"></span><span>${md(f.agreeText || '我已閱讀並同意')}</span></label>`;
      }
      else if (f.type === 'ymd') {  // 年／月／日 下拉選單（會跨年，所以含年份）；值存成 YYYY-MM-DD
        const [yy, mm, dd] = String(v || '').split('-').map(x => x ? String(Number(x)) : '');
        const thisYear = new Date().getFullYear();
        const years = f.years || [thisYear, thisYear + 1];
        const opt = (n, cur) => `<option value="${n}"${String(n) === cur ? ' selected' : ''}>${n}</option>`;
        const dim = yy && mm ? new Date(Number(yy), Number(mm), 0).getDate() : 31;
        input = `<div class="md-pick"><select name="${esc(f.id)}" data-part="y" aria-label="年"><option value="">－</option>${years.map(y => opt(y, yy)).join('')}</select><span>年</span>
                 <select name="${esc(f.id)}" data-part="m" aria-label="月"><option value="">－</option>${Array.from({ length: 12 }, (_, i) => opt(i + 1, mm)).join('')}</select><span>月</span>
                 <select name="${esc(f.id)}" data-part="d" aria-label="日"><option value="">－</option>${Array.from({ length: dim }, (_, i) => opt(i + 1, dd)).join('')}</select><span>日</span></div>`;
      }
      else if (f.type === 'calendar') input = `<div class="cal" data-cal="${esc(f.id)}">${calHtml(f, v)}</div>`;  // 月曆點選日期，只顯示今天以後；值存成 YYYY-MM-DD
      else if (f.type === 'textarea') input = `<textarea id="f_${esc(f.id)}" name="${esc(f.id)}" placeholder="${esc(f.placeholder || '')}">${esc(v || '')}</textarea>`;
      else input = `<input id="f_${esc(f.id)}" name="${esc(f.id)}" type="${esc(f.type || 'text')}" value="${esc(v ?? '')}" placeholder="${esc(f.placeholder || '')}"${f.min != null ? ` min="${f.min}"` : ''}${f.max != null ? ` max="${f.max}"` : ''}${f.type === 'number' ? ' inputmode="numeric"' : ''}${f.inputmode ? ` inputmode="${esc(f.inputmode)}"` : ''}${f.maxlength ? ` maxlength="${Number(f.maxlength)}"` : ''} autocomplete="off">`;
      // 數字欄位可設 unknownLabel：多一個「不知道」按鈕，按下後存成 "unknown"
      if (f.type === 'number' && f.unknownLabel) {
        const unk = v === 'unknown';
        input = input.replace(`value="unknown"`, 'value=""').replace(' autocomplete="off">', ` autocomplete="off"${unk ? ' disabled' : ''}>`)
          + `<div class="unk-btn"><label class="choice"><input type="checkbox" name="${esc(f.id)}" data-unk="1"${unk ? ' checked' : ''}><span class="check-mark"></span><span>${md(f.unknownLabel)}</span></label></div>`;
      }
      const isGroup = ['radio', 'checkbox', 'scale', 'monthday', 'ymd', 'calendar', 'consent'].includes(f.type);
      return `<div class="field" data-field="${esc(f.id)}">${isGroup ? `<div class="flabel">${lab}</div>` : `<label for="f_${esc(f.id)}">${lab}</label>`}${f.help ? `<div class="intro">${md(f.help)}</div>` : ''}${input}</div>`;
    }).join('')}</div>`;
  };
  function bindForm(s) {
    const a = ans(s.id);
    app.querySelectorAll('.cal[data-cal]').forEach(box => {
      const f = s.fields.find(x => x.id === box.dataset.cal); if (!f) return;
      box.addEventListener('click', e => {
        const nav = e.target.closest('[data-nav]'), day = e.target.closest('[data-date]');
        if (nav && !nav.disabled) { const v = calView[f.id], d = new Date(v.y, v.m + Number(nav.dataset.nav), 1); calView[f.id] = { y: d.getFullYear(), m: d.getMonth() }; }
        else if (day) { a[f.id] = day.dataset.date; box.closest('.field').classList.remove('invalid'); save(); }
        else return;
        box.innerHTML = calHtml(f, a[f.id]);
        (box.querySelector(day ? '.cal-d.on' : `[data-nav="${nav?.dataset.nav}"]`) || box.querySelector('.cal-nav:not([disabled])'))?.focus();
      });
    });
    app.querySelectorAll('input, textarea, select').forEach(el => {
      const f = s.fields.find(x => x.id === el.name); if (!f) return;
      el.addEventListener(['radio', 'checkbox', 'select-one'].includes(el.type) ? 'change' : 'input', () => {
        if (f.type === 'consent') a[f.id] = el.checked;
        else if (f.type === 'ymd') {
          const part = k => app.querySelector(`select[name="${f.id}"][data-part="${k}"]`);
          const y = part('y').value, m = part('m').value, dSel = part('d');
          if (y && m) {  // 依年月調整「日」的選項（例如 2 月只有 28 或 29 天）
            const dim = new Date(Number(y), Number(m), 0).getDate(), keep = Number(dSel.value) <= dim ? dSel.value : '';
            if (dSel.options.length - 1 !== dim) {
              dSel.innerHTML = '<option value="">－</option>' + Array.from({ length: dim }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join('');
              dSel.value = keep;
            }
          }
          const d = dSel.value;
          a[f.id] = y && m && d ? `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}` : '';
        }
        else if (f.type === 'monthday') {
          const m = app.querySelector(`select[name="${f.id}"][data-part="m"]`).value, d = app.querySelector(`select[name="${f.id}"][data-part="d"]`).value;
          a[f.id] = m && d ? `${m}/${d}` : '';
        }
        else if (f.type === 'checkbox') a[f.id] = [...app.querySelectorAll(`input[name="${f.id}"]:checked`)].map(x => x.value);
        else if (f.type === 'scale') a[f.id] = Number(el.value);
        else if (f.type === 'number' && el.dataset.unk) {
          const box = app.querySelector(`input[type="number"][name="${f.id}"]`);
          a[f.id] = el.checked ? 'unknown' : undefined; box.disabled = el.checked; if (el.checked) box.value = '';
        }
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

  // 醫護模式第一頁：病人填寫內容重點
  R.patientInfo = () => {
    const rec = patientRecord, rows = [];
    const t = new Date(rec.created_at).toLocaleString('zh-TW', { hour12: false });
    let html = `<p><a href="/staff">← 回到病人清單</a></p><div class="card"><div class="sum-row"><div class="k">填寫時間</div><div class="v">${esc(t)}</div></div>`
      + (rec.discussed_at ? `<div class="sum-row"><div class="k">上次討論</div><div class="v">${esc(new Date(rec.discussed_at).toLocaleString('zh-TW', { hour12: false }))}（${esc(rec.discussed_by || '')}）</div></div>` : '') + `</div>`;
    // 順序：想問醫師的問題 → 風險評估 → 基本資料（醫護最需要先看到的放最上面）
    const askHtml = [], riskHtml = [], infoHtml = [], surveyHtml = [];
    for (const s of cfg.steps.filter(x => !x.audience)) {
      const a = state.answers[s.id] || {};
      if (s.type === 'result') riskHtml.unshift(resultCard(s, { staff: true }));
      if (s.type === 'guide') riskHtml.push(guideAnswersHtml(s, a, '病人的回答'));
      if (s.type === 'checklist') {
        const { n, high, r } = checklistResult(s);
        const items = (a.checked || []).map(id => s.items.find(i => i.id === id)?.text).filter(Boolean);
        riskHtml.push(`<div class="result ${high ? 'high' : 'low'}" style="margin-bottom:14px"><div class="rt">${md(s.nav || s.title)}：勾選 ${n} 項${r ? `（${md(r.title)}）` : ''}</div>${items.length ? `<ul class="list">${items.map(x => `<li>${md(x)}</li>`).join('')}</ul>` : ''}</div>`);
      }
      if (s.type === 'form') {
        const filled = s.fields.filter(f => a[f.id] != null && a[f.id] !== '' && f.type !== 'scale' && f.type !== 'consent');
        const val = f => { const v = a[f.id]; if (v === 'unknown' && f.unknownLabel) return f.unknownLabel; if (f.type === 'ymd' || f.type === 'calendar') return String(v).split('-').map(Number).join('/'); return Array.isArray(v) ? v.map(x => labelOf(f.options, x) || x).join('、') : (f.options ? labelOf(f.options, v) || v : v); };
        const ask = filled.filter(f => f.type === 'textarea');
        if (ask.length) askHtml.push(`<div class="callout warn">${ask.map(f => `<div class="ct">病人想問：${md(f.label.replace(/（選填）/, ''))}</div><div>${esc(a[f.id])}</div>`).join('')}</div>`);
        const rest = filled.filter(f => f.type !== 'textarea');
        if (rest.length) infoHtml.push(`<div class="card"><h3 class="group-title">${md(s.title)}</h3>${rest.map(f => `<div class="sum-row"><div class="k">${md(f.reportLabel || f.label)}</div><div class="v">${esc(val(f))}</div></div>`).join('')}</div>`);
      }
    }
    const sv = cfg.steps.filter(x => x.audience === 'survey');
    if (sv.length) {
      if (rec.survey_at) {
        surveyHtml.push(`<h2 class="more-title">滿意度回饋（${esc(new Date(rec.survey_at).toLocaleString('zh-TW', { hour12: false }))}）</h2>`);
        for (const s of sv) {
          const a = state.answers[s.id] || {};
          if (s.type === 'guide') surveyHtml.push(guideAnswersHtml(s, a, s.title));
          if (s.type === 'form') for (const f of s.fields) if (a[f.id]) surveyHtml.push(`<div class="callout info"><div class="ct">${md(f.label.replace(/（可以不填）/, ''))}</div><div>${esc(a[f.id])}</div></div>`);
        }
      } else if (rec.discussed_at) surveyHtml.push(surveyBox('這位病人還沒填滿意度', '已經討論過了，請病人掃描 QR Code 補填，或把這台裝置交給病人填寫。'));
      else surveyHtml.push('<p class="intro">滿意度：儲存討論結果後，病人才能填寫。</p>');
    }
    // 試用版：可刪除誤填的資料（正式版請由後台 /admin 刪除，會留下操作紀錄）
    // 不用瀏覽器的 confirm()：claude.ai 預覽頁會擋掉跳出視窗，改在頁面上確認
    const del = window.SDM_CAN_DELETE ? `<div class="card del-box"><div class="del-row"><button type="button" class="btn danger" id="btnDelete">🗑 刪除這筆資料</button></div>
      <div id="delConfirm" hidden><p class="del-warn">確定要刪除這位病人的<b>所有資料</b>（回答、討論紀錄、滿意度）嗎？<b>刪除後無法復原。</b></p>
      <div class="del-row"><button type="button" class="btn danger solid" id="btnDeleteYes">確定刪除</button><button type="button" class="btn ghost" id="btnDeleteNo">取消</button></div></div><div id="delErr"></div></div>` : '';
    return html.replace('回到病人清單</a></p>', '回到病人清單</a></p>' + del) + riskHtml.slice(0, 1).join('') + askHtml.join('') + riskHtml.slice(1).join('') + infoHtml.join('') + surveyHtml.join('');
  };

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
    // 病人端 guide 的回答：符合的身體狀況與在意的事算給 result 的「適合」選項；preferUnless（例如費用不行）算給另一個選項
    for (const rs of cfg.steps.filter(x => x.type === 'result' && !x.audience)) {
      const r = computeResult(rs); if (!r || rs.outcomes) continue;
      const to = rs.suitable.option, other = rs.other.option;
      if (to in tally) tally[to] += r.risk.length + r.prefer.length;
      if (r.costConcern && other in tally) tally[other]++;
    }
    return tally;
  }
  function leanHtml() {
    const t = computeLean(); const total = Object.values(t).reduce((a, b) => a + b, 0);
    if (!total) return '';
    return `<div class="lean"><strong>${STAFF ? '依照病人的回答與討論，比較傾向：' : '依照您的回答，您在意的事情比較傾向：'}</strong>
      <div class="bar">${cfg.options.map(o => `<i style="width:${t[o.id] / total * 100}%;background:${esc(o.color)}"></i>`).join('')}</div>
      <div style="font-size:1rem">${cfg.options.map(o => `<span style="color:${esc(o.color)};font-weight:700">■</span> ${md(o.short || o.name)}：${t[o.id]} 項`).join('　')}</div>
      <div class="intro" style="margin:6px 0 0;font-size:1rem">這只是整理您的想法，最後的決定由您決定。</div></div>`;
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


  // ---------- 一次一題（guide）----------
  // 題目可設 auto：例如 { "field": "basic.age", "gte": 65 }，已填年齡就自動回答、不再問
  const getPath = (o, k) => String(k).split('.').reduce((x, y) => (x == null ? undefined : x[y]), o);
  // auto 也可以是 { "bmi": ["basic.height", "basic.weight"], "gte": 30 }：依身高（公分）、體重（公斤）算 BMI；填「不知道」→ 回答 unknown
  // auto 也可以是 { "daysUntil": "basic.examDate", "gte": 3 }：距離該日期還有幾天（以填寫當天計算；醫護端以病人送出那天計算）
  const refDay = () => { const d = STAFF && patientRecord?.created_at ? new Date(patientRecord.created_at) : new Date(); return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()); };
  const autoVal = (answers, au) => {
    if (au.daysUntil) { const v = String(getPath(answers, au.daysUntil) || ''); if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined; const [y, m, d] = v.split('-').map(Number); return Math.round((Date.UTC(y, m - 1, d) - refDay()) / 864e5); }
    if (au.bmi) { const [h, w] = au.bmi.map(k => getPath(answers, k)); if (h === 'unknown' || w === 'unknown') return 'unknown'; return typeof h === 'number' && typeof w === 'number' && h > 0 ? w / (h / 100) ** 2 : undefined; }
    const v = getPath(answers, au.field); return typeof v === 'number' ? v : undefined;
  };
  const autoKnown = q => q.auto && autoVal(state.answers, q.auto) !== undefined;
  function autoFill(s) {
    for (const q of s.questions) if (autoKnown(q)) { const v = autoVal(state.answers, q.auto); ans(s.id)[q.id] = v === 'unknown' ? 'unknown' : v >= q.auto.gte ? 'yes' : 'no'; }
  }
  // onlyIf：{ "none": ["age65", ...] } → 這些題目都沒有回答「是」時才問（例如沒有任何適應症時，才問想不想了解）
  // 篩選規則（public/sdm.js、server.js、tools/build-trial.py 三處相同）
  // 條件（onlyIf.when、規則表的 when）：{ 題號: 值 或 [值…] } 全部符合才成立；{ "any": [條件, 條件…] } 其中一個成立即可
  const condMatch = (c, a) => Object.entries(c || {}).every(([k, v]) => k === 'any' ? v.some(x => condMatch(x, a)) : (Array.isArray(v) ? v : [v]).includes(a[k]));
  // 規則表：rules 由上往下比對，第一條成立的就是結果；規則裡可再放 rules（例如「要停藥」再細分「時間夠不夠」）
  // why：結果頁「因為您提到」要列出的題號（預設為 when 裡的題號）
  function ruleEval(rs, a) {
    const whyOf = r => (r.why || Object.keys(r.when || {}).filter(k => k !== 'any'));
    const pick = rules => { for (const r of rules || []) if (condMatch(r.when, a)) { const sub = pick(r.rules); return sub ? { outcome: sub.outcome || r.outcome, why: [...whyOf(r), ...sub.why] } : { outcome: r.outcome, why: whyOf(r) }; } return null; };
    const hit = pick(rs.rules) || { outcome: rs.default, why: [] };
    return { outcome: hit.outcome, why: [...new Set(hit.why)].filter(id => a[id] != null) };
  }
  // risk：身體狀況，weight 為分數（預設 1），合計達 result 的 riskAtLeast 才算符合
  // exclude：true 表示回答「是」就排除；也可以是值的陣列，例如 ["ercp"]、["no"]
  // onlyIf：{ none: [題號…] } 這些題都沒回答「是」才問；{ notMet: true } 身體狀況分數未達標才問；{ notExcluded: true } 沒有排除條件才問
  function screenEval(g, rs, a) {
    const yes = q => a[q.id] === 'yes' || (typeof a[q.id] === 'number' && a[q.id] >= 1);  // 拉條 +1、+2 視同「是」
    const exVals = q => q.exclude === true ? ['yes'] : Array.isArray(q.exclude) ? q.exclude : [];
    const base = g.questions.filter(q => !q.onlyIf);
    const scoreOf = qs => qs.filter(q => q.risk && yes(q)).reduce((n, q) => n + (q.weight ?? 1), 0);
    const need = rs?.riskAtLeast ?? 1;
    const baseMet = scoreOf(base) >= need, baseEx = base.some(q => exVals(q).includes(a[q.id]));
    const asked = q => { const o = q.onlyIf; if (!o) return true;
      if (o.none && o.none.some(id => a[id] === 'yes')) return false;
      if (o.notMet && baseMet) return false;
      if (o.notExcluded && baseEx) return false;
      if (o.when && !condMatch(o.when, a)) return false;
      return true; };
    const live = g.questions.filter(asked);
    const risk = live.filter(q => q.risk && yes(q)), prefer = live.filter(q => q.prefer && yes(q)), exclude = live.filter(q => exVals(q).includes(a[q.id]));
    return { asked, live, risk, prefer, exclude, score: scoreOf(live), need, exVals };
  }
  const resultOf = g => cfg.steps.find(x => x.type === 'result' && !x.audience && x.from === g.id);
  const asked = (s, q) => screenEval(s, resultOf(s), ans(s.id)).asked(q);
  const visibleQs = s => s.questions.filter(q => !autoKnown(q) && asked(s, q));
  const gpos = s => Math.min(Math.max((state.gq ??= {})[s.id] || 0, 0), Math.max(visibleQs(s).length - 1, 0));
  const setGpos = (s, i) => { (state.gq ??= {})[s.id] = i; };
  let advTok = 0;  // 點選後自動跳題的計時；按上一步／下一步時作廢

  R.guide = s => {
    autoFill(s);
    const qs = visibleQs(s), i = gpos(s), q = qs[i], a = ans(s.id);
    if (q.type === 'slider') return sliderHtml(s, q, qs, i, a[q.id]);
    const choices = q.choices || s.choices;
    return `<div class="card gq" data-q="${esc(q.id)}">
      <div class="gq-head">${q.part ? `<span class="gq-part">${md(q.part)}</span>` : '<span></span>'}<span class="gq-count">第 ${i + 1} 題${s.questions.some(x => x.onlyIf?.when) ? '' : `／共 ${qs.length} 題`}</span></div>
      ${q.icon ? `<div class="gq-icon" aria-hidden="true">${ico(q.icon)}</div>` : ''}
      <div class="gq-text">${md(q.text)}</div>
      ${q.hint ? `<div class="gq-hint">${md(q.hint)}</div>` : ''}
      <div class="gq-choices${choices.length > 3 ? ' many' : ' row'}" style="--n:${choices.length}" role="group" aria-label="請選擇">${choices.map(c => {
        const on = a[q.id] === c.value;
        return `<button type="button" class="gq-btn${on ? ' on' : ''}" data-v="${esc(String(c.value))}" aria-pressed="${on}">${c.icon ? `<span class="gi" aria-hidden="true">${ico(c.icon)}</span>` : ''}<span>${md(c.label)}</span></button>`;
      }).join('')}</div></div>`;
  };
  // ---------- 左右拉條（guide 的 type: "slider"）----------
  // 兩邊各一個理由，值 -2～+2：負數同意左邊、正數同意右邊、0 兩邊差不多。可以點數字，也可以拖動
  const SLIDER_VALS = [-2, -1, 0, 1, 2];
  const sideOpt = side => cfg.options.find(o => o.id === side.option);
  function sliderCaption(q, v) {
    if (v == null) return '請點選數字';
    if (v === 0) return '兩邊差不多';
    const side = v < 0 ? q.left : q.right, o = sideOpt(side);
    return `${Math.abs(v) === 2 ? '非常同意' : '有點同意'}${v < 0 ? '左邊' : '右邊'}${o ? `（傾向${o.short || o.name}）` : ''}`;
  }
  function sliderHtml(s, q, qs, i, v) {
    const lc = sideOpt(q.left)?.color || '#1E88C8', rc = sideOpt(q.right)?.color || '#E08A00';
    return `<div class="card gq gs" data-q="${esc(q.id)}" style="--lc:${esc(lc)};--rc:${esc(rc)}">
      <div class="gq-head">${q.part ? `<span class="gq-part">${md(q.part)}</span>` : '<span></span>'}<span class="gq-count">第 ${i + 1} 題／共 ${qs.length} 題</span></div>
      <div class="gq-text">${md(q.text)}</div>
      <div class="gs-sides"><div class="gs-side l${v < 0 ? ' on' : ''}"><div class="gs-tag">← 左邊</div>${md(q.left.text)}</div><div class="gs-side r${v > 0 ? ' on' : ''}"><div class="gs-tag">右邊 →</div>${md(q.right.text)}</div></div>
      <div class="gs-bar" role="radiogroup" aria-label="比較同意哪一邊">
        <div class="gs-track" aria-hidden="true"></div>
        ${SLIDER_VALS.map(n => `<button type="button" class="gs-pt${v === n ? ' on' : ''}${n < 0 ? ' l' : n > 0 ? ' r' : ''}" role="radio" aria-checked="${v === n}" data-v="${n}" aria-label="${esc(sliderCaption(q, n))}"><span class="gs-dot"></span><span class="gs-num">${Math.abs(n)}</span></button>`).join('')}
      </div>
      <div class="gs-cap${v == null ? ' muted' : ''}">${esc(sliderCaption(q, v))}</div></div>`;
  }
  function bindSlider(s, q) {
    const bar = app.querySelector('.gs-bar'), pts = [...bar.querySelectorAll('.gs-pt')];
    const pick = v => {
      if (ans(s.id)[q.id] === v) return;
      ans(s.id)[q.id] = v; save();
      pts.forEach(b => { const on = Number(b.dataset.v) === v; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
      app.querySelector('.gs-side.l').classList.toggle('on', v < 0); app.querySelector('.gs-side.r').classList.toggle('on', v > 0);
      const cap = app.querySelector('.gs-cap'); cap.textContent = sliderCaption(q, v); cap.classList.remove('muted');
      app.querySelector('.gq').classList.remove('invalid'); $('#stepErr')?.remove();
    };
    // 拖動：依手指位置換算成最近的格子
    const at = e => { const r = bar.getBoundingClientRect(); return SLIDER_VALS[Math.min(4, Math.max(0, Math.floor((e.clientX - r.left) / (r.width / 5))))]; };
    // 放開手指（點選或拖完）後，停一下讓病人看到選了什麼，再自動跳下一題；再碰一次拉條就取消跳題
    const advance = () => { const tok = ++advTok; setTimeout(() => { if (tok === advTok) goNext(); }, 700); };
    bar.addEventListener('pointerdown', e => { advTok++; bar.setPointerCapture(e.pointerId); bar.dataset.drag = '1'; pick(at(e)); });
    bar.addEventListener('pointermove', e => { if (bar.dataset.drag) pick(at(e)); });
    bar.addEventListener('pointerup', () => { if (!bar.dataset.drag) return; delete bar.dataset.drag; advance(); });
    bar.addEventListener('pointercancel', () => { delete bar.dataset.drag; });
    pts.forEach(b => b.addEventListener('keydown', e => {
      const cur = ans(s.id)[q.id] ?? 0;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const v = Math.min(2, Math.max(-2, cur + (e.key === 'ArrowLeft' ? -1 : 1))); pick(v); pts[v + 2].focus(); }
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(Number(b.dataset.v)); advance(); }
    }));
  }

  function bindGuide(s) {
    const q = visibleQs(s)[gpos(s)], choices = q.choices || s.choices;
    if (q.type === 'slider') return bindSlider(s, q);
    app.querySelectorAll('.gq-btn').forEach(b => b.addEventListener('click', () => {
      ans(s.id)[q.id] = choices.find(c => String(c.value) === b.dataset.v).value; save();
      app.querySelectorAll('.gq-btn').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
      app.querySelector('.gq').classList.remove('invalid'); $('#stepErr')?.remove();
      const tok = ++advTok;
      setTimeout(() => { if (tok === advTok) goNext(); }, 450);
    }));
  }

  // ---------- 結果（result）：依 guide 的回答判斷 ----------
  // 規則：沒有排除條件（exclude），且身體狀況（risk）分數達 riskAtLeast；或在意的事（prefer）符合 preferAtLeast 項以上、且沒有 preferUnless 的回答 → suitable
  function computeResult(rs) {
    const g = cfg.steps.find(x => x.id === rs.from); if (!g) return null;
    autoFill(g);
    const a = ans(g.id);
    const ev = screenEval(g, rs, a), { risk, prefer, exclude, score } = ev;  // 沒問到的題目（onlyIf 不成立）不算
    if (rs.rules) {  // 規則表：flag 為 true 的結果列為「需要討論」
      const live = Object.fromEntries(Object.entries(a).filter(([k]) => { const q = g.questions.find(x => x.id === k); return !q || ev.asked(q); }));
      const { outcome, why } = ruleEval(rs, live), box = rs.outcomes?.[outcome] || {};
      return { outcome, suitable: !!box.flag, excluded: false, option: box.option || null, risk: [], prefer: [], exclude: [], reasons: why.map(id => g.questions.find(q => q.id === id)).filter(Boolean), costConcern: false };
    }
    // preferUnless：{ "cost": "no" } 或拉條 { "cost": { "lte": -1 } }
    const match = (v, c) => c && typeof c === 'object' ? typeof v === 'number' && (c.lte == null || v <= c.lte) && (c.gte == null || v >= c.gte) : v === c;
    const blocked = Object.entries(rs.preferUnless || {}).some(([k, c]) => match(a[k], c));
    // exclude：有排除條件就不列為適合，改由醫師評估
    const excluded = exclude.length > 0;
    const suitable = !excluded && (score >= (rs.riskAtLeast ?? 1) || (!blocked && prefer.length >= (rs.preferAtLeast ?? 1)));
    return { suitable, excluded, option: (suitable ? rs.suitable : rs.other).option, risk, prefer, exclude, costConcern: blocked };
  }
  const resultBox = (rs, r) => rs.outcomes ? rs.outcomes[r.outcome] || {} : r.suitable ? rs.suitable : r.excluded && rs.excluded ? rs.excluded : rs.other;
  // 結果頁「因為您提到」的小標籤：選項可設 short；是／不是題可設 short（是）、shortNo（不是）、shortUnknown（不知道）
  function reasonText(g, q) {
    const v = ans(g.id)[q.id], c = (q.choices || []).find(x => x.value === v);
    if (c) return c.short || c.label;
    return v === 'no' ? q.shortNo || q.short || q.text : v === 'unknown' ? q.shortUnknown || q.short || q.text : q.short || q.text;
  }
  function resultCard(rs, { staff = false } = {}) {
    const r = computeResult(rs); if (!r) return '';
    const box = resultBox(rs, r);
    const color = box.color || cfg.options.find(o => o.id === box.option)?.color || '';
    const reasons = rs.outcomes ? r.reasons : r.suitable ? [...r.risk, ...r.prefer] : r.excluded ? r.exclude : [];
    const g = cfg.steps.find(x => x.id === rs.from);
    const staffTag = rs.outcomes ? `：${box.chip || box.title}${box.flag ? '，需要討論' : ''}` : r.suitable ? '：可考慮，需要討論' : r.excluded ? '：有排除條件，請醫師評估' : '';
    return `<div class="card res ${r.suitable ? 'yes' : 'no'}" style="--c:${esc(color)}">
      <div class="res-icon" aria-hidden="true">${ico(box.icon)}</div>
      ${staff ? `<div class="res-staff">病人端結果${md(staffTag)}</div>` : ''}
      <div class="res-title">${md(box.title)}</div>${box.subtitle ? `<div class="res-sub">${md(box.subtitle)}</div>` : ''}
      ${reasons.length ? `<div class="res-why">${md(rs.reasonsTitle || '因為：')}</div><div class="reasons">${reasons.map(q => `<span>${md(rs.outcomes ? reasonText(g, q) : q.short || q.text)}</span>`).join('')}</div>` : ''}
      ${staff && box.staffNote ? `<div class="callout info" style="text-align:left">${md(box.staffNote)}</div>` : ''}
      ${staff ? '' : `<p>${md(box.text || '')}</p>`}
      ${staff || !box.list ? '' : `<ul class="list res-list">${box.list.map(t => `<li>${md(t)}</li>`).join('')}</ul>`}
      ${r.costConcern && rs.costNote ? `<div class="callout warn" style="text-align:left">${md(rs.costNote)}</div>` : ''}
      ${staff || !box.next ? '' : `<div class="res-next">${md(box.next)}</div>`}</div>`;
  }
  R.result = s => resultCard(s) + ((s.more || []).length ? `<h2 class="more-title">${md(s.moreTitle || '想多了解')}</h2>` + s.more.map(id => {
    const ref = cfg.steps.find(x => x.id === id); if (!ref || !R[ref.type]) return '';
    return `<details class="card more"><summary>${md(ref.title)}</summary><div class="more-body">${ref.intro ? `<p class="intro">${md(ref.intro)}</p>` : ''}${R[ref.type](ref)}</div></details>`;
  }).join('') : '');

  // 醫護端：病人在 guide 的每一題回答
  function guideAnswersHtml(g, a, title) {
    const rrs = resultOf(g), rr = rrs?.outcomes ? computeResult(rrs) : null;  // 規則表：結果依據的題目標紅
    const rows = g.questions.filter(q => a[q.id] != null).map(q => {
      if (q.type === 'slider') {
        const v = a[q.id], txt = v === 0 ? '兩邊差不多' : `${Math.abs(v) === 2 ? '非常' : '有點'}同意：${md(v < 0 ? q.left.text : q.right.text)}`;
        return `<div class="sum-row${q.prefer && v >= 1 ? ' hot' : ''}"><div class="k">${md(q.reportLabel || q.short || q.text)}</div><div class="v">${txt}<small class="slv">（${v > 0 ? '+' : ''}${v}）</small></div></div>`;
      }
      const c = (q.choices || g.choices || []).find(x => x.value === a[q.id]);
      const hot = rr ? rr.reasons.includes(q) : q.exclude ? (q.exclude === true ? ['yes'] : q.exclude).includes(a[q.id]) : q.risk || q.prefer ? a[q.id] === 'yes' : q.answer ? a[q.id] !== q.answer : false;
      const mark = q.answer ? (a[q.id] === q.answer ? ' ✔ 答對' : ' ✘ 答錯') : '';
      return `<div class="sum-row${hot ? ' hot' : ''}"><div class="k">${md(q.reportLabel || q.short || q.text)}${autoKnown(q) ? `<small>（${esc(q.auto.label || '依年齡')}${q.auto.bmi && typeof autoVal(state.answers, q.auto) === 'number' ? `，BMI ${autoVal(state.answers, q.auto).toFixed(1)}` : ''}${q.auto.daysUntil ? `，填寫時距離 ${autoVal(state.answers, q.auto)} 天` : ''}）</small>` : ''}</div><div class="v">${c ? `${ico(c.icon)} ${md(c.short || c.label)}` : esc(a[q.id])}${mark}</div></div>`;
    });
    return rows.length ? `<div class="card"><h3 class="group-title">${md(title || g.title)}</h3>${rows.join('')}</div>` : '';
  }

  R.summary = s => {
    const hasSurvey = cfg.steps.some(x => x.audience === 'survey');
    if (STAFF && state.saved) return `<div class="card receipt"><div style="font-size:3rem">✅</div><p>討論結果已儲存。</p>${summaryRows()}</div>
      ${hasSurvey ? (patientRecord.survey_at ? '<div class="callout info">這位病人已經填寫過滿意度。</div>' : surveyBox('請病人填寫滿意度', '病人手機上送出後的畫面，現在會出現「填寫滿意度」按鈕；也可以請病人掃描 QR Code，或把這台裝置交給病人填寫（約 1 分鐘）。填完後，醫護清單會馬上收到。')) : ''}
      <div style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:16px"><a class="btn ghost" href="/staff" style="text-decoration:none">回到病人清單</a></div>`;
    if (state.receipt) {
      const tips = s.afterSubmitTips;
      return `<div class="card receipt"><div style="font-size:3rem">✅</div><p class="big">${md(s.afterSubmit || '已送出，謝謝您！')}</p><div>回條編號</div><div class="code">${esc(state.receipt)}</div></div>
        ${surveyArea(s)}
        ${tips ? `<div class="callout warn"><div class="ct">${md(tips.title || '提醒')}</div><ul class="list">${tips.items.map(t => `<li>${md(t)}</li>`).join('')}</ul></div>` : ''}
        <div class="no-print" style="display:flex;gap:10px;justify-content:center;flex-wrap:wrap;margin-top:16px"><button class="btn ghost" onclick="print()">🖨 列印</button><button class="btn ghost" id="btnRestart">重新填寫</button></div>`;
    }
    return `<div class="card">${summaryRows()}</div><div id="submitErr"></div>`;
  };
  const surveyBox = (title, text) => `<div class="card survey-box"><h2>${esc(title)}</h2><p>${esc(text)}</p>
    <div id="surveyQr" class="qr"></div><a class="btn primary cta" href="${esc(surveyUrl(staffId))}">📝 在這台裝置填寫滿意度</a></div>`;

  // 病人端送出後：每 10 秒問一次，醫護儲存討論結果後才出現「填寫滿意度」按鈕
  let surveyPoll = null;
  function watchDiscussed() {
    if (surveyPoll || !state.responseId || state.surveyState === 'filled') return;
    const check = async () => {
      try {
        const j = await fetch(`/api/survey/${encodeURIComponent(state.responseId)}`).then(r => r.ok ? r.json() : null);
        if (!j) return;
        const next = j.done ? 'filled' : j.discussed ? 'open' : 'wait';
        if (next !== state.surveyState) {
          state.surveyState = next; save();
          if (steps[state.idx].type === 'summary' && state.receipt) render();
          if (next === 'open') try { navigator.vibrate?.(300); } catch (e) {}
        }
        if (next === 'filled') { clearInterval(surveyPoll); surveyPoll = null; }
      } catch (e) {}
    };
    check(); surveyPoll = setInterval(check, 10000);
  }
  function surveyArea(s) {
    if (!cfg.steps.some(x => x.audience === 'survey') || !state.responseId) return '';
    if (state.surveyState === 'filled') return '<div class="callout info no-print">滿意度已經填寫完成，謝謝您！</div>';
    if (state.surveyState === 'open') return `<a class="btn primary cta no-print" href="${esc(surveyUrl(state.responseId))}">📝 ${md(s.surveyCta || '填寫滿意度')}</a>`;
    return `<div class="card wait-box no-print"><div class="wait-dot" aria-hidden="true"></div><div><b>${md(s.surveyWait || '請等待醫護人員和您討論')}</b>
      <div class="intro" style="margin:4px 0 0">${md(s.surveyWaitNote || '討論完後，這裡會自動出現「填寫滿意度」按鈕。請不要關掉這個畫面。')}</div></div></div>`;
  }

  function summaryRows() {
    const rows = [];
    for (const s of steps) {
      if (s.type === 'checklist') { const { n, r } = checklistResult(s); rows.push([s.nav || s.title, `勾選 ${n} 項${r ? `（${r.title}）` : ''}`]); }
      if (s.type === 'quiz') { const a = ans(s.id); rows.push([s.nav || s.title, `答對 ${s.questions.filter(q => a[q.id] === q.answer).length} / ${s.questions.length} 題`]); }
      if (s.type === 'decision') rows.push([STAFF ? '共同決定' : '我的選擇', ans(s.id).choice ? optName(ans(s.id).choice, s) : '（尚未選擇）']);
      if (s.type === 'result') { const r = computeResult(s); if (r) rows.push(['建議結果', resultBox(s, r).title]); }
      if (s.type === 'form' && !STAFF) { const f = s.fields.find(x => x.mask === 'name'); if (f && ans(s.id)[f.id]) rows.push([f.label, ans(s.id)[f.id]]); }
    }
    return rows.map(([k, v]) => `<div class="sum-row"><div class="k">${md(k)}</div><div class="v">${md(v)}</div></div>`).join('');
  }

  R.surveyThanks = () => `<div class="card receipt"><div style="font-size:3.4rem">${state.surveyDone === 'notyet' ? '⏳' : '🙏'}</div>
    <p class="big">${state.surveyDone === 'notyet' ? '請先和醫護人員討論，討論完再填寫滿意度。' : state.surveyDone === 'already' ? '這份滿意度已經填寫過了，謝謝您！' : md(cfg.survey?.thanks || '謝謝您的回饋！')}</p>
    ${surveyRec?.receipt ? `<div>回條編號</div><div class="code">${esc(surveyRec.receipt)}</div>` : ''}</div>`;

  // ---------- 驗證 ----------
  function validate(s) {
    const missing = [];
    const a = ans(s.id);
    const empty = v => v == null || v === '' || (Array.isArray(v) && !v.length);
    const badFormat = [];
    if (s.type === 'form') s.fields.forEach(f => {
      if (f.type === 'consent') { if (f.required && a[f.id] !== true) missing.push(f.id); return; }
      if (f.required && empty(a[f.id])) missing.push(f.id);
      else if (f.type === 'number' && typeof a[f.id] === 'number' && ((f.min != null && a[f.id] < f.min) || (f.max != null && a[f.id] > f.max))) { missing.push(f.id); badFormat.push(`「${plain(f.label)}」請填 ${f.min ?? ''}～${f.max ?? ''} 之間的數字`); }
      else if (f.type === 'calendar' && !empty(a[f.id]) && String(a[f.id]) < todayIso()) { a[f.id] = ''; missing.push(f.id); badFormat.push(`「${plain(f.label)}」已經過了，請重新選日期`); }
      else if (f.pattern && !empty(a[f.id]) && !new RegExp(f.pattern).test(String(a[f.id]))) { missing.push(f.id); badFormat.push(f.patternMsg || `「${f.label}」格式不正確`); }
    });
    if (s.type === 'quiz') s.questions.forEach(q => { if (!a[q.id]) missing.push(q.id); });
    if (s.type === 'guide') { const q = visibleQs(s)[gpos(s)]; if (q && a[q.id] == null) missing.push(q.id); }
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
      const consentMissing = s.type === 'form' && s.fields.some(f => f.type === 'consent' && missing.includes(f.id));
      showErr(consentMissing ? '請先勾選「我同意」' : badFormat.length ? badFormat.join('；') : s.type === 'guide' ? '請點選一個答案' : s.type === 'form' ? `請填寫：${missing.map(id => plain(s.fields.find(f => f.id === id)?.label || id)).join('、')}（紅框處）` : `還有 ${missing.length} 題沒有回答（紅框處）`);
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
    advTok++;
    const footer = document.querySelector('.footer-nav');
    if (SURVEY && state.surveyDone) {
      app.innerHTML = R.surveyThanks(); footer.hidden = true;
      $('#progress').style.width = '100%'; $('#stepnav').textContent = '完成'; window.scrollTo(0, 0); return;
    }
    const s = steps[state.idx];
    const html = R[s.type] ? R[s.type](s) : `<p>未知的頁面類型：${esc(s.type)}</p>`;
    const hero = state.idx === 0 && !STAFF && !SURVEY ? `<div class="card hero"><div class="hero-icon">${esc(cfg.icon || '')}</div><div class="hero-title">${md(cfg.title)}</div>${cfg.estimatedMinutes ? `<div class="hero-min">⏱ 大約 ${cfg.estimatedMinutes} 分鐘</div>` : ''}</div>` : '';
    // guide 的標題與說明在題目卡片裡；其他頁面照常顯示標題
    const noHead = s.type === 'guide' || (s.type === 'summary' && (state.receipt || state.saved));  // 送出後不再顯示「按確認送出」的說明
    app.innerHTML = hero + (noHead ? '' : `<h1 class="step-title">${md(s.title)}</h1>${s.intro ? `<p class="intro">${md(s.intro)}</p>` : ''}`) + html;
    ({ form: bindForm, checklist: bindChecklist, quiz: bindQuiz, preference: bindPreference, decision: bindDecision, guide: bindGuide })[s.type]?.(s);
    const sub = s.type === 'guide' ? gpos(s) / Math.max(visibleQs(s).length, 1) : 0;
    $('#progress').style.width = `${Math.min((state.idx + sub) / Math.max(steps.length - 1, 1), 1) * 100}%`;
    $('#stepnav').textContent = `第 ${state.idx + 1} / ${steps.length} 步　${s.nav || ''}`;
    const last = state.idx === steps.length - 1;
    const moreQs = s.type === 'guide' && gpos(s) < visibleQs(s).length - 1;
    $('#btnNext').textContent = last ? (STAFF ? '儲存討論結果' : SURVEY ? '送出' : '確認送出') : state.idx === 0 && !STAFF && !SURVEY ? '開始' : moreQs ? '下一題' : '下一步';
    $('#btnNext').disabled = false;
    footer.hidden = !!(state.receipt || state.saved);
    $('#btnPrev').style.visibility = (state.idx === 0 && !(s.type === 'guide' && gpos(s) > 0)) || state.receipt || state.saved ? 'hidden' : 'visible';
    $('#btnRestart')?.addEventListener('click', () => { clear(); location.reload(); });
    if (STAFF) drawSurveyQr();
    $('#btnDelete')?.addEventListener('click', () => { $('#delConfirm').hidden = false; $('#btnDelete').hidden = true; });
    $('#btnDeleteNo')?.addEventListener('click', () => { $('#delConfirm').hidden = true; $('#btnDelete').hidden = false; });
    $('#btnDeleteYes')?.addEventListener('click', deleteRecord);
    if (!STAFF && !SURVEY && state.receipt) watchDiscussed();
    window.scrollTo(0, 0);
  }

  async function deleteRecord() {
    const yes = $('#btnDeleteYes'); yes.disabled = true; yes.textContent = '刪除中…';
    try {
      const r = await fetch(`/api/staff/responses/${staffId}`, { method: 'DELETE' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '刪除失敗');
      clear(); stopSpeak();
      app.innerHTML = `<div class="card receipt"><div style="font-size:3rem">🗑</div><p class="big">已刪除這筆資料。</p><a class="btn ghost" href="/staff" style="text-decoration:none;display:inline-block">回到病人清單</a></div>`;
      document.querySelector('.footer-nav').hidden = true;
    } catch (e) { $('#delErr').innerHTML = `<p class="err">刪除失敗：${esc(e.message)}</p>`; yes.disabled = false; yes.textContent = '確定刪除'; }
  }

  // 醫護儲存後：產生滿意度 QR Code（試用版、預覽不顯示）
  function drawSurveyQr() {
    const box = $('#surveyQr'); if (!box) return;
    if (window.SDM_NO_QR) { box.innerHTML = '<p class="intro">（試用版不產生 QR Code，請用下面的按鈕在這台裝置填寫，或請病人回到自己手機上送出後的畫面，按「填寫滿意度」。）</p>'; return; }
    const draw = () => {
      try {
        const url = (patientRecord.public_url || location.origin) + surveyUrl(staffId);
        const q = qrcode(0, 'M'); q.addData(url); q.make();
        box.innerHTML = q.createSvgTag({ cellSize: 6, margin: 4, scalable: true }) + `<div class="intro" style="word-break:break-all;font-size:.8rem">${esc(url)}</div>`;
      } catch (e) { box.innerHTML = ''; }
    };
    if (window.qrcode) return draw();
    const sc = document.createElement('script'); sc.src = '/static/vendor/qrcode.js'; sc.onload = draw; document.head.appendChild(sc);
  }

  async function submit() {
    const btn = $('#btnNext'); btn.disabled = true; btn.textContent = STAFF ? '儲存中…' : '送出中…';
    if (STAFF) {
      try {
        const staffAnswers = Object.fromEntries(cfg.steps.filter(x => x.audience === 'staff').map(x => [x.id, state.answers[x.id] || {}]));
        const r = await fetch(`/api/staff/responses/${staffId}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: staffAnswers }) });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || '儲存失敗');
        state.saved = true; clear(); render();
      } catch (e) {
        $('#submitErr').innerHTML = `<p class="err">儲存失敗：${esc(e.message)}，請再按一次。</p>`;
        btn.disabled = false; btn.textContent = '儲存討論結果';
      }
      return;
    }
    if (SURVEY) {
      try {
        const sv = Object.fromEntries(cfg.steps.filter(x => x.audience === 'survey').map(x => [x.id, state.answers[x.id] || {}]));
        const r = await fetch(`/api/survey/${surveyId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers: sv }) });
        const j = await r.json();
        if (r.status === 409) state.surveyDone = j.notDiscussed ? 'notyet' : 'already';
        else if (!r.ok) throw new Error(j.error || '送出失敗');
        else state.surveyDone = true;
        clear(); render();
      } catch (e) {
        showErr(`送出失敗，請確認網路後再按一次，或請醫護人員協助。（${e.message}）`);
        btn.disabled = false; btn.textContent = '送出';
      }
      return;
    }
    try {
      const r = await fetch('/api/responses', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ moduleId, answers: state.answers, startedAt: state.startedAt, source })
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || '送出失敗');
      state.receipt = j.receipt; state.responseId = j.id || null;
      save();  // 保留送出後的畫面（手機螢幕關掉再打開，仍可按「填寫滿意度」）；關閉分頁或按「重新填寫」才清除
      render();
    } catch (e) {
      $('#submitErr').innerHTML = `<p class="err">送出失敗，請確認網路後再按一次，或請醫護人員協助。（${esc(e.message)}）</p>`;
      btn.disabled = false; btn.textContent = '確認送出';
    }
  }

  function goPrev() {
    advTok++;
    const s = steps[state.idx];
    if (s.type === 'guide' && gpos(s) > 0) { setGpos(s, gpos(s) - 1); save(); return render(); }
    if (state.idx === 0) return;
    state.idx--;
    const p = steps[state.idx];
    if (p.type === 'guide') { autoFill(p); setGpos(p, visibleQs(p).length - 1); }
    save(); render();
  }
  function goNext() {
    advTok++;
    const s = steps[state.idx];
    if (s.type === 'guide') {
      if (!validate(s)) return;
      if (gpos(s) < visibleQs(s).length - 1) { setGpos(s, gpos(s) + 1); save(); return render(); }
    }
    if (state.idx === steps.length - 1) { if ((SURVEY || !STAFF) && !validate(s)) return; return submit(); }
    if (!validate(s)) return;
    state.idx++;
    const n = steps[state.idx];
    if (n.type === 'guide') setGpos(n, 0);
    save(); render();
  }
  $('#btnPrev').onclick = goPrev;
  $('#btnNext').onclick = goNext;

  // ---------- 啟動 ----------
  const getJson = u => fetch(u).then(r => r.ok ? r.json() : Promise.reject(r));
  const boot = STAFF
    ? getJson(`/api/staff/responses/${staffId}`).then(rec => { patientRecord = rec; moduleId = rec.module_id; return getJson(`/api/modules/${encodeURIComponent(moduleId)}`); })
    : SURVEY
      ? getJson(`/api/survey/${surveyId}`).then(rec => { surveyRec = rec; moduleId = rec.module_id; return getJson(`/api/modules/${encodeURIComponent(moduleId)}`); })
      : getJson(`/api/modules/${encodeURIComponent(moduleId)}`);
  boot.then(c => {
    cfg = c;
    if (STAFF) {
      state.answers = patientRecord.answers;
      const done = (c.steps.find(x => x.type === 'summary') || {});
      steps = [{ id: '_patient', type: 'patientInfo', nav: '病人資料', title: '病人填寫的內容', intro: '請先看過病人端的結果和回答，再帶病人進行下面的討論。' },
        ...c.steps.filter(x => x.audience === 'staff'),
        { ...done, id: '_done', title: '確認並儲存討論結果', intro: '請確認共同決定與討論內容，按「儲存討論結果」完成這次醫病共享決策。' }];
    } else if (SURVEY) {
      steps = c.steps.filter(x => x.audience === 'survey');
      if (surveyRec.done) state.surveyDone = 'already';
      else if (surveyRec.discussed === false) state.surveyDone = 'notyet';
    } else steps = c.steps.filter(x => !x.audience);
    const modeName = STAFF ? '醫護討論' : SURVEY ? (c.survey?.title || '滿意度調查') : '醫病共享決策';
    document.title = `${c.title}｜${modeName}`;
    // 頁首標題：醫院名稱已在 logo 裡，這裡只放「部門＋醫病共享決策」，字體為楷書（sdm.css 的 SDM Title Kai）
    const orgText = `${c.department || ''} ${modeName}`.trim();
    $('#org').innerHTML = `<b>${esc(orgText)}</b>`;

    if (c.logo) { $('#logo').src = /^(data:|https?:)/.test(c.logo) ? c.logo : `/modules/${moduleId}/assets/${c.logo}`; $('#logo').alt = c.hospital || ''; $('#logo').hidden = false; }
    $('#draft').hidden = !c.draft;
    if (c.headerColor) {  // 頁首改成醫院色（深色底配白字）
      document.documentElement.style.setProperty('--header-bg', c.headerColor);
      document.documentElement.style.setProperty('--header-ink', '#fff');
      document.querySelector('.brandbar').classList.add('dark');
    }
    const saved = load();
    if (saved && !saved.saved && !saved.surveyDone && saved.idx < steps.length) state = saved;
    // 滿意度：還沒討論時，每 10 秒確認一次，討論完自動進入題目
    if (SURVEY && state.surveyDone === 'notyet') {
      const t = setInterval(async () => {
        try { const j = await fetch(`/api/survey/${surveyId}`).then(r => r.json()); if (j.discussed) { clearInterval(t); state.surveyDone = j.done ? 'already' : false; render(); } } catch (e) {}
      }, 10000);
    }
    render();
  }).catch(() => { app.innerHTML = STAFF ? '<p class="err">找不到這筆填寫資料，或沒有權限。請回到 <a href="/staff">病人清單</a>。</p>' : SURVEY ? '<p class="err">找不到這份滿意度調查，請洽醫護人員。</p>' : '<p class="err">找不到這份決策輔助工具，請洽醫護人員。</p>'; document.querySelector('.footer-nav').hidden = true; });
})();
