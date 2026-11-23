/* QR Code 海報：產生病人端網址（含來源代碼 src）的 QR Code，可列印 A4 海報或下載圖片 */
(() => {
  'use strict';
  const $ = s => document.querySelector(s);
  const strip = s => String(s ?? '').replace(/\*\*/g, '');
  const getJson = u => fetch(u).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  let cfg, info, qr;

  // 只用 isDark() 自己畫 SVG：黑白方塊、四周留白 4 格（QR Code 標準要求）
  function qrSvg(q) {
    const n = q.getModuleCount(), m = 4, size = n + m * 2;
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + m} ${r + m}h1v1h-1z`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
  }

  function link() {
    const base = $('#base').value.trim().replace(/\/+$/, '');
    const u = `${base}/sdm/${encodeURIComponent($('#mod').value)}`;
    return $('#src').value ? `${u}?src=${encodeURIComponent($('#src').value)}` : u;
  }

  function draw() {
    const url = link();
    const base = $('#base').value.trim();
    const warn = [];
    if (!/^https:\/\//i.test(base)) warn.push('網址不是 https:// 開頭：病人的手機可能會顯示「不安全」，請改用資訊室提供的正式 https 網址。');
    if (/localhost|127\.0\.0\.1|^https?:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(base)) warn.push('這是院內或本機網址，病人用自己的手機（4G/5G）會打不開，請改用對外的正式網址。');
    $('#warn').hidden = !warn.length; $('#warn').innerHTML = warn.join('<br>');
    qr = qrcode(0, 'M'); qr.addData(url); qr.make();
    $('#qr').innerHTML = qrSvg(qr);
    $('#link').textContent = url; $('#url').textContent = url;
    $('#title').textContent = strip(cfg.title);
    $('#sub').textContent = strip(cfg.subtitle || '');
    $('#mins').textContent = cfg.estimatedMinutes ? `（約 ${cfg.estimatedMinutes} 分鐘）` : '';
    $('#dept').textContent = `${cfg.department || ''} 醫病共享決策`;
    $('#org').textContent = [cfg.hospital, cfg.department].filter(Boolean).join(' ');
    $('#logo').src = cfg.logo ? `/modules/${cfg.id}/assets/${cfg.logo}` : ''; $('#logo').hidden = !cfg.logo;
  }

  async function loadModule() { cfg = await getJson(`/api/modules/${encodeURIComponent($('#mod').value)}`); draw(); }

  $('#print').onclick = () => window.print();
  $('#png').onclick = () => {  // 下載高解析 PNG（每格 20 像素）
    const n = qr.getModuleCount(), m = 4, cell = 20, size = (n + m * 2) * cell;
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, size, size); g.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect((c + m) * cell, (r + m) * cell, cell, cell);
    const a = document.createElement('a');
    a.href = cv.toDataURL('image/png'); a.download = `QR_${$('#mod').value}_${$('#src').value || 'direct'}.png`;
    document.body.appendChild(a); a.click(); a.remove();
  };

  (async () => {
    [info] = await Promise.all([getJson('/api/admin/me')]);
    const mods = await getJson('/api/modules');
    $('#mod').innerHTML = mods.map(m => `<option value="${m.id}">${strip(m.title).replace(/[<>&]/g, '')}</option>`).join('');
    $('#src').innerHTML = Object.entries(info.sources || {}).map(([k, v]) => `<option value="${k}">${v}</option>`).join('');
    $('#base').value = info.publicUrl || location.origin;
    $('#mod').onchange = loadModule; $('#src').onchange = draw; $('#base').oninput = draw;
    await loadModule();
  })().catch(e => { document.body.insertAdjacentHTML('afterbegin', `<p style="color:#B3261E;padding:16px">無法載入（${e.message}），請重新整理並輸入帳號密碼。</p>`); });
})();
