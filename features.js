// Modular desktop features: Quick Chat, File Drop, and Task Voice Notify (TTS).
(() => {
  const api = window.__hagemiDesktop;
  let chatOpen = false, sending = false, dropped = null, lastSpeakAt = 0, dragDepth = 0;

  const style = document.createElement('style');
  style.textContent = `#hd-chat{position:fixed;left:50%;bottom:10px;transform:translateX(-50%);width:320px;background:rgba(255,253,251,.96);color:#2a1b3d;border:1.5px solid #a78bfa;border-radius:14px;padding:8px 10px;box-shadow:0 10px 28px rgba(46,24,104,.28);font:500 12.5px/1.4 "Segoe UI","Microsoft YaHei UI",sans-serif;display:none;z-index:2147483600}#hd-chat.show{display:block}#hd-chat .top{display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;font-size:12px;color:#6d28d9;font-weight:700}#hd-chat .x{border:0;background:none;color:#6b5b95;font-size:16px;cursor:pointer;padding:0 4px;line-height:1}#hd-chat .chip{display:none;align-items:center;gap:6px;margin-bottom:6px;padding:4px 8px;border-radius:8px;background:#f3edff;font-size:11.5px;color:#4c1d95}#hd-chat .chip.show{display:flex}#hd-chat .chip span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}#hd-chat .chip button{border:0;background:#ddd6fe;color:#4c1d95;border-radius:6px;padding:2px 6px;font-size:11px;cursor:pointer}#hd-chat .row{display:flex;gap:6px}#hd-chat input{flex:1;border:1px solid #d9cffb;border-radius:9px;padding:6px 9px;font:inherit;outline:none;background:#faf8ff;color:#2a1b3d}#hd-chat input:focus{border-color:#8b5cf6}#hd-chat .send{border:0;border-radius:9px;padding:6px 12px;background:#8b5cf6;color:#fff;font:inherit;cursor:pointer}#hd-chat .send:disabled{opacity:.55;cursor:default}#hd-drop{position:fixed;inset:42px;border:2.5px dashed #8b5cf6;border-radius:22px;background:rgba(139,92,246,.12);display:none;align-items:center;justify-content:center;color:#5b21b6;font:700 14px "Microsoft YaHei UI",sans-serif;pointer-events:none;z-index:2147483599}#hd-drop.show{display:flex}`;
  document.head.appendChild(style);

  const dropEl = document.createElement('div');
  dropEl.id = 'hd-drop'; dropEl.textContent = '松手把文件交给 Hagemi 喵~';
  document.body.appendChild(dropEl);

  const box = document.createElement('div');
  box.id = 'hd-chat';
  box.innerHTML = `<div class="top"><span>✦ 和 Hagemi 聊聊</span><button class="x" title="关闭 (Esc)">×</button></div><div class="chip"><span class="fname"></span><button class="cp">复制路径</button><button class="clr">×</button></div><div class="row"><input type="text" placeholder="问点什么…（Enter 发送，Esc 关闭）" maxlength="500" /><button class="send">发送</button></div>`;
  document.body.appendChild(box);

  const input = box.querySelector('input'), sendBtn = box.querySelector('.send'), chip = box.querySelector('.chip'), fname = box.querySelector('.fname');
  const setDropped = (info) => { dropped = info; chip.classList.toggle('show', !!info); if (info) fname.textContent = `📄 ${info.name}${info.sizeText ? ` (${info.sizeText})` : ''}`; };
  const setChatOpen = (open) => {
    chatOpen = !!open; box.classList.toggle('show', chatOpen); api.setUiBusy(chatOpen);
    if (chatOpen) { api.setIgnoreMouse(false); api.focusForChat(); setTimeout(() => input.focus(), 20); }
  };

  const submit = () => {
    const q = input.value.trim();
    if ((!q && !dropped) || sending) return;
    sending = true; sendBtn.disabled = true; sendBtn.textContent = '…';
    const text = dropped ? `${q || '帮我看看这个文件'}\n[文件: ${dropped.name}${dropped.excerpt ? `\n内容片段:\n${dropped.excerpt}` : ''}]` : q;
    input.value = ''; setDropped(null); api.sendChat(text);
    setTimeout(() => { if (sending) { sending = false; sendBtn.disabled = false; sendBtn.textContent = '发送'; } }, 26000);
  };

  box.querySelector('.x').onclick = () => setChatOpen(false);
  box.querySelector('.clr').onclick = () => setDropped(null);
  box.querySelector('.cp').onclick = () => { if (dropped?.path) { api.copyText(dropped.path); window.__hagemiPet?.receive({ t: 'say', text: '文件路径已复制到剪贴板喵~', mood: 'happy', force: true }); } };
  sendBtn.onclick = submit;
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) submit(); if (e.key === 'Escape') setChatOpen(false); });

  const clearDrop = () => { dragDepth = 0; dropEl.classList.remove('show'); };
  window.addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth++; dropEl.classList.add('show'); api.setIgnoreMouse(false); });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('dragleave', () => { if (--dragDepth <= 0) clearDrop(); });
  window.addEventListener('dragend', clearDrop);
  window.addEventListener('blur', clearDrop);
  window.addEventListener('drop', async (e) => {
    e.preventDefault(); clearDrop();
    const file = e.dataTransfer?.files?.[0]; if (!file) return;
    const info = await api.inspectDroppedFile(file);
    setDropped(info); setChatOpen(true);
    window.__hagemiPet?.receive({ t: 'react', state: 'happy', ms: 1600, gesture: 'hop', burst: 'sparkles' });
    window.__hagemiPet?.receive({ t: 'say', text: `收到「${info.name}」啦！想问我什么直接发喵~`, mood: 'happy', force: true });
  });

  const speak = (text) => {
    if (!text || !window.speechSynthesis || Date.now() - lastSpeakAt < 4000) return;
    lastSpeakAt = Date.now();
    try { window.speechSynthesis.cancel(); const u = new SpeechSynthesisUtterance(text); u.lang = 'zh-CN'; u.rate = 1.08; u.pitch = 1.1; window.speechSynthesis.speak(u); } catch {}
  };

  api.onFeatureEvent((ev) => {
    if (ev.t === 'toggle-chat') setChatOpen(!chatOpen);
    else if (ev.t === 'chat-done') { sending = false; sendBtn.disabled = false; sendBtn.textContent = '发送'; }
    else if (ev.t === 'tts') speak(ev.text);
    else if (ev.t === 'opacity') document.body.style.opacity = String(Math.max(0.25, Math.min(1, Number(ev.value) || 1)));
  });

  window.__hagemiFeatures = {
    isOpen: () => chatOpen || dragDepth > 0,
    hit(x, y) { if (!chatOpen) return false; const r = box.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; },
    setChatOpen,
  };
})();
