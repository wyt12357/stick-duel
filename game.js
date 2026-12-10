/* 火柴人格斗 · STICK DUEL
   程序化骨骼动画 + 多武器 + 连招 + AI 对战 */
(() => {
  'use strict';

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const W = 1280, H = 720;
  // 世界宽度：随地图变化（普通场地 2000，旷野这类大地图更宽）
  let WORLD_W = 2000;
  const CAM_MARGIN = 190;           // 两人与画面左右边缘的最小留白（世界像素）
  const CAM_NEAR_W = 1150;          // 贴身时视野的最小世界宽度（会略微推近）
  let GROUND = 588; // 当前地图的地面高度，回合开始时由地图配置写入
  // 镜头：以两人中点为中心；距离拉开时自动缩小视野，保证双方同时在画面内
  const cam = { x: WORLD_W / 2, y: 360, zoom: 1 };
  function applyCamera() {
    ctx.translate(W / 2, H / 2);
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
  }
  // 可见世界矩形，供背景与裁切使用
  function viewRect() {
    const hw = W / (2 * cam.zoom), hh = H / (2 * cam.zoom);
    return { left: cam.x - hw, right: cam.x + hw, top: cam.y - hh, bottom: cam.y + hh, width: hw * 2, height: hh * 2 };
  }
  // 镜头取景范围：双方全部存活角色（观战模式下没有玩家，就框住所有人）
  function framedFighters() {
    const list = fighters.filter(f => !f.dead);
    return list.length ? list : fighters.slice();
  }
  // 目标镜头：视野随最远间距缩放，居中于包围盒中点并夹在世界边界内
  function cameraTarget() {
    const list = framedFighters();
    if (!list.length) return { zoom: W / CAM_NEAR_W, mid: WORLD_W / 2 };
    let minX = list[0].x, maxX = list[0].x;
    for (const f of list) { if (f.x < minX) minX = f.x; if (f.x > maxX) maxX = f.x; }
    const span = maxX - minX;
    // 拉到最远时正好看完整张地图（地图越宽，允许缩得越小）
    const zoom = clamp(W / Math.max(CAM_NEAR_W, span + CAM_MARGIN * 2), W / WORLD_W, W / CAM_NEAR_W);
    return { zoom, mid: (minX + maxX) / 2 };
  }
  function updateCamera(dt) {
    const { zoom: want, mid } = cameraTarget();
    // 需要拉远时立即跟上（否则可能出画），需要拉近时平滑推进
    cam.zoom = want < cam.zoom ? want : lerp(cam.zoom, want, 1 - Math.exp(-dt * 4));
    const hw = W / (2 * cam.zoom);
    const targetX = hw * 2 >= WORLD_W ? WORLD_W / 2 : clamp(mid, hw, WORLD_W - hw);
    cam.x = lerp(cam.x, targetX, 1 - Math.exp(-dt * 8));
    cam.y = 588 - 228 / cam.zoom; // 让地面始终落在视口下方同一位置
  }
  // 回合开始：镜头直接到位，避免从上一局位置飞过去
  function snapCamera() {
    const { zoom, mid } = cameraTarget();
    cam.zoom = zoom;
    cam.x = W / (2 * zoom) * 2 >= WORLD_W ? WORLD_W / 2 : clamp(mid, W / (2 * zoom), WORLD_W - W / (2 * zoom));
    cam.y = 588 - 228 / zoom;
  }

  // ---------- 基础工具 ----------
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const ease = t => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
  const rad = d => d * Math.PI / 180;
  const limb = (p, ang, len) => ({ x: p.x + Math.sin(ang) * len, y: p.y + Math.cos(ang) * len });
  const dist2 = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  // ---------- 输入 ----------
  const keys = {}, pressed = {};
  const NAV_KEYS = ['arrowleft', 'arrowright', 'arrowup', 'arrowdown', ' ', 'w', 'a', 's', 'd', 'j', 'k'];
  window.addEventListener('keydown', e => {
    const k = e.key.toLowerCase();
    if (NAV_KEYS.includes(k)) e.preventDefault();
    if (!keys[k]) pressed[k] = true;
    keys[k] = true;
    initAudio();
  });
  window.addEventListener('keyup', e => { keys[e.key.toLowerCase()] = false; });
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false; });
  function consume(k) { if (pressed[k]) { pressed[k] = false; return true; } return false; }
  function clearPressed() { for (const k in pressed) pressed[k] = false; }

  // ---------- 移动端触摸操作 ----------
  // 真实触摸设备自动开启；桌面端可用 ?touch=1 预览同一套控件，方便调试布局。
  // 控件只写入与键盘相同的 keys / pressed，不改变任何战斗逻辑。
  const touchControls = document.getElementById('touchControls');
  const rotateTip = document.getElementById('rotateTip');
  const forceTouch = /[?&]touch=1\b/.test(location.search);
  const isTouchDevice = forceTouch || ('ontouchstart' in window) || navigator.maxTouchPoints > 0;
  let touchSync = null;
  // 设置页与布局逻辑所有设备都可用；虚拟按键仅在触摸设备显示
  if (touchControls) {
    if (isTouchDevice) document.body.classList.add('touch-mode');
    if (isTouchDevice) {
      let touchVisible = false;
      // 竖屏提示：只在开局后浮在画面上；菜单里用底部那颗「横屏全屏」按钮，别压住标题
      const portraitMq = window.matchMedia('(orientation: portrait)');
      const landscapeBtn = document.getElementById('landscapeBtn');
      let tipMuteUntil = 0;
      const syncTip = () => {
        // 初始化时 gameState 还没声明（TDZ），这里必须容错，否则整个脚本会中断
        let playing = false;
        try { playing = gameState === 'playing'; } catch (_) {}
        if (rotateTip) {
          rotateTip.classList.toggle('on',
            playing && portraitMq.matches && Date.now() > tipMuteUntil);
        }
        if (landscapeBtn) landscapeBtn.hidden = !portraitMq.matches;
      };
      window.addEventListener('resize', syncTip);
      window.addEventListener('orientationchange', () => setTimeout(syncTip, 260));
      syncTip();
      touchSync = function () {
        const want = gameState === 'playing';
        if (want !== touchVisible) {
          touchVisible = want;
          touchControls.classList.toggle('on', want);
        }
        syncTip();
      };
      // 竖屏提示条本身就是「横屏全屏」按钮：全屏 + 尝试锁横屏，绕开手机系统的方向锁
      {
        const goLandscape = async () => {
          try {
            const el = document.documentElement;
            const req = el.requestFullscreen || el.webkitRequestFullscreen || el.msRequestFullscreen;
            if (req) await req.call(el, { navigationUI: 'hide' });
          } catch (_) {}
          try {
            if (screen.orientation && screen.orientation.lock) await screen.orientation.lock('landscape');
          } catch (_) {}
          // 全屏后仍然竖着（系统没放行）的话，过几秒再提示一次，别让玩家卡在小窗里
          tipMuteUntil = Date.now() + 4000;
          syncTip();
          setTimeout(syncTip, 4300);
          // iOS 不支持全屏/锁方向：点了没反应，就把按钮改成手动提示
          setTimeout(() => {
            if (landscapeBtn && portraitMq.matches) {
              landscapeBtn.textContent = '请把手机横过来 ↻';
              setTimeout(() => { landscapeBtn.textContent = '↻ 横屏全屏'; }, 2800);
            }
          }, 700);
        };
        if (rotateTip) {
          rotateTip.addEventListener('click', goLandscape);
          rotateTip.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goLandscape(); }
          });
        }
        if (landscapeBtn) landscapeBtn.addEventListener('click', goLandscape);
      }
    }

    // 布局：每个按键独立位置（舞台百分比）+ 统一缩放，存到 localStorage
    const STORE_KEY = 'stickDuel.touchLayout.v1';
    const DEFAULT_POS = {
      escape: [42, 13], swap: [50, 13], p: [58, 13],
      w: [12, 50], s: [12, 64], a: [30, 80], d: [40, 80],
      f: [73, 50], l: [73, 64], k: [84, 80], j: [94, 80],
      joy: [12, 82],
    };
    const JOY_MODES = ['buttons', 'joystick', 'hybrid'];
    const KEY_NAMES = {
      escape: '菜单', swap: '换武', p: '暂停', w: '跳', s: '铲',
      a: '左', d: '右', f: '防', l: '技', k: '重', j: '攻', joy: '摇杆',
    };
    let layout = { scale: 100, mode: 'buttons', pos: {}, size: {} };
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (saved && typeof saved === 'object') {
        layout.scale = clamp(Number(saved.scale) || 100, 70, 150);
        if (JOY_MODES.indexOf(saved.mode) >= 0) layout.mode = saved.mode;
        if (saved.pos && typeof saved.pos === 'object') layout.pos = saved.pos;
        if (saved.size && typeof saved.size === 'object') layout.size = saved.size;
      }
    } catch (_) {}
    function saveLayout() {
      try { localStorage.setItem(STORE_KEY, JSON.stringify(layout)); } catch (_) {}
    }
    const tcBtns = Array.from(touchControls.querySelectorAll('[data-touch]'));
    const joy = document.getElementById('tcJoystick');
    // 设置页里克隆一份按钮和摇杆作预览，共用同一份布局数据，不参与战斗输入
    const settingsPreview = document.getElementById('settingsPreview');
    const previewBtns = [];
    let joyPreview = null;
    if (settingsPreview) {
      tcBtns.forEach(btn => {
        const c = btn.cloneNode(true);
        c.classList.add('preview-btn');
        settingsPreview.appendChild(c);
        previewBtns.push(c);
      });
      if (joy) {
        joyPreview = joy.cloneNode(true);
        joyPreview.removeAttribute('id');
        settingsPreview.appendChild(joyPreview);
      }
    }
    const allBtns = tcBtns.concat(previewBtns);
    const allJoys = joyPreview ? [joy, joyPreview] : (joy ? [joy] : []);
    const slider = document.getElementById('tcScale');
    const valEl = document.getElementById('tcScaleVal');
    const setScale = document.getElementById('setScale');
    const setScaleVal = document.getElementById('setScaleVal');
    const setSize = document.getElementById('setSize');
    const setSizeVal = document.getElementById('setSizeVal');
    const tcSize = document.getElementById('tcSize');
    const tcSizeVal = document.getElementById('tcSizeVal');
    const selName = document.getElementById('setSelName');
    const selTip = document.getElementById('tcSelTip');
    // 单键大小：每个按钮 / 摇杆独立的倍率（60%~160%），与整体缩放相乘
    function sizeOf(key) { return clamp(Number(layout.size[key]) || 100, 60, 160); }
    function applyLayout() {
      touchControls.style.setProperty('--tc-scale', String(layout.scale / 100));
      if (settingsPreview) settingsPreview.style.setProperty('--tc-scale', String(layout.scale / 100));
      allBtns.forEach(btn => {
        const key = btn.dataset.touch;
        const p = layout.pos[key] || DEFAULT_POS[key] || [50, 50];
        btn.style.setProperty('--x', p[0] + '%');
        btn.style.setProperty('--y', p[1] + '%');
        btn.style.setProperty('--tc-k', String(sizeOf(key) / 100));
      });
      allJoys.forEach(j => {
        const p = layout.pos.joy || DEFAULT_POS.joy;
        j.style.setProperty('--x', p[0] + '%');
        j.style.setProperty('--y', p[1] + '%');
        j.style.setProperty('--tc-k', String(sizeOf('joy') / 100));
      });
      if (slider) slider.value = String(layout.scale);
      if (valEl) valEl.textContent = layout.scale + '%';
      if (setScale) setScale.value = String(layout.scale);
      if (setScaleVal) setScaleVal.textContent = layout.scale + '%';
    }
    // 选中某个按钮后才能调它的单键大小（设置页预览与战斗内编辑共用）
    let selectedKey = null;
    function selectKey(key) {
      selectedKey = key || null;
      allBtns.forEach(b => b.classList.toggle('selected', !!key && b.dataset.touch === key));
      allJoys.forEach(j => j.classList.toggle('selected', key === 'joy'));
      const v = key ? sizeOf(key) : 100;
      if (setSize) setSize.value = String(v);
      if (tcSize) tcSize.value = String(v);
      if (setSizeVal) setSizeVal.textContent = v + '%';
      if (tcSizeVal) tcSizeVal.textContent = v + '%';
      const nm = key ? (KEY_NAMES[key] || key) : '未选中';
      if (selName) selName.textContent = nm;
      if (selTip) selTip.textContent = key ? '正在调：' + nm + ' 的单键大小' : '点一下按钮选中它，再调单键大小';
    }
    function onSize(v) {
      if (!selectedKey) return;
      const val = clamp(Number(v) || 100, 60, 160);
      layout.size[selectedKey] = val;
      applyLayout();
      saveLayout();
      if (setSize && Number(setSize.value) !== val) setSize.value = String(val);
      if (tcSize && Number(tcSize.value) !== val) tcSize.value = String(val);
      if (setSizeVal) setSizeVal.textContent = val + '%';
      if (tcSizeVal) tcSizeVal.textContent = val + '%';
    }
    function applyMode() {
      [touchControls, settingsPreview].forEach(el => {
        if (!el) return;
        el.classList.remove('mode-buttons', 'mode-joystick', 'mode-hybrid');
        el.classList.add('mode-' + layout.mode);
      });
      document.querySelectorAll('#tcModePicks button').forEach(b => {
        b.classList.toggle('selected', b.dataset.joyMode === layout.mode);
      });
    }
    applyLayout();
    applyMode();
    selectKey(null);

    // 编辑模式：战斗中齿轮快捷调整；设置页里拖动预览按钮也能改位置
    const editBtn = document.getElementById('tcEditBtn');
    let dragging = null;
    function setEditing(on) {
      touchControls.classList.toggle('editing', on);
      if (!on) {
        if (dragging) dragging.btn.classList.remove('dragging');
        dragging = null;
        saveLayout();
      }
    }
    if (editBtn) editBtn.addEventListener('click', e => {
      e.preventDefault();
      setEditing(!touchControls.classList.contains('editing'));
    });
    function onScale(v) {
      layout.scale = clamp(Number(v) || 100, 70, 150);
      applyLayout();
      saveLayout();
    }
    if (slider) slider.addEventListener('input', () => onScale(slider.value));
    if (setScale) setScale.addEventListener('input', () => onScale(setScale.value));
    if (setSize) setSize.addEventListener('input', () => onSize(setSize.value));
    if (tcSize) tcSize.addEventListener('input', () => onSize(tcSize.value));
    function resetLayout() {
      layout = { scale: 100, mode: 'buttons', pos: {}, size: {} };
      keys['a'] = keys['d'] = false;
      applyLayout();
      applyMode();
      selectKey(null);
      saveLayout();
    }
    const modePicks = document.getElementById('tcModePicks');
    if (modePicks) modePicks.addEventListener('click', e => {
      const b = e.target.closest('button[data-joy-mode]');
      if (!b) return;
      e.preventDefault();
      layout.mode = JOY_MODES.indexOf(b.dataset.joyMode) >= 0 ? b.dataset.joyMode : 'buttons';
      keys['a'] = keys['d'] = false;
      applyMode();
      saveLayout();
    });
    const resetBtn = document.getElementById('tcReset');
    if (resetBtn) resetBtn.addEventListener('click', e => { e.preventDefault(); resetLayout(); });
    const setResetBtn = document.getElementById('setResetBtn');
    if (setResetBtn) setResetBtn.addEventListener('click', e => { e.preventDefault(); resetLayout(); });
    const doneBtn = document.getElementById('tcDone');
    if (doneBtn) doneBtn.addEventListener('click', e => { e.preventDefault(); setEditing(false); });

    // 设置页入口
    const settingsBtn = document.getElementById('settingsBtn');
    const settingsScreen = document.getElementById('settingsScreen');
    const setBackBtn = document.getElementById('setBackBtn');
    if (settingsBtn) settingsBtn.addEventListener('click', e => {
      e.preventDefault();
      document.getElementById('menuScreen').classList.add('hidden');
      if (settingsScreen) settingsScreen.classList.remove('hidden');
      gameState = 'settings';
      initAudio();
    });
    if (setBackBtn) setBackBtn.addEventListener('click', e => { e.preventDefault(); showMenu(); });

    // 武器图鉴：主菜单与配置页两个入口，共用同一个面板
    const codexBtn = document.getElementById('codexBtn');
    const configCodexBtn = document.getElementById('configCodexBtn');
    const codexBackBtn = document.getElementById('codexBackBtn');
    const codexScreen = document.getElementById('codexScreen');
    if (codexBtn) codexBtn.addEventListener('click', e => { e.preventDefault(); openCodex('menu'); });
    if (configCodexBtn) configCodexBtn.addEventListener('click', e => { e.preventDefault(); openCodex('config'); });
    if (codexBackBtn) codexBackBtn.addEventListener('click', e => { e.preventDefault(); closeCodex(); });
    document.querySelectorAll('#codexScreen .cx-tab').forEach(b => {
      b.addEventListener('click', () => { renderCodex(b.dataset.codex); SFX.ui('pick'); });
    });
    // 武器按钮是动态重绘的，用委托绑在容器上
    const codexPicks = document.getElementById('codexPicks');
    if (codexPicks) codexPicks.addEventListener('click', e => {
      const b = e.target.closest && e.target.closest('.cx-pick');
      if (!b) return;
      codexIdx = Number(b.dataset.ci) || 0;
      renderCodexCard();
      SFX.ui('pick');
    });
    // 图鉴打开时：Esc 退回上一屏，左右键翻武器（游戏里没有其它 Esc 逻辑，不会冲突）
    window.addEventListener('keydown', e => {
      if (!codexScreen || codexScreen.classList.contains('hidden')) return;
      if (e.key === 'Escape') { e.preventDefault(); closeCodex(); return; }
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        codexIdx += e.key === 'ArrowLeft' ? -1 : 1;
        renderCodexCard();
        SFX.ui('pick');
      }
    });

    allBtns.forEach(btn => {
      const key = btn.dataset.touch;
      const isPreview = btn.classList.contains('preview-btn');
      const editingNow = () => isPreview || touchControls.classList.contains('editing');
      const press = e => {
        e.preventDefault();
        if (e.pointerId != null && btn.setPointerCapture) {
          try { btn.setPointerCapture(e.pointerId); } catch (_) {}
        }
        if (editingNow()) {
          selectKey(key);
          dragging = { btn, key, id: e.pointerId };
          btn.classList.add('dragging');
          return;
        }
        btn.classList.add('down');
        initAudio();
        if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
        if (key === 'swap') {
          // 换武器：循环切到下一把，写成对应的数字键由原有输入逻辑消费
          if (player && !player.fixedWeapon) {
            const idx = WEAPONS.indexOf(player.weapon);
            const next = (idx + 1 + WEAPONS.length) % WEAPONS.length;
            pressed[String(next + 1)] = true;
          }
        } else {
          if (!keys[key]) pressed[key] = true;
          keys[key] = true;
        }
      };
      const move = e => {
        if (!dragging || dragging.btn !== btn || e.pointerId !== dragging.id) return;
        e.preventDefault();
        const rect = (isPreview && settingsPreview ? settingsPreview : touchControls).getBoundingClientRect();
        const x = clamp((e.clientX - rect.left) / rect.width * 100, 3, 97);
        const y = clamp((e.clientY - rect.top) / rect.height * 100, 4, 96);
        layout.pos[key] = [x, y];
        btn.style.setProperty('--x', x + '%');
        btn.style.setProperty('--y', y + '%');
      };
      const release = e => {
        e.preventDefault();
        if (editingNow()) {
          if (dragging && dragging.btn === btn) {
            btn.classList.remove('dragging');
            dragging = null;
            saveLayout();
          }
          return;
        }
        btn.classList.remove('down');
        if (key !== 'swap') keys[key] = false;
      };
      btn.addEventListener('pointerdown', press);
      btn.addEventListener('pointermove', move);
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
      btn.addEventListener('contextmenu', e => e.preventDefault());
    });

    // 摇杆：战斗中水平轴驱动左右移动；编辑/预览时拖动整个摇杆改位置
    function bindJoystick(j, isPreview) {
      const knob = j.querySelector('.joy-knob');
      let jd = null;
      j.addEventListener('pointerdown', e => {
        e.preventDefault();
        if (e.pointerId != null && j.setPointerCapture) {
          try { j.setPointerCapture(e.pointerId); } catch (_) {}
        }
        if (isPreview || touchControls.classList.contains('editing')) {
          selectKey('joy');
          jd = { id: e.pointerId, type: 'move' };
          j.classList.add('dragging');
        } else {
          if (navigator.vibrate) { try { navigator.vibrate(8); } catch (_) {} }
          jd = { id: e.pointerId, type: 'axis', x: e.clientX, dirs: [] };
        }
      });
      j.addEventListener('pointermove', e => {
        if (!jd || e.pointerId !== jd.id) return;
        e.preventDefault();
        if (jd.type === 'move') {
          const rect = (isPreview && settingsPreview ? settingsPreview : touchControls).getBoundingClientRect();
          const x = clamp((e.clientX - rect.left) / rect.width * 100, 3, 97);
          const y = clamp((e.clientY - rect.top) / rect.height * 100, 4, 96);
          layout.pos.joy = [x, y];
          j.style.setProperty('--x', x + '%');
          j.style.setProperty('--y', y + '%');
        } else {
          const reach = j.getBoundingClientRect().width * .3;
          const dx = clamp((e.clientX - jd.x) / reach, -1, 1);
          if (knob) knob.style.transform = 'translateX(' + (dx * reach * .62).toFixed(1) + 'px)';
          const wantA = dx < -.25, wantD = dx > .25;
          keys['a'] = wantA; keys['d'] = wantD;
          jd.dirs = [wantA ? 'a' : null, wantD ? 'd' : null].filter(Boolean);
        }
      });
      const end = e => {
        if (!jd || e.pointerId !== jd.id) return;
        if (jd.type === 'axis') {
          jd.dirs.forEach(k => { keys[k] = false; });
          if (knob) knob.style.transform = '';
        } else {
          j.classList.remove('dragging');
          saveLayout();
        }
        jd = null;
      };
      j.addEventListener('pointerup', end);
      j.addEventListener('pointercancel', end);
      j.addEventListener('lostpointercapture', end);
      j.addEventListener('contextmenu', e => e.preventDefault());
    }
    if (joy) bindJoystick(joy, false);
    if (joyPreview) bindJoystick(joyPreview, true);
  }

  // ---------- 音效（WebAudio 合成） ----------
  // 全部为实时合成，不依赖外部音频文件：振荡器负责音高，滤波噪声负责材质与风声
  let actx = null, muted = false, bus = null;
  function initAudio() {
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) actx = new AC();
    }
    if (actx && actx.state === 'suspended') actx.resume();
  }
  // 主输出：过一级压缩，避免连击时多段音效叠在一起削顶
  function audioBus() {
    if (!actx) return null;
    if (bus) return bus;
    bus = actx.createGain(); bus.gain.value = .85;
    try {
      const comp = actx.createDynamicsCompressor();
      comp.threshold.value = -20; comp.knee.value = 24; comp.ratio.value = 3;
      comp.attack.value = .004; comp.release.value = .2;
      bus.connect(comp); comp.connect(actx.destination);
    } catch (e) { bus.connect(actx.destination); }
    return bus;
  }
  // 音高音：带极短起音，避免方波起振的爆音
  function tone(freq, dur, type = 'sine', vol = .06, slideTo = null, delay = 0) {
    if (!actx || muted) return;
    const out = audioBus(); if (!out) return;
    const t = actx.currentTime + delay;
    const o = actx.createOscillator(), g = actx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(30, slideTo), t + dur);
    g.gain.setValueAtTime(.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + Math.min(.018, dur * .25));
    g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(g); g.connect(out);
    o.start(t); o.stop(t + dur + .03);
  }
  // 噪声：f1 存在时滤波中心会从 freq 扫到 f1，用来做风声/挥空
  function noise(dur, vol = .08, freq = 1200, q = 1, delay = 0, f1 = null) {
    if (!actx || muted) return;
    const out = audioBus(); if (!out) return;
    const t = actx.currentTime + delay, n = Math.max(1, Math.floor(actx.sampleRate * dur));
    const buf = actx.createBuffer(1, n, actx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, .7);
    const src = actx.createBufferSource(); src.buffer = buf;
    const f = actx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = q;
    f.frequency.setValueAtTime(freq, t);
    if (f1) f.frequency.exponentialRampToValueAtTime(Math.max(60, f1), t + dur);
    const g = actx.createGain(); g.gain.value = vol;
    src.connect(f); f.connect(g); g.connect(out); src.start(t);
  }
  // 低频撞击：钝器的「闷」来自这一层
  function thud(base = 90, dur = .18, vol = .14, delay = 0) {
    tone(base, dur, 'sine', vol, base * .45, delay);
    noise(dur * .55, vol * .45, base * 7, .7, delay, base * 2);
  }
  // 金属：三个失谐分音 + 高频噪声，铁器相击
  function clang(base = 900, dur = .2, vol = .05, delay = 0) {
    const parts = [[1, 1], [2.41, .6], [3.83, .35]];
    for (const [m, v] of parts) tone(base * m, dur, 'triangle', vol * v, base * m * .97, delay);
    noise(dur * .6, vol * .8, base * 3, 1.5, delay);
  }

  // 地面材质：决定脚步与落地音
  function surfaceOf() {
    switch (activeMap.deco) {
      case 'snow': return 'snow';
      case 'bamboo': case 'dojo': return 'wood';
      case 'neon': case 'forge': return 'metal';
      default: return 'stone';
    }
  }

  const SFX = {
    // 挥击起手：按武器材质给不同的风声
    swing: type => {
      if (type === 'bow') { tone(430, .1, 'triangle', .05, 190); noise(.1, .045, 2600, 1.6, 0, 1400); }
      else if (type === 'gun') { noise(.07, .13, 1500, .8, 0, 480); thud(120, .1, .1); }
      else if (type === 'saber') { tone(760, .12, 'triangle', .04, 430); noise(.1, .045, 2800, 2, 0, 1600); }
      else if (type === 'plasma') { tone(130, .2, 'sawtooth', .08, 62); noise(.16, .06, 800, .8, 0, 360); }
      else if (type === 'spear') { noise(.09, .06, 2300, 2.4, 0, 1200); }
      else noise(.11, .06, 1800, 1.1, 0, 1100);
    },
    // 打空：只有一道短促的风
    whiff: (type, vol = 1) => {
      const v = vol * (type === 'spear' ? .8 : 1);
      noise(.13, .05 * v, 2000, 1.3, 0, 700);
      if (type === 'fist') noise(.08, .03 * v, 900, .8, 0, 500);
    },
    // 命中：按武器材质分金属与钝击
    hit: (heavy, id) => {
      const metal = id === 'sword' || id === 'saber' || id === 'plasma' || id === 'spear' || id === 'axe';
      if (metal) {
        clang(heavy ? 760 : 1040, heavy ? .26 : .16, heavy ? .055 : .04);
        thud(heavy ? 84 : 120, .15, heavy ? .1 : .07);
      } else {
        thud(heavy ? 92 : 132, heavy ? .2 : .13, heavy ? .16 : .12);
        noise(heavy ? .16 : .1, .09, heavy ? 700 : 1200, .8);
      }
    },
    // 格挡：铁器互击，短而亮
    block: () => { clang(1450, .16, .05); thud(180, .1, .06); },
    // 弹反：金属长鸣 + 上挑的铃音
    parry: () => {
      clang(1250, .34, .055);
      tone(1560, .3, 'sine', .05, 2300);
      tone(2340, .24, 'sine', .025, 3000, .02);
      noise(.12, .03, 4200, 2.4);
    },
    boom: () => { thud(64, .34, .2); noise(.3, .15, 460, .7); noise(.18, .07, 1600, .8, .04); },
    jump: () => { tone(280, .14, 'sine', .05, 560); noise(.07, .03, 1400, 1.2, 0, 2200); },
    land: (power = .5) => {
      const v = clamp(power, .15, 1);
      thud(70 + 40 * (1 - v), .1 + .12 * v, .05 + .1 * v);
      const s = surfaceOf();
      if (s === 'snow') noise(.14, .05 * v, 3200, 1.1);
      else if (s === 'metal') noise(.08, .035 * v, 2600, 2.2);
    },
    step: (hard = true) => {
      const v = hard ? 1 : .45, s = surfaceOf();
      if (s === 'wood') { thud(150, .07, .05 * v); noise(.05, .03 * v, 950, 1.2); }
      else if (s === 'snow') noise(.09, .05 * v, 3000, 1.3);
      else if (s === 'metal') { tone(520, .06, 'triangle', .018 * v, 420); noise(.05, .028 * v, 2400, 2); }
      else noise(.055, .04 * v, 1900, 1.6);
    },
    slide: () => { noise(.24, .06, 760, .6, 0, 320); thud(120, .1, .05); },
    kill: () => { tone(520, .18, 'square', .07, 880); tone(780, .22, 'square', .06, 1180, .09); thud(80, .3, .16, .05); },
    hurt: () => { tone(150, .2, 'sawtooth', .08, 70); noise(.1, .05, 600, .8); },
    swap: () => { tone(600, .07, 'triangle', .04, 900); noise(.06, .03, 3000, 2, .04, 1600); },
    // 机关
    spring: () => { tone(300, .26, 'sine', .06, 940); tone(620, .18, 'triangle', .028, 1300, .02); },
    zap: () => { noise(.12, .08, 3200, 1.1, 0, 900); tone(1500, .07, 'square', .028, 320); },
    sizzle: () => { noise(.2, .045, 2400, .55, 0, 1500); tone(90, .12, 'sawtooth', .02, 60); },
    pit: () => { noise(.55, .07, 900, .5, 0, 180); thud(70, .3, .18, .42); },
    wind: () => { noise(.8, .035, 620, .4, 0, 260); },
    // 连击里程碑：音高随连击数上行
    combo: n => {
      const base = 520 * Math.pow(1.06, Math.min(12, n));
      tone(base, .1, 'triangle', .045, base * 1.5);
      tone(base * 2, .08, 'sine', .02, base * 3, .04);
    },
    // 界面
    ui: kind => {
      if (kind === 'start') { tone(520, .1, 'triangle', .05, 780); tone(780, .16, 'triangle', .04, 1040, .07); }
      else if (kind === 'pick') { tone(880, .05, 'triangle', .03, 1180); }
      else tone(660, .045, 'sine', .025, 520);
    },
    // 局末：胜/负两种短句
    round: win => {
      if (win) [523, 659, 784, 1046].forEach((f, i) => tone(f, .18, 'triangle', .05, f, i * .08));
      else [440, 349, 262].forEach((f, i) => tone(f, .24, 'triangle', .05, f * .98, i * .11));
    },
    // 环境音：每张地图一种，音量很低，只做「有人气」的底色
    ambient: kind => {
      if (kind === 'temple') { tone(420, .16, 'sine', .018, 300); noise(.06, .012, 1800, 2); }
      else if (kind === 'city') { tone(300, .5, 'triangle', .012, 280); noise(.7, .014, 700, .5, 0, 340); }
      else if (kind === 'snowwind') { noise(1.1, .022, 700, .45, 0, 280); }
      else if (kind === 'fire') { for (let i = 0; i < 3; i++) noise(.06 + Math.random() * .1, .016, 1600 + Math.random() * 2200, .9, Math.random() * .5); }
      else if (kind === 'forest') {
        const b = 1500 + Math.random() * 900;
        tone(b, .07, 'sine', .014, b * 1.5); tone(b * 1.4, .06, 'sine', .01, b * .9, .09);
      } else if (kind === 'hum') { tone(60, .7, 'sine', .016, 58); noise(.5, .01, 3000, 3, 0, 4200); }
    },
  };
  // 地图 → 环境音
  const MAP_AMBIENT = { dojo: 'temple', rooftop: 'city', snow: 'snowwind', forge: 'fire', bamboo: 'forest', neon: 'hum' };

  // ---------- 武器配置 ----------
  // range: 有效攻击距离(px)  damage: 基础伤害  speed: 攻击周期(秒)
  const WEAPONS = [
    {
      id: 'fist', name: '徒手', tag: '极快', damage: 9, range: 66, speed: .25, type: 'melee', knock: 190, color: '#334155',
      skill: { name: '狂乱连打', cd: 6, desc: '6 记快拳' },
      wind: { lean: -8, fa: -48, fb: -28, ba: -26, bb: -18, fl: 8, fk: 8, bl: -8, bk: 8 },
      strike: { lean: 14, fa: 92, fb: 6, ba: -36, bb: -16, fl: -14, fk: 12, bl: 18, bk: 12 },
    },
    {
      id: 'sword', name: '长剑', tag: '均衡', damage: 15, range: 96, speed: .34, type: 'melee', knock: 260, color: '#64748b',
      skill: { name: '剑气斩', cd: 9, desc: '远程剑气' },
      wind: { lean: -14, fa: -104, fb: -34, ba: -36, bb: -20, fl: 12, fk: 10, bl: -12, bk: 10 },
      strike: { lean: 16, fa: 88, fb: 4, ba: -44, bb: -16, fl: -16, fk: 14, bl: 22, bk: 14 },
    },
    {
      id: 'spear', name: '长枪', tag: '远距', damage: 19, range: 134, speed: .46, type: 'melee', knock: 320, color: '#b45309',
      skill: { name: '随机突击', cd: 10, desc: '突进穿刺 / 连环戳刺' },
      skills: [
        { id: 'rush', name: '突进穿刺', desc: '冲锋击飞' },
        { id: 'combo', name: '连环戳刺', desc: '前移连刺' },
      ],
      wind: { lean: -12, fa: -76, fb: 52, ba: -40, bb: -18, fl: 14, fk: 10, bl: -14, bk: 10 },
      strike: { lean: 19, fa: 84, fb: -2, ba: -30, bb: -18, fl: -18, fk: 12, bl: 24, bk: 12 },
    },
    {
      id: 'bow', name: '弓', tag: '抛射', damage: 13, range: 720, speed: .52, type: 'projectile', knock: 170, color: '#c2410c',
      skill: { name: '随机箭术', cd: 11, desc: '箭雨 / 传送箭' },
      skills: [
        { id: 'volley', name: '箭雨', desc: '五箭齐发' },
        { id: 'teleport', name: '传送箭', desc: '命中即传送' },
      ],
      projSpeed: 980, projGravity: 150,
      wind: { lean: -4, fa: 66, fb: 6, ba: -72, bb: -34, fl: 8, fk: 8, bl: -8, bk: 8 },
      strike: { lean: 6, fa: 78, fb: 4, ba: -18, bb: -8, fl: -6, fk: 8, bl: 10, bk: 8 },
    },
    {
      id: 'gun', name: '枪械', tag: '高速', damage: 9, range: 900, speed: .36, type: 'projectile', knock: 120, color: '#475569',
      skill: { name: '弹幕扫射', cd: 12, desc: '八发速射' },
      projSpeed: 1150, projGravity: 0,
      wind: { lean: -6, fa: 62, fb: 12, ba: 48, bb: 26, fl: 8, fk: 8, bl: -8, bk: 8 },
      strike: { lean: 8, fa: 76, fb: 4, ba: 58, bb: 16, fl: -8, fk: 10, bl: 12, bk: 10 },
    },
    {
      id: 'disc', name: '飞盘', tag: '回旋', damage: 12, range: 380, speed: .48, type: 'projectile', knock: 180, color: '#0ea5e9',
      skill: { name: '随机飞盘', cd: 10, desc: '回旋风暴 / 多重投掷' },
      skills: [
        { id: 'storm', name: '回旋风暴', desc: '多次反弹' },
        { id: 'multi', name: '多重投掷', desc: '三连飞盘' },
      ],
      projSpeed: 720, projGravity: 0,
      wind: { lean: -10, fa: 58, fb: 12, ba: -40, bb: -18, fl: 8, fk: 8, bl: -8, bk: 8 },
      strike: { lean: 12, fa: 88, fb: 6, ba: -26, bb: -12, fl: -8, fk: 10, bl: 12, bk: 10 },
    },
    {
      id: 'saber', name: '双光剑', tag: '双形态', damage: 8, range: 72, speed: .17, type: 'melee', knock: 120, color: '#22d3ee',
      skill: { name: '随机光剑', cd: 10, desc: '电击 / 投掷' },
      skills: [
        { id: 'shock', name: '电击', desc: '伤害并麻痹 1.2 秒' },
        { id: 'throw', name: '投掷双光剑', desc: '旋转飞出再回手' },
      ],
      wind: { lean: -12, fa: -96, fb: -40, ba: -90, bb: -44, fl: 12, fk: 10, bl: -12, bk: 10 },
      strike: { lean: 16, fa: 96, fb: 10, ba: 88, bb: 14, fl: -14, fk: 12, bl: 20, bk: 12 },
    },
    {
      id: 'plasma', name: '等离子炮', tag: '爆破', damage: 19, range: 660, speed: .78, type: 'projectile', knock: 240, color: '#dc2626',
      skill: { name: '等离子连发', cd: 11, desc: '连续三发能量弹' },
      projSpeed: 730, projGravity: 0,
      wind: { lean: -9, fa: 56, fb: 16, ba: 44, bb: 24, fl: 14, fk: 12, bl: -10, bk: 8 },
      strike: { lean: 13, fa: 74, fb: 6, ba: 56, bb: 20, fl: -10, fk: 12, bl: 14, bk: 10 },
    },
    {
      // 战斧：慢、重、单发高伤。每次出手有 25% 概率直接砸开格挡；
      // 空中出手改成跳劈——整个人快速下坠，斧刃朝下劈向脚下目标
      id: 'axe', name: '战斧', tag: '破防', damage: 27, range: 112, speed: .58, type: 'melee', knock: 390, color: '#7c2d12',
      skill: { name: '开山巨劈', cd: 12, desc: '蓄力劈地 · 破防眩晕' },
      // 起手把斧头抡到脑后，劈下时整个上身压向前、斧刃收在身前
      wind: { lean: -20, head: -8, fa: 170, fb: 26, ba: 134, bb: 38, fl: 18, fk: 6, bl: -24, bk: 16 },
      strike: { lean: 26, head: 10, fa: 82, fb: -26, ba: 44, bb: -30, fl: -16, fk: 16, bl: 22, bk: 16 },
    },
  ];

  // ---------- 诸神模式：神铸武器 ----------
  // 诸神模式里有四把真正的神器：长剑、长枪、枪械、双光剑。
  // id 保持不变，所以动作姿势、武器绘制、弹道分支都直接复用，不用再写一份。
  // 其余武器在诸神模式里仍是普通形态，不额外加成、也不带「诸神·」前缀。
  const GODS_WEAPON_NAMES = {
    sword: '诸神·长剑',
    spear: '诸神·长枪',
    gun: '诸神·枪械',
    saber: '诸神·双光剑',
  };
  const GODS_WEAPON_IDS = Object.keys(GODS_WEAPON_NAMES);
  function godWeapon(w) {
    if (w.id === 'sword') {
      // 诸神·长剑：伤害与攻速双提升，并挂上「飞剑」被动
      // （每次造成伤害有 30% 概率在目标头顶唤出一把飞剑贯下，飞剑自己的伤害还能再触发）
      // 技能换成剑刃风暴：先是一串极快的连斩，随后放出一道持续推进、持续后推的巨型剑气
      return Object.assign({}, w, {
        god: true,
        name: GODS_WEAPON_NAMES.sword,
        damage: 26,
        speed: .24,
        knock: Math.round(w.knock * 1.3),
        range: Math.round(w.range * 1.2),
        skill: { name: '诸神·剑刃风暴', cd: 10, desc: '连斩十二剑 · 巨型剑气持续后推' },
        swordRain: .36,
      });
    }
    if (w.id === 'gun') {
      // 诸神·枪械：伤害与射速双提升；每第 5 次普攻换成一发穿甲弹
      // （高伤、贯穿整条弹道、无视格挡），技能改成七发穿甲 + 一发榴弹
      return Object.assign({}, w, {
        god: true,
        name: GODS_WEAPON_NAMES.gun,
        damage: 14,
        speed: .27,
        knock: Math.round(w.knock * 1.25),
        skill: { name: '诸神·穿甲弹幕', cd: 11, desc: '七发穿甲 + 榴弹 · 起手震退' },
        apEvery: 5,
      });
    }
    if (w.id === 'saber') {
      // 诸神·双光剑：伤害提升、弹反概率抬到 80%；
      // 电击进化成「神罚」（贯穿金色闪电 · 麻痹 2.5 秒），投掷变成高速长投（命中麻痹 1 秒）
      return Object.assign({}, w, {
        god: true,
        name: GODS_WEAPON_NAMES.saber,
        skills: [
          { id: 'shock', name: '神罚', desc: '贯穿金色闪电 · 麻痹 2.5 秒' },
          { id: 'throw', name: '诸神·投掷双光剑', desc: '高速远投 · 命中麻痹 1 秒' },
        ],
        skill: { name: '诸神·随机光剑', cd: 9, desc: '神罚 / 投掷' },
        parryChance: .8,
      });
    }
    const g = Object.assign({}, w, {
      god: true,
      name: GODS_WEAPON_NAMES.spear,
      // 神器级面板：一击 34 伤、慢枪提速到 0.30s、枪身更长、击退更远
      damage: 34,
      speed: .30,
      knock: Math.round(w.knock * 1.45),
      range: Math.round(w.range * 1.2),
      skill: { name: '诸神·随机突刺', cd: 9, desc: '突进穿刺 / 连环戳刺' },
      // 诸神·长枪仍然是「突进穿刺 / 连环戳刺」两招随机抽取，两招各自强化：
      // 突进穿刺 → 贯穿全场边缘折返的三段冲刺；连环戳刺 → 八连刺，末击击退 + 僵直 1.5 秒
      skills: [
        { id: 'rush', name: '诸神·突进穿刺', desc: '贯穿冲刺 ×3' },
        { id: 'combo', name: '诸神·连环戳刺', desc: '八连刺 · 末击僵直 1.5 秒' },
      ],
    });
    return g;
  }
  // 诸神模式武器池：前 9 项与普通模式完全对应（0-8 的编号和默认配置都不变），
  // 其中长枪 / 枪械 / 双光剑是神铸形态；末尾再追加这三把的普通形态（9-11），
  // 于是「神器」和「原版」都能选。
  const GODS_WEAPONS = WEAPONS
    .map(w => (GODS_WEAPON_IDS.indexOf(w.id) >= 0 ? godWeapon(w) : w))
    .concat(GODS_WEAPON_IDS.map(id => WEAPONS.find(w => w.id === id)).filter(Boolean));
  function godMode() { return gameMode === 'gods' && !training; }
  function weaponPool() { return godMode() ? GODS_WEAPONS : WEAPONS; }
  function poolWeapon(i) { const p = weaponPool(); return p[i] || p[1]; }

  // 双光剑形态：双手=左右手各一把、极快但范围小；单手=剑柄对接成双刃长兵器、慢但范围大、击退更猛
  const SABER_FORMS = {
    dual:   { name: '双手', tag: '双手·极速', damage: 8, range: 72, speed: .17, knock: 120 },
    single: { name: '单手', tag: '单手·范围', damage: 15, range: 128, speed: .34, knock: 400 },
  };
  function saberFormOf(f) { return f.saberForm === 'single' ? 'single' : 'dual'; }
  // 统一取武器数值：双光剑按当前形态取，其余武器直接用配置值
  function weaponStats(f, w = f.weapon) {
    if (w.id === 'saber') {
      const s = SABER_FORMS[saberFormOf(f)];
      // 诸神·双光剑：两种形态都按比例抬伤害，手更长一点（射程 +6%），出招速度不变
      if (w.god) {
        return {
          damage: Math.round(s.damage * 1.55),
          range: Math.round(s.range * 1.06),
          speed: s.speed, knock: s.knock, tag: s.tag,
        };
      }
      return { damage: s.damage, range: s.range, speed: s.speed, knock: s.knock, tag: s.tag };
    }
    return { damage: w.damage, range: w.range, speed: w.speed, knock: w.knock, tag: w.tag };
  }

  // ---------- 武器图鉴 ----------
  // 数值不另存一份：普通册直接读 WEAPONS，诸神册读 godWeapon 生成的对象，
  // 以后调数值图鉴会自动同步。这里只维护「分类 / 攻击方式 / 特性」这类说明文字。
  const CODEX_REACH = { melee: '近战', mid: '中程', ranged: '远程' };
  const CODEX_WEIGHT = { light: '轻型', heavy: '重型' };
  const CODEX_INFO = {
    fist: {
      reach: 'melee', weight: 'light',
      style: '贴身短打，判定只有 66px，得踩到脸上才够得着。三段轻击连着出，第三段伤害最高；重击是一记直线冲拳，能把对手推开一个身位。',
      pros: '出手最快的一档，技能冷却只要 6 秒，一旦贴住人就能一直压着打。',
      cons: '手短是硬伤：被长枪、战斧这类长兵器隔开时几乎还不了手。',
      feature: '技能冷却只有 6 秒，可以高频开技能补足手短；整套伤害靠连击段数堆出来',
    },
    sword: {
      reach: 'melee', weight: 'light',
      style: '横向斩击，刀光覆盖身前一段弧线，前后都有判定。三段连击的最后一段会把对手扫开，重击是压步劈砍，出手更重、击退更远。',
      pros: '伤害、射程、出手速度全在中上，任何距离都能接上招，最稳的一把。',
      cons: '没有突出项：碰到远程兵器要靠剑气斩拉近距离，纯粹对拼略逊战斧。',
      feature: '重击射程 +15%，轻击三段的末段会把对手扫开，攻守都不吃亏',
    },
    spear: {
      reach: 'melee', weight: 'heavy',
      style: '直线突刺，枪尖判定 134px 是全近战最长，能在对方刀锋之外先戳到；代价是 0.46 秒的出手间隔，属于慢节奏重兵器。',
      pros: '最远的近战判定配 320 击退，能把人顶在枪尖外反复捅，天然占先手。',
      cons: '出手慢、收招长，被人贴身或滑铲近身后很难把距离拉回来。',
      feature: '技能两招随机抽取：突进穿刺（快速近身爆发）或连环戳刺（原地六连补伤）',
    },
    bow: {
      reach: 'ranged', weight: 'light',
      style: '抛射箭矢，箭在飞行中会持续下坠，打远处要抬高预判；直线单发 13 伤，定位是磨血而不是爆发。',
      pros: '720 射程，可以站在对手够不到的位置持续施压，配合技能箭雨覆盖面很广。',
      cons: '箭速 980 且带下坠，打移动目标容易空；0.52 秒的出手也不算快。',
      feature: '技能两招随机抽取：箭雨（五箭扇面覆盖）或传送箭（命中与目标交换位置）',
    },
    gun: {
      reach: 'ranged', weight: 'light',
      style: '高速直线点射，子弹 1150 的速度几乎瞬时到达，900 射程横跨整张场地。单发只有 9 伤，靠出手密度压人。',
      pros: '射程与弹速双料第一，空中也能射，跳起来一样打得到平台上的人。',
      cons: '单发伤害垫底，对付 300 血的对手要靠长时间站桩输出，被近身就没有自保手段。',
      feature: '弹速 1150、射程 900，两项都是全场第一；跳跃中也能开火，可以打平台上的对手',
    },
    disc: {
      reach: 'mid', weight: 'light',
      style: '脱手后回旋飞行，飞出去再折返回来，去程与回程都会造成伤害；同一时间只允许一枚飞盘在飞，节奏是「扔出去 — 等它飞回来 — 再扔」。',
      pros: '轨迹不走直线，能绕过正面打到背后与空中的目标，一来一回合计 24 伤。',
      cons: '380 射程不算长，飞盘在外面飞的时候自己完全无法攻击，被贴脸很被动。',
      feature: '同一时间只允许一枚飞盘在飞，飞盘未回手前无法再次攻击 · 技能两招随机：回旋风暴 / 多重投掷',
    },
    saber: {
      reach: 'melee', weight: 'light',
      style: '双手形态左右各一把短刃，0.17 秒出手是全武器最快，靠密度堆伤害；单手形态把剑柄对接成双刃长兵，射程翻倍到 128、击退 400，节奏也随之放慢。',
      pros: '一套武器两种节奏：贴身用双手快打，中距用单手控场，可以按对手的兵器随时切换。',
      cons: '双手形态只有 72px，必须贴脸；切成单手后 0.34 秒的出手在近战里偏慢。',
      feature: '可随时切换双手 / 单手形态，切换瞬间自带弹反窗口并把身周敌人震开 · 技能两招随机：电击 / 投掷双光剑',
    },
    plasma: {
      reach: 'ranged', weight: 'heavy',
      style: '发射慢速能量弹（730 速度），命中、落地或飞到射程尽头都会爆炸，爆炸带范围溅射；0.78 秒的出手间隔是全场最慢。',
      pros: '单发 19 伤再加溅射，一发能同时刮到站得近的两个人，压平台和逼走位都很好用。',
      cons: '慢出手配慢弹速，空一发就要吃对手一整套连击，容错率最低。',
      feature: '单发伤害最高的远程武器，出手也最慢',
    },
    axe: {
      reach: 'melee', weight: 'heavy',
      style: '抡圆了往下砸，0.58 秒出手换来 27 点单发伤害。每次出手有 25% 概率直接砸开格挡；跳在空中出手会变成整个人向下压的跳劈，伤害 ×1.5、击退 ×1.4。',
      pros: '单发伤害与击退都最高，破防和跳劈让它能硬开龟缩防守，一套重击就能翻盘。',
      cons: '慢且收招长，空挥一次的代价就是被对手打一套，对节奏要求最高。',
      feature: '破防 25% · 空中跳劈伤害 ×1.5',
    },
    // 四件神器的额外说明
    godSword: {
      style: '在长剑基础上全面强化：伤害 26、出手 0.24 秒、射程 115，鎏金刃身挥动时拖出一道金线。技能换成剑刃风暴 —— 原地十二连斩之后甩出一道持续推进的巨型剑气。',
      pros: '普攻 DPS 全武器最高之一，飞剑被动让每一次命中都可能额外追加 24 伤并僵直。',
      cons: '剑刃风暴要贴身起手，放剑气的两秒本体站桩，起手被抓会非常难受。',
      feature: '被动 · 飞剑：造成伤害时 36% 概率天降金剑，24 伤并僵直 0.3 秒，可连环触发',
    },
    godSpear: {
      style: '伤害 34、出手 0.30 秒、射程 161，枪身与枪尖都更长。技能两招随机：突进穿刺是三段贯穿冲刺、撞到场地边缘会折返；连环戳刺是八连刺，末击把对手钉住 1.5 秒。',
      pros: '远距压制加突进开团，冲刺全程霸体，可以穿过整条战线把人串起来。',
      cons: '连刺过程中自己仍会向前移动，起手被闪开就会冲过头，空掉最关键的末击。',
      feature: '八连刺末击僵直 1.5 秒 · 冲刺全程霸体，不会被打断',
    },
    godGun: {
      style: '伤害 14、射速 0.27 秒，连射中每第 5 发换成一发穿甲弹（22 伤、贯穿整条弹道、无视格挡）。技能是七发穿甲弹幕加一发榴弹，起手先把前方的敌人推到远处。',
      pros: '全场最远的压制力，穿甲弹能隔着格挡打进去，榴弹负责击飞与清场。',
      cons: '单发依然偏低，被贴身时缺乏自保手段，只能靠起手震退拉开距离。',
      feature: '穿甲弹 22 伤，贯穿整条弹道并无视格挡 · 榴弹起手把前方敌人推远',
    },
    godSaber: {
      style: '两种形态的伤害提升到 12 / 23，弹反概率抬到 80%，被打时更容易把攻击拨开再反打。技能换成神罚（660px 贯穿金色闪电）与高速远投（命中麻痹 1 秒）。',
      pros: '近身有 80% 弹反，远程有神罚控场，是全武器里控制能力最强的一把。',
      cons: '伤害依赖连击与弹反，纯站桩对拼拼不过长枪、战斧的高单发。',
      feature: '神罚：贯穿金色闪电，76 伤并麻痹 2.5 秒 · 投掷命中麻痹 1 秒',
    },
  };
  // 技能详细说明：一级键是武器 id（神器加 god_ 前缀），二级键是技能 id（单技能用 main）
  // 武器表里的 skill.desc 是战斗内短提示，图鉴用这份更完整的说明。
  const CODEX_SKILL_TEXT = {
    fist: { main: '原地打出 6 记快拳，每拳 7 伤，0.78 秒内打完；期间会不停小步前压，把人黏在拳风里直到打完。' },
    sword: { main: '挥出一道穿透剑气，30 伤、以 1050px/s 飞行 1.1 秒，整条弹道上的敌人都吃满伤害，用来补足中距离。' },
    spear: {
      rush: '向前高速突进，正面 112px 内 30 伤并强力击退；既是开距离的手段，也能抓对手收招。',
      combo: '0.72 秒内连戳 6 下、每下 12 伤，全程小步前压；对手僵直或被逼到角落时最稳。',
    },
    bow: {
      volley: '一次射出 5 支箭，上下各错开角度覆盖一片扇面，每支 11 伤，主要用来封走位和压平台。',
      teleport: '射出一支紫色传送箭，24 伤；命中后与目标交换位置——能把远程对手拽到面前，也能从贴脸里脱身。',
    },
    gun: { main: '0.58 秒内打空 8 发子弹，把射速拉到极限，是中远距离持续压制的核心手段。' },
    disc: {
      storm: '扔出一枚会反复折返的飞盘，在场地里来回弹跳，同一目标可以被连续命中多次。',
      multi: '0.5 秒内连扔 3 枚飞盘，形成一段覆盖很广的扇形弹幕，适合在对手跳跃或落地时铺出去。',
    },
    saber: {
      shock: '向前劈出电弧，158px 内 14 伤，命中后麻痹 1.2 秒——足够接上一整套连击。',
      throw: '把光剑旋转着甩出去再飞回手里，去程与回程都能命中，适合在中距离补刀。',
    },
    plasma: { main: '0.72 秒内连发 3 颗能量弹，每颗 20 伤、爆炸半径 98px；三发叠在一起能覆盖一大片，守平台很强。' },
    axe: { main: '举斧蓄力 0.5 秒后劈地：正面 46 伤并强行破防，附带一圈贴地冲击波，是最强的开团与翻盘手段。' },
    god_sword: { main: '2 秒的长技能：前 0.9 秒原地十二连斩（每剑 10 伤），随后甩出一道巨型剑气持续前进，把罩住的敌人一路推到场地尽头。' },
    god_spear: {
      rush: '向前贯穿冲刺，撞到场地边缘会折返，一共三段（42 / 42 / 68 伤）；全程霸体，能穿整条战线把人串起来。',
      combo: '0.84 秒八连刺：前七刺各 19 伤，末刺 60 伤并把对手钉住 1.5 秒，是这把武器最值钱的一击。',
    },
    god_gun: {
      main: '起手先用气浪把正面 390px 内的敌人推到远处（8 伤、无视格挡），随后打出 7 发穿甲弹与 1 发榴弹；榴弹爆炸还会把人挑飞。',
    },
    god_saber: {
      shock: '神罚：劈出一道 660px 贯穿金色闪电，76 伤并麻痹 2.5 秒，无视格挡——全场最强的控制技。',
      throw: '高速远投的金色飞剑，34 伤、射程 660，命中即麻痹 1 秒，可以边后退边控场。',
    },
  };
  // 数值条的统一刻度：普攻 / 重击伤害、射程、每秒出手次数、击退、DPS、弹速
  const CX_MAX_DMG = 34, CX_MAX_HEAVY = 58, CX_MAX_RANGE = 900;
  const CX_MAX_RATE = 6, CX_MAX_KNOCK = 480, CX_MAX_DPS = 120, CX_MAX_PROJ = 1200;

  // 双光剑有两种形态，图鉴里并排显示「双手 / 单手」两组数值
  function codexRows(w) {
    if (w.id === 'saber') {
      return ['dual', 'single'].map(k => {
        const s = SABER_FORMS[k];
        return {
          name: s.name,
          damage: w.god ? Math.round(s.damage * 1.55) : s.damage,
          range: w.god ? Math.round(s.range * 1.06) : s.range,
          speed: s.speed, knock: s.knock, proj: 0,
        };
      });
    }
    return [{
      name: '', damage: w.damage, range: w.range, speed: w.speed,
      knock: w.knock, proj: w.projSpeed || 0,
    }];
  }
  function cxBar(label, value, ratio) {
    const pct = Math.max(4, Math.min(100, Math.round(ratio * 100)));
    return `<div class="cx-stat"><em>${label}</em><div class="cx-bar"><i style="width:${pct}%"></i></div><b>${value}</b></div>`;
  }
  function codexStats(w) {
    const rows = codexRows(w);
    const multi = rows.length > 1;
    const join = pick => multi ? rows.map(pick).join(' / ') : String(pick(rows[0]));
    const maxOf = pick => Math.max(...rows.map(pick));
    const secs = multi
      ? rows.map(r => r.speed.toFixed(2)).join(' / ') + 's'
      : rows[0].speed.toFixed(2) + 's';
    const dmg = maxOf(r => r.damage);
    const heavy = maxOf(r => Math.round(r.damage * 1.7));
    const rng = maxOf(r => r.range);
    const rate = maxOf(r => 1 / r.speed);
    const knock = maxOf(r => r.knock || 0);
    const dps = maxOf(r => r.damage / r.speed);
    const proj = maxOf(r => r.proj || 0);
    return cxBar('伤害', join(r => r.damage), dmg / CX_MAX_DMG) +
      cxBar('重击', join(r => Math.round(r.damage * 1.7)), heavy / CX_MAX_HEAVY) +
      cxBar('范围', join(r => r.range), Math.sqrt(rng / CX_MAX_RANGE)) +
      cxBar('攻速', secs, rate / CX_MAX_RATE) +
      cxBar('击退', join(r => r.knock), knock / CX_MAX_KNOCK) +
      cxBar('DPS', join(r => Math.round(r.damage / r.speed)), dps / CX_MAX_DPS) +
      (proj ? cxBar('弹速', join(r => r.proj), proj / CX_MAX_PROJ) : '');
  }
  // 六边形战力图：六根轴与上面六条数值条一一对应，归一化口径也完全一致
  const CX_RADAR_AXES = ['伤害', '重击', '范围', '攻速', '击退', 'DPS'];
  function codexRadar(w) {
    const rows = codexRows(w);
    const maxOf = pick => Math.max(...rows.map(pick));
    const vals = [
      maxOf(r => r.damage) / CX_MAX_DMG,
      maxOf(r => r.damage * 1.7) / CX_MAX_HEAVY,
      Math.sqrt(maxOf(r => r.range) / CX_MAX_RANGE),
      maxOf(r => 1 / r.speed) / CX_MAX_RATE,
      maxOf(r => r.knock || 0) / CX_MAX_KNOCK,
      maxOf(r => r.damage / r.speed) / CX_MAX_DPS,
    ].map(v => Math.max(.08, Math.min(1, v || .08)));
    const C = 100, R = 72;
    const at = (i, k) => {
      const a = (-90 + i * 60) * Math.PI / 180;
      return [C + Math.cos(a) * R * k, C + Math.sin(a) * R * k];
    };
    const poly = k => CX_RADAR_AXES
      .map((_, i) => at(i, k).map(n => n.toFixed(1)).join(',')).join(' ');
    const rings = [1, .75, .5, .25].map(k =>
      `<polygon class="rd-ring${k === 1 ? ' rd-outer' : ''}" points="${poly(k)}"/>`).join('');
    const spokes = CX_RADAR_AXES.map((_, i) => {
      const [x, y] = at(i, 1);
      return `<line class="rd-spoke" x1="${C}" y1="${C}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    }).join('');
    const shape = vals.map((v, i) => at(i, v).map(n => n.toFixed(1)).join(',')).join(' ');
    const dots = vals.map((v, i) => {
      const [x, y] = at(i, v);
      return `<circle class="rd-dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="2.7"/>`;
    }).join('');
    const labels = CX_RADAR_AXES.map((t, i) => {
      const [x, y] = at(i, 1.24);
      const anchor = x > C + 4 ? 'start' : (x < C - 4 ? 'end' : 'middle');
      return `<text class="rd-label" x="${x.toFixed(1)}" y="${(y + 3.6).toFixed(1)}" text-anchor="${anchor}">${t}</text>`;
    }).join('');
    return `<svg class="cx-radar" viewBox="0 0 200 200" role="img" aria-label="六边形战力图">` +
      rings + spokes +
      `<polygon class="rd-shape" points="${shape}"/>` +
      dots + labels +
      `</svg>`;
  }
  // 卡片底部的一行注释：双形态说明 + 攻速与重击的口径
  function codexFoot(w) {
    const rows = codexRows(w);
    const parts = [];
    if (rows.length > 1) parts.push(`左＝${rows[0].name} · 右＝${rows[1].name}`);
    parts.push('攻速＝每次出手间隔');
    parts.push('重击另算：伤害 ×1.7、射程 ×1.15、击退 ×1.35、出手时间 ×1.6');
    return parts.join(' · ');
  }
  function codexSkills(w) {
    const cd = w.skill ? w.skill.cd : '';
    const list = (w.skills && w.skills.length ? w.skills : [w.skill]).filter(Boolean);
    const table = CODEX_SKILL_TEXT[(w.god ? 'god_' : '') + w.id] || {};
    const textOf = s => table[s.id || 'main'] || s.desc || '';
    return list.map(s =>
      `<div class="cx-skill"><b>${s.name}</b><span class="cd">CD ${s.cd || cd}s</span><span>${textOf(s)}</span></div>`
    ).join('');
  }
  function codexCard(w) {
    const info = (w.god ? CODEX_INFO['god' + w.id[0].toUpperCase() + w.id.slice(1)] : null) || CODEX_INFO[w.id] || {};
    const reach = info.reach || (w.type === 'melee' ? 'melee' : 'ranged');
    const weight = info.weight || 'light';
    const icon = w.god ? `#w-${w.id}-god` : `#w-${w.id}`;
    return `<div class="cx-card${w.god ? ' god' : ''}">` +
      `<div class="cx-top">` +
        `<span class="cx-ico"><svg class="wico"><use href="${icon}"/></svg></span>` +
        `<div class="cx-head"><div class="cx-big">${w.name}</div>` +
          `<div class="cx-sub">${w.god ? '神器 · ' : ''}${w.tag || ''}</div></div>` +
        `<div class="cx-chips"><span class="cx-chip ${reach}">${CODEX_REACH[reach]}</span>` +
          `<span class="cx-chip ${weight}">${CODEX_WEIGHT[weight]}</span>` +
          (w.god ? `<span class="cx-chip god">✦ 神器</span>` : '') + `</div>` +
      `</div>` +
      `<div class="cx-body">` +
        `<div class="cx-left">` +
          `<div class="cx-stats">${codexStats(w)}</div>` +
          `<div class="cx-radar-box">${codexRadar(w)}` +
            `<div class="cx-radar-cap">六边形战力图 · 六轴与上方数值条同口径</div></div>` +
        `</div>` +
        `<div class="cx-info">` +
          `<div class="cx-row"><em>攻击方式</em><div>${info.style || ''}</div></div>` +
          (info.pros ? `<div class="cx-row cx-detail pro"><em>优势</em><div>${info.pros}</div></div>` : '') +
          (info.cons ? `<div class="cx-row cx-detail con"><em>短板</em><div>${info.cons}</div></div>` : '') +
          (info.feature ? `<div class="cx-row"><em>特性</em><div>${info.feature}</div></div>` : '') +
          `<div class="cx-row"><em>技能</em><div>${codexSkills(w)}</div></div>` +
        `</div>` +
      `</div>` +
      `<div class="cx-foot">${codexFoot(w)}</div>` +
      `</div>`;
  }
  let codexTab = 'normal';
  let codexFrom = 'menu';
  let codexIdx = 0;
  function codexList() { return codexTab === 'gods' ? GODS_WEAPONS.filter(w => w.god) : WEAPONS; }

  // 一次只展示一张卡：上面一排武器按钮用来切换，下面就是这把武器的完整信息
  function renderCodexCard() {
    const list = codexList();
    const card = document.getElementById('codexCard');
    if (!card) return;
    codexIdx = Math.max(0, Math.min(list.length - 1, codexIdx));
    const w = list[codexIdx];
    card.innerHTML = w ? codexCard(w) : '';
    const pos = document.getElementById('codexPos');
    if (pos) pos.textContent = `${codexIdx + 1} / ${list.length}`;
    document.querySelectorAll('#codexPicks .cx-pick').forEach(b => {
      b.classList.toggle('on', Number(b.dataset.ci) === codexIdx);
    });
  }
  function renderCodex(tab) {
    if (tab && tab !== codexTab) { codexTab = tab; codexIdx = 0; }
    const list = codexList();
    const picks = document.getElementById('codexPicks');
    if (picks) {
      picks.innerHTML = list.map((w, i) =>
        `<button class="cx-pick${w.god ? ' god' : ''}" data-ci="${i}" title="${w.name}">` +
        `<svg class="wico"><use href="${w.god ? '#w-' + w.id + '-god' : '#w-' + w.id}"/></svg>` +
        `<span>${w.name}</span></button>`
      ).join('');
    }
    renderCodexCard();
    document.querySelectorAll('#codexScreen .cx-tab').forEach(b => {
      b.classList.toggle('on', b.dataset.codex === codexTab);
    });
    const tip = document.getElementById('codexTip');
    if (tip) {
      tip.textContent = codexTab === 'gods'
        ? '诸神模式里同一把武器还可以选它的普通形态（切到「普通武器」册查看）· 神器自带专属金色图标与特效，血量 300'
        : '通用连击：轻击连续出手最多三段，每段伤害 +20% · 数值直接读取武器表，调整后自动同步';
    }
  }
  function openCodex(from) {
    codexFrom = from || 'menu';
    // 从配置页进来时直接翻到对应分册：诸神模式看神器、其余看普通武器
    if (codexFrom === 'config') { codexTab = godMode() ? 'gods' : 'normal'; codexIdx = 0; }
    // 主菜单和配置页都能进图鉴，进来时把来源页先收起
    document.getElementById('menuScreen').classList.add('hidden');
    document.getElementById('configScreen').classList.add('hidden');
    document.getElementById('codexScreen').classList.remove('hidden');
    const back = document.getElementById('codexBackBtn');
    if (back) back.textContent = codexFrom === 'config' ? '← 返回武器配置' : '← 返回主菜单';
    renderCodex(codexTab || 'normal');
    if (typeof initAudio === 'function') initAudio();
  }
  function closeCodex() {
    document.getElementById('codexScreen').classList.add('hidden');
    if (codexFrom === 'config') {
      // 从配置页进来的只收起图鉴，配置页的状态（已选武器 / 阵容）原样保留
      document.getElementById('configScreen').classList.remove('hidden');
    } else {
      showMenu();
    }
  }

  // ---------- 地图 ----------
  // 地图改「配色 / 装饰 / 地面高度 / 地形」；地形包含多层平台与专属机关，
  // 机关对双方同等生效，AI 会绕开伤害区、跳上平台，因此不会变成单方面优势。
  // 地面高度限制在 574–602，保证底部武器栏与跳跃空间都不受挤压。
  // 平台高度以「台面距地面」给出：78 可一跳踩上，156 需借第一层或弹跳板上去。
  const platL = (x, dy, w) => [x, dy, w];
  const platR = (x, dy, w) => [WORLD_W - x - w, dy, w];
  const zoneL = (x, w) => [x, w];
  const zoneR = (x, w) => [WORLD_W - x - w, w];
  const MAPS = [
    {
      id: 'dojo', name: '道场', tag: '弹跳板', groundY: 588, deco: 'dojo', accent: '#b45309',
      sky: ['#f9f7f2', '#f1ebdf', '#e6dccb'], grid: 'rgba(120,100,70,.07)',
      ground: '#ded3bf', top: '#3b352b', detail: 'rgba(90,75,50,.22)',
      slab: ['#c2ab84', '#7d6647'],
      plat: [platL(620, 78, 220), platR(620, 78, 220), platL(700, 156, 220), platR(700, 156, 220)],
      zone: { type: 'spring', label: '木板阵', tip: '踩上弹跳木板会被弹到半空，可以借它上第二层平台', zones: [[960, 90]] },
    },
    {
      id: 'rooftop', name: '天台', tag: '楼间缺口', groundY: 574, deco: 'rooftop', accent: '#0891b2',
      sky: ['#f4f8fd', '#e6effa', '#dbe8f6'], grid: 'rgba(70,100,140,.08)',
      ground: '#cdd9e9', top: '#1e293b', detail: 'rgba(60,90,130,.25)',
      slab: ['#c4d0dd', '#7b8b9d'],
      plat: [platL(620, 86, 200), platR(620, 86, 200), platL(700, 172, 240), platR(700, 172, 240)],
      zone: { type: 'pit', label: '楼间缺口', tip: '楼板缺口会直接掉下去：坠落扣 14 血，并被送回缺口边缘', zones: [[960, 110]] },
    },
    {
      id: 'snow', name: '雪原', tag: '冰面', groundY: 596, deco: 'snow', accent: '#0284c7',
      sky: ['#fbfdff', '#eef6fb', '#e3eef7'], grid: 'rgba(80,120,150,.07)',
      ground: '#e7f1f7', top: '#1e293b', detail: 'rgba(80,120,150,.18)',
      slab: ['#dbe9f3', '#9cb2c2'],
      plat: [platL(620, 70, 200), platR(620, 70, 200)],
      zone: { type: 'ice', label: '冰面', tip: '冰面上起步和刹车都变慢，急停会滑出去，滑铲能滑得更远', zones: [[860, 280]] },
    },
    {
      id: 'forge', name: '熔炉', tag: '岩浆缝', groundY: 602, deco: 'forge', accent: '#dc2626',
      sky: ['#fff8f0', '#fdeee0', '#f8e0cb'], grid: 'rgba(150,90,50,.07)',
      ground: '#e6d0bb', top: '#3f2a1d', detail: 'rgba(150,90,50,.2)',
      slab: ['#c7b19c', '#7a6350'],
      plat: [[840, 78, 320]],
      zone: { type: 'lava', label: '岩浆缝', tip: '岩浆缝会持续灼烧：站在上面每秒掉近 10 血，跳过去或绕开', zones: [zoneL(700, 120), zoneR(700, 120)] },
    },
    {
      id: 'bamboo', name: '竹林', tag: '强风', groundY: 588, deco: 'bamboo', accent: '#16a34a',
      sky: ['#f8fbf5', '#ebf3e4', '#dcebd2'], grid: 'rgba(70,110,60,.07)',
      ground: '#d7e2cb', top: '#2f3a26', detail: 'rgba(70,110,60,.2)',
      slab: ['#c3cba9', '#7b8a62'],
      plat: [platL(620, 78, 200), platR(620, 78, 200), platL(700, 156, 200), platR(700, 156, 200)],
      zone: { type: 'wind', label: '强风', tip: '每隔 6 秒风向反转，会把双方一起吹偏，出招前要看风', zones: [] },
    },
    {
      id: 'neon', name: '霓虹', tag: '电地板', groundY: 578, deco: 'neon', accent: '#7c3aed',
      sky: ['#f8f5ff', '#efe9fb', '#e5dbf6'], grid: 'rgba(110,70,180,.07)',
      ground: '#dcd1ef', top: '#241c38', detail: 'rgba(110,70,180,.2)',
      slab: ['#cfc6e4', '#6f638c'],
      plat: [platL(620, 86, 200), platR(620, 86, 200), platL(700, 172, 240), platR(700, 172, 240)],
      zone: { type: 'shock', label: '电地板', tip: '电地板每 4.6 秒充能一次，最后 1.1 秒通电，站在上面会被电麻', zones: [[950, 100]] },
    },
    {
      // 超宽平地：只有草地和远山，没有平台也没有机关，纯粹比走位与追击
      id: 'field', name: '旷野', tag: '超宽平地', groundY: 596, deco: 'field', accent: '#65a30d',
      w: 3200, startX: 900,
      sky: ['#f9fdf5', '#eef8e6', '#dfefd1'], grid: 'rgba(110,150,80,.045)',
      ground: '#dbe8c8', top: '#46583a', detail: 'rgba(96,124,70,.16)',
      slab: ['#c6d5b2', '#728357'],
      plat: [], zone: null,
    },
  ];
  // 地图选择：>=0 为固定地图索引，<0 为每局随机（与武器随机共用 -1 语义）
  let mapIdx = 0;
  let activeMap = MAPS[0];
  function pickMap() {
    if (mapIdx < 0) return MAPS[Math.floor(Math.random() * MAPS.length)];
    return MAPS[clamp(mapIdx, 0, MAPS.length - 1)];
  }

  // ---------- 地形：多层平台与机关 ----------
  // plats：本局平台（世界坐标，y 是台面高度，单向——只能从上方落到台面上）
  // zones：本局机关区域（x 区间）；zoneType 为本局机关类型
  const plats = [];
  const zones = [];
  let zoneType = null;      // 'lava' | 'ice' | 'shock' | 'pit' | 'spring' | 'wind'
  let zoneT = 0;            // 机关周期计时（电地板充放电、岩浆脉动）
  let ambT = 4;             // 环境音间隔计时
  let windDir = 1, windT = 0;
  const SHOCK_CYCLE = 4.6, SHOCK_LIVE = 1.15;   // 电地板：4.6s 一轮，最后 1.15s 通电

  function buildTerrain() {
    plats.length = 0; zones.length = 0;
    const m = activeMap;
    for (const [x, dy, w] of (m.plat || [])) plats.push({ x, y: GROUND - dy, w, dy, hit: 0 });
    zoneType = m.zone ? m.zone.type : null;
    if (m.zone) for (const [x, w] of m.zone.zones) zones.push({ x, w, t: 0 });
    zoneT = 0; windDir = 1; windT = 0;
  }
  const inZone = (f, z) => f.x > z.x - 8 && f.x < z.x + z.w + 8;
  // 缺口：地面没有接住角色的那段（站在上方平台时不受影响）
  function inPit(x) {
    if (zoneType !== 'pit') return false;
    for (const z of zones) if (x > z.x + 4 && x < z.x + z.w - 4) return true;
    return false;
  }
  function shockPhase() { return zoneT % SHOCK_CYCLE; }
  function shockLive() { return shockPhase() > SHOCK_CYCLE - SHOCK_LIVE; }
  // 0→1：通电前的蓄能进度，用于画预警
  function shockCharge() { return clamp((shockPhase() - (SHOCK_CYCLE - SHOCK_LIVE - 1)) / 1, 0, 1); }
  // 某个落脚点是否危险：岩浆、缺口、正在（或马上）通电的电地板。冰面 / 木板 / 强风不算
  function hazardAt(x) {
    if (zoneType === 'pit') return inPit(x);
    if (zoneType === 'lava') return zones.some(z => x > z.x - 18 && x < z.x + z.w + 18);
    if (zoneType === 'shock') {
      if (!shockLive() && shockCharge() < .5) return false;
      return zones.some(z => x > z.x - 18 && x < z.x + z.w + 18);
    }
    return false;
  }
  // 角色脚下的落脚面（地面或平台），用于影子与相机
  function floorAt(x, y) {
    let best = GROUND;
    for (const p of plats) {
      if (x < p.x - 6 || x > p.x + p.w + 6) continue;
      if (p.y >= y - 1 && p.y < best) best = p.y;
    }
    return best;
  }

  // ---------- 姿态（骨骼角度，单位：度；0=向下，正=向前） ----------
  function P(o = {}) {
    return Object.assign({ lean: 0, head: 0, fa: 12, fb: 8, ba: -12, bb: -8, fl: 6, fk: 4, bl: -6, bk: 4, crouch: 0 }, o);
  }
  function blendPose(a, b, t) {
    const out = {};
    for (const k in a) out[k] = lerp(a[k], b[k], t);
    return out;
  }
  function idlePose(f) {
    // 血量越低呼吸越重：幅度、频率、驼背程度一起加，打残的对手一眼看得出来在喘
    const tired = 1 - clamp(f.hp / f.maxHp, 0, 1);
    const b = Math.sin(f.st * (2.6 + tired * 2.4) + f.breathPhase) * (1.8 + tired * 2.6);
    return P({
      lean: tired * 4, head: b * .35 + tired * 7,
      fa: 12 + b + tired * 6, fb: 8 + tired * 10, ba: -12 - b - tired * 4, bb: -8 - tired * 6,
      fl: 6, fk: 4, bl: -6, bk: 4, crouch: Math.abs(b) * .4 + tired * 5,
    });
  }
  function runPose(f) {
    // 相位取负：支撑腿着地时向后蹬地，摆动腿向前抬膝，避免“倒着走”
    const t = f.st * Math.abs(f.vx) * .042;
    const s = -Math.sin(t), c = Math.cos(t);
    return P({
      lean: 8, head: -3,
      fa: 12 - 34 * s, fb: 22 + 16 * Math.max(0, s),
      ba: -12 + 34 * s, bb: 22 + 16 * Math.max(0, -s),
      fl: 42 * s, fk: 12 - 72 * Math.max(0, s),
      bl: -42 * s, bk: 12 - 72 * Math.max(0, -s),
      crouch: 3 + 2 * Math.abs(c),
    });
  }
  const jumpPose = () => P({ lean: 6, head: -4, fa: -52, fb: 18, ba: -74, bb: 28, fl: 34, fk: 62, bl: -22, bk: 46, crouch: -3 });
  const fallPose = () => P({ lean: -5, head: 3, fa: 34, fb: 18, ba: -42, bb: 20, fl: 14, fk: 14, bl: -14, bk: 20, crouch: 0 });
  // 滑铲：头朝后、双脚朝前，身体贴地高速前滑
  const slidePose = () => P({ lean: -76, head: 6, fa: -70, fb: -20, ba: -88, bb: -16, fl: 82, fk: -20, bl: 84, bk: -40, crouch: 32 });
  const hitPose = f => {
    // 受击方向决定后仰方向：被从右打就向左倒，头偏向来拳侧
    const dir = f.hitDir || -1;
    const lean = (-24 - 8 * (f.hitstun > .25 ? 1 : 0)) * dir;
    return P({ lean, head: 20 * dir, fa: -58 * dir, fb: -26, ba: -72 * dir, bb: -22,
      fl: -22 * dir, fk: 26, bl: 20 * dir, bk: 14, crouch: 5 });
  };
  const deadPose = () => P({ lean: 84, head: 22, fa: 104, fb: 18, ba: 122, bb: 26, fl: 78, fk: 18, bl: -58, bk: 42, crouch: 34 });
  function attackPose(f) {
    const a = f.attack, w = a.weapon, t = a.t / a.dur;
    const wind = P(w.wind), strike = P(w.strike);
    if (a.type === 'heavy') { wind.lean *= 1.35; strike.lean *= 1.3; strike.fk *= 1.2; }
    const rest = P({ lean: f.grounded ? 2 : -3 });
    // 战斧跳劈：空中先把斧头抡到头顶，再整条手臂往下砸，斧刃始终朝下
    if (w.id === 'axe' && a.air) {
      const jw = P({ lean: -26, head: -12, fa: 178, fb: 20, ba: 142, bb: 30, fl: 30, fk: 44, bl: -32, bk: 52, crouch: -4 });
      const js = P({ lean: 36, head: 14, fa: 96, fb: -84, ba: 64, bb: -76, fl: 20, fk: 26, bl: -24, bk: 38, crouch: 6 });
      if (t < .3) return blendPose(rest, jw, ease(t / .3));
      if (t < .52) return blendPose(jw, js, ease((t - .3) / .22));
      const k = clamp((t - .52) / .48, 0, 1);
      return blendPose(js, rest, ease(k));
    }
    if (t < .26) return blendPose(rest, wind, ease(t / .26));
    if (t < .48) return blendPose(wind, strike, ease((t - .26) / .22));
    // 收招时略微过冲再回落，手臂有跟随之势而不是硬邦邦地弹回
    const k = clamp((t - .48) / .52, 0, 1);
    return blendPose(strike, rest, ease(k) + Math.sin(k * Math.PI) * .1);
  }
  function blockPose(f) {
    const braced = f.parryT > 0 ? -6 : 0;
    return P({ lean: -6 + braced, head: 4, fa: 62, fb: 118, ba: -18, bb: -96, fl: 12, fk: 14, bl: -14, bk: 12, crouch: 3 });
  }
  function skillPose(f) {
    const s = f.skillState;
    if (s.id === 'spear') return P({ lean: 31, head: -7, fa: 98, fb: 2, ba: -50, bb: -12, fl: 46, fk: 10, bl: -36, bk: 18 });
    if (s.id === 'spearCombo') {
      // 连环戳刺：前臂随每一刺快速伸缩
      const jab = Math.sin(s.t * 52) * 16;
      return P({ lean: 15, head: -3, fa: 92 + jab, fb: 4, ba: -38, bb: -12, fl: 16, fk: 8, bl: -14, bk: 12 });
    }
    if (s.id === 'godCombo') {
      // 诸神·连环戳刺：压得更低、刺得更频；第八刺换成整个人前压的上挑
      if (s.hits >= 8) {
        return P({ lean: 27, head: 6, fa: 106, fb: -20, ba: -46, bb: -14, fl: 28, fk: 10, bl: -22, bk: 16, crouch: 7 });
      }
      const jab = Math.sin(s.t * 66) * 19;
      return P({ lean: 20, head: -4, fa: 96 + jab, fb: 2, ba: -42, bb: -12, fl: 21, fk: 8, bl: -17, bk: 13, crouch: 6 });
    }
    if (s.id === 'fist') {
      const swing = Math.sin(s.t * 46) * 28;
      return P({ lean: 17, head: 2, fa: 86 + swing, fb: 6, ba: -42, bb: -10, fl: 8, fk: 12, bl: -12, bk: 10 });
    }
    if (s.id === 'gun') return P({ lean: 11, fa: 76, fb: 4, ba: 58, bb: 16, fl: -4, fk: 10, bl: 8, bk: 10 });
    if (s.id === 'godGunBarrage') {
      // 连射的枪身随后坐力轻颤
      const kick = Math.sin(s.t * 46) * 3.2;
      return P({ lean: 9 + kick, head: -2, fa: 79, fb: 1, ba: 57, bb: 17, fl: -6, fk: 10, bl: 9, bk: 10 });
    }
    if (s.id === 'godRush') {
      // 三段突刺：整个人压成一条向前的直线，枪尖平举；收招时直起来
      if (s.phase === 'end') {
        return P({ lean: 10, head: 2, fa: 78, fb: 2, ba: -30, bb: -20, fl: 18, fk: 12, bl: -16, bk: 12, crouch: 4 });
      }
      return P({ lean: 34, head: -6, fa: 96, fb: -2, ba: -52, bb: -18, fl: 44, fk: 8, bl: -40, bk: 16, crouch: 8 });
    }
    if (s.id === 'saberShock') return P({ lean: 13, fa: 84, fb: 8, ba: 70, bb: 12, fl: 10, fk: 10, bl: -10, bk: 10 });
    if (s.id === 'godShock') {
      // 神罚：起手收剑入腰，劈出时整个上身压向前、双臂前送
      if (s.t < .12) return P({ lean: -10, head: -4, fa: 54, fb: 22, ba: 66, bb: 30, fl: 8, fk: 10, bl: -8, bk: 10, crouch: 4 });
      return P({ lean: 24, head: 4, fa: 94, fb: 2, ba: 72, bb: 8, fl: 16, fk: 10, bl: -16, bk: 12, crouch: 6 });
    }
    if (s.id === 'godBladeStorm') {
      // 剑刃风暴：前半段上身在头顶与身前之间狂挥（每一剑拧一次），
      // 剑气放出后双臂前送、整个人压向前，跟着剑气一起把对手推出去
      if (s.wave) {
        return P({ lean: 27, head: 5, fa: 100, fb: 2, ba: 86, bb: 12, fl: 20, fk: 10, bl: -22, bk: 14, crouch: 8 });
      }
      const sw = Math.sin(s.t * 46);
      return P({
        lean: 12 + sw * 9, head: -2 + sw * 7,
        fa: 118 + sw * 62, fb: -16 + sw * 22, ba: -34 - sw * 28, bb: -14,
        fl: 16 - sw * 10, fk: 10, bl: -16 + sw * 9, bk: 14, crouch: 5,
      });
    }
    if (s.id === 'axeSlam') {
      // 前半段举斧蓄力（后仰、双臂过顶），后半段整个人压下去把斧刃劈到地面
      if (s.t < .5) {
        const k = clamp(s.t / .5, 0, 1);
        return P({ lean: -28 - 4 * Math.sin(k * Math.PI), head: -12, fa: 184, fb: 16, ba: 148, bb: 28, fl: 22, fk: 4, bl: -28, bk: 16, crouch: 2 });
      }
      const k = clamp((s.t - .5) / .62, 0, 1);
      return blendPose(
        P({ lean: 40, head: 16, fa: 90, fb: -66, ba: 56, bb: -58, fl: 12, fk: 18, bl: -26, bk: 32, crouch: 16 }),
        P({ lean: 22, fa: 72, fb: -42, ba: 34, bb: -32, fl: -4, fk: 14, bl: 12, bk: 18, crouch: 9 }),
        ease(k));
    }
    const st = P(f.weapon.strike); st.lean *= 1.15; st.fa *= 1.08; return st;
  }

  // ---------- 战斗实体 ----------
  class Fighter {
    constructor(x, color, name, isPlayer) {
      this.x = x; this.y = GROUND; this.vx = 0; this.vy = 0;
      this.facing = isPlayer ? 1 : -1;
      this.faceX = isPlayer ? 1 : -1;   // 渲染用朝向（-1..1 插值）：转身时先压扁再翻面
      this.ghosts = []; this.ghostT = 0; // 滑铲 / 高速击飞的残影
      this.spawnFlash = 0;               // 入场放大与闪光
      // 呼吸相位：让多个人物不要同拍呼吸
      this.breathPhase = Math.random() * Math.PI * 2;
      this.color = color; this.name = name; this.isPlayer = isPlayer;
      this.team = isPlayer ? 0 : 1;   // 0 = 我方，1 = 敌方（AI 队友创建后会被改成 0）
      this.slot = 0;                  // 同阵营内的序号，决定包围站位
      this.maxHp = 100; this.hp = 100; this.dmgMult = 1;
      // BOSS 专用：体型倍率只影响绘制与近战触及，碰撞半径跟着放大
      this.sizeMul = 1;        // 体型倍率（普通角色 1，BOSS 1.6）
      this.knockMult = 1;      // 受击退倍率：体型越大越站得住
      this.isBoss = false;     // 是否为本局首领
      this.weaponB = null;     // 副手武器：出手时与主手轮换
      this.enraged = false;    // 血量降到阈值后进入狂暴
      this.st = 0; this.state = 'idle'; this.grounded = true;
      this.pose = P(); this.weapon = WEAPONS[1];
      this.attack = null; this.buffer = 0; this.bufferType = 'light'; this.atkCooldown = 0;
      this.hitstun = 0; this.invuln = 0; this.flash = 0; this.hitDir = -1;
      // 硬直宽限期：玩家挨打后短时间内不再叠加硬直（多人围殴时的脱困保护）
      this.stunGraceT = 0;
      this.squash = 0; this.squashV = 0; this.wasGrounded = true;
      this.hitStreak = 0; this.hitStreakT = 0;
      this.comboStep = 0; this.comboTimer = 0;
      this.slideT = 0; this.slideCd = 0;
      this.slideHits = [];   // 本次滑铲已铲飞过的人：一次滑铲每人只吃一下
      this.juggleT = 0;      // 被铲飞后的滞空时间：这段时间里既不能动，下落也明显变慢
      this.hazT = 0;   // 机关触发节流（岩浆跳伤害 / 电地板放电 / 弹跳板）
      // 格挡 / 弹反：按住防御，按下瞬间有弹反窗口
      this.blocking = false; this.parryT = 0; this.blockCd = 0;
      this.parryBoostT = 0; this.blockFlash = 0; this.aiBlockT = 0;
      this.aiParryWin = .14;  // 延时弹反窗口长度（双光剑更长）
      this.saberPulseT = 0;   // 双光剑举剑时的轮转弹反节拍
      // 技能：每把武器独立充能，切换武器不会重置
      this.skillCd = {}; for (const w of WEAPONS) this.skillCd[w.id] = 0;
      this.skillState = null; this.skillFlash = 0; this.armorFlash = 0;
      // 双技能武器：每把武器独立抽取并锁定，切换武器不改变，仅在释放后重抽
      this.skillPick = {};
      for (const w of WEAPONS) if (w.skills) this.skillPick[w.id] = Math.random() < .5 ? w.skills[0].id : w.skills[1].id;
      this.dead = false; this.respawnT = 0;
      this.aiThink = 0; this.aiMode = 'approach'; this.aiSwitch = 8;
      this.aiReactCd = 0; this.aiZig = 0; this.aiZigSign = 1;
      // 双光剑：形态状态跟角色走（武器配置是共享对象，不能存形态）
      this.saberForm = 'dual'; this.saberHoldT = 0; this.saberHoldUsed = false;
      this.aiToggleCd = 1.2; this.saberToggleCd = 0;
      this.stepT = 0;       // 脚步节拍
      this.aiLadderT = 0;   // 爬平台的垂直起跳窗口：期间不横移
      this.aiJumpCd = 0;    // 地形起跳冷却：避免原地连续弹跳看起来像卡住
      this.aiDropDir = 0;   // 正在下平台：锁定下台方向，防止在台中间反复改向
      this.aiSide = 0;      // 多人时的包围侧：-1 从左边贴，+1 从右边贴
      this.aiGap = 0;       // 站位横向偏移，避免几个敌人叠在一条竖线上
      // 战术层：锁定目标、抓破绽、格挡反击、压制窗口
      this.aiTarget = null; // 当前锁定的作战目标
      this.aiTargetT = 0;   // 锁定剩余时间（到点才重选，避免两个等距目标来回切）
      this.whiffT = 0;      // 自己挥空后的破绽窗口，对手会趁机反打
      this.aiCounterT = 0;  // 格挡成功后的反击意图
      this.aiPressT = 0;    // 打中之后的压制窗口：趁势追击而不是随机停顿
      // 切换形态 / 单手攻击概率触发的短时弹反罩与麻痹计时
      this.saberGuardT = 0; this.stunT = 0;
      // 迎弹格挡：aiFaceLockT 期间保持面向来袭方向（不跟着锁定目标翻面），
      // aiParryT 是「等子弹飞到剑身前几帧再开弹反窗口」的倒计时
      this.aiFaceLockT = 0; this.aiParryT = 0;
      // 逃离伤害区时的短暂收招期：这期间不主动进攻，先走出去
      this.aiFleeT = 0;
      // 单局战报：总伤害 / 承受 / 击倒 / 出手命中 / 格挡弹反 / 连击（结算界面用）
      this.stats = {
        dmg: 0, taken: 0, kills: 0, swings: 0, hits: 0,
        blocks: 0, parries: 0, combo: 0, best: 0, comboT: 0,
        by: {},   // 逐武器累计伤害：中局可能换武器，结算里标「主用」
      };
      // 等离子炮动态效果：炮身余热、能量核心脉动相位、后坐力
      this.plasmaHeat = 0; this.plasmaPhase = 0; this.plasmaRecoil = 0;
      // 炮口握持角：待机抬平朝前，攻击/技能时顺着手臂（逐帧插值）
      this.plasmaAim = 1;
      // 光剑握持角：1=待机时剑刃固定斜朝前上，0=出招时顺着手臂挥出（逐帧插值）
      this.saberAim = 1;
    }
  }
  // 阵营：team 0 = 我方（玩家 + AI 队友），team 1 = 敌方。
  // 玩家不参战时 player 为 null，全场由 AI 对打（观战模式）
  let player = null;
  let allies = [];
  let enemies = [];
  let fighters = [];   // 双方全部角色，便于统一更新与绘制
  const ENEMY_COLORS = ['#d63830', '#ea580c', '#be123c', '#7c3aed'];
  const ALLY_COLORS = ['#2563eb', '#0e7490', '#6d28d9', '#0369a1'];
  const MIXED_ALLY_WEAPONS = [3, 6, 7, 2];   // 混合模式队友默认搭配：弓 / 双光剑 / 等离子炮 / 长枪
  const HOME_X = () => activeMap.startX || 520;
  // 我方队友站位：玩家身后依次排开，别和玩家叠在一起
  function allySpawnX(i) { return clamp(HOME_X() - 130 - i * 112, 120, WORLD_W - 120); }
  // 敌人出生点：普通场地从右侧错开入场；超宽地图改成「玩家右侧固定距离」，免得开局要走半张图
  function enemySpawnX(i) {
    if (WORLD_W > 2400) return clamp(HOME_X() + 640 + i * 150, 140, WORLD_W - 140);
    const spread = [520, 680, 380, 840];
    return WORLD_W - spread[i % spread.length];
  }
  // 混合对战（不锁武器）时敌人各自拿一把，避免四个人挤在一起用同一种兵器
  const MIXED_ENEMY_WEAPONS = [1, 2, 4, 5];

  const projectiles = [], particles = [], rings = [], floaters = [];
  // 诸神特效：贯穿斩击的月牙（世界空间）、地面焦痕（贴地）与神罚闪电
  const slashes = [], gouges = [], bolts = [];
  let score = 0, combo = 0, comboTimer = 0, wave = 1, bestCombo = 0;
  let hitstop = 0, hitstopCd = 0, shake = 0, gameState = 'menu', paused = false;
  // 神光闪：神铸武器打出关键一击时的全屏金色泛光（0~1，逐帧衰减）
  let godFlash = 0;
  // 局分：每局只结算一次胜方（玩家胜 +1 / 敌人胜 +1），跨局保留
  let playerWins = 0, enemyWins = 0;
  // 唯一结算标记 + 结算缓冲：防止重复计分，也用于局末状态机
  let roundResolved = false, roundWinner = null, roundEndT = 0;

  const MODES = {
    mixed:  { title: '混合对战', desc: '多武器自由混用 · 多局累计比分', fixedWeapon: false },
    normal: { title: '普通对战', desc: '双方各锁定一种武器 · 多局累计比分', fixedWeapon: true },
    // BOSS 战：玩家不锁武器（1-8 随时换），对面只有一个双持巨人，每局血量与伤害递进
    boss:   { title: 'BOSS 战', desc: '单挑双持首领 · 一场定胜负', fixedWeapon: true, boss: true },
    // 诸神模式：加强版普通对战——300 血、四件神器、反应与决策都更强的敌人
    gods:   { title: '诸神模式', desc: '四件神器与高血量 · 神域对决', fixedWeapon: true, gods: true },
  };
  let gameMode = 'mixed';
  // 训练场（按键测试）：真实战斗场景，但没有 AI 敌人，只放一个不会还手的靶子
  let training = false;
  // 普通对战配置的武器（索引），混合对战忽略；RANDOM_PICK 表示每局随机抽取一把
  const RANDOM_PICK = -1;
  let playerWeaponIdx = 1;
  // 逐人武器：每个位置独立配置（索引，RANDOM_PICK 为每局随机）
  const enemyWeaponIdx = [0, 0, 0, 0];
  const allyWeaponIdx = [3, 6, 7, 4];
  // 阵容：每侧固定 4 个位置，值为 'player'（玩家）/ 'ai'（AI）/ 'none'（空位）
  // 我方第 1 位可放玩家，其余位置只能放 AI 或留空；敌方 4 位全是 AI 或空位
  const allySlots = ['player', 'none', 'none', 'none'];
  const enemySlots = ['ai', 'none', 'none', 'none'];
  function countKind(slots, kind) { return slots.filter(k => k === kind).length; }
  function hasPlayer() { return allySlots.indexOf('player') >= 0; }
  function isRandomPick(idx) { return idx === RANDOM_PICK; }
  // 按配置取武器：随机配置每次调用都重抽，因此每局重建 Fighter 时自然换一把
  // 非法索引（越界 / undefined / NaN）一律回落到黑刃，避免 weapon 为 undefined 把更新循环打断
  function configuredWeapon(idx) {
    const pool = weaponPool();
    if (idx === RANDOM_PICK) return pool[Math.floor(Math.random() * pool.length)];
    const i = Math.round(Number(idx));
    if (!Number.isFinite(i) || i < 0 || i >= pool.length) return pool[1];
    return pool[i];
  }
  // 切模式时武器池长度会变（诸神 12 把 / 普通 9 把），越界的旧选择回落到默认武器，
  // 否则配置页会出现「没有任何一张卡是选中态」、实际却拿着别的武器的情况
  function normalizeWeaponPicks() {
    const n = weaponPool().length;
    const fix = (idx, def) => (idx === RANDOM_PICK ? idx : (Number.isFinite(idx) && idx >= 0 && idx < n ? Math.round(idx) : def));
    playerWeaponIdx = fix(playerWeaponIdx, 1);
    for (let i = 0; i < 4; i++) {
      allyWeaponIdx[i] = fix(allyWeaponIdx[i], 0);
      enemyWeaponIdx[i] = fix(enemyWeaponIdx[i], 0);
    }
  }

  // ---------- 阵营与选目标 ----------
  // 对手集合：所有不同阵营且存活的人；同阵营（玩家与队友之间）不互伤
  function foes(f) {
    const out = [];
    for (const t of fighters) if (t !== f && t.team !== f.team && !t.dead) out.push(t);
    return out;
  }
  function teamMembers(team) { return fighters.filter(f => f.team === team); }
  function aliveOf(team) { return fighters.filter(f => f.team === team && !f.dead); }
  function aliveEnemies() { return aliveOf(1); }
  function myTeam() { return player ? teamMembers(player.team) : teamMembers(0); }
  // 最近的对手：AI 选目标、玩家技能自动索敌都用它
  function nearestFoe(f, x = f.x, y = f.y) {
    let best = null, bd = Infinity;
    for (const t of foes(f)) {
      const d = Math.hypot(t.x - x, (t.y - y) * .9);
      if (d < bd) { bd = d; best = t; }
    }
    return best;
  }

  // ---------- BOSS 战 ----------
  // 双持组合：主副手各一把，出手时轮换，招式、弹道、伤害都各用各的
  const BOSS_KITS = [
    { name: '剑戟巨像', main: 'sword', off: 'spear', tint: '#a4161a' },
    { name: '弹幕暴君', main: 'gun', off: 'disc', tint: '#9a3412' },
    { name: '能量裁决者', main: 'plasma', off: 'saber', tint: '#6d28d9' },
    { name: '双刃屠夫', main: 'saber', off: 'sword', tint: '#0f766e' },
  ];
  function weaponById(id) { return WEAPONS.find(w => w.id === id) || WEAPONS[1]; }
  function spawnBoss() {
    const kit = BOSS_KITS[Math.floor(Math.random() * BOSS_KITS.length)];
    const b = new Fighter(enemySpawnX(0), kit.tint, kit.name, false);
    b.team = 1; b.slot = 0;
    b.isBoss = true;
    b.sizeMul = 1.6;        // 体型放大：骨骼、线宽、武器一起变大
    b.knockMult = .4;       // 推不动：轻武器打不出位移
    b.maxHp = 560; b.hp = 560;
    b.dmgMult = 1.12;
    b.weapon = weaponById(kit.main);
    b.weaponB = weaponById(kit.off);
    b.fixedWeapon = true;   // 不参与 AI 随机换武器，双持组合保持整局
    b.saberForm = 'single'; // 光剑只出单刃：另一只手还要握副手
    b.spawnFlash = .5;
    b.aiSide = -1; b.aiGap = 0; b.aiSwitch = 1e9;
    b.aiReactCd = .18; b.aiParryWin = .16;   // 反应更快、更爱压制
    enemies.push(b); fighters.push(b);
    floaters.push({
      x: b.x, y: b.y - 168, t: 0, dur: 2.4, big: true, color: '#b91c1c',
      text: `${b.name} · ${b.weapon.name} + ${b.weaponB.name}`,
    });
  }

  // 重置单局临时数据：双方实体、投射物、特效、连击、输入与结算标记
  // 保留累计局分、战斗积分、最高连击、模式与武器配置
  function resetRound() {
    // 每局开头确定场地：随机配置时每局重抽，地面高度随地图切换
    activeMap = pickMap();
    GROUND = activeMap.groundY;
    WORLD_W = activeMap.w || 2000;   // 大地图更宽，镜头与边界都跟着变
    buildTerrain();
    // 每边至少留一人：整侧都是空位时自动把第 1 位补成 AI，否则这局无法开打
    if (!training) {
      if (!allySlots.some(k => k !== 'none')) allySlots[0] = 'ai';
      if (!enemySlots.some(k => k === 'ai')) enemySlots[0] = 'ai';
    }
    const nE = training ? 0 : countKind(enemySlots, 'ai');
    // 训练场要能随手换武器：按混合对战的规则走，不锁武器
    const fixed = !training && MODES[gameMode].fixedWeapon;
    const randomNotes = [];

    fighters = [];
    player = null;
    allies = [];
    enemies = [];

    if (MODES[gameMode].boss) {
      // BOSS 战固定为「玩家单挑首领」：不读阵容配置，玩家默认拿长剑、可随时 1-8 换
      player = new Fighter(HOME_X(), '#16233a', '玩家', true);
      player.team = 0; player.slot = 0;
      if (fixed) {
        player.weapon = configuredWeapon(playerWeaponIdx);
        player.fixedWeapon = true;
        if (isRandomPick(playerWeaponIdx)) randomNotes.push(`你 ${player.weapon.name}`);
      }
      fighters.push(player);
      spawnBoss();
    } else {
    // 按位置逐个生成：位置号同时决定配色、包围站位和武器配置
    for (let i = 0; i < 4; i++) {
      const kind = allySlots[i];
      if (kind === 'none') continue;
      if (kind === 'player') {
        player = new Fighter(HOME_X(), '#16233a', '玩家', true);
        player.team = 0; player.slot = i;
        if (fixed) {
          player.weapon = configuredWeapon(playerWeaponIdx);
          player.fixedWeapon = true;
          if (isRandomPick(playerWeaponIdx)) randomNotes.push(`你 ${player.weapon.name}`);
        }
        fighters.push(player);
        continue;
      }
      const a = new Fighter(allySpawnX(i), ALLY_COLORS[i], `队友 ${i + 1}`, false);
      a.team = 0; a.slot = i;
      a.spawnFlash = .36 + i * .06;
      a.aiSide = i % 2 === 0 ? 1 : -1;
      a.aiGap = 30 + i * 20;
      if (fixed) {
        a.weapon = configuredWeapon(allyWeaponIdx[i]);
        a.fixedWeapon = true;
        if (isRandomPick(allyWeaponIdx[i])) randomNotes.push(`友${i + 1} ${a.weapon.name}`);
      } else {
        a.weapon = WEAPONS[MIXED_ALLY_WEAPONS[i % MIXED_ALLY_WEAPONS.length]];
      }
      allies.push(a); fighters.push(a);
    }

    for (let i = 0; i < 4; i++) {
      if (training || enemySlots[i] !== 'ai') continue;
      const e = new Fighter(enemySpawnX(i), ENEMY_COLORS[i], nE > 1 ? `敌人 ${i + 1}` : '敌人', false);
      e.team = 1; e.slot = i;
      e.spawnFlash = .45 + i * .06;
      e.aiSide = i % 2 === 0 ? -1 : 1;
      e.aiGap = 26 + i * 22;
      if (fixed) {
        e.weapon = configuredWeapon(enemyWeaponIdx[i]);
        e.fixedWeapon = true;
        if (isRandomPick(enemyWeaponIdx[i])) randomNotes.push(`敌${i + 1} ${e.weapon.name}`);
      } else {
        // 混合对战：各敌人错开手持，避免四把同款
        e.weapon = WEAPONS[MIXED_ENEMY_WEAPONS[i % MIXED_ENEMY_WEAPONS.length]];
      }
      enemies.push(e); fighters.push(e);
    }
    }

    // 训练场：放一个不会还手的靶子，血量打空就回满，专门用来试按键、连招和武器手感
    if (training) {
      const d = new Fighter(enemySpawnX(0), '#b91c1c', '靶子', false);
      d.team = 1; d.slot = 0; d.isDummy = true;
      d.weapon = WEAPONS[0];
      d.knockMult = .3;            // 靶子比较沉，不会被一下打飞
      d.maxHp = 600; d.hp = 600;
      d.spawnFlash = .45;
      d.homeX = d.x;
      enemies.push(d); fighters.push(d);
    }

    snapCamera();
    projectiles.length = particles.length = rings.length = floaters.length = 0;
    slashes.length = gouges.length = bolts.length = 0;
    // 多人入场：非玩家角色脚下留一圈冲击波，配合从 0.55 倍放大到原尺寸
    for (const f of fighters) {
      if (f.isPlayer) continue;
      rings.push({ x: f.x, y: f.y - 56, t: 0, dur: .5, heavy: true });
      dust(f.x, f.y, 7, '#cbd5e1');
    }
    // 诸神模式：双方血量统一拉到 300（把对拼拉长成来回拉扯），
    // 神铸长枪已在 configuredWeapon 里发到手上，这里再把 AI 的神经反射调快一档
    if (godMode()) {
      for (const f of fighters) {
        f.maxHp = 300; f.hp = 300;
        f.godAI = !f.isPlayer && !f.isDummy;
        if (f.godAI) {
          f.aiReactCd = .12; f.aiParryWin = .2; f.aiThink = .05;
          f.aiTargetT = 2.6;
        }
        f.armorFlash = Math.max(f.armorFlash, .8);
        rings.push({ x: f.x, y: f.y - 58, t: 0, dur: .8, rgb: '251,191,36', radius: 92, spokes: 8, ringSpokes: true });
      }
    }
    combo = 0; comboTimer = 0;
    hitstop = 0; shake = 0; paused = false;
    godFlash = 0;
    roundResolved = false; roundWinner = null; roundEndT = 0;
    if (randomNotes.length) {
      const cx = enemies.length ? (HOME_X() + enemies[0].x) / 2 : HOME_X();
      floaters.push({ x: cx, y: 172, t: 0, dur: 2, text: `随机武器 · ${randomNotes.join('  ')}`, color: '#1e293b', big: true });
    }
    // 随机地图：开局提示本局抽到的场地（固定地图不再提示，避免每局重复刷屏）
    if (mapIdx < 0) {
      floaters.push({ x: HOME_X(), y: 208, t: 0, dur: 1.8, text: `地图 · ${activeMap.name}`, color: '#475569' });
    }
    clearPressed();
  }

  // 新比赛：清空累计局分与战斗积分后开始第一局
  function resetGame() {
    playerWins = 0; enemyWins = 0; score = 0; bestCombo = 0; wave = 1;
    resetRound();
  }

  // ---------- 输入处理 ----------
  // 同一角色同一时间只允许一个飞盘 / 一把投掷中的光剑在空中
  function hasDiscInFlight(f) {
    return projectiles.some(p => p.owner === f && (p.type === 'disc' || p.type === 'discSkill'));
  }
  function saberInFlight(f) {
    return projectiles.some(p => p.owner === f && p.type === 'saberThrow');
  }

  function requestAttack(f, type) {
    if (f.dead || f.hitstun > 0 || f.stunT > 0 || f.slideT > 0 || f.skillState || f.blocking) return;
    if (f.weapon.id === 'disc' && hasDiscInFlight(f)) return;
    if (f.weapon.id === 'saber' && saberInFlight(f)) return;
    if (f.attack) { f.buffer = .3; f.bufferType = type; return; }
    if (f.atkCooldown > 0) { f.buffer = .3; f.bufferType = type; return; }
    // BOSS 双持：每次出手前把主副手对调，这一刀 / 这一枪就换另一把武器。
    // 招式姿势、弹道、伤害都跟着 a.weapon 走，所以左右手真的各用各的打法
    if (f.isBoss && f.weaponB) { const tmp = f.weapon; f.weapon = f.weaponB; f.weaponB = tmp; }
    const w = f.weapon;
    const st = weaponStats(f, w);
    // 战斧跳劈：空中轻击改为「快速下坠 + 向下劈砍」，伤害与击退都更高
    const airChop = !f.grounded && w.id === 'axe' && type !== 'heavy';
    const step = type === 'light' && f.comboTimer > 0 ? Math.min(3, f.comboStep + 1) : 1;
    const dur = st.speed * (type === 'heavy' ? 1.6 : 1) * (1 - (step - 1) * .05) * (f.enraged ? .78 : 1) * (airChop ? .84 : 1);
    f.attack = {
      type, step, weapon: w, t: 0, dur,
      air: airChop,
      // 每次出手独立掷一次：25% 概率直接破除对手格挡
      guardBreak: w.id === 'axe' && Math.random() < .25,
      dmg: st.damage * (type === 'heavy' ? 1.7 : 1) * (1 + (step - 1) * .2) * f.dmgMult * (f.enraged ? 1.12 : 1) * (airChop ? 1.5 : 1),
      // 近战触及随体型放大，长手长脚配长兵器才不会「刀到了却没打中」
      range: st.range * (type === 'heavy' ? 1.15 : 1) * (w.type === 'melee' ? f.sizeMul : 1),
      knock: st.knock * (type === 'heavy' ? 1.35 : .68) * (airChop ? 1.4 : 1),
      hit: false, spawned: false,
    };
    if (airChop) {
      // 跳劈起手先在半空把斧头举起来，真正的加速下坠交给 updateAttack 在挥砍那一刻触发
      f.vx = f.facing * Math.max(Math.abs(f.vx) * .4, 190);
      f.squash = Math.min(f.squash, -.12);
      f.squashV = 0;
    }

    // 单手形态：每次出手有概率附带短时弹反罩，挥剑即可弹反来招
    // 诸神·双光剑：出手附带的弹反概率从 45% 抬到 80%
    if (w.id === 'saber' && saberFormOf(f) === 'single' && Math.random() < (w.parryChance || .45)) {
      f.parryT = Math.max(f.parryT, w.god ? .2 : .14);
      f.saberGuardT = Math.max(f.saberGuardT, w.god ? .32 : .26);
      f.blockFlash = Math.max(f.blockFlash, .3);
      sparks(f.x + f.facing * 60, f.y - 62, f.facing, 5, '#67e8f9');
    }
    f.comboStep = step; f.comboTimer = .95;
    f.atkCooldown = dur + .05;
    // AI 用等离子炮时多留一点喘息：范围爆炸的压制力本来就高，连发会让对手没有反击窗口
    if (w.id === 'plasma' && !f.isPlayer) f.atkCooldown += .3;
    f.state = 'attack';
    f.stats.swings++;
    SFX.swing(w.type);
  }
  function switchWeapon(f, idx) {
    const w = poolWeapon(idx);
    if (f.dead || idx < 0 || idx >= WEAPONS.length || !w || f.weapon === w) return;
    f.weapon = w; f.attack = null; f.buffer = 0; f.atkCooldown = Math.max(f.atkCooldown, .16);
    f.saberHoldT = 0; f.saberHoldUsed = false;
    if (f.isPlayer) SFX.swap();
  }

  // 双光剑切换形态：击退并震开近身敌人，切换瞬间自带弹反窗口
  function toggleSaberForm(f) {
    // BOSS 拿光剑时锁单刃：另一只手还要握副手武器，不能变成三把刀
    if (f.isBoss) return false;
    if (f.dead || f.hitstun > 0 || f.stunT > 0 || f.weapon.id !== 'saber' || f.saberToggleCd > 0) return false;
    f.saberForm = saberFormOf(f) === 'dual' ? 'single' : 'dual';
    f.saberToggleCd = .9;
    f.attack = null; f.buffer = 0;
    f.atkCooldown = Math.max(f.atkCooldown, .2);
    // 切换是原地转剑，弹反判定更宽松且不分正面背面
    f.parryT = Math.max(f.parryT, .22);
    f.saberGuardT = Math.max(f.saberGuardT, .34);
    f.blockFlash = Math.max(f.blockFlash, .5);
    const cx = f.x + f.facing * 42, cy = f.y - 62;
    rings.push({ x: cx, y: cy, t: 0, dur: .34, heavy: true });
    sparks(cx, cy, f.facing, 14, '#67e8f9');
    sparks(cx, cy, -f.facing, 8, '#a5f3fc');
    shake = Math.max(shake, 6);
    SFX.swing('saber');
    // 击退范围内敌人（正反面都算，属于身周冲击波；多敌人时逐个判定）
    for (const t of foes(f)) {
      if (Math.abs(t.x - f.x) < 132 && Math.abs(t.y - f.y) < 118) {
        dealHit(f, t, 6 * f.dmgMult, 420, false, t.x, t.y - 58, true);
      }
    }
    if (f.isPlayer) {
      floaters.push({ x: f.x, y: f.y - 140, t: 0, dur: .9, text: SABER_FORMS[saberFormOf(f)].name + '形态', color: '#0e7490', big: true });
    }
    return true;
  }

  // ---------- 武器技能（每把武器独立充能） ----------
  function skillReady(f, w = f.weapon) { return (f.skillCd[w.id] || 0) <= 0; }
  // 释放后只重抽该武器自己的技能，其他武器锁定结果不变
  function rerollSkill(f, w) {
    if (w.skills) f.skillPick[w.id] = Math.random() < .5 ? w.skills[0].id : w.skills[1].id;
  }
  // 技能霸体韧性：出手期间的护体值，受击时扣减，削到 0 才破招
  // 标定原则：重击（单发 25~36 伤）一发即破，轻击（8~15 伤）要连打两三下；
  // 出招越慢、越近身的技能越抗打，远程速射类脆一些。
  const SKILL_POISE = {
    fist: 24,        // 0.78s 六连拳，慢所以最韧
    spearCombo: 26,  // 0.72s 连环戳刺
    godCombo: 34,    // 0.84s 诸神八连刺，最后一击最值钱，不能被轻击随手打断
    spear: 22,
    gun: 20,         // 0.58s 速射，远程，脆一点
    godGunBarrage: 26, // 1.06s 诸神穿甲弹幕：时间长，韧性略高
    discMulti: 20,
    saberShock: 20,
    godShock: 28,    // 0.62s 神罚：抬手就是全屏闪电，不能被轻击随手打断
    godBladeStorm: 52, // 2s 剑刃风暴：前半连斩后半放剑气，一整套大招，最难打断
    plasmaBurst: 20,
    axeSlam: 34,     // 1.1s 蓄力劈地，最慢也最抗打断
    godRush: 48,     // 诸神三段冲刺：全程霸体，只有吃满韧性才可能被拍下来
  };
  function skillCharge(f, w = f.weapon) {
    const cd = f.skillCd[w.id] || 0;
    return clamp(1 - cd / w.skill.cd, 0, 1);
  }
  function useSkill(f) {
    if (f.dead || f.hitstun > 0 || f.slideT > 0 || f.skillState || f.blocking) return false;
    const w = f.weapon;
    if (w.id === 'disc' && hasDiscInFlight(f)) return false;
    if (w.id === 'saber' && saberInFlight(f)) return false;
    if (!skillReady(f, w)) return false;
    f.skillCd[w.id] = w.skill.cd;
    f.skillFlash = .6;
    f.stats.swings++;   // 战报：技能算一次出手
    f.attack = null; f.buffer = 0;
    f.atkCooldown = Math.max(f.atkCooldown, .18);
    const shownSkill = w.skills ? (w.skills.find(x => x.id === f.skillPick[w.id]) || w.skills[0]).name : w.skill.name;
    if (f.isPlayer) floaters.push({ x: f.x, y: f.y - 132, t: 0, dur: .9, text: shownSkill, color: '#0f172a' });
    rings.push({ x: f.x + f.facing * 30, y: f.y - 62, t: 0, dur: .3, heavy: true });
    switch (w.id) {
      case 'fist': // 0.78 秒内 6 记快拳
        f.skillState = { id: 'fist', t: 0, dur: .78, tick: 0, hits: 0 };
        SFX.swap();
        break;
      case 'sword': {
        if (w.god) {
          // 诸神·剑刃风暴：前半段 0.9 秒原地极速连斩，后半段放出一道持续推进的巨型剑气
          f.skillState = { id: 'godBladeStorm', t: 0, dur: 2.0, tick: 0, swings: 0, wave: false };
          // 站定施法：整段剑刃风暴都在原地完成，脚下不往前挪
          f.vx = 0;
          rings.push({ x: f.x + f.facing * 26, y: f.y - 62, t: 0, dur: .4, rgb: '251,191,36', radius: 104, spokes: 10, ringSpokes: true });
          rings.push({ x: f.x + f.facing * 26, y: f.y - 62, t: 0, dur: .26, rgb: '255,251,235', radius: 58, spokes: 7, ringSpokes: true });
          for (let i = 0; i < 12; i++) {
            particles.push({
              x: f.x + f.facing * rand(0, 30), y: f.y - rand(20, 116),
              vx: f.facing * rand(-160, 320), vy: rand(-260, 40),
              life: rand(.2, .42), max: .42, color: i % 3 ? '#fbbf24' : '#fde68a',
              size: rand(1.4, 3), g: 320, streak: true,
            });
          }
          shake = Math.max(shake, 8);
          SFX.swing('sword');
          break;
        }
        // 远程穿透剑气
        const y = f.y - 66;
        projectiles.push({
          x: f.x + f.facing * 44, y, vx: f.facing * 1050, vy: 0, gravity: 0,
          dmg: 30 * f.dmgMult, knock: 300, heavy: true,
          owner: f, type: 'wave', life: 1.1, color: '#cbd5e1', skill: true, burst: true,
        });
        dust(f.x + f.facing * 48, y, 10, '#e2e8f0');
        shake = Math.max(shake, 5); SFX.swing('sword');
        break;
      }
      case 'spear': { // 使用充能满时已抽取并锁定的技能，释放后重新抽取
        const combo = f.skillPick.spear === 'combo';
        if (w.god) {
          // 诸神·长枪两招分开：突进穿刺 = 三段贯穿冲刺；连环戳刺 = 八连刺（末击僵直）
          if (combo) {
            f.skillState = { id: 'godCombo', t: 0, dur: .84, tick: 0, hits: 0 };
            f.vx = f.facing * 240;
            f.grounded = true; f.vy = 0;
            // 起手：枪尖收在身侧、金光往枪尖汇，给对手一个「要连刺了」的读招信号
            rings.push({ x: f.x + f.facing * 34, y: f.y - 62, t: 0, dur: .34, rgb: '251,191,36', radius: 72, spokes: 8, ringSpokes: true });
            for (let i = 0; i < 12; i++) {
              const side = i % 2 ? 1 : -1;
              particles.push({
                x: f.x + f.facing * rand(20, 96) + side * rand(0, 26), y: f.y - rand(28, 104),
                vx: -f.facing * rand(180, 520), vy: rand(-120, 90),
                life: rand(.18, .38), max: .38, color: i % 3 ? '#fbbf24' : '#fde68a',
                size: rand(1.4, 2.8), g: 260, streak: true,
              });
            }
            shake = Math.max(shake, 5);
            SFX.swing('spear');
          } else {
            // 诸神·长枪：立刻向前贯穿冲刺，撞到地图边缘折返，一共三段
            f.skillState = {
              id: 'godRush', t: 0, dur: 9, pass: 0, dir: f.facing,
              hitSet: [], y: f.y, prevX: f.x, phase: 'dash', endT: 0,
            };
            f.grounded = true; f.vy = 0;
            f.vx = f.facing * 1900;
            shake = Math.max(shake, 9);
            // 起手：身后炸一圈金色气浪，给对手一个「要冲了」的读招信号
            rings.push({ x: f.x - f.facing * 10, y: f.y - 52, t: 0, dur: .42, rgb: '251,191,36', radius: 98, spokes: 10, ringSpokes: true });
            for (let i = 0; i < 14; i++) {
              particles.push({
                x: f.x - f.facing * rand(0, 22), y: f.y - rand(10, 110),
                vx: -f.facing * rand(150, 640), vy: rand(-200, 120),
                life: rand(.2, .45), max: .45, color: i % 3 ? '#fbbf24' : '#f59e0b',
                size: rand(1.5, 3.2), g: 380, streak: true,
              });
            }
            SFX.slide();
          }
          rerollSkill(f, w);
          break;
        }
        f.skillState = combo
          ? { id: 'spearCombo', t: 0, dur: .72, tick: 0, hits: 0 }
          : { id: 'spear', t: 0, dur: .42, hit: false };
        if (!combo) f.vx = f.facing * 1050;
        rerollSkill(f, w);
        SFX.slide();
        break;
      }
      case 'bow': { // 箭雨 / 传送箭（充能时已抽取并锁定）
        const y = f.y - 66;
        if (f.skillPick.bow === 'teleport') {
          projectiles.push({
            x: f.x + f.facing * 44, y, vx: f.facing * 1250, vy: -20, gravity: 150,
            dmg: 24 * f.dmgMult, knock: 200, heavy: true,
            owner: f, type: 'teleArrow', life: 1.2, color: '#a855f7', skill: true,
            facing: f.facing, teleport: true,
          });
        } else {
          for (let i = -2; i <= 2; i++) {
            projectiles.push({
              x: f.x + f.facing * 40, y, vx: f.facing * 980, vy: -12 + i * 58,
              gravity: 150, dmg: 11 * f.dmgMult, knock: 150, heavy: false,
              owner: f, type: 'bow', life: 1.5, color: '#c2410c', skill: true, burst: true,
            });
          }
        }
        rerollSkill(f, w);
        SFX.swing('bow');
        break;
      }
      case 'gun':
        if (w.god) {
          // 诸神·穿甲弹幕：起手一圈气浪把正面敌人推到远处，接着七发穿甲弹 + 一发榴弹
          f.skillState = { id: 'godGunBarrage', t: 0, dur: 1.06, tick: 0, shots: 0, grenade: false };
          const bx = f.x + f.facing * 74, by = f.y - 62;
          rings.push({ x: bx, y: by, t: 0, dur: .48, rgb: '251,191,36', radius: 154, spokes: 12, ringSpokes: true });
          rings.push({ x: bx, y: by, t: 0, dur: .3, rgb: '254,243,199', radius: 84, spokes: 7, ringSpokes: true });
          for (const t of foes(f)) {
            const fwd = (t.x - f.x) * f.facing;
            if (fwd > -44 && fwd < 390 && Math.abs(t.y - f.y) < 142) {
              // 推开：无视格挡，伤害很低但击退极强，顺便把对手挑离地面
              dealHit(f, t, 8 * f.dmgMult, 980, false, t.x, t.y - 58, true, true);
              t.vy = Math.min(t.vy, -260);
              t.grounded = false;
            }
          }
          sparks(bx, by, f.facing, 18, '#fbbf24');
          dust(f.x + f.facing * 40, f.y, 12, '#e7d8bf');
          shake = Math.max(shake, 13);
          hitstop = Math.max(hitstop, .04);
          SFX.boom();
          break;
        }
        // 0.58 秒内 8 发速射
        f.skillState = { id: 'gun', t: 0, dur: .58, tick: 0, shots: 0 };
        break;
      case 'disc': { // 回旋风暴 / 多重投掷（充能时已抽取并锁定）
        if (f.skillPick.disc === 'multi') {
          f.skillState = { id: 'discMulti', t: 0, dur: .5, tick: 0, throws: 0 };
        } else {
          spawnDisc(f, null, true);
        }
        rerollSkill(f, w);
        break;
      }
      case 'saber': { // 电击 / 投掷双光剑（充能时已抽取并锁定）
        if (f.skillPick.saber === 'throw') {
          spawnSaberThrow(f);
        } else if (w.god) {
          // 诸神·双光剑 → 神罚：向前劈出一道贯穿全场的金色闪电
          f.skillState = { id: 'godShock', t: 0, dur: .62, hit: false };
          rings.push({ x: f.x + f.facing * 40, y: f.y - 62, t: 0, dur: .34, rgb: '251,191,36', radius: 88, spokes: 9, ringSpokes: true });
          sparks(f.x + f.facing * 54, f.y - 62, f.facing, 12, '#fde68a');
          shake = Math.max(shake, 6);
        } else {
          f.skillState = { id: 'saberShock', t: 0, dur: .45, hit: false, arcs: 0 };
        }
        rerollSkill(f, w);
        break;
      }
      case 'plasma': // 连发：0.72 秒内连续射出三颗能量弹
        f.skillState = { id: 'plasmaBurst', t: 0, dur: .72, tick: .06, shots: 0 };
        break;
      case 'axe': // 开山巨劈：举斧蓄力 0.5 秒，随后劈地 + 贴地冲击波
        f.skillState = { id: 'axeSlam', t: 0, dur: 1.12, slam: false };
        f.vx *= .25;
        SFX.swap();
        break;
    }
    // 技能霸体：出手期间挨打不会被打散，韧性削光才破招（越慢的技能越抗打）
    if (f.skillState) {
      f.skillState.poise = SKILL_POISE[f.skillState.id] || 22;
      // 诸神三段冲刺：全程真霸体——不扣韧性、不吃硬直，弹反和麻痹也断不了
      if (f.skillState.id === 'godRush') f.skillState.noBreak = true;
    }
    return true;
  }
  function updateSkill(f, dt) {
    const s = f.skillState;
    if (!s) return;
    s.t += dt;
    if (s.id === 'fist') {
      f.vx = lerp(f.vx, f.facing * 150, 1 - Math.exp(-dt * 12));
      while (s.hits < 6 && s.t >= s.tick) {
        s.tick += .125; s.hits++;
        let hit = false;
        for (const t of foes(f)) {
          const fwd = (t.x - f.x) * f.facing;
          if (fwd > -12 && fwd < 88 && Math.abs(f.y - t.y) < 100) {
            dealHit(f, t, 7 * f.dmgMult, 110, false, t.x, t.y - 60);
            hit = true;
          }
        }
        if (!hit) sparks(f.x + f.facing * 56, f.y - 64, f.facing, 3, '#cbd5e1');
        SFX.swing('fist');
      }
    } else if (s.id === 'spear') {
      if (!s.hit) {
        for (const t of foes(f)) {
          const fwd = (t.x - f.x) * f.facing;
          if (fwd > -24 && fwd < 112 && Math.abs(f.y - t.y) < 110) {
            s.hit = true;
            dealHit(f, t, 30 * f.dmgMult, 430, true, t.x, t.y - 58);
          }
        }
      }
      if (f.grounded) dust(f.x, f.y, 2, '#cbd5e1');
    } else if (s.id === 'spearCombo') {
      // 连环戳刺：持续前移，每 0.12s 戳一次，可多次命中
      f.vx = lerp(f.vx, f.facing * 320, 1 - Math.exp(-dt * 14));
      while (s.hits < 6 && s.t >= s.tick) {
        s.tick += .12; s.hits++;
        let hit = false;
        for (const t of foes(f)) {
          const fwd = (t.x - f.x) * f.facing;
          if (fwd > -18 && fwd < 138 && Math.abs(f.y - t.y) < 108) {
            // burst：刺击间隔 0.12s 小于受击无敌帧，不标 burst 会被自己的无敌帧吃掉，六连刺只剩第一下
            dealHit(f, t, 12 * f.dmgMult, 90, false, t.x, t.y - 58, true);
            hit = true;
          }
        }
        if (!hit) sparks(f.x + f.facing * 72, f.y - 62, f.facing, 3, '#b45309');
        SFX.swing('spear');
      }
      if (f.grounded) dust(f.x, f.y, 1, '#cbd5e1');
    } else if (s.id === 'godBladeStorm') {
      // 诸神·剑刃风暴 · 前半：0.9 秒内十二连斩（每 0.072s 一剑，剑气略微越斩越远）
      // 站桩连斩：直接锁死横向速度。handlePlayerInput 在 updateSkill 之前跑，
      // 只做 lerp 的话按住方向键仍会一点点往前蹭，所以这里硬置于 0
      const MAXSW = 12;
      if (s.swings < MAXSW) {
        f.vx = 0;
        while (s.swings < MAXSW && s.t >= s.tick) {
          s.tick += .072; s.swings++;
          const reach = 160 + s.swings * 6;
          let hit = false;
          for (const t of foes(f)) {
            const fwd = (t.x - f.x) * f.facing;
            if (fwd > -36 && fwd < reach && Math.abs(t.y - f.y) < 142) {
              // 每一剑都标 burst：否则第二剑起会被上一剑留下的无敌帧吃掉
              dealHit(f, t, 10 * f.dmgMult, 130, false, t.x, t.y - 58, true);
              hit = true;
              if (!perfLow) {
                slashes.push({
                  x: t.x, y: t.y - 58, dir: s.swings % 2 ? f.facing : -f.facing,
                  t: 0, dur: .16, r: 58 + s.swings * 2,
                });
                if (s.swings % 3 === 0) {
                  rings.push({ x: t.x, y: t.y - 58, t: 0, dur: .18, rgb: '253,230,138', radius: 34, spokes: 5, ringSpokes: true });
                }
              }
            }
          }
          if (!hit) sparks(f.x + f.facing * 96, f.y - 62, f.facing, 3, '#fde68a');
          // 狂挥的刀光：左右交替的暖金扇面，眼睛能数出「剑在一直挥」
          if (!perfLow) {
            f.slashFan = {
              a1: s.swings % 2 ? .62 : .06,
              span: rad(58),
              rIn: 30, rOut: 116 + Math.min(28, s.swings * 2),
              heavy: s.swings === MAXSW,
              god: true, t: .2, max: .2,
            };
            for (let i = 0; i < 3; i++) {
              particles.push({
                x: f.x + f.facing * rand(56, 128), y: f.y - rand(30, 96),
                vx: f.facing * rand(220, 620), vy: rand(-120, 40),
                life: rand(.12, .26), max: .26, color: i ? '#fbbf24' : '#fde68a',
                size: rand(1.2, 2.4), g: 160, streak: true,
              });
            }
          }
          shake = Math.max(shake, s.swings === MAXSW ? 8 : 3);
          SFX.swing('sword');
        }
      }
      // 后半：0.9 秒时放出巨型剑气，之后进入收招（剑气自己会继续往前推）
      if (!s.wave && s.t >= .9) {
        s.wave = true;
        spawnGodBladeWave(f);
        // 人不动：剑气自己轰出去，施法者站在原地收剑
        f.vx = 0;
        shake = Math.max(shake, 16);
        hitstop = Math.max(hitstop, .07);
        godFlash = Math.max(godFlash, .3);
      }
      // 收招段同样焊在原地
      if (s.t >= .9) f.vx = 0;
    } else if (s.id === 'godCombo') {
      // 诸神·连环戳刺：八连刺，比普通版更快（0.095s 一刺）、更远；
      // 前七刺只压制，第八刺上挑击退并让对方僵直 1.5 秒
      const MAX = 8;
      // 前冲只用来「贴上去」：一旦最近的敌人已经进了枪尖距离就刹住，
      // 否则人会一路冲过目标，第 7、8 刺反而朝身后扎空
      let near = Infinity;
      for (const t of foes(f)) {
        const fwd = (t.x - f.x) * f.facing;
        if (fwd > -140) near = Math.min(near, Math.abs(fwd));
      }
      const push = s.hits >= MAX ? 20 : (near < 76 ? 0 : 360);
      f.vx = lerp(f.vx, f.facing * push, 1 - Math.exp(-dt * 15));
      while (s.hits < MAX && s.t >= s.tick) {
        s.tick += .088; s.hits++;
        const fin = s.hits >= MAX;
        let hit = false;
        for (const t of foes(f)) {
          const fwd = (t.x - f.x) * f.facing;
          if (fwd > -76 && fwd < (fin ? 220 : 190) && Math.abs(t.y - f.y) < 126) {
            const hp0 = t.hp;
            // 八连刺同样要标 burst，否则后七刺会被第一刺留下的无敌帧吞掉；
            // 前七刺只轻推（70），否则人会被推着跑出射程，最后一击反而打空
            dealHit(f, t, (fin ? 60 : 19) * f.dmgMult, (fin ? 900 : 70) * (t.knockMult || 1),
              fin, t.x, t.y - 58, true, fin);
            hit = true;
            // 每一刺在命中点炸一小圈金色气浪：八连刺打起来像一路钉进去的铆钉
            if (!perfLow && (s.hits % 2 === 0 || fin)) {
              rings.push({ x: t.x, y: t.y - 58, t: 0, dur: .18, rgb: '253,230,138', radius: fin ? 92 : 30, spokes: 5, ringSpokes: true });
            }
            if (!perfLow) slashes.push({ x: t.x, y: t.y - 58, dir: f.facing, t: 0, dur: fin ? .46 : .16, r: fin ? 124 : 62 });
            if (fin && !t.dead && t.hp < hp0) {
              // 末击专属：挑飞 + 1.5 秒僵直（突进穿刺没有这个效果）
              paralyze(t, 1.5);
              t.vx = f.facing * 620 * (t.knockMult || 1);
              t.vy = Math.min(t.vy, -440 * (t.knockMult || 1));
              t.grounded = false;
              godPierceFx(t.x, t.y - 58, f.facing, true);
              // 末刺加一层反向月牙与三重金环：八连刺的收尾要明显比前七下重
              if (!perfLow) {
                slashes.push({ x: t.x, y: t.y - 58, dir: -f.facing, t: 0, dur: .34, r: 92 });
                rings.push({ x: t.x, y: t.y - 58, t: 0, dur: .46, rgb: '251,191,36', radius: 138, spokes: 12, ringSpokes: true });
                rings.push({ x: t.x, y: t.y - 58, t: 0, dur: .3, rgb: '255,251,235', radius: 68, spokes: 8, ringSpokes: true });
                particles.push({ x: t.x, y: t.y - 58, vx: 0, vy: 0, life: .26, max: .26, color: '#fde68a', size: 44, g: 0, glow: true });
                for (let i = 0; i < 10; i++) {
                  const a = rand(-1.5, 1.5), sp = rand(240, 760);
                  particles.push({
                    x: t.x, y: t.y - 58, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 120,
                    life: rand(.22, .5), max: .5, color: i % 3 ? '#fbbf24' : '#fffbeb',
                    size: rand(1.6, 3.4), g: 420, streak: true,
                  });
                }
              }
              godFlash = Math.max(godFlash, .3);
              hitstop = Math.max(hitstop, .09);
              shake = Math.max(shake, 14);
            }
          }
        }
        if (!hit) sparks(f.x + f.facing * 78, f.y - 62, f.facing, 3, '#b45309');
        // 枪尖金色枪芒：每一刺都甩出一道细光，全程压着金色调
        if (!perfLow) {
          for (let i = 0; i < (fin ? 6 : 3); i++) {
            particles.push({
              x: f.x + f.facing * rand(78, 128), y: f.y - rand(48, 78),
              vx: f.facing * rand(240, 720), vy: rand(-90, 60),
              life: rand(.12, .26), max: .26, color: i % 2 ? '#fbbf24' : '#fde68a',
              size: rand(1.2, 2.4), g: 120, streak: true,
            });
          }
        }
        SFX.swing('spear');
      }
      if (f.grounded) dust(f.x, f.y, 1, '#fde68a');
    } else if (s.id === 'gun') {
      while (s.shots < 8 && s.t >= s.tick) {
        s.tick += .07; s.shots++;
        const w = f.weapon;
        projectiles.push({
          x: f.x + f.facing * 42, y: f.y - 62 + rand(-3, 3),
          vx: f.facing * w.projSpeed, vy: rand(-32, 32), gravity: 0,
          dmg: 7 * f.dmgMult, knock: 80, heavy: false,
          owner: f, type: 'gun', life: 1.4, color: '#475569', skill: true, burst: true,
        });
        shake = Math.max(shake, 3); SFX.swing('gun');
      }
    } else if (s.id === 'godGunBarrage') {
      // 诸神·穿甲弹幕：七发贯穿 + 一发榴弹
      while (s.shots < 7 && s.t >= s.tick) {
        s.tick += .07; s.shots++;
        projectiles.push({
          x: f.x + f.facing * 42, y: f.y - 62 + rand(-3, 3),
          vx: f.facing * 1750, vy: 0, gravity: 0,
          dmg: 14 * f.dmgMult, knock: 170, heavy: true,
          owner: f, type: 'apRound', life: 1.2, color: '#f59e0b',
          pierce: true, guardBreak: true, hitSet: [], burst: true, skill: true,
        });
        sparks(f.x + f.facing * 48, f.y - 62, f.facing, 6, '#fde68a');
        rings.push({ x: f.x + f.facing * 50, y: f.y - 62, t: 0, dur: .16, rgb: '253,230,138', radius: 28, spokes: 5, ringSpokes: true });
        shake = Math.max(shake, 5); SFX.swing('gun');
      }
      if (!s.grenade && s.t >= .6) {
        s.grenade = true;
        projectiles.push({
          x: f.x + f.facing * 46, y: f.y - 74, vx: f.facing * 1000, vy: -300, gravity: 1100,
          dmg: 72 * f.dmgMult, knock: 720, heavy: true, owner: f, type: 'grenade',
          life: 2.4, color: '#f97316', burst: true, guardBreak: true, spin: 0,
          originX: f.x, dir: f.facing, fuze: false,
        });
        sparks(f.x + f.facing * 50, f.y - 68, f.facing, 8, '#fdba74');
        shake = Math.max(shake, 7);
        SFX.swing('gun');
      }
    } else if (s.id === 'discMulti') {
      // 连续投出三个普通飞盘，间隔 .14s；每个都独立去程/回程与二次命中
      while (s.throws < 3 && s.t >= s.tick) {
        s.tick += .14; s.throws++;
        spawnDisc(f, { dmg: f.weapon.damage, knock: f.weapon.knock, range: f.weapon.range }, false);
      }
    } else if (s.id === 'saberShock') {
      // 电击：前方电弧，命中造成伤害并麻痹 2 秒
      while (s.arcs < 3 && s.t >= .06 + s.arcs * .1) {
        s.arcs++;
        sparks(f.x + f.facing * 92, f.y - 62, f.facing, 7, '#a5f3fc');
        SFX.swing('saber');
        shake = Math.max(shake, 4);
      }
      if (!s.hit && s.t >= .1) {
        s.hit = true;
        for (const t of foes(f)) {
          const fwd = (t.x - f.x) * f.facing;
          if (fwd > -34 && fwd < 158 && Math.abs(t.y - f.y) < 118) {
            const hp0 = t.hp;
            dealHit(f, t, 14 * f.dmgMult, 140, false, t.x, t.y - 58, true);
            if (t.hp < hp0 && !t.dead) paralyze(t, 1.2);
          }
        }
      }
    } else if (s.id === 'godShock') {
      // 神罚：向前劈出一道极长的金色闪电，命中即重创 + 麻痹 2.5 秒
      f.vx = lerp(f.vx, 0, 1 - Math.exp(-dt * 12));
      if (s.t < .1 && Math.random() < .6) {
        sparks(f.x + f.facing * 60, f.y - 62, f.facing, 2, '#fde68a');
      }
      if (!s.hit && s.t >= .12) {
        s.hit = true;
        const reach = 660;
        spawnDivineBolt(f, reach);
        for (const t of foes(f)) {
          const fwd = (t.x - f.x) * f.facing;
          if (fwd > -26 && fwd < reach && Math.abs(t.y - f.y) < 150) {
            // 无视格挡的审判：挡不住，只能力竭扛伤
            dealHit(f, t, 76 * f.dmgMult, 520, true, t.x, t.y - 58, true, true);
            if (!t.dead) {
              paralyze(t, 2.5);
              slashes.push({ x: t.x, y: t.y - 58, dir: f.facing, t: 0, dur: .42, r: 118 });
              godPierceFx(t.x, t.y - 58, f.facing, true);
              // 天罚：头顶再落一道垂直雷，横向主干 + 纵向落雷在命中点交叉
              divineSkyBolt(t.x, t.y - 390, t.y - 34);
              rings.push({ x: t.x, y: t.y - 58, t: 0, dur: .5, rgb: '251,191,36', radius: 128, spokes: 10, ringSpokes: true });
            }
          }
        }
        hitstop = Math.max(hitstop, .11);
        shake = Math.max(shake, 22);
        godFlash = Math.max(godFlash, .42);
        SFX.boom();
      }
    } else if (s.id === 'plasmaBurst') {
        // 连发：三颗能量弹，轻微纵向散布，可分别爆炸叠加
        while (s.shots < 3 && s.t >= s.tick) {
          s.tick += .2; s.shots++;
          spawnPlasma(f, {
            dmg: 20 * f.dmgMult, knock: 250, skill: true, life: 1.02,
            speed: 780, vy: (s.shots - 2) * 30, explodeR: 98,
          });
        }
      } else if (s.id === 'axeSlam') {
      // 蓄力 0.5 秒：站定举斧，斧刃聚光，气流与碎石往斧头汇
      if (s.t < .5) {
        f.vx = lerp(f.vx, 0, 1 - Math.exp(-dt * 16));
        if (Math.random() < dt * 42) {
          const ang = rand(-Math.PI, Math.PI), r = rand(26, 54);
          const ax = f.x + f.facing * 24, ay = f.y - 120;
          particles.push({
            x: ax + Math.cos(ang) * r, y: ay + Math.sin(ang) * r * .72,
            vx: -Math.cos(ang) * r * 3.2, vy: -Math.sin(ang) * r * 2.6 - 24,
            life: .22, max: .22, color: Math.random() < .5 ? '#fbbf24' : '#fde68a',
            size: rand(1.4, 3.2), g: 0,
          });
        }
      }
      if (!s.slam && s.t >= .5) {
        s.slam = true;
        const hx = f.x + f.facing * 78, hy = f.y - 6;
        rings.push({ x: hx, y: hy, t: 0, dur: .52, heavy: true });
        sparks(hx, hy, f.facing, 28, '#fbbf24');
        sparks(hx, hy, -f.facing, 12, '#fde68a');
        dust(hx, f.y, 22, '#d6c3a1');
        shake = Math.max(shake, 20);
        hitstop = Math.max(hitstop, .08);
        SFX.boom();
        // 近身直击：破防 + 眩晕
        for (const t of foes(f)) {
          const fwd = (t.x - f.x) * f.facing;
          if (fwd > -46 && fwd < 176 && Math.abs(t.y - f.y) < 150) {
            const hp0 = t.hp;
            dealHit(f, t, 46 * f.dmgMult, 620, true, t.x, t.y - 56, true, true);
            if (t.hp < hp0 && !t.dead) paralyze(t, 1.2);
          }
        }
        // 贴地地裂波：沿地面向前推进，命中即破防眩晕
        projectiles.push({
          x: hx, y: f.y - 4, vx: f.facing * 700, vy: 0, gravity: 0,
          dmg: 32 * f.dmgMult, knock: 480, heavy: true,
          owner: f, type: 'axeWave', life: 1.05, color: '#f59e0b',
          skill: true, burst: true, stun: 1.1, hitSet: [],
        });
      }
      } else if (s.id === 'godRush') {
        updateGodRush(f, s, dt);
        return;
      }
    if (s.t >= s.dur) f.skillState = null;
  }

  // ---------- 诸神·长枪：三段贯穿冲刺 ----------
  // 贴地直线冲刺到地图边缘 → 折返 → 再冲，一共三段。整条路线上的敌人都会被枪尖贯穿，
  // 同一段内每人只吃一次；终段命中额外破防、强击退（僵直 1.5 秒属于连环戳刺的末击）。
  const GOD_RUSH_PASSES = 3;
  function updateGodRush(f, s, dt) {
    s.t += dt;
    // 收招：三段跑完在原地收枪，留出可以被反打的硬直
    if (s.phase === 'end') {
      f.vx = lerp(f.vx, 0, 1 - Math.exp(-dt * 12));
      s.endT -= dt;
      if (s.endT <= 0) { f.skillState = null; f.vx *= .3; }
      return;
    }
    // 锁住起手那一帧的脚底高度：跨过缺口、路过平台都不会掉下去
    f.y = s.y; f.vy = 0; f.grounded = true;
    f.facing = s.dir;
    // 三段逐段加速：起手就已经很快，第三段接近 2400px/s，整条路线一眨眼就扫完
    const spd = 1980 + s.pass * 220;
    f.vx = s.dir * spd;
    f.squash = Math.min(f.squash, -.1);

    // 贯穿判定：用「上一帧 → 这一帧」的扫掠区间，单帧位移三十多像素也不会穿人
    const x0 = s.prevX === undefined ? f.x : s.prevX;
    const lo = Math.min(x0, f.x) - 44, hi = Math.max(x0, f.x) + 44;
    const last = s.pass >= GOD_RUSH_PASSES - 1;
    for (const t of foes(f)) {
      if (s.hitSet.indexOf(t) >= 0) continue;
      const pad = (t.sizeMul - 1) * 34;
      if (t.x + 24 + pad < lo || t.x - 24 - pad > hi) continue;
      if (Math.abs(t.y - f.y) > 124 + pad) continue;
      s.hitSet.push(t);
      const hp0 = t.hp;
      dealHit(f, t, (last ? 68 : 42) * f.dmgMult, (last ? 1040 : 380) * (t.knockMult || 1),
        true, t.x, t.y - 58, true, last);
      godPierceFx(t.x, t.y - 58, s.dir, last);
      if (last && !t.dead && t.hp < hp0) {
        // 终段：把对手撞得横飞出去。僵直 1.5 秒是「连环戳刺」末击的专属效果，
        // 突进穿刺只负责位移、打散阵型和破防，不抢另一招的控制权
        t.vx = s.dir * 1080 * (t.knockMult || 1);
        t.vy = Math.min(t.vy, -520 * (t.knockMult || 1));
        t.grounded = false;
        t.hitstun = Math.max(t.hitstun, .7);
        floaters.push({ x: t.x, y: t.y - 150, t: 0, dur: 1, text: '贯穿', color: '#b45309', big: true });
        slashes.push({ x: t.x, y: t.y - 58, dir: s.dir, t: 0, dur: .5, r: 132 });
        hitstop = Math.max(hitstop, .1);
        shake = Math.max(shake, 16);
      }
    }
    s.prevX = f.x;

    // 拖尾：每帧补两道速度线 + 地面焦痕，三段跑下来整条路都是金色
    if (!perfLow) {
      for (let i = 0; i < 2; i++) {
        particles.push({
          x: f.x - s.dir * rand(0, 46), y: f.y - rand(14, 96),
          vx: -s.dir * rand(260, 680), vy: rand(-26, 26),
          life: .3, max: .3, color: i ? '#fde68a' : '#fbbf24',
          size: rand(1.5, 3.1), g: 0, streak: true,
        });
      }
      if (Math.random() < .55) {
        particles.push({
          x: f.x - s.dir * rand(10, 70), y: f.y - rand(4, 24),
          vx: -s.dir * rand(80, 260), vy: rand(-70, -10),
          life: rand(.2, .4), max: .4, color: '#f59e0b',
          size: rand(2, 4.2), g: 240,
        });
      }
      // 零星几团贴着人身的柔光：把「一条金线」补成「一团带光的冲刺」
      if (Math.random() < .3) {
        particles.push({
          x: f.x - s.dir * rand(10, 96), y: f.y - rand(34, 92),
          vx: -s.dir * 120, vy: 0, life: .2, max: .2, color: '#fde68a',
          size: rand(9, 15), g: 0, glow: true,
        });
      }
    }
    gouges.push({ x1: x0, x2: f.x, y: f.y - 1, t: 0, dur: .85, w: 3.6 });
    if (gouges.length > 150) gouges.shift();

    // 撞到边界：折返继续冲刺；第三段撞边就是收招
    const edgeL = 62, edgeR = WORLD_W - 62;
    if ((s.dir > 0 && f.x >= edgeR) || (s.dir < 0 && f.x <= edgeL)) {
      f.x = clamp(f.x, edgeL, edgeR);
      s.pass++;
      if (s.pass >= GOD_RUSH_PASSES) {
        s.phase = 'end'; s.endT = .28;
        godRushBounce(f, s, true);
      } else {
        s.dir *= -1; s.hitSet.length = 0; s.prevX = f.x;
        godRushBounce(f, s, false);
      }
    }
  }
  // 撞边 / 收招的爆发：金环 + 光针 + 地面尘，屏幕也跟着抖一下
  function godRushBounce(f, s, finish) {
    const y = f.y - 58;
    rings.push({ x: f.x, y, t: 0, dur: .62, rgb: '245,158,11', radius: finish ? 190 : 150, spokes: 10, ringSpokes: true });
    rings.push({ x: f.x, y, t: 0, dur: .38, rgb: '253,230,138', radius: 88, spokes: 8, ringSpokes: true });
    for (let i = 0; i < 28; i++) {
      particles.push({
        x: f.x, y: f.y - rand(0, 120),
        vx: -s.dir * rand(140, 760), vy: rand(-340, 140),
        life: rand(.25, .62), max: .62, color: i % 3 ? '#f59e0b' : '#fbbf24',
        size: rand(1.6, 3.4), g: 520, streak: true,
      });
    }
    particles.push({ x: f.x, y, vx: 0, vy: 0, life: .3, max: .3, color: '#f59e0b', size: 58, g: 0, glow: true });
    dust(f.x, f.y, 16, '#fde68a');
    shake = Math.max(shake, finish ? 20 : 17);
    hitstop = Math.max(hitstop, finish ? .08 : .045);
    godFlash = Math.max(godFlash, finish ? .34 : .18);
    SFX.boom();
    if (finish) {
      floaters.push({ x: f.x, y: f.y - 196, t: 0, dur: 1.3, text: '诸神 · 破军', color: '#b45309', big: true });
    } else {
      floaters.push({ x: f.x, y: f.y - 186, t: 0, dur: .85, text: s.pass === 1 ? '第二段' : '终段', color: '#92400e', big: true });
    }
  }
  // 贯通的命中瞬间：一道竖直月牙 + 放射光针 + 中心辉光
  function godPierceFx(x, y, dir, last) {
    slashes.push({ x, y, dir, t: 0, dur: last ? .42 : .3, r: last ? 104 : 76 });
    const n = last ? 16 : 10;
    for (let i = 0; i < n; i++) {
      const a = rand(-1.4, 1.4), sp = rand(280, 820);
      particles.push({
        x, y, vx: Math.cos(a) * sp * dir, vy: Math.sin(a) * sp * .9 - 90,
        life: rand(.2, .5), max: .5, color: i % 3 ? '#fbbf24' : '#f59e0b',
        size: rand(1.4, 3.2), g: 420, streak: true,
      });
    }
    particles.push({ x, y, vx: 0, vy: 0, life: .22, max: .22, color: '#f59e0b', size: last ? 40 : 26, g: 0, glow: true });
  }

  // ---------- 诸神·长剑：飞剑被动 ----------
  // 每次造成伤害（普攻、技能、飞剑自己的伤害都算）有 30% 概率在目标头顶唤出一把飞剑贯下，
  // 伤害不高但带 0.3 秒僵直，可以打断对手的起手。飞剑的伤害还能再次触发飞剑，
  // 于是会有「一剑引一剑」的连环；用链深 + 同屏数量两个上限收住强度与开销。
  const GOD_SWORD_MAX_CHAIN = 4;
  const GOD_SWORD_MAX_ALIVE = 10;
  function maybeSummonGodSword(attacker, target, chain) {
    if (!attacker || !target || target.dead || target.hp <= 0) return;
    const w = attacker.weapon;
    if (!w || !w.swordRain) return;
    if (chain >= GOD_SWORD_MAX_CHAIN) return;
    if (Math.random() >= w.swordRain) return;
    if (projectiles.filter(p => p.type === 'godSword').length >= GOD_SWORD_MAX_ALIVE) return;
    const sx = clamp(target.x + rand(-64, 64), 26, WORLD_W - 26);
    const sy = target.y - rand(330, 420);
    // 带一点提前量：目标正在被击退时，剑落点会跟着往前压
    const tx = clamp(target.x + (target.vx || 0) * .08, 26, WORLD_W - 26);
    const ty = target.y - 58;
    const ang = Math.atan2(ty - sy, tx - sx);
    const spd = 1600 + chain * 150;
    projectiles.push({
      x: sx, y: sy, vx: Math.cos(ang) * spd, vy: Math.sin(ang) * spd, gravity: 0,
      dmg: 24 * attacker.dmgMult, knock: 220, heavy: false,
      owner: attacker, type: 'godSword', life: 1.05, color: '#fbbf24',
      burst: true, chain: chain + 1, spd, tgt: target, tx, ty,
    });
    // 召出的瞬间：天上一小圈金色裂隙 + 一束朝下的光，提示「有东西要落下来了」
    if (!perfLow) {
      rings.push({ x: sx, y: sy, t: 0, dur: .26, rgb: '253,230,138', radius: 44, spokes: 7, ringSpokes: true });
      particles.push({ x: sx, y: sy, vx: 0, vy: 0, life: .18, max: .18, color: '#fde68a', size: 30, g: 0, glow: true });
      for (let i = 0; i < 7; i++) {
        particles.push({
          x: sx + rand(-16, 16), y: sy + rand(-26, 26),
          vx: rand(-60, 60), vy: rand(120, 320),
          life: rand(.16, .3), max: .3, color: i % 2 ? '#fbbf24' : '#fffbeb',
          size: rand(1.2, 2.4), g: 420, streak: true,
        });
      }
    }
  }

  // ---------- 诸神·长剑：剑刃风暴的巨型剑气 ----------
  // 剑气不是「飞过去就消失」的弹体，而是一整道向前推进的光墙：
  // 被罩住的敌人每 0.13 秒挨一次伤害，并被持续推着走，直到剑气自己散掉。
  function spawnGodBladeWave(f) {
    const y = f.y - 62;
    projectiles.push({
      x: f.x + f.facing * 54, y, vx: f.facing * 980, vy: 0, gravity: 0,
      dmg: 10 * f.dmgMult, knock: 780, heavy: false,
      owner: f, type: 'godSwordWave', life: 1.25, color: '#fbbf24',
      tick: 0, dir: f.facing, burst: true,
    });
    rings.push({ x: f.x + f.facing * 54, y, t: 0, dur: .5, rgb: '251,191,36', radius: 170, spokes: 12, ringSpokes: true });
    rings.push({ x: f.x + f.facing * 54, y, t: 0, dur: .3, rgb: '255,251,235', radius: 92, spokes: 9, ringSpokes: true });
    for (let i = 0; i < 22; i++) {
      particles.push({
        x: f.x + f.facing * rand(10, 70), y: f.y - rand(10, 120),
        vx: f.facing * rand(320, 980), vy: rand(-220, 120),
        life: rand(.22, .5), max: .5, color: i % 3 ? '#fbbf24' : '#fffbeb',
        size: rand(1.6, 3.4), g: 260, streak: true,
      });
    }
    particles.push({ x: f.x + f.facing * 54, y, vx: 0, vy: 0, life: .3, max: .3, color: '#f59e0b', size: 62, g: 0, glow: true });
    dust(f.x + f.facing * 40, f.y, 18, '#fde68a');
    SFX.boom();
  }

  // ---------- 诸神·双光剑：神罚 ----------
  // 一条横贯前方的主干闪电 + 若干分叉。折线在生成时定死，寿命内只做淡出，
  // 避免每帧重算抖动导致「电在闪」的廉价感（真正的脉动靠外辉光的透明度）。
  function spawnDivineBolt(f, reach) {
    const y0 = f.y - 62;
    const x0 = f.x + f.facing * 26;
    const mk = (xa, ya, xb, yb, jag) => {
      const steps = Math.max(6, Math.round(Math.abs(xb - xa) / 32));
      const pts = [];
      for (let i = 0; i <= steps; i++) {
        const k = i / steps;
        const end = i === 0 || i === steps;
        pts.push([
          xa + (xb - xa) * k + (end ? 0 : rand(-1, 1) * jag),
          ya + (yb - ya) * k + (end ? 0 : rand(-1, 1) * jag),
        ]);
      }
      return pts;
    };
    bolts.push({ pts: mk(x0, y0, x0 + f.facing * reach, y0, 13), t: 0, dur: .56, w: 10 });
    const branches = 5 + Math.floor(Math.random() * 3);
    for (let i = 0; i < branches; i++) {
      const bx = x0 + f.facing * rand(70, reach * .94);
      const by = y0 + rand(-48, 48);
      bolts.push({
        pts: mk(bx, by, bx + f.facing * rand(34, 150), by + rand(-96, 96), 9),
        t: 0, dur: .46, w: 3.6, branch: true,
      });
    }
    if (bolts.length > 40) bolts.splice(0, bolts.length - 40);
    for (let i = 0; i < 36; i++) {
      particles.push({
        x: x0 + f.facing * rand(0, reach), y: y0 + rand(-46, 46),
        vx: f.facing * rand(40, 330), vy: rand(-190, 190),
        life: rand(.18, .45), max: .45, color: i % 3 ? '#fbbf24' : '#fef3c7',
        size: rand(1.4, 3), g: 60, streak: true,
      });
    }
    // 落点的地裂：一道贴着地面的焦痕
    gouges.push({ x1: x0, x2: x0 + f.facing * reach, y: f.y - 1, t: 0, dur: .7, w: 2.8 });
    particles.push({ x: x0, y: y0, vx: 0, vy: 0, life: .3, max: .3, color: '#fbbf24', size: 54, g: 0, glow: true });
  }

  // 神罚的「天罚」落雷：在被打中的人头顶垂直劈下一道，和横向主干交叉成十字
  function divineSkyBolt(x, yTop, yBot) {
    const steps = 12, pts = [];
    for (let i = 0; i <= steps; i++) {
      const k = i / steps, end = i === 0 || i === steps;
      pts.push([x + (end ? 0 : rand(-1, 1) * 17), yTop + (yBot - yTop) * k + (end ? 0 : rand(-1, 1) * 7)]);
    }
    bolts.push({ pts, t: 0, dur: .44, w: 6 });
    rings.push({ x, y: yBot + 22, t: 0, dur: .4, rgb: '253,230,138', radius: 78, spokes: 9, ringSpokes: true });
    sparks(x, yBot + 20, 1, 8, '#fde68a');
    sparks(x, yBot + 20, -1, 8, '#fbbf24');
    particles.push({ x, y: yBot - 6, vx: 0, vy: 0, life: .26, max: .26, color: '#fffbeb', size: 46, g: 0, glow: true });
  }

  function handlePlayerInput(f, dt) {
    // 局末阶段不再接受操作，避免结算期间继续攻击/移动
    if (gameState !== 'playing') return;
    // 双光剑：长按攻击键切换形态（短按仍是普通攻击），一次长按只切换一次
    if (f.weapon.id === 'saber' && f.hitstun <= 0 && f.stunT <= 0) {
      if (keys['j']) {
        f.saberHoldT += dt;
        if (f.saberHoldT >= .34 && !f.saberHoldUsed) {
          f.saberHoldUsed = true;
          toggleSaberForm(f);
        }
      } else {
        f.saberHoldT = 0; f.saberHoldUsed = false;
      }
    } else {
      f.saberHoldT = 0; f.saberHoldUsed = false;
    }
    // 格挡：按住 F / Shift，按下瞬间开启弹反窗口。
    // 双光剑双刃轮转，按下时的窗口明显更长（.14 -> .26），举着剑也会周期性再刷出短窗口，
    // 不必卡死在按下那一帧才有机会拨开来招
    const saberDual = f.weapon.id === 'saber' && saberFormOf(f) === 'dual';
    const godSaberGuard = f.weapon.god && f.weapon.id === 'saber';
    const guardWin = f.weapon.id === 'saber' ? (saberDual ? .26 : .18) + (godSaberGuard ? .08 : 0) : .14;
    if ((consume('f') || consume('shift')) && f.blockCd <= 0 && f.hitstun <= 0 && f.slideT <= 0 && !f.attack && !f.skillState) {
      f.parryT = guardWin;
      f.saberPulseT = saberDual ? .5 : 0;
      if (saberDual) f.blockFlash = Math.max(f.blockFlash, .24);
    }
    f.blocking = !!(keys['f'] || keys['shift']) && f.blockCd <= 0 && f.hitstun <= 0 && f.slideT <= 0 && !f.attack && !f.skillState;
    // 双光剑：持续举剑时每 0.62s 刷一次 0.12s 的弹反窗口（双刃轮转的节拍）
    if (f.blocking && saberDual) {
      f.saberPulseT = Math.max(0, f.saberPulseT - dt);
      if (f.parryT <= 0 && f.saberPulseT <= 0) {
        // 诸神版弹反窗口更宽、轮转更快：持续举剑时约一半时间都开着弹反
        f.parryT = godSaberGuard ? .18 : .14;
        f.saberPulseT = godSaberGuard ? .38 : .5;
        f.blockFlash = Math.max(f.blockFlash, .2);
      }
    } else if (!f.blocking) {
      f.saberPulseT = 0;
    }
    // 普通对战锁定武器：数字键无效（仍消耗按键避免残留）
    for (let i = 0; i < WEAPONS.length; i++) {
      const c = consume(String(i + 1));
      if (c && !f.fixedWeapon) switchWeapon(f, i);
    }
    if (consume('j')) requestAttack(f, 'light');
    if (consume('k')) requestAttack(f, 'heavy');
    if (consume('l')) useSkill(f);

    if ((consume('w') || consume('arrowup') || consume(' ')) && f.grounded && f.slideT <= 0 && f.hitstun <= 0) {
      f.vy = -545; f.grounded = false; SFX.jump(); dust(f.x, f.y, 8, '#94a3b8');
    }
    if ((consume('s') || consume('arrowdown')) && f.grounded && f.slideCd <= 0 && !f.attack && f.hitstun <= 0) {
      f.slideT = .5; f.slideCd = 1.3; f.vx = f.facing * 940; f.slideHits = [];
      f.pose = slidePose(); // 立刻摆出头朝后的姿态，不留过渡帧
      SFX.slide(); dust(f.x, f.y, 14, '#cbd5e1');
    }
    if (f.blocking) {
      // 格挡时原地不动，但可以左右转身：正面判定看朝向，
      // 不许转身的话对手绕到背后就只能白挨（多人包夹时尤其致命）
      const turn = (keys['d'] || keys['arrowright'] ? 1 : 0) - (keys['a'] || keys['arrowleft'] ? 1 : 0);
      if (turn) f.facing = turn;
      f.vx = lerp(f.vx, 0, 1 - Math.exp(-dt * 18));
    } else if (f.slideT <= 0 && !f.attack && f.hitstun <= 0 && !(f.skillState && f.skillState.id !== 'gun')) {
      const dir = (keys['d'] || keys['arrowright'] ? 1 : 0) - (keys['a'] || keys['arrowleft'] ? 1 : 0);
      // 冰面：加速与刹车都变慢，起步与急停会滑一段
      const grip = onIce(f) ? .3 : 1;
      f.vx = lerp(f.vx, dir * 262, 1 - Math.exp(-dt * (dir ? 15 : 11) * grip));
      if (dir) f.facing = dir;
    }
  }

  // ---------- AI ----------
  // 脚下踩着的平台（站在地面上时返回 null）
  function platUnderFoot(f) {
    for (const p of plats) {
      if (Math.abs(p.y - f.y) > 4) continue;
      if (f.x > p.x - 10 && f.x < p.x + p.w + 10) return p;
    }
    return null;
  }

  // 平台下方的落点是否安全：会踩进缺口、岩浆或通电地板就不往那边跳
  function safeDropX(x) {
    if (inPit(x)) return false;
    if (zoneType === 'lava' || zoneType === 'shock') {
      for (const z of zones) if (x > z.x - 30 && x < z.x + z.w + 30) return false;
    }
    return true;
  }

  // 目标在下方（自己站在平台上）：走到最近的平台边缘跳下去。
  // 没有这一步时 AI 只会一直悬在目标头顶左右横挪，看起来像卡在平台上
  function aiDescend(f, target) {
    if (!f.grounded || f.attack || f.hitstun > 0 || f.slideT > 0 || f.blocking) return 0;
    if (target.y < f.y + 48) { f.aiDropDir = 0; return 0; }
    const p = platUnderFoot(f);
    if (!p) { f.aiDropDir = 0; return 0; }
    // 下台方向一旦选定就锁定，直到真的离开这块平台：
    // 否则走到台中间会因目标 x 在左右两侧而反复改向，仍是原地磨蹭
    if (!f.aiDropDir) {
      const toL = f.x - p.x, toR = p.x + p.w - f.x;
      const inside = target.x > p.x - 20 && target.x < p.x + p.w + 20;
      f.aiDropDir = inside ? (toL < toR ? -1 : 1) : (target.x < f.x ? -1 : 1);
    }
    // 锁定的那一侧落点危险就换到另一侧；两侧都不安全（熔炉）也照下，追人优先
    const edgeX = s => (s < 0 ? p.x - 22 : p.x + p.w + 22);
    if (!safeDropX(edgeX(f.aiDropDir)) && safeDropX(edgeX(-f.aiDropDir))) f.aiDropDir = -f.aiDropDir;
    return f.aiDropDir;
  }

  // 爬平台：只在头顶真有可踩的平台时才跳，否则 AI 会在空地上原地乱跳
  function aiClimb(f, target) {
    if (!f.grounded || f.attack || f.hitstun > 0 || f.aiJumpCd > 0) return false;
    if (target.y > f.y - 46) return false;
    for (const p of plats) {
      if (p.y > f.y - 40 || p.y < target.y - 24) continue;   // 平台要在头顶、且不高于目标
      if (f.x < p.x - 6 || f.x > p.x + p.w + 6) continue;
      // 垂直起跳：不横移才不会冲过头，落点仍在这块平台的正上方
      const nudge = f.x < p.x + 18 ? 40 : f.x > p.x + p.w - 18 ? -40 : 0;
      f.vy = -545; f.vx = nudge; f.grounded = false; f.aiLadderT = .6; f.aiJumpCd = .55; return true;
    }
    // 头顶没有可踩的台子时交给 approach 先横移到平台下方，别原地乱跳
    return false;
  }

  // 地形应对：不站在伤害区里、不闷头冲进缺口，目标在高处就跳上去
  function terrainSteer(f, target, dir) {
    if (f.hitstun > 0) return dir;
    if (aiClimb(f, target)) return dir;
    const drop = aiDescend(f, target);
    if (drop) return drop;
    if (!zoneType) return dir;
    if (!f.grounded || f.y < GROUND - 1.5) return dir;
    if (zoneType === 'ice' || zoneType === 'wind' || zoneType === 'spring') return dir;
    // 1) 脚下就是伤害区：先走出去（缺口的判定范围更窄，站边缘不算掉下去）
    for (const z of zones) {
      if (!inZone(f, z)) continue;
      if (zoneType === 'pit' && !inPit(f.x)) continue;
      if (zoneType === 'shock' && !shockLive() && shockCharge() < .7) continue;
      const toL = f.x - z.x, toR = z.x + z.w - f.x;
      // 站在岩浆 / 通电地板上还挥刀最亏：这一刀先收掉，走出去再打
      if (zoneType === 'lava' || zoneType === 'shock') {
        f.attack = null; f.buffer = 0; f.aiFleeT = .3;
      }
      return toL < toR ? -1 : 1;
    }    // 2) 目标站在伤害区里钓鱼（岩浆中心、通电地板）：别为了追人一起泡进去，
    //    停在外侧边缘等他自己出来；打得到就打，打不到就守
    //    电地板的「安全窗口」内照常进去打，节奏是自己可控的
    if (dir !== 0 && Math.sign(target.x - f.x) === dir) {
      // 42 而不是贴边 20：全速跑过来靠摩擦停下还要滑二十几像素，留够刹车距离才不会蹭进岩浆
      const nxt = f.x + dir * 42;
      for (const z of zones) {
        if (nxt < z.x - 10 || nxt > z.x + z.w + 10) continue;
        if (zoneType === 'shock' && !shockLive() && shockCharge() < .55) continue;
        const targetInside = target.x > z.x - 6 && target.x < z.x + z.w + 6;
        if (!targetInside) continue;
        return 0;
      }
    }
    // 3) 前方就是危险区：贴着边缘来回走会像卡住，干脆跳过去
    //    （目标就站在区里时别跳：跳过去只会落在同一片岩浆上）
    if (dir !== 0) {
      const ahead = f.x + dir * 56;
      for (const z of zones) {
        if (ahead < z.x - 24 || ahead > z.x + z.w + 24) continue;
        if (zoneType === 'pit' && !inPit(ahead)) continue;
        if (zoneType === 'shock' && !shockLive() && shockCharge() < .7) continue;
        if (target.x > z.x - 6 && target.x < z.x + z.w + 6) continue;
        if (f.aiJumpCd <= 0) {
          f.vy = -560; f.grounded = false; f.aiJumpCd = .8;
        }
        return dir;
      }
    }
    return dir;
  }

  // 同时贴身出手的敌人上限：4 个人一起上会把玩家锁死在硬直里，留出还手空间。
  // 只有真贴到目标身边的近战才占名额，远处放箭/开枪的不挤占（否则后排永远不许出手）
  function attackSlotsBusy(f, target) {
    let n = 0;
    for (const e of fighters) {
      if (e === f || e.dead || e.team !== f.team) continue;
      if (e.weapon.type === 'projectile' && target && Math.abs(e.x - target.x) > 220) continue;
      if (e.attack || e.aiMode === 'attack' || e.skillState) n++;
    }
    return n >= 2;
  }

  // AI 选目标：锁定 1~2 秒，避免两个等距目标来回切换导致原地磨蹭；
  // 权重偏向残血 / 施法中 / 站不稳的人——集火与打断比盲目追最近的人更有效
  function aiPickTarget(f) {
    if (f.aiTarget && f.aiTargetT > 0 && !f.aiTarget.dead) return f.aiTarget;
    let best = null, bs = Infinity;
    for (const t of foes(f)) {
      let s = Math.hypot(t.x - f.x, (t.y - f.y) * .9);
      s -= (1 - clamp(t.hp / t.maxHp, 0, 1)) * 150;   // 残血优先
      if (t.hitstun > .16) s -= 90;                   // 已经站不稳，追上去能连
      if (t.skillState) s -= 80;                      // 正在施法，近身就能破招
      if (t.attack) s -= 35;                          // 出招中，绕侧面打
      if (s < bs) { bs = s; best = t; }
    }
    f.aiTarget = best;
    f.aiTargetT = rand(1.2, 2.2);
    return best;
  }

  function handleAI(f, dt) {
    if (gameState !== 'playing') return;
    // 有队友之后对手不止玩家：按战术权重挑一个并锁定一会儿，而不是每帧追最近的
    const target = aiPickTarget(f);
    if (!target) { f.vx = lerp(f.vx, 0, 1 - Math.exp(-dt * 8)); return; }
    const dx = target.x - f.x, d = Math.abs(dx);
    // 多人包围：同一层的敌人在目标左右错开站位，不要四个人挤成一根柱子；
    // 但贴到近处就该直冲目标，否则会为了踩住偏移点而反复进退（远程/近战都一样）
    const flank = Math.abs(target.y - f.y) < 56 && d > 120 ? (f.aiSide || 0) * (f.aiGap || 0) : 0;
    const aimDx = (target.x + flank) - f.x;
    // 诸神模式的敌人：决策节拍更快（更少原地空转、更多抓破绽、更敢接连招）
    const diff = (1 + Math.min(wave - 1, 5) * .10) * (f.godAI ? 1.45 : 1);
    // 朝向带死区：两人几乎在同一竖直线上时不要每帧翻面，否则看起来像原地左右转身
    // 迎弹格挡期间锁住朝向，不然子弹从别的方向来时下一帧又被目标拽回去，等于背身举剑
    if (!f.dead && f.hitstun <= 0 && !f.skillState && f.aiFaceLockT <= 0 && Math.abs(dx) > 12) f.facing = dx < 0 ? -1 : 1;
    // 近战出招自带一段前冲：往前一步就是岩浆 / 通电地板时宁可不打，也不能把自己送进去
    const lungeBad = hazardAt(f.x + f.facing * 42);

    // 面对投射物时做 Z 字走位，避免直线被连续命中
    f.aiZig -= dt;
    if (f.aiZig <= 0) { f.aiZig = rand(.35, .7); f.aiZigSign = Math.random() < .18 ? -1 : 1; }

    // 反应式防御：读所有对手的近战起手与飞行中的投射物（不限锁定目标）
    if (f.aiReactCd <= 0 && f.hitstun <= 0 && !f.dead && !f.skillState && f.slideT <= 0) {
      let evade = null, source = '', shot = null, meleeSrc = null;
      // 手里有刀剑：读招比空手更早，容错也更高（举剑迎击本来就比闪避便宜）
      const blade = f.weapon.type === 'melee' && f.weapon.id !== 'fist';
      const saber = f.weapon.id === 'saber';
      // 只对近战起手做读招；远程子弹要等真正飞过来才可能闪避
      for (const t of foes(f)) {
        const a = t.attack;
        if (!a || a.weapon.type !== 'melee' || a.hit) continue;
        const prog = a.t / a.dur;
        // 双光剑读得更早也读得更晚：起手刚亮就举剑，剑锋扫到一半也来得及拨
        if (prog <= (saber ? .10 : blade ? .14 : .18) || prog >= (saber ? .66 : .58)) continue;
        const fwd = (f.x - t.x) * t.facing;
        if (fwd > -10 && fwd < a.range + 22 && Math.abs(f.y - t.y) < 100) {
          evade = a.type === 'heavy' ? 'jump' : 'slide'; source = 'melee'; meleeSrc = t; break;
        }
      }
      if (!evade) {
        for (const p of projectiles) {
          if (!p.owner || p.owner.team === f.team) continue;
          const closing = (f.x - p.x) * Math.sign(p.vx);
          const plasma = p.type === 'plasma';
          // 等离子会爆炸，判定范围比弹体大得多：更早发现、纵向容差更宽
          const reach = plasma ? 320 : (blade ? 210 : 100);
          const vtol = plasma ? 130 : 66;
          // 收窄反应窗口：不再在子弹还远时就提前开滑铲
          if (closing > 0 && closing < reach && Math.abs(p.y - (f.y - 60)) < vtol) {
            // 等离子弹贴地平飞，跳起来让它从脚下穿过去，比滑铲更稳
            evade = plasma ? 'jump' : 'slide'; source = p.skill ? 'skill' : 'shot'; shot = p; break;
          }
        }
      }
      const plasmaShot = !!shot && shot.type === 'plasma';
      // 普通射击只有低概率被读招；技能弹幕才值得认真闪避
      let chance = source === 'melee' ? Math.min(.72, .40 + (wave - 1) * .05)
        : source === 'skill' ? Math.min(.68, .34 + (wave - 1) * .05)
        : Math.min(.34, .12 + (wave - 1) * .025);
      // 手里有刀剑时愿意迎弹：光剑格挡便宜又安全，比滑铲更值得做
      if (shot && blade) chance = Math.max(chance, Math.min(.72, .42 + (wave - 1) * .05));
      // 等离子弹爆炸范围大、硬吃就是半管血：AI 对它格外警惕
      if (plasmaShot) chance = Math.max(chance, Math.min(.8, .55 + (wave - 1) * .04));
      // 双光剑对近战：双刃轮转几乎总能举起来迎击，比空手/长兵器主动得多
      if (source === 'melee' && saber) chance = Math.max(chance, .86);
      // 诸神模式的敌人读招更准：同样的起手，它们更少站着挨打
      if (f.godAI) chance = Math.min(.96, chance * 1.25 + .12);
      if (evade && Math.random() < chance) {
        // 正面近战有一定概率改为格挡（含弹反窗口），波次越高越常使用
        let blockChance = source === 'melee' ? Math.min(.55, .28 + (wave - 1) * .04) : 0;
        // 持刀剑时面对来弹优先格挡：双光剑几乎必定举剑，其余刀剑也能挡但没弹反
        const missile = !!shot;
        if (missile && blade) blockChance = f.weapon.id === 'saber' ? .95 : .68;
        // 等离子爆炸正面举盾能削到 22%：任何武器都值得一试，刀剑更稳
        if (plasmaShot) blockChance = blade ? Math.max(blockChance, .8) : .45;
        // 双光剑近战对刀：举剑迎击是首选，不再有 55% 的上限
        if (!missile && saber) blockChance = .84;
        if (f.godAI) blockChance = Math.min(.94, blockChance * 1.18 + .06);
        if (blockChance > 0 && Math.random() < blockChance && f.grounded) {
          f.blocking = true;
          if (missile) {
            // 格挡只认正面（判定看的是攻击者所在方向）：转身面对开枪的人，否则等于背身举剑
            const ox = (shot.owner && shot.owner.x) || shot.x;
            f.facing = Math.sign(ox - f.x) || f.facing;
            const ttl = clamp(Math.abs(shot.x - f.x) / Math.max(140, Math.abs(shot.vx)), 0, .7);
            f.aiBlockT = ttl + .2;
            f.aiFaceLockT = f.aiBlockT;
            // 双光剑：把弹反窗口卡在子弹飞到剑身上的那几帧，正面来弹拨回去；
            // 不是每发都能拨中，拨不中就只是普通格挡（掉 22% 伤害），免得远程彻底失效
            // 诸神·双光剑的弹反概率抬到 80%（普通双光剑仍是 60%）
            const parryRoll = f.weapon.parryChance || .6;
            if (f.weapon.id === 'saber' && f.parryT <= 0 && Math.random() < parryRoll) {
              if (ttl <= .1) f.parryT = .14;
              else f.aiParryT = ttl - .08;
            }
          } else {
            let hold = rand(.35, .6);
            if (saber && meleeSrc && meleeSrc.attack) {
              // 近战对刀：弹反窗口要卡在对手剑锋扫到的那几帧。近战判定从起手的
              // 29% 才开始，按下防御瞬间就开窗口的话，等真正挨打时窗口早已耗完
              const ea = meleeSrc.attack;
              const prog = clamp(ea.t / ea.dur, 0, 1);
              const eta = Math.max(.02, (.30 - prog) * ea.dur);
              const win = saberFormOf(f) === 'dual' ? .2 : .16;
              f.aiParryT = Math.max(.01, eta - .06);
              f.aiParryWin = win;
              hold = eta + win + .16;
              // 正面判定看朝向：转向挥剑的人并锁住，否则等于背身举剑
              f.facing = Math.sign(meleeSrc.x - f.x) || f.facing;
              f.aiFaceLockT = Math.max(f.aiFaceLockT, hold);
              f.blockFlash = Math.max(f.blockFlash, .3);
            } else {
              // 近身/来源不明的来招：诸神·双光剑同样是 80%
              f.parryT = Math.random() < (f.weapon.parryChance || .35) ? .14 : 0;
            }
            f.aiBlockT = hold;
            f.blockCd = .5;
          }
        } else if (evade === 'jump' && f.grounded) { f.vy = -540; f.grounded = false; }
        else if (f.grounded) { f.slideT = .52; f.slideHits = []; f.vx = f.facing * 880; f.pose = slidePose(); SFX.slide(); }
        f.aiReactCd = f.godAI ? rand(.4, .78) : rand(.85, 1.5);
        f.aiMode = 'wait';
      }
    }

    f.aiThink -= dt;
    if (f.aiThink <= 0 && f.hitstun <= 0 && !f.dead && !f.skillState && f.slideT <= 0) {
      f.aiThink = rand(.10, .22) / diff;
      const r = Math.random();
      const melee = f.weapon.type === 'melee';
      const st = weaponStats(f);
      // 远程武器按自身射程拉开距离：弓/枪站远处点，飞盘贴中距离
      const preferred = melee ? st.range * .78 : clamp(st.range * .55, 210, 430);
      const hurt = f.hp / f.maxHp < .34;
      const busy = attackSlotsBusy(f, target);
      const reach = melee ? st.range * 1.28 : 700;
      // 破绽：对手挥空、正在施法、被打到站不稳，或者背对着自己
      const behind = (f.x - target.x) * target.facing < 0;
      const opening = target.whiffT > 0 || target.hitstun > .2 || !!target.skillState || (behind && d < st.range);
      // 两人不在同一高度（谁站在平台上）：先追到同一层，否则会在平台边上原地后退/空挥
      if (Math.abs(f.y - target.y) > 56) f.aiMode = 'approach';
      else if (d > preferred * 1.12) f.aiMode = 'approach';
      // 远程被近战贴身：枪口就在脸上，能开火就先轰一发把对手推开；炮还没冷却才拉开距离
      else if (!melee && d < preferred * .62) {
        f.aiMode = f.atkCooldown <= 0 && Math.random() < .88 ? 'attack' : 'retreat';
      }
      else if (melee && d < (hurt ? 74 : 48)) f.aiMode = 'retreat';
      // 格挡成功 → 立刻反击；抓破绽 / 打中后的压制窗口 → 主动接上
      else if (f.aiCounterT > 0 && !busy && d < reach) f.aiMode = 'attack';
      else if (opening && !busy && d < reach) f.aiMode = 'attack';
      else if (f.aiPressT > 0 && !busy && d < (melee ? st.range * .98 : 720)) f.aiMode = 'attack';
      else if (r < .70) f.aiMode = busy ? 'wait' : 'attack';
      else if (r < .77) f.aiMode = 'jump';
      else if (r < .85) f.aiMode = 'slide';
      else f.aiMode = 'wait';

      // 技能：充能完成后按武器特性与距离择机释放；对手有破绽时几乎必放（打得中）
      const sure = target.hitstun > .18 || target.whiffT > 0 || (behind && d < 320);
      // 诸神模式的敌人会「攒招」：没有破绽时留一手，等对手露出空档再一次性打出来，
      // 而不是冷却一好就随手放掉
      const skillChance = f.godAI
        ? (sure ? 1 : Math.min(.68, .2 + (wave - 1) * .05))
        : (sure ? .95 : Math.min(.85, .35 + (wave - 1) * .06));
      if (skillReady(f) && f.aiFleeT <= 0 && !lungeBad && Math.random() < skillChance) {
        const w = f.weapon.id;
        // 诸神·长枪要按抽到的招式分距离：三段冲刺要留出起跑空间，八连刺则要贴身才打得满
        const godSpearCombo = w === 'spear' && f.weapon.god && f.skillPick.spear === 'combo';
        // 诸神·长枪的整体位移很远：突进穿刺起手距离比普通长枪远得多，贴脸反而容易冲过头
        const want = w === 'fist' ? d < 96
          : w === 'spear' ? (f.weapon.god
              ? (godSpearCombo ? (d > 34 && d < 210) : d > 150)
              : (d > 70 && d < 280))
          : w === 'sword' ? (f.weapon.god
              ? (d > 40 && d < 200 && Math.abs(f.y - target.y) < 80)
              : (d > 90 && d < 880))
          : w === 'disc' ? (d > 150 && d < 720)
          : w === 'saber' ? d < 260
          : w === 'plasma' ? (d > 150 && d < 700)
          : d > 190;
        if (want && useSkill(f)) f.aiMode = 'wait';
      }
    }

    let dir = 0;
    if (f.aiMode === 'approach') {
      // 水平上已经站到目标正上方/正下方时不再左右找位置，靠爬台/下台改变高度
      dir = Math.abs(aimDx) < 18 ? 0
        : Math.sign(aimDx) * (target.weapon.type === 'projectile' && d > 210 ? f.aiZigSign : 1);
    } else if (f.aiMode === 'retreat') dir = -Math.sign(dx);
    dir = terrainSteer(f, target, dir);
    if (f.aiLadderT > 0) { f.aiLadderT = Math.max(0, f.aiLadderT - dt); dir = 0; }
    if (!f.blocking && f.slideT <= 0 && !f.attack && f.hitstun <= 0 && !(f.skillState && f.skillState.id !== 'gun')) {
      const spd = (d > 260 ? 300 : 255) * (f.weapon.type === 'projectile' ? .82 : 1) * (1 + Math.min(wave - 1, 10) * .02);
      // 冰面与玩家同规则：起步和刹车都变慢
      const grip = onIce(f) ? .3 : 1;
      f.vx = lerp(f.vx, dir * spd, 1 - Math.exp(-dt * 10 * grip));
    }
    if (f.aiMode === 'jump' && f.grounded && !f.attack && !f.skillState && f.hitstun <= 0) {
      f.vy = -525; f.grounded = false; f.aiMode = 'wait';
    }
    if (f.aiMode === 'slide' && f.grounded && f.slideT <= 0 && !f.attack && !f.skillState && f.hitstun <= 0) {
      // 滑铲是一口气滑出去两百多像素，收不住：落点会进伤害区就别铲，不然是自己把自己送进岩浆
      const land = f.x + f.facing * 240;
      const risky = hazardAt(land);
      if (!risky) {
        f.slideT = .55; f.slideHits = []; f.vx = f.facing * 820; f.pose = slidePose(); f.aiMode = 'wait'; SFX.slide();
      } else f.aiMode = 'wait';
    }
    // 远程 AI 的反贴脸：被近战贴住时主动滑铲把对方铲上天，
    // 借着滞空窗口拉开距离、回头再补枪。和玩家用的是同一套机制与数值
    if (f.weapon.type === 'projectile' && f.grounded && f.slideCd <= 0 && f.slideT <= 0 &&
        !f.attack && !f.skillState && f.hitstun <= 0 && f.stunT <= 0 && f.aiFleeT <= 0 &&
        target.slideT <= 0 && d > 26 && d < 132 && Math.abs(f.y - target.y) < 58 &&
        !hazardAt(f.x + Math.sign(dx) * 120) && !hazardAt(f.x + Math.sign(dx) * 220) &&
        Math.random() < dt * 6) {
      f.facing = Math.sign(dx) || f.facing;
      f.slideT = .5; f.slideCd = 1.6; f.slideHits = [];
      f.vx = f.facing * 900;
      f.pose = slidePose();
      f.aiMode = 'wait';
      // 铲飞之后立刻进入压制窗口：滞空的那 0.8 秒正好用来补枪
      f.aiPressT = Math.max(f.aiPressT, 1.1);
      SFX.slide(); dust(f.x, f.y, 12, '#cbd5e1');
    }
    if (f.aiMode === 'attack' && !f.skillState && f.hitstun <= 0 && f.aiFleeT <= 0 && !lungeBad) {
      const reach = f.weapon.type === 'projectile' ? 680 : weaponStats(f).range * .94;
      if (d < reach && f.atkCooldown <= 0) {
        // 对手有破绽时上重击，平时以轻击连招为主（重击 DPS 更低，只用来打确定性机会）
        const punish = target.whiffT > 0 || target.hitstun > .3;
        // 远程被贴脸：用重击（击退更大）把对手推开，重新拉开射击距离
        const pointBlank = f.weapon.type === 'projectile' && d < 150;
        requestAttack(f, punish || pointBlank || Math.random() < .24 ? 'heavy' : 'light');
        f.aiMode = 'wait';
      } else if (d > reach) dir = Math.sign(dx);
    }
    // 冷却好了又在射程里就别再等随机决策：贴脸空等是最容易被抓的破绽
    {
      const inReach = f.weapon.type === 'projectile' ? 660 : weaponStats(f).range * .92;
      if (!f.attack && !f.skillState && !f.blocking && !f.dead && f.hitstun <= 0 && f.aiFleeT <= 0 && !lungeBad &&
          f.slideT <= 0 && f.atkCooldown <= 0 && d < inReach && Math.abs(f.y - target.y) < 70) {
        const eager = f.aiPressT > 0 || f.aiCounterT > 0 || target.whiffT > 0 || target.hitstun > .15;
        // 远程贴脸时优先开火，别一直退
        const pressed = f.weapon.type === 'projectile' && d < 160;
        // 近战仍受「同时贴身 2 人」限制，避免把目标锁死在硬直里
        const capped = f.weapon.type === 'melee' && attackSlotsBusy(f, target);
        if (!capped && (eager || pressed || Math.random() < .3)) {
          requestAttack(f, (eager && Math.random() < .45) || (pressed && d < 120) ? 'heavy' : 'light');
        }
      }
    }
    // 空中补刀 / 补枪：跳过去、从平台跃下或后跳拉开时都能打一下
    if (!f.grounded && f.vy > 60 && !f.attack && !f.skillState && !f.dead &&
        f.hitstun <= 0 && f.atkCooldown <= 0 &&
        Math.abs(dx) < (f.weapon.type === 'projectile' ? 420 : 120) && Math.abs(f.y - target.y) < 130) {
      requestAttack(f, 'light');
    }
    // 远程被近战压住：后跳拉开距离，落地立刻能开火
    if (f.aiMode === 'retreat' && f.grounded && f.weapon.type === 'projectile' && !f.attack &&
        !f.skillState && f.hitstun <= 0 && f.aiJumpCd <= 0 && d < 140 && Math.random() < dt * 4) {
      f.vy = -520; f.grounded = false; f.vx = -Math.sign(dx || 1) * 320; f.aiJumpCd = 1.3;
    }
    // 连招意图：收招前缓存下一击，波次越高越连贯
    if (f.attack && f.attack.t / f.attack.dur > .38 && f.hitstun <= 0 && f.aiFleeT <= 0 && !lungeBad &&
        Math.random() < Math.min(.9, .3 + wave * .06) * dt * 9) {
      requestAttack(f, 'light');
    }

    // 双光剑：AI 按距离换形态，切换时自带击退与弹反
    if (f.weapon.id === 'saber' && !f.skillState && f.hitstun <= 0 && f.stunT <= 0) {
      f.aiToggleCd -= dt;
      if (f.aiToggleCd <= 0) {
        f.aiToggleCd = rand(1.8, 3.4);
        const form = saberFormOf(f);
        const wantSingle = d > 116;
        if ((wantSingle && form === 'dual') || (!wantSingle && d < 74 && form === 'single')) {
          if (toggleSaberForm(f)) f.aiMode = 'wait';
        }
      }
    }

    // 按距离智能换武器，而不是纯随机；普通对战锁定武器则不换
    if (f.fixedWeapon) return;
    f.aiSwitch -= dt;
    if (f.aiSwitch <= 0) {
      f.aiSwitch = rand(4.5, 7.5) / (1 + (wave - 1) * .03);
      const wantProjectile = d > 290;
      const smart = Math.random() < Math.min(.88, .55 + (wave - 1) * .05);
      let idx = Math.floor(Math.random() * WEAPONS.length);
      if (smart) {
        const pool = WEAPONS.map((w, i) => ({ w, i }))
          .filter(o => o.w !== f.weapon && (o.w.type === 'projectile') === wantProjectile);
        if (pool.length) idx = pool[Math.floor(Math.random() * pool.length)].i;
      }
      switchWeapon(f, idx);
    }
  }

  // ---------- 更新 ----------
  // ---------- 机关效果 ----------
  // 地面上的机关只在「站在地面上」（不含平台）时生效，平台可以当地形掩体用
  const onFloor = (f, z) => f.grounded && f.y >= GROUND - 1.5 && inZone(f, z);
  const onIce = f => zoneType === 'ice' && f.grounded && f.y >= GROUND - 1.5 && zones.some(z => inZone(f, z));

  function hazardDamage(f, dmg, color, lift = 96) {
    const hpBefore = f.hp;
    f.hp = Math.max(0, f.hp - dmg);
    // 战报：机关扣血只计入「承受」，没有攻击者可以背这份伤害
    f.stats.taken += hpBefore - f.hp;
    f.flash = Math.max(f.flash, .55);
    floaters.push({ x: f.x + rand(-10, 10), y: f.y - lift, t: 0, dur: .8, text: '-' + Math.round(dmg), color });
    // 机关致死：把战果记给死者的对手（观战或玩家缺席时可能没有，允许为 null）
    if (f.hp <= 0) onDefeat(foes(f)[0] || null, f);
  }

  function fallIntoPit(f) {
    const z = zones.find(q => inPit(f.x)) || zones[0];
    if (!z) return;
    const toL = f.x - z.x, toR = z.x + z.w - f.x;
    const nx = clamp(toL < toR ? z.x - 52 : z.x + z.w + 52, 70, WORLD_W - 70);
    f.x = nx; f.y = GROUND; f.vy = 0; f.vx = 0; f.grounded = true;
    f.invuln = Math.max(f.invuln, 1.2);
    f.attack = null; f.buffer = 0; f.skillState = null; f.slideT = 0; f.hazT = 0; f.juggleT = 0;
    hazardDamage(f, 14, '#0ea5e9', 128);
    rings.push({ x: nx, y: GROUND - 58, t: 0, dur: .35, heavy: true });
    sparks(nx, GROUND - 58, 1, 12, '#94a3b8');
    floaters.push({ x: nx, y: GROUND - 150, t: 0, dur: 1, text: '坠落', color: '#0f172a', big: true });
    shake = Math.max(shake, 8);
    SFX.pit();
    if (f.isPlayer) SFX.hurt();
  }

  function applyTerrain(f, dt) {
    if (!zoneType || f.dead || gameState !== 'playing') return;
    if (zoneType === 'pit') { if (f.y > GROUND + 250) fallIntoPit(f); return; }
    if (zoneType === 'ice' || zoneType === 'wind') return; // 冰面与强风在输入与物理里处理
    if (!f.grounded || f.y < GROUND - 1.5) return;
    // 只要踩进任一区域就累计；都不在才清零（避免另一个区域把累计值抹掉）
    let touching = false;
    for (const z of zones) {
      if (!onFloor(f, z)) continue;
      touching = true;
      if (zoneType === 'lava') {
        f.hazT += dt;
        if (f.hazT >= .34) {
          f.hazT = 0;
          hazardDamage(f, 3.2, '#c2410c');
          sparks(f.x, f.y - 14, 1, 5, '#fb923c');
          if (f.isPlayer) SFX.sizzle();
        }
      } else if (zoneType === 'shock') {
        if (!shockLive()) continue;
        f.hazT += dt;
        if (f.hazT >= .5) {
          f.hazT = 0;
          hazardDamage(f, 5, '#0284c7');
          // 短暂电麻：不做整套麻痹表现，避免每 0.5 秒刷一大串特效。
          // 霸体冲刺不吃电麻，伤害照常掉
          if (!(f.skillState && f.skillState.noBreak)) {
            f.stunT = Math.max(f.stunT, .35);
            f.attack = null; f.buffer = 0; f.skillState = null;
          }
          sparks(f.x, f.y - 42, 1, 6, '#a5f3fc');
          SFX.zap();
        }
      } else if (zoneType === 'spring') {
        f.hazT += dt;
        if (f.hazT >= .2) {
          f.hazT = 0;
          f.vy = -880; f.grounded = false; f.squash = -.34; f.squashV = 0;
          dust(f.x, f.y, 12, '#d6c6a6');
          SFX.spring(); shake = Math.max(shake, 3);
        }
      }
    }
    if (!touching) f.hazT = 0;
  }

  function updateFighter(f, dt) {
    f.st += dt;
    // BOSS 狂暴：血量掉到 35% 时触发一次，攻速与伤害上调，光环与披风转亮
    if (f.isBoss && !f.enraged && f.hp > 0 && f.hp <= f.maxHp * .35) {
      f.enraged = true; f.atkCooldown = 0;
      floaters.push({ x: f.x, y: f.y - 178, t: 0, dur: 1.8, text: '狂暴!', color: '#b91c1c', big: true });
      rings.push({ x: f.x, y: f.y - 76, t: 0, dur: .7, heavy: true });
      sparks(f.x, f.y - 84, 1, 18, '#fca5a5');
      shake = Math.max(shake, 16); SFX.boom();
    }
    f.hitstun = Math.max(0, f.hitstun - dt);
    f.invuln = Math.max(0, f.invuln - dt);
    f.hitStreakT = Math.max(0, f.hitStreakT - dt);
    f.stunGraceT = Math.max(0, f.stunGraceT - dt);
    if (f.hitStreakT <= 0) f.hitStreak = 0;
    f.atkCooldown = Math.max(0, f.atkCooldown - dt);
    f.slideCd = Math.max(0, f.slideCd - dt);
    f.parryT = Math.max(0, f.parryT - dt);
    f.blockCd = Math.max(0, f.blockCd - dt);
    f.parryBoostT = Math.max(0, f.parryBoostT - dt);
    f.blockFlash = Math.max(0, f.blockFlash - dt);
    f.saberGuardT = Math.max(0, f.saberGuardT - dt);
    f.saberToggleCd = Math.max(0, f.saberToggleCd - dt);
    // 等离子炮：余热与后坐力缓慢回落，核心持续脉动
    f.plasmaHeat = Math.max(0, f.plasmaHeat - dt * 1.5);
    f.plasmaRecoil = Math.max(0, f.plasmaRecoil - dt * 6);
    f.plasmaPhase += dt * (3 + f.plasmaHeat * 6);
    // 麻痹：计时结束前无法行动，期间持续冒出电弧
    if (f.stunT > 0) {
      f.stunT = Math.max(0, f.stunT - dt);
      if (Math.random() < dt * 14) sparks(f.x + rand(-18, 18), f.y - rand(18, 92), 1, 1, '#a5f3fc');
    }
    if (!f.isPlayer && f.aiBlockT > 0) {
      f.aiBlockT = Math.max(0, f.aiBlockT - dt);
      if (f.aiBlockT <= 0) f.blocking = false;
    }
    // 迎弹格挡的朝向锁定与延时弹反：等子弹快贴到剑身时再开窗口，早开就白费了
    f.aiFaceLockT = Math.max(0, f.aiFaceLockT - dt);
    if (f.aiParryT > 0) {
      f.aiParryT = Math.max(0, f.aiParryT - dt);
      if (f.aiParryT <= 0 && f.blocking) f.parryT = Math.max(f.parryT, f.aiParryWin || .14);
    }
    f.skillFlash = Math.max(0, f.skillFlash - dt);
    f.armorFlash = Math.max(0, f.armorFlash - dt * 3.4);
    f.aiReactCd = Math.max(0, f.aiReactCd - dt);
    f.aiJumpCd = Math.max(0, f.aiJumpCd - dt);
    f.aiFleeT = Math.max(0, f.aiFleeT - dt);
    // 战术计时：破绽 / 反击 / 压制 / 目标锁定
    f.whiffT = Math.max(0, f.whiffT - dt);
    f.aiCounterT = Math.max(0, f.aiCounterT - dt);
    f.aiPressT = Math.max(0, f.aiPressT - dt);
    f.aiTargetT = Math.max(0, f.aiTargetT - dt);
    for (const w of WEAPONS) if (f.skillCd[w.id] > 0) f.skillCd[w.id] = Math.max(0, f.skillCd[w.id] - dt);
    f.buffer = Math.max(0, f.buffer - dt);
    f.comboTimer -= dt;
    if (f.comboTimer <= 0) f.comboStep = 0;
    // 战报连击：2 秒内没有新命中就断连（history 保留 best）
    if (f.stats.comboT > 0) {
      f.stats.comboT -= dt;
      if (f.stats.comboT <= 0) f.stats.combo = 0;
    }
    f.flash = Math.max(0, f.flash - dt * 4.5);
    // 双光剑握持角插值：静止/移动时剑刃立成待战角度，攻击与技能时顺着手臂方向挥出
    if (f.weapon.id === 'saber') {
      const active = !!(f.attack || f.skillState);
      f.saberAim = lerp(f.saberAim, active ? 0 : 1, 1 - Math.exp(-dt * 18));
    } else {
      f.saberAim = 0;
    }
    // 等离子炮握持角：待机时炮口抬平朝前，蓄力/开火时顺着手臂指出
    if (f.weapon.id === 'plasma') {
      const active = !!(f.attack || f.skillState);
      f.plasmaAim = lerp(f.plasmaAim, active ? 0 : 1, 1 - Math.exp(-dt * 16));
    } else {
      f.plasmaAim = 0;
    }

    if (f.dead) {
      f.respawnT -= dt;
      f.vx *= Math.exp(-dt * 6);
    } else {
      if (f.hitstun <= 0 && f.stunT <= 0) {
        if (f.isPlayer) handlePlayerInput(f, dt);
        else if (f.isDummy) {
          // 靶子不还手也不追人：只转向玩家，被打退后慢慢挪回原位
          if (player) f.facing = player.x < f.x ? -1 : 1;
          // homeX 只有训练场的靶子才会登记；缺省就原地不动，避免算出 NaN 把坐标污染掉
          const home = f.homeX == null ? f.x : f.homeX;
          const back = clamp((home - f.x) * 3, -170, 170);
          f.vx = lerp(f.vx, back, 1 - Math.exp(-dt * 6));
        }
        else handleAI(f, dt);
      }
      if (f.slideT > 0) {
        f.slideT -= dt;
        f.vx *= Math.exp(-dt * 2.5);
        f.slideDust = (f.slideDust || 0) - dt;
        if (f.slideDust <= 0) { f.slideDust = .045; dust(f.x, f.y, 2, '#cbd5e1'); }
        // 远程加强：远程武器滑铲时铲到人，会把对方挑上天。
        // 伤害很低，重点是打断对面节奏、把贴上来的近战重新推回射程外——
        // 远程最怕被人贴脸，滑铲给了它一个「拉开距离」的主动手段。
        // 近战武器的滑铲维持原样：纯位移和闪避，不带伤害
        if (f.weapon.type === 'projectile') {
          for (const t of foes(f)) {
            if (t.slideT > 0 || f.slideHits.indexOf(t) >= 0) continue;
            const pad = (t.sizeMul - 1) * 34;
            const forward = (t.x - f.x) * f.facing;
            if (forward < -18 - pad || forward > 54 + pad) continue;
            if (Math.abs(f.y - t.y) > 78 + pad) continue;
            f.slideHits.push(t);
            // 举盾正面挡下的不算铲中：只有真正吃到伤害才会浮空
            const front = Math.sign(f.x - t.x) === t.facing;
            const guarded = (t.blocking || t.saberGuardT > 0) && (front || t.saberGuardT > 0);
            const hp0 = t.hp;
            dealHit(f, t, (6 + f.weapon.damage * .3) * f.dmgMult, 200, false, t.x, t.y - 42);
            // dealHit 走常规击退分支时会把 grounded 置 false；霸体 / 格挡分支不会，
            // 用这个差异判断这一下到底有没有铲实
            if (!guarded && !t.skillState && !t.dead && t.hp < hp0 && !t.grounded) {
              // 挑到「刚好还在平射弹道里」的高度（约 60px），然后在空中挂住 0.85 秒：
              // 太高就打不中，太短就没有输出窗口。滞空期间硬直同步拉满，
              // 敌人在落地前完全无法操作，远程可以安心补一到两发
              t.vy = Math.min(t.vy, -290 * (t.knockMult || 1));
              t.vx = f.facing * 300 * (t.knockMult || 1);
              t.juggleT = Math.max(t.juggleT, .85);
              t.hitstun = Math.max(t.hitstun, .82);
              dust(t.x, t.y, 10, '#cbd5e1');
              rings.push({ x: t.x, y: t.y - 26, t: 0, dur: .34, heavy: true });
              sparks(t.x, t.y - 40, f.facing, 12, '#fbbf24');
              floaters.push({ x: t.x, y: t.y - 126, t: 0, dur: .8, text: '铲飞!', color: '#0e7490', big: true });
              hitstop = Math.max(hitstop, .06);
              shake = Math.max(shake, 9);
            }
          }
        }
      }
      // 消费缓存输入：攻击冷却结束或前一段攻击收招时立即衔接
      if (f.buffer > 0 && !f.attack && f.atkCooldown <= 0 && f.hitstun <= 0 && f.stunT <= 0 && f.slideT <= 0) {
        const type = f.bufferType; f.buffer = 0;
        requestAttack(f, type);
      }
      // 近战攻击时小幅前冲，保证连招能衔接
      if (f.attack && f.attack.weapon.type === 'melee' && f.attack.t / f.attack.dur < .5) {
        f.vx = lerp(f.vx, f.facing * 175, 1 - Math.exp(-dt * 14));
      }
      // 远程射击 / 等离子连发时站定：清掉奔跑惯性，避免边跑边射还继续向前滑
      if ((f.attack && f.attack.weapon.type === 'projectile') ||
          (f.skillState && f.skillState.id === 'plasmaBurst')) {
        f.vx = lerp(f.vx, 0, 1 - Math.exp(-dt * 16));
      }
      updateAttack(f, dt);
      updateSkill(f, dt);
    }

    // 物理（受击/倒地/麻痹时逐渐停下，避免被击飞后无限滑行）
    if (f.hitstun > 0 || f.stunT > 0 || f.dead) f.vx *= Math.exp(-dt * 5);
    // 主动起跳（离地且向上）时身体拉伸
    if (f.wasGrounded && !f.grounded && f.vy < -300) {
      f.squash = -.30; f.squashV = 0;
    }
    f.wasGrounded = f.grounded;
    // 强风（竹林）：直接位移，不会被起步/刹车的速度插值抵消；双方同等受影响
    if (zoneType === 'wind' && !f.dead) f.x += windDir * 70 * dt;
    // 铲飞滞空：被挑到半空的人下坠明显变慢，在空中悬出一个小窗口，
    // 远程武器正好利用这段时间补枪——这就是「铲飞后的输出时间」
    let grav = 1520;
    if (f.juggleT > 0) {
      f.juggleT -= dt;
      grav *= .45;
    }
    f.vy += grav * dt;
    const y0 = f.y;
    f.x += f.vx * dt; f.y += f.vy * dt;
    if (f.x < 54) { f.x = 54; f.vx = 0; }
    if (f.x > WORLD_W - 54) { f.x = WORLD_W - 54; f.vx = 0; }
    // 落地：地面（缺口处不接住）与单向平台（只在从上方落下时踩住）
    let landY = null;
    if (f.vy >= 0) {
      if (!inPit(f.x) && f.y >= GROUND) landY = GROUND;
      for (const p of plats) {
        if (f.x < p.x - 6 || f.x > p.x + p.w + 6) continue;
        if (y0 <= p.y + 1.5 && f.y >= p.y && (landY === null || p.y < landY)) landY = p.y;
      }
    }
    if (landY !== null) {
      if (!f.grounded && f.vy > 180) {
        dust(f.x, f.y, 8, '#cbd5e1');
        // 落地冲击：下坠越快压缩越明显，并带轻微镜头震动
        f.squash = Math.min(.42, f.vy / 2600);
        f.squashV = -f.squash * 3;
        shake = Math.max(shake, Math.min(6, f.vy / 130));
        SFX.land(f.vy / 900);
      }
      f.y = landY; f.vy = 0; f.grounded = true; f.juggleT = 0;
    } else f.grounded = false;
    // 机关：岩浆 / 冰面 / 电地板 / 缺口 / 弹跳板
    applyTerrain(f, dt);

    // 状态判定
    if (f.dead) f.state = 'dead';
    // 技能霸体期间保持出手姿势：挨了轻击也继续把招式打完
    else if (f.skillState) f.state = 'skill';
    else if (f.hitstun > 0) f.state = 'hit';
    else if (f.blocking) f.state = 'block';
    else if (f.slideT > 0) f.state = 'slide';
    else if (f.attack) f.state = 'attack';
    else if (!f.grounded) f.state = f.vy < 0 ? 'jump' : 'fall';
    else if (Math.abs(f.vx) > 28) f.state = 'run';
    else f.state = 'idle';

    // 脚步：跑动时按速度打节拍，玩家声大、敌人声小
    f.stepT -= dt;
    if (f.stepT <= 0 && f.grounded && f.state === 'run' && f.slideT <= 0 && !f.dead) {
      SFX.step(f.isPlayer);
      f.stepT = clamp(.36 - Math.abs(f.vx) / 1500, .17, .34);
    }

    // 骨骼姿态平滑过渡
    let target;
    if (f.state === 'dead') target = deadPose();
    else if (f.state === 'hit') target = hitPose(f);
    else if (f.state === 'block') target = blockPose(f);
    else if (f.state === 'slide') target = slidePose();
    else if (f.state === 'skill') target = skillPose(f);
    else if (f.state === 'attack') target = attackPose(f);
    else if (f.state === 'jump') target = jumpPose();
    else if (f.state === 'fall') target = fallPose();
    else if (f.state === 'run') target = runPose(f);
    else target = idlePose(f);
    // 姿态过渡按状态分级：攻击/受击最快，起跳滑铲其次，日常待机最柔
    const poseRate = f.attack || f.skillState || f.state === 'hit' || f.state === 'block' ? 48
      : f.state === 'jump' || f.state === 'fall' || f.state === 'slide' || f.state === 'dead' ? 34
      : 17;
    const rate = 1 - Math.exp(-dt * poseRate);
    for (const k in target) f.pose[k] = lerp(f.pose[k], target[k], rate);
    // 转身：渲染朝向平滑过渡，经过 0 时身体被压扁，像真的翻了个面
    f.faceX = lerp(f.faceX, f.facing, 1 - Math.exp(-dt * 20));
    if (Math.abs(f.faceX) < .12) f.faceX = (f.facing > 0 ? 1 : -1) * .12;
    if (f.spawnFlash > 0) f.spawnFlash = Math.max(0, f.spawnFlash - dt);
    // 残影采样：滑铲与高速击飞时每 45ms 留一格骨架
    f.ghostT -= dt;
    const godRush = !!(f.skillState && f.skillState.id === 'godRush');
    const wantGhost = !perfLow && (f.slideT > 0 || Math.abs(f.vx) > 470 || (f.hitstun > .18 && Math.abs(f.vx) > 280));
    if (wantGhost && f.ghostT <= 0) {
      // 诸神冲刺采样更密、留得更久：跑过去之后整条路上还挂着金色的残影
      f.ghostT = godRush ? .026 : .045;
      f.ghosts.push({
        x: f.x, y: f.y, pose: Object.assign({}, f.pose), faceX: f.faceX,
        slide: f.state === 'slide', life: godRush ? .3 : .2, max: godRush ? .3 : .2,
        // 诸神冲刺的残影染成金色：和普通滑铲 / 击飞的灰色残影区分开
        tint: godRush ? '#d97706' : null,
      });
      if (f.ghosts.length > (godRush ? 11 : 4)) f.ghosts.shift();
    }
    for (let i = f.ghosts.length - 1; i >= 0; i--) {
      f.ghosts[i].life -= dt;
      if (f.ghosts[i].life <= 0) f.ghosts.splice(i, 1);
    }
    // 扇形刀光残影：出手后继续淡出 0.22 秒，快到看不见的一刀也能留下轨迹
    if (f.slashFan) {
      f.slashFan.t -= dt;
      if (f.slashFan.t <= 0) f.slashFan = null;
    }
    // 落地压缩/起跳拉伸：阻尼弹簧回弹
    f.squashV += (-f.squash * 260 - f.squashV * 22) * dt;
    f.squash += f.squashV * dt;
    // 神铸武器：持有时刃身/枪口不断往上飘金色火星，站着不动也像在“呼吸”
    if (f.weapon.god && !perfLow && !f.dead) {
      f.godMoteT = (f.godMoteT || 0) - dt;
      if (f.godMoteT <= 0) {
        f.godMoteT = rand(.18, .34);
        particles.push({
          x: f.x + f.facing * rand(6, 28), y: f.y - rand(44, 96),
          vx: rand(-16, 16), vy: rand(-46, -16),
          life: rand(.4, .8), max: .8,
          color: Math.random() < .5 ? '#fbbf24' : '#fde68a',
          size: rand(1.2, 2.4), g: -18,
        });
      }
    }
  }

  function updateAttack(f, dt) {
    const a = f.attack;
    if (!a) return;
    a.t += dt;
    const p = a.t / a.dur;
    // 等离子炮蓄力更久，蓄力期间能量向炮口汇聚
    if (a.weapon.id === 'plasma' && !a.spawned && p > .12) {
      if (Math.random() < dt * 34) {
        const ang = rand(-Math.PI, Math.PI), r = rand(30, 54);
        const mx = f.x + f.facing * 58, my = f.y - 62;
        particles.push({
          x: mx + Math.cos(ang) * r, y: my + Math.sin(ang) * r,
          vx: -Math.cos(ang) * r * 4 - f.facing * 40, vy: -Math.sin(ang) * r * 4,
          life: .18, max: .18, color: '#fca5a5', size: rand(1.4, 3), g: 0,
        });
      }
    }
    // 双光剑：剑锋扫过的主动帧本身就是弹反窗口——真正「挥在来招上」才拨得开，
    // 早挥（还在起手）或晚挥（已经收招）都会照常挨打。拨中即免伤并震退对手，
    // 这是双光剑短射程（72）低伤害（8）换来的对拼手段
    if (a.weapon.id === 'saber' && !a.parryArmed && p >= .22 && saberFormOf(f) === 'dual') {
      a.parryArmed = true;
      // 诸神版：挥剑即弹反，窗口更宽
      f.parryT = Math.max(f.parryT, a.weapon.god ? .17 : .11);
      f.saberGuardT = Math.max(f.saberGuardT, a.weapon.god ? .2 : .13);
    }
    // 跳劈：举斧到位后整个人加速下坠，斧刃跟着一起落下去
    if (a.air && !a.dived && p >= .26) {
      a.dived = true;
      f.vy = Math.max(f.vy, 950);
      f.vx *= .35;
      shake = Math.max(shake, 5);
      dust(f.x, f.y, 6, '#cbd5e1');
    }
    const spawnAt = a.weapon.id === 'plasma' ? .62 : .40;
    if (!a.spawned && a.weapon.type === 'projectile' && p >= spawnAt) {
      a.spawned = true;
      if (a.weapon.id === 'disc') spawnDisc(f, a, false);
      else spawnProjectile(f, a);
    }
    if (!a.hit && a.weapon.type === 'melee' && p >= (a.air ? .26 : .29) && p <= (a.air ? .74 : .60)) {
      // 一次挥砍可以同时扫到多个对手（多敌人时前排一起吃伤害）
      for (const t of foes(f)) {
        // 大体型目标：命中盒按体型向外扩，否则刀刃停在身上却判不中
        const pad = (t.sizeMul - 1) * 34;
        const forward = (t.x - f.x) * f.facing;
        // 跳劈是往下砍的：判定「脚下」的目标，不再要求双方身体大致等高
        const inY = a.air
          ? (t.y > f.y - 90 - pad && t.y < f.y + 190 + pad)
          : Math.abs(f.y - t.y) < 95 + pad;
        if (forward > -14 - pad && forward < a.range + pad && inY && !(t.slideT > 0 && a.type !== 'heavy')) {
          a.hit = true;
          dealHit(f, t, a.dmg, a.knock, a.type === 'heavy' || a.air,
            f.x + f.facing * Math.min(forward, a.range), t.y - 54, false, a.guardBreak);
          if (a.air) {
            // 砍中后继续加速砸向地面，落地那一下才算收招
            f.vy = Math.max(f.vy, 900);
            f.vx *= .35;
            shake = Math.max(shake, 12);
            hitstop = Math.max(hitstop, .05);
            rings.push({ x: t.x, y: t.y - 24, t: 0, dur: .34, heavy: true });
            dust(t.x, t.y, 12, '#cbd5e1');
          }
        }
      }
    }
    if (a.t >= a.dur) {
      // 近战挥空：补一道风声，打没打中能听出来；同时留出一段破绽给对手抓
      if (!a.hit && a.weapon.type === 'melee') {
        SFX.whiff(a.weapon.id, f.isPlayer ? 1 : .55);
        f.whiffT = .34;
      }
      f.attack = null;
      if (f.buffer > 0 && f.comboTimer > 0) { const type = f.bufferType; f.buffer = 0; requestAttack(f, type); }
    }
  }

  function spawnProjectile(f, a) {
    const w = a.weapon;
    const muzzleX = f.x + f.facing * 42, muzzleY = f.y - 62;
    if (w.id === 'plasma') {
      spawnPlasma(f, { dmg: a.dmg, knock: a.knock, vy: a.type === 'heavy' ? -18 : -4 });
      return;
    }
    // 诸神·枪械：每第 5 次普攻换成一发穿甲弹——贯穿整条弹道、无视格挡
    if (w.god && w.id === 'gun') {
      f.apShots = (f.apShots || 0) + 1;
      if (f.apShots % (w.apEvery || 5) === 0) {
        projectiles.push({
          x: muzzleX, y: muzzleY, vx: f.facing * 1750, vy: 0, gravity: 0,
          dmg: 22 * f.dmgMult, knock: 240, heavy: true,
          owner: f, type: 'apRound', life: 1.1, color: '#f59e0b',
          pierce: true, guardBreak: true, hitSet: [], burst: true,
        });
        rings.push({ x: muzzleX, y: muzzleY, t: 0, dur: .26, rgb: '251,191,36', radius: 42, spokes: 6, ringSpokes: true });
        sparks(muzzleX, muzzleY, f.facing, 9, '#fbbf24');
        shake = Math.max(shake, 8);
        SFX.swing('gun');
        return;
      }
    }
    const sp = w.projSpeed * (a.type === 'heavy' ? .9 : 1);
    projectiles.push({
      x: muzzleX, y: muzzleY,
      vx: f.facing * sp, vy: a.type === 'heavy' ? -40 : -10,
      gravity: w.projGravity, dmg: a.dmg, knock: a.knock, heavy: a.type === 'heavy',
      owner: f, type: w.id, life: 1.6, color: w.color,
    });
    dust(muzzleX, muzzleY, 5, '#f59e0b');
    // 诸神·枪械的每次普通射击也挂一圈金色枪口环：连射时枪口一直在闪
    if (w.god && w.id === 'gun' && !perfLow) {
      rings.push({ x: muzzleX, y: muzzleY, t: 0, dur: .15, rgb: '253,230,138', radius: 24, spokes: 4, ringSpokes: true });
    }
    shake = Math.max(shake, w.id === 'gun' ? 7 : 2);
  }

  // ---------- 等离子炮：蓄力能量弹，命中/触地/抵达射程后爆炸 ----------
  function spawnPlasma(f, o = {}) {
    const dir = o.dir || f.facing;
    const sp = o.speed || f.weapon.projSpeed || 730;
    projectiles.push({
      x: f.x + dir * 58, y: f.y - 62,
      vx: dir * sp, vy: o.vy || 0, gravity: 0,
      dmg: o.dmg || f.weapon.damage * f.dmgMult, knock: o.knock || f.weapon.knock,
      heavy: true, owner: f, type: 'plasma', life: o.life || .98,
      color: '#dc2626', skill: !!o.skill, burst: !!o.skill,
      explodeR: o.explodeR || 112, trail: 0, spin: 0,
    });
    sparks(f.x + dir * 62, f.y - 62, dir, 6, '#fca5a5');
    f.plasmaHeat = 1;
    f.plasmaRecoil = 1;
    shake = Math.max(shake, 5);
    SFX.swing('plasma');
  }

  // 范围爆炸：中心伤害最高，边缘衰减；击退方向以爆点为准向外推
  function explodePlasma(p) {
    const R = p.explodeR || 126;
    rings.push({ x: p.x, y: p.y, t: 0, dur: .42, heavy: true, radius: R * .92 });
    rings.push({ x: p.x, y: p.y, t: 0, dur: .6, heavy: false, radius: R * 1.08 });
    for (let i = 0; i < 22; i++) {
      const a = rand(0, Math.PI * 2), sp = rand(120, 520);
      particles.push({
        x: p.x, y: p.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - rand(20, 120),
        life: rand(.22, .6), max: .6, color: i % 3 ? '#f87171' : '#fde68a', size: rand(2, 5), g: 360,
      });
    }
    shake = Math.max(shake, 15);
    hitstop = Math.max(hitstop, .05);
    SFX.boom();
    // 爆炸范围内所有对手一起吃伤害（多敌人时一发可以炸到一片）
    for (const t of foes(p.owner)) {
      const dx = t.x - p.x, dy = (t.y - 52) - p.y;
      const d = Math.hypot(dx, dy);
      if (d > R + 26) continue;
      // 距爆心 36px 内满伤，边缘衰减到 45%
      const falloff = clamp(1 - Math.max(0, d - 36) / (R + 26 - 36) * .55, .45, 1);
      // 滑铲中的目标大幅减免爆炸伤害与击退：这是近战面对炮火时唯一的答案，
      // 减免给足（65%），否则远程一炮就能把人推回原地，永远进不来
      const grazed = t.slideT > 0;
      const k = p.knock * (0.7 + .3 * falloff) * (grazed ? .45 : 1);
      dealHit(p.owner, t, p.dmg * falloff * (grazed ? .35 : 1), k, true, p.x, p.y, true);
      if (!t.dead) {
        // 覆盖 dealHit 按攻击者朝向的击退，改为从爆心向外推。
        // 浮空压得比较低：爆炸的作用是掉血和打断，不该顺带把人送出一整个身位
        const dir = Math.sign(t.x - p.x) || p.owner.facing;
        t.vx = dir * k * 0.9;
        t.vy = Math.min(t.vy, grazed ? -70 : -140);
      }
    }
  }

  // ---------- 诸神·枪械的榴弹：抛物线飞出，落地/命中即爆，范围击飞 ----------
  function explodeGrenade(p) {
    const R = 158;
    rings.push({ x: p.x, y: p.y, t: 0, dur: .5, heavy: true, radius: R * .78 });
    rings.push({ x: p.x, y: p.y, t: 0, dur: .74, heavy: false, radius: R, rgb: '251,146,60' });
    // 内两层金环 + 白热芯：先是一下刺眼的白，再散成橙色冲击波
    rings.push({ x: p.x, y: p.y, t: 0, dur: .6, heavy: false, radius: R * .56, rgb: '253,230,138' });
    rings.push({ x: p.x, y: p.y, t: 0, dur: .36, heavy: true, radius: R * .3, rgb: '255,251,235' });
    particles.push({ x: p.x, y: p.y, vx: 0, vy: 0, life: .32, max: .32, color: '#fde68a', size: 92, g: 0, glow: true });
    for (let i = 0; i < 30; i++) {
      const a = rand(0, Math.PI * 2), sp = rand(150, 660);
      particles.push({
        x: p.x, y: p.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - rand(40, 220),
        life: rand(.3, .72), max: .72,
        color: i % 4 === 0 ? '#fde68a' : (i % 4 === 1 ? '#fb923c' : '#f97316'),
        size: rand(2, 5.2), g: 520,
      });
    }
    dust(p.x, GROUND, 22, '#e7d8bf');
    particles.push({ x: p.x, y: p.y, vx: 0, vy: 0, life: .3, max: .3, color: '#f97316', size: 62, g: 0, glow: true });
    // 上升的余烬 + 地面焦痕：爆炸过去之后，这一片还“烫”着
    for (let i = 0; i < 12; i++) {
      particles.push({
        x: p.x + rand(-52, 52), y: p.y + rand(-10, 18),
        vx: rand(-70, 70), vy: rand(-190, -70),
        life: rand(.45, .95), max: .95, color: i % 3 ? '#fb923c' : '#fde68a',
        size: rand(1.4, 3.2), g: -60,
      });
    }
    gouges.push({ x1: p.x - 76, x2: p.x + 76, y: GROUND - 1, t: 0, dur: .9, w: 3.4 });
    godFlash = Math.max(godFlash, .32);
    shake = Math.max(shake, 17);
    hitstop = Math.max(hitstop, .07);
    SFX.boom();
    for (const t of foes(p.owner)) {
      const dx = t.x - p.x;
      // 目标按「身体竖线」算，而不是一个点：爆点落在身体高度区间内时垂直差记 0，
      // 这样站在一层平台上被贴面引爆，也不会因为脚底比爆心高 80px 就判空。
      const vTop = t.y - 118 * t.sizeMul, vBot = t.y + 12;
      const vGap = p.y < vTop ? vTop - p.y : (p.y > vBot ? p.y - vBot : 0);
      const d = Math.hypot(dx, vGap * .82);
      if (d > R + 24) continue;
      const fall = clamp(1 - Math.max(0, d - 40) / (R + 24 - 40) * .5, .5, 1);
      dealHit(p.owner, t, p.dmg * fall, 640 * fall, true, t.x, t.y - 58, true, true);
      if (!t.dead) {
        // 榴弹的核心是「炸飞」：垂直方向给足，横向从爆心向外推
        const dir = Math.sign(dx) || p.owner.facing;
        t.vx = dir * 560 * fall * (t.knockMult || 1);
        t.vy = Math.min(t.vy, -640 * fall * (t.knockMult || 1));
        t.grounded = false;
      }
    }
  }

  // ---------- 飞盘：去程 → 回程 / 技能版左右反弹 ----------
  function spawnDisc(f, a, isSkill) {
    const sp = isSkill ? 1220 : f.weapon.projSpeed;
    const dir = f.facing;
    projectiles.push({
      x: f.x + dir * 42, y: f.y - 62,
      vx: dir * sp, vy: 0, gravity: 0,
      dmg: (isSkill ? 10 : a.dmg) * f.dmgMult,
      knock: isSkill ? 170 : a.knock,
      heavy: false, owner: f,
      type: isSkill ? 'discSkill' : 'disc',
      life: isSkill ? 6 : 2.5,
      color: isSkill ? '#f59e0b' : '#0ea5e9',
      skill: !!isSkill, burst: true, spin: 0, returned: false,
      disc: {
        phase: 'out', speed: sp, dir,
        originX: f.x, baseY: f.y - 62,
        maxDist: isSkill ? Infinity : a.range,
        bounces: 0, maxBounces: isSkill ? 3 : 0,
        hitOut: false, hitBack: false, hitCd: 0,
      },
    });
    SFX.swing('sword');
  }
  // ---------- 双光剑投掷：合并成双刃、旋转飞出后回手，去程/回程各命中一次 ----------
  function spawnSaberThrow(f) {
    // 诸神·双光剑的投掷：飞得更快更远，且去程/回程每次命中都麻痹 1 秒
    const god = !!f.weapon.god;
    const dir = f.facing, sp = god ? 1520 : 980;
    projectiles.push({
      x: f.x + dir * 44, y: f.y - 62,
      vx: dir * sp, vy: 0, gravity: 0,
      dmg: (god ? 34 : 24) * f.dmgMult, knock: god ? 340 : 300,
      heavy: true, owner: f, type: 'saberThrow',
      life: god ? 2.8 : 3, color: god ? '#fbbf24' : '#22d3ee',
      skill: true, burst: true, spin: 0, returned: false,
      paralyzeOnHit: god ? 1 : 0,
      disc: {
        phase: 'out', speed: sp, dir,
        originX: f.x, baseY: f.y - 62,
        maxDist: god ? 660 : 420,
        bounces: 0, maxBounces: 0,
        hitOut: false, hitBack: false, hitCd: 0,
      },
    });
    sparks(f.x + dir * 46, f.y - 62, dir, god ? 14 : 10, god ? '#fde68a' : '#67e8f9');
    shake = Math.max(shake, god ? 7 : 5);
    SFX.swing('saber');
  }
  // 麻痹：2 秒内无法行动，可被攻击但不打断计时以外的东西
  function paralyze(f, secs) {
    if (f.dead) return;
    // 霸体技能（诸神三段冲刺）不吃控制：麻痹不生效，技能继续推进
    if (f.skillState && f.skillState.noBreak) {
      f.blockFlash = Math.max(f.blockFlash, .28);
      floaters.push({ x: f.x, y: f.y - 150, t: 0, dur: .5, text: '霸体', color: '#b45309' });
      return;
    }
    f.stunT = Math.max(f.stunT, secs);
    f.blocking = false; f.parryT = 0;
    f.attack = null; f.buffer = 0; f.skillState = null;
    f.vx = 0;
    rings.push({ x: f.x, y: f.y - 58, t: 0, dur: .32, heavy: true });
    sparks(f.x, f.y - 58, 1, 12, '#fde68a');
    sparks(f.x, f.y - 40, -1, 8, '#a5f3fc');
    floaters.push({ x: f.x, y: f.y - 136, t: 0, dur: 1.1, text: `麻痹 ${secs}s`, color: '#b45309', big: true });
  }
  function updateDisc(p, dt) {
    const d = p.disc;
    d.hitCd = Math.max(0, d.hitCd - dt);
    p.spin += dt * (d.phase === 'out' ? 24 : -28);
    p.y = d.baseY; // 飞盘水平飞行
    if (d.phase === 'out') {
      p.x += p.vx * dt;
      // 所有飞盘碰到地图左右边缘都会反弹
      if (p.x < 42 || p.x > WORLD_W - 42) {
        p.x = clamp(p.x, 42, WORLD_W - 42);
        p.vx = -p.vx; d.bounces++;
        sparks(p.x, p.y, Math.sign(p.vx), 6, d.maxBounces > 0 ? '#fbbf24' : '#bae6fd');
        shake = Math.max(shake, 3);
        if (d.maxBounces > 0 && d.bounces >= d.maxBounces) d.phase = 'back';
      }
      // 普攻飞盘飞够距离后回程；技能飞盘靠反弹次数结束
      if (d.maxBounces === 0 && Math.abs(p.x - d.originX) >= d.maxDist) {
        d.phase = 'back';
        p.vx = -Math.sign(p.vx) * d.speed * .8;
      }
    } else {
      const dx = p.owner.x - p.x;
      p.vx = Math.sign(dx) * Math.max(d.speed * .72, Math.abs(dx) * 6);
      p.x += p.vx * dt;
      if (Math.abs(dx) < 26) {
        p.returned = true;
        dust(p.owner.x, p.owner.y - 58, 6, '#bae6fd');
      }
    }
  }

  // 局末结算：玩家倒下 = 落败；全部敌人倒下 = 胜利。只结算一次
  function resolveRound(winner, target) {
    if (roundResolved) return;
    roundResolved = true;
    roundWinner = winner;
    const fx = target ? target.x : HOME_X();
    const fy = target ? target.y : GROUND;
    if (winner === 'player') {
      playerWins++;
      score += 200 * wave;
      floaters.push({ x: fx, y: fy - 104, t: 0, dur: 1.3, text: MODES[gameMode].boss ? 'BOSS 击破!' : '我方 +1', color: '#16a34a', big: true });
    } else {
      enemyWins++;
      floaters.push({ x: fx, y: fy - 104, t: 0, dur: 1.3, text: '敌方 +1', color: '#dc2626', big: true });
    }
    // 冻结战斗输入，用 0.9s 播放击倒表现，再弹出局末结算
    hitstop = 0;
    roundEndT = .9;
    gameState = 'roundEnd';
  }

  // 击败判定：倒下一个不一定是本局结束（多敌人时清完才算赢）
  function onDefeat(attacker, target) {
    if (target.dead) return;
    // 训练场：靶子打空就回满继续挨打，玩家也不会真正倒下（方便反复试按键与连招）
    if (training && (target.isDummy || target.isPlayer)) {
      target.hp = target.maxHp;
      floaters.push({
        x: target.x, y: target.y - 122, t: 0, dur: 1.1,
        text: target.isDummy ? '靶子重置' : '训练场 · 已回满', color: '#0891b2', big: true,
      });
      return;
    }
    if (attacker && attacker !== target) attacker.stats.kills++;
    target.dead = true; target.state = 'dead'; target.attack = null; target.skillState = null;
    target.respawnT = 1.7;
    // 沿攻击来向飞出；机关致死（无攻击者）就朝背向场地中心的方向倒
    const dir = attacker ? (Math.sign(target.x - attacker.x) || attacker.facing)
      : Math.sign(target.x - WORLD_W / 2) || 1;
    target.vy = -330; target.vx = dir * 300;
    SFX.kill(); shake = 22;
    if (roundResolved) return;
    // 击倒对面才算战果；同归于尽的极端情况交给后续队伍判定
    if (target.team === 1) {
      score += 120 * wave;
      floaters.push({ x: target.x, y: target.y - 100, t: 0, dur: 1.1, text: '击倒!', color: '#b45309', big: true });
    }
    // 一方全灭才结算：我方倒完 = 落败，敌方倒完 = 胜利
    if (aliveOf(target.team).length === 0) resolveRound(target.team === 0 ? 'enemy' : 'player', target);
  }

  // 结算缓冲结束：显示局末界面。比分只读结算标记，不在此处再次累加
  function finishRound() {
    if (gameState !== 'roundEnd') return;
    gameState = 'over';
    SFX.round(roundWinner === 'player');
    paused = false;
    const bossMode = !!MODES[gameMode].boss;
    const title = document.getElementById('roundTitle');
    title.innerHTML = bossMode
      ? (roundWinner === 'player' ? '首领<em>击破</em>' : '挑战<em>失败</em>')
      : (roundWinner === 'player' ? '本局<em>胜利</em>' : '本局<em>落败</em>');
    document.getElementById('roundTag').classList.toggle('win', roundWinner === 'player');
    title.classList.toggle('win', roundWinner === 'player');
    document.getElementById('roundTag').textContent = bossMode
      ? (roundWinner === 'player' ? 'BOSS DOWN · 挑战成功' : 'BOSS ALIVE · 再来一次')
      : (roundWinner === 'player' ? 'ROUND WIN · 我方得分 +1' : 'ROUND LOSE · 敌方得分 +1');
    document.getElementById('nextRoundBtn').textContent = bossMode ? '再战一次' : '进入下一局';
    document.getElementById('playerScore').textContent = String(playerWins);
    document.getElementById('enemyScore').textContent = String(enemyWins);
    document.getElementById('roundNote').textContent = bossMode
      ? `${MODES[gameMode].title} · ${activeMap.name} · 最高连击 ${bestCombo}`
      : `${MODES[gameMode].title} · 第 ${wave} 局 · 最高连击 ${bestCombo}`;
    renderRoundStats();
    document.getElementById('overScreen').classList.remove('hidden');
  }

  // 结算战报：逐人总伤害与占比，外加承受 / 击倒 / 命中率 / 格挡弹反 / 最高连击。
  // 全部数字取自本局 fighter.stats；伤害最高者（并列则一并）加金色标记
  function renderRoundStats() {
    const host = document.getElementById('roundStatRows');
    if (!host) return;
    const rows = fighters
      .filter(f => f.stats)
      .map(f => ({ f, s: f.stats }))
      .sort((a, b) => b.s.dmg - a.s.dmg || b.s.kills - a.s.kills || a.f.name.localeCompare(b.f.name));
    const total = rows.reduce((n, r) => n + r.s.dmg, 0);
    // 并列判断按显示出来的整数伤害走，四舍五入后一样就是并列
    const peak = rows.length ? Math.round(rows[0].s.dmg) : 0;
    // 占比用最大余数法取整：每一行都是整数百分比，合起来正好 100
    const raw = rows.map(r => (total > 0 ? r.s.dmg / total * 100 : 0));
    const pct = raw.map(v => Math.floor(v));
    if (total > 0) {
      let left = 100 - pct.reduce((a, b) => a + b, 0);
      const order = raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]);
      for (let k = 0; k < order.length && left > 0; k++, left--) pct[order[k][1]]++;
    }

    host.innerHTML = rows.map(({ f, s }, i) => {
      const dmg = Math.round(s.dmg);
      // 分量条长度直接等于占比，和右边的百分比数字一致
      const width = clamp(pct[i], 0, 100);
      const mvp = peak > 0 && dmg === peak;
      // 技能是多段命中（一段技能只算一次出手），命中率可能超过 100%，封顶后更直观
      const acc = s.swings > 0 ? Math.min(100, Math.round(s.hits / s.swings * 100)) : null;
      const accTxt = acc === null ? '—' : `${acc}%`;
      const guard = s.parries > 0 ? `格挡 ${s.blocks} · 弹反 ${s.parries}` : `格挡 ${s.blocks}`;
      // 非锁定武器模式中途会换武器：取本局打出伤害最多的那把作为「主用」
      const byList = Object.entries(s.by || {}).sort((a, b) => b[1] - a[1]);
      // 战报按本局武器池取名：诸神模式里长枪要显示成「诸神·长枪」，不能回落成普通长枪
      const pool = godMode() ? GODS_WEAPONS : WEAPONS;
      // 锁定武器的模式本局只有一把武器，直接用实际装备的对象——神器与它的原版同 id，
      // 按 id 反查会把「普通长枪」错认成「诸神·长枪」；混合模式才按伤害统计反查主用武器
      const w = (MODES[gameMode].fixedWeapon || !byList.length)
        ? f.weapon
        : (pool.find(x => x.id === byList[0][0]) || f.weapon);
      const wpTip = byList.length > 1 ? `本局换过 ${byList.length} 把武器，主用 ${w.name}` : `本局武器：${w.name}`;
      const wpGod = !!w.god;
      return `<div class="dc-row${mvp ? ' mvp' : ''}">` +
        `<span class="dc-name"><i style="--ec:${f.color}"></i><span class="dc-nm">${f.name}</span>` +
          `<span class="dc-team${f.team === 1 ? ' foe' : ''}">${f.team === 1 ? '敌方' : '我方'}</span>` +
          `<span class="dc-wp" title="${wpTip}"><svg class="wico${wpGod ? ' god' : ''}"><use href="#w-${w.id}${wpGod ? '-god' : ''}"/></svg>${w.name}</span>` +
        `</span>` +
        `<span class="dc-meta"><span>承受 <b>${Math.round(s.taken)}</b></span>` +
          `<span>击倒 <b>${s.kills}</b></span>` +
          `<span>命中 <b>${accTxt}</b></span>` +
          `<span>${guard}</span>` +
          `<span>最高连击 <b>${s.best}</b></span></span>` +
        `<span class="dc-dmg">${dmg}<em>${pct[i]}%</em>${mvp ? '<b class="dc-badge">伤害最高</b>' : ''}</span>` +
        `<span class="dc-bar"><b style="width:${width.toFixed(1)}%"></b></span>` +
        `</div>`;
    }).join('');
  }

  // 进入下一局：只重置单局数据，累计局分保留；状态先行切换以挡住重复触发
  function startNextRound() {
    if (gameState !== 'over') return;
    // BOSS 战是一场定胜负：再战一次从零开始，得分与局数都不累积
    if (MODES[gameMode].boss) {
      gameState = 'playing';
      resetGame();
      document.getElementById('overScreen').classList.add('hidden');
      initAudio();
      return;
    }
    gameState = 'playing';
    wave++;
    resetRound();
    document.getElementById('overScreen').classList.add('hidden');
    initAudio();
  }

  function dealHit(attacker, target, dmg, knock, heavy, hx, hy, burst = false, guardBreak = false, chain = 0) {
    // 局末结算阶段冻结伤害，防止结算后继续改变血量或触发二次判定
    if (gameState !== 'playing') return;
    // burst：同一技能齐射的多发投射物，彼此不再被上一发的无敌帧吃掉
    if (target.dead || (target.invuln > 0 && !burst)) return;
    // 格挡：只有正面来的攻击有效，背后攻击照常命中；光剑切换/单手挥击的弹反罩不分正反面
    const front = Math.sign(attacker.x - target.x) === target.facing;
    const omniGuard = target.saberGuardT > 0;
    const guarding = target.blocking || omniGuard;
    if (guarding && (front || omniGuard)) {
      if (guardBreak) {
        // 破防：战斧这一类重兵器直接把格挡砸开，弹反也来不及举，
        // 之后照常按全额伤害结算，并给目标一段无法立刻再举盾的空窗
        target.blocking = false; target.parryT = 0; target.saberGuardT = 0;
        target.saberPulseT = 0; target.aiBlockT = 0;
        target.blockCd = Math.max(target.blockCd, .45);
        target.blockFlash = .5;
        rings.push({ x: hx, y: hy, t: 0, dur: .4, heavy: true });
        sparks(hx, hy, target.facing, 18, '#fbbf24');
        floaters.push({ x: target.x, y: target.y - 142, t: 0, dur: .95, text: '破防!', color: '#b91c1c', big: true });
        hitstop = Math.max(hitstop, .07);
        shake = Math.max(shake, 12);
        SFX.block();
      } else if (target.parryT > 0) {
        // 弹反成功：免伤，攻击者硬直并被震退，自身获得反击增伤
        target.parryT = 0; target.blockCd = .55; target.parryBoostT = 2.2; target.blockFlash = .5;
        // 霸体冲刺无视弹反的打断：这一下仍然免伤，但人不停、不后退，继续贯穿
        const unstoppable = attacker.skillState && attacker.skillState.noBreak;
        attacker.hitstun = Math.max(attacker.hitstun, unstoppable ? 0 : (heavy ? .7 : .5));
        attacker.attack = null; attacker.buffer = 0;
        if (!unstoppable) {
          attacker.skillState = null;
          attacker.vx = -attacker.facing * 320; attacker.vy = -90; attacker.grounded = false;
        } else {
          floaters.push({ x: attacker.x, y: attacker.y - 158, t: 0, dur: .6, text: '霸体 · 贯穿', color: '#b45309', big: true });
        }
        hitstop = .14; shake = Math.max(shake, 14);
        rings.push({ x: hx, y: hy, t: 0, dur: .45, heavy: true });
        sparks(hx, hy, target.facing, 20, '#fef08a');
        floaters.push({ x: target.x, y: target.y - 132, t: 0, dur: 1, text: '弹反!', color: '#a16207', big: true });
        if (target.isPlayer) score += 120;
        target.stats.parries++;
        SFX.parry();
        return;
      }
      if (!guardBreak) {
      // 普通格挡：伤害与击退大幅削减，不进硬直、不打断动作
      const reduced = Math.max(1, Math.round(dmg * .22));
      target.hp = Math.max(0, target.hp - reduced);
      // 战报：挡下的这一下仍算命中，削掉的伤害计入攻击者总伤害
      attacker.stats.hits++; attacker.stats.dmg += reduced;
      attacker.stats.by[attacker.weapon.id] = (attacker.stats.by[attacker.weapon.id] || 0) + reduced;
      target.stats.taken += reduced; target.stats.blocks++;
      target.blockFlash = .22;
      target.vx += attacker.facing * knock * .12;
      hitstop = .04; shake = Math.max(shake, 4);
      sparks(hx, hy, target.facing, 7, '#94a3b8');
      rings.push({ x: hx, y: hy, t: 0, dur: .2, heavy: false });
      floaters.push({ x: hx, y: hy - 12, t: 0, dur: .7, text: '格挡 ' + reduced, color: '#475569' });
      SFX.block();
      // AI 挡下这一下之后立刻反打，而不是继续站桩挨打
      if (!target.isPlayer) target.aiCounterT = .55;
      if (target.hp <= 0) { onDefeat(attacker, target); }
      return;
      }
    }
    // 弹反击增伤：下一次命中附带额外伤害
    if (attacker.parryBoostT > 0) { dmg *= 1.4; attacker.parryBoostT = 0; }
    // 连续受击递减：避免高频攻击（尤其枪械）把敌人永久锁在硬直里。
    // 玩家这边窗口放宽到 1.5s：四个人轮番上时间隔往往超过 0.85s，
    // 旧窗口会让每一拳都按「第一下」结算，硬直永远拉满
    const streak = target.hitStreakT > 0 ? Math.min(4, target.hitStreak + 1) : 1;
    target.hitStreak = streak;
    target.hitStreakT = target.isPlayer ? 1.5 : .95;
    const resist = Math.max(target.isPlayer ? .26 : .35, 1 - (streak - 1) * .2);
    dmg *= Math.max(.62, 1 - (streak - 1) * .1);
    const hpBefore = target.hp;
    target.hp = Math.max(0, target.hp - dmg);
    // 战报按「实际扣掉的血」记账（溢出伤害不算，血量定格后也不会继续滚数字）
    const applied = hpBefore - target.hp;
    attacker.stats.dmg += applied; attacker.stats.hits++;
    attacker.stats.by[attacker.weapon.id] = (attacker.stats.by[attacker.weapon.id] || 0) + applied;
    target.stats.taken += applied;
    // 连击：打中即累加，2 秒没打中或自己挨打就清零（与玩家 combo 同一套节奏）
    attacker.stats.combo++; attacker.stats.comboT = 2.0;
    attacker.stats.best = Math.max(attacker.stats.best, attacker.stats.combo);
    target.stats.combo = 0; target.stats.comboT = 0;
    target.flash = 1;
    // 记录受击相对朝向：+1 正面来拳（后仰），-1 背后偷袭（前扑）
    target.hitDir = Math.sign(attacker.x - target.x) * target.facing || 1;
    if (!burst) target.invuln = .1 + (streak - 1) * .035;
    // 技能霸体：技能进行中吃伤害但不会一碰就散，韧性被削光才算破招。
    // noBreak（诸神三段冲刺）是全程不可打断：不扣韧性、不吃硬直，伤害照常结算
    const armor = target.skillState;
    if (armor && !armor.noBreak) armor.poise -= dmg;
    if (armor && (armor.noBreak || armor.poise > 0)) {
      // 顶着打：硬直与击退大幅削弱、不被浮空，技能照常推进
      target.hitstun = Math.max(target.hitstun, armor.noBreak ? 0 : (heavy ? .15 : .08) * resist);
      target.vx += attacker.facing * knock * (armor.noBreak ? .1 : .26) * resist;
      // 一段连续受击只提示一次，避免高频攻击刷满屏幕
      if (target.armorFlash <= .05) {
        floaters.push({ x: target.x, y: target.y - 150, t: 0, dur: .45, text: '霸体', color: '#64748b' });
        SFX.block();
      }
      target.armorFlash = 1;
    } else {
      // 破招：技能被打断，返还一半冷却，避免一次失误就是整条 CD 的空窗
      if (armor) {
        const w = target.weapon;
        target.skillCd[w.id] = (target.skillCd[w.id] || 0) * .5;
        floaters.push({ x: target.x, y: target.y - 158, t: 0, dur: .9, text: '破招!', color: '#b91c1c', big: true });
        rings.push({ x: target.x, y: target.y - 58, t: 0, dur: .4, heavy: true });
        SFX.boom();
      }
      target.attack = null; target.buffer = 0; target.slideT = 0; target.skillState = null;
      // 玩家脱困：挨了一下之后的 0.4s 内不再叠加硬直（伤害与击退照常），
      // 被四人围住时最多定住一下，随后一定能还手或撤开；连续三层以上再砍一刀时长
      const graced = target.isPlayer && target.stunGraceT > 0;
      if (!graced) {
        if (target.isPlayer) target.stunGraceT = .4;
        // 玩家硬直整体更短（0.8 倍），连到第三下再砍一刀，留出还手的空档
        const soften = target.isPlayer ? (streak >= 3 ? .3 : .8) : 1;
        // BOSS 硬直再砍一刀：体型大、底盘稳，被连打也不会长时间僵住
        target.hitstun = Math.max(target.hitstun, (heavy ? .44 : .26) * resist * soften * (target.isBoss ? .6 : 1));
      }
      // 击退：正常角色按抗性递减，玩家反过来递增——越连越被打远，
      // 敌人得重新贴上来，玩家才有撤步/反击的余地
      const push = target.isPlayer ? resist * (1 + (streak - 1) * .3) : resist;
      // 大体型（BOSS）按 knockMult 削减击退与浮空，不会被轻武器一路推着走
      target.vx = attacker.facing * knock * push * target.knockMult;
      target.vy = (heavy ? -290 : -125) * resist * (target.isPlayer ? .82 : 1) * target.knockMult;
      target.grounded = false;
    }
    // 顿帧是打击感的主要来源，但八人混战时每秒十几次命中会把它反复重置，
    // 物理几乎停摆（看起来就是「卡」）。多人时只保留玩家相关的顿帧并缩短时长，
    // 再加一道冷却，避免连续命中把冻结时间叠成整段停摆
    const multiHit = fighters.length > 4;
    if ((!multiHit || attacker.isPlayer || target.isPlayer) && hitstopCd <= 0) {
      hitstop = Math.max(hitstop, (heavy ? .095 : .058) * (multiHit ? .65 : 1));
      hitstopCd = .14;
    }
    shake = Math.max(shake, heavy ? 15 : 9);
    SFX.hit(heavy, attacker.weapon.id);
    // 神铸武器：把通用命中反馈整片染金——火星、冲击环、中心辉光都换成琥珀色，
    // 一眼就能分清「这一下是普通兵器打的」还是「神器打的」
    const godHit = !!attacker.weapon.god;
    sparks(hx, hy, attacker.facing, heavy ? 18 : 11, godHit ? '#fbbf24' : (heavy ? '#f43f5e' : '#fb923c'));
    rings.push({ x: hx, y: hy, t: 0, dur: heavy ? .34 : .24, heavy, rgb: godHit ? '251,191,36' : null });
    if (godHit) {
      particles.push({ x: hx, y: hy, vx: 0, vy: 0, life: .2, max: .2, color: '#fde68a', size: heavy ? 34 : 22, g: 0, glow: true });
      if (heavy) godFlash = Math.max(godFlash, .12);
    }
    floaters.push({ x: hx, y: hy - 12, t: 0, dur: .85, text: '-' + Math.round(dmg), color: attacker.isPlayer ? '#e0453c' : '#334155', big: heavy });

    if (attacker.isPlayer) {
      combo++; comboTimer = 2.0; bestCombo = Math.max(bestCombo, combo);
      score += Math.round(dmg * 4 * (1 + combo * .05));
      // 每 10 连击给一次上行提示音
      if (combo % 10 === 0) SFX.combo(combo);
    } else {
      // AI 打中之后进入压制窗口：趁对手还在硬直就继续贴上去补刀
      attacker.aiPressT = Math.max(attacker.aiPressT, rand(.5, .95));
    }
    if (target.isPlayer) {
      // 只有玩家挨打才清空连击；队友之间的互殴不影响玩家的连招计数
      combo = 0; comboTimer = 0;
      SFX.hurt();
    }
    // 诸神·长剑的飞剑被动：这一下真的扣到血，就有 30% 概率在目标头顶唤出一把飞剑。
    // chain 只在飞剑自己的伤害里 +1，所以连环不会无限续下去
    if (applied > 0) maybeSummonGodSword(attacker, target, chain);
    if (target.hp <= 0) onDefeat(attacker, target);
  }

  // 传送箭撞到地形：发射者单方传送到落点
  function teleportOwner(p) {
    const f = p.owner;
    if (!f || f.dead || p.teleported) return;
    p.teleported = true;
    const dir = p.facing || f.facing;
    rings.push({ x: f.x, y: f.y - 58, t: 0, dur: .3, heavy: true });
    sparks(f.x, f.y - 58, dir, 10, '#a855f7');
    const nx = clamp(p.x - dir * 34, 30, WORLD_W - 30);
    f.x = nx; f.y = GROUND; f.vx = 0; f.vy = 0; f.grounded = true;
    f.invuln = Math.max(f.invuln, .3);
    f.attack = null; f.buffer = 0;
    rings.push({ x: nx, y: f.y - 58, t: 0, dur: .35, heavy: true });
    sparks(nx, f.y - 58, dir, 14, '#a855f7');
    shake = Math.max(shake, 5);
    if (f.isPlayer) SFX.swap();
  }

  // 传送箭命中敌人：双方互换位置（击杀时敌人会复活，改为玩家单方传送）
  function swapTeleport(p, target) {
    const f = p.owner;
    if (!f || f.dead || p.teleported || !target) return;
    p.teleported = true;
    const dir = p.facing || f.facing;
    const fx = f.x, tx = target.x;
    rings.push({ x: fx, y: f.y - 58, t: 0, dur: .32, heavy: true });
    sparks(fx, f.y - 58, dir, 10, '#a855f7');
    rings.push({ x: tx, y: target.y - 58, t: 0, dur: .32, heavy: true });
    sparks(tx, target.y - 58, -dir, 10, '#a855f7');
    if (!target.dead) {
      target.x = clamp(fx, 30, WORLD_W - 30); target.y = GROUND; target.grounded = true;
      const ff = f.facing; f.facing = target.facing; target.facing = ff;
    }
    f.x = clamp(tx, 30, WORLD_W - 30); f.y = GROUND; f.vx = 0; f.vy = 0; f.grounded = true;
    f.invuln = Math.max(f.invuln, .3);
    f.attack = null; f.buffer = 0;
    rings.push({ x: f.x, y: f.y - 58, t: 0, dur: .35, heavy: true });
    sparks(f.x, f.y - 58, f.facing, 14, '#a855f7');
    shake = Math.max(shake, 6);
    if (f.isPlayer) SFX.swap();
  }

  function updateProjectiles(dt) {
    for (let i = projectiles.length - 1; i >= 0; i--) {
      const p = projectiles[i];
      // 等离子弹：飞行中持续拖尾，命中目标/触地/出界/射程耗尽即爆炸
      if (p.type === 'plasma') {
        p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
        p.trail = (p.trail || 0) - dt;
        if (p.trail <= 0) {
          p.trail = .03;
          particles.push({
            x: p.x + rand(-4, 4), y: p.y + rand(-4, 4), vx: -p.vx * .12, vy: rand(-40, 10),
            life: .3, max: .3, color: Math.random() < .5 ? '#ef4444' : '#fda4af', size: rand(1.6, 3.4), g: 0,
          });
        }
        // 滑铲的人整个躺平，能量弹从他身上飞过去——这是近战贴脸的主要手段，
        // 弹体不再直接炸中，只剩落点爆炸的少量溅射（见 explodePlasma 的 grazed 减免）。
        // 另外被铲飞挂住的人判定框向下放宽一点：他悬在头顶上方，
        // 平射的弹道本来会从他脚下穿过去，放宽后才真正「打得到」
        const pt = foes(p.owner).find(t => t.slideT <= 0 &&
          Math.abs(p.x - t.x) < 46 * t.sizeMul &&
          p.y > t.y - 116 * t.sizeMul && p.y < t.y + (t.juggleT > 0 ? 34 : 6));
        const hitTarget = !!pt;
        const out = p.x < 24 || p.x > WORLD_W - 24 || p.y > GROUND - 4;
        if (hitTarget) {
          // 爆点收回到目标来袭一侧，让击退方向与弹道一致，不会把敌人往反方向推
          p.x = pt.x - Math.sign(p.vx || 1) * 40;
          explodePlasma(p);
          projectiles.splice(i, 1);
        } else if (out || p.life <= 0) {
          explodePlasma(p);
          projectiles.splice(i, 1);
        }
        continue;
      }
      // 地裂波：贴地推进，沿途每个目标只吃一次，命中即破防眩晕
      if (p.type === 'axeWave') {
        p.x += p.vx * dt; p.life -= dt;
        p.trail = (p.trail || 0) - dt;
        if (p.trail <= 0) {
          p.trail = .045;
          particles.push({
            x: p.x + rand(-10, 10), y: p.y + rand(-8, 2),
            vx: -Math.sign(p.vx) * rand(50, 150), vy: rand(-210, -50),
            life: .42, max: .42, color: Math.random() < .5 ? '#fbbf24' : '#cbb89a',
            size: rand(2, 4.6), g: 900,
          });
        }
        for (const t of foes(p.owner)) {
          if (p.hitSet.indexOf(t) >= 0) continue;
          if (Math.abs(p.x - t.x) > 48 * t.sizeMul) continue;
          if (p.y < t.y - 128 * t.sizeMul || p.y > t.y + 14) continue;
          p.hitSet.push(t);
          const hp0 = t.hp;
          dealHit(p.owner, t, p.dmg, p.knock, true, t.x, t.y - 48, true, true);
          if (t.hp < hp0 && !t.dead) paralyze(t, p.stun || 1);
        }
        if (p.life <= 0 || p.x < 20 || p.x > WORLD_W - 20) projectiles.splice(i, 1);
        continue;
      }
      // 飞剑：一路微调角度追着目标胸口落下去。目标在走位、被击退、被挑飞时都不会落空；
      // 命中判定用「到胸口的距离」而不是水平矩形，单帧二十多像素的下坠也不会穿过去
      if (p.type === 'godSword') {
        const t = p.tgt;
        const live = t && !t.dead;
        const aimX = live ? t.x : p.tx;
        const aimY = (live ? t.y : p.ty) - 58;
        const spd = p.spd || Math.hypot(p.vx, p.vy) || 1520;
        const cur = Math.atan2(p.vy, p.vx);
        let diff = Math.atan2(aimY - p.y, aimX - p.x) - cur;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        // 转向率约 9 rad/s：追得上横向走位，但看上去仍是一记当头直刺而不是导弹
        const na = cur + clamp(diff, -9 * dt, 9 * dt);
        p.vx = Math.cos(na) * spd; p.vy = Math.sin(na) * spd;
        p.x += p.vx * dt; p.y += p.vy * dt; p.life -= dt;
        // 剑后拖一串被划开的光屑，落下来像一颗带尾的金色流星
        if (!perfLow) {
          p.trail = (p.trail || 0) - dt;
          if (p.trail <= 0) {
            p.trail = .024;
            particles.push({
              x: p.x - p.vx * .012, y: p.y - p.vy * .012,
              vx: -p.vx * .06 + rand(-30, 30), vy: -p.vy * .06,
              life: rand(.14, .26), max: .26, color: Math.random() < .5 ? '#fbbf24' : '#fffbeb',
              size: rand(1.2, 2.6), g: 0, streak: true,
            });
          }
        }
        let hitT = null;
        if (live) {
          const pad = (t.sizeMul - 1) * 26;
          if (Math.hypot(p.x - t.x, p.y - (t.y - 58)) < 42 + pad ||
              (Math.abs(p.x - t.x) < 46 * t.sizeMul && p.y > t.y - 120 * t.sizeMul && p.y < t.y + 12)) hitT = t;
        } else {
          for (const ft of foes(p.owner)) {
            if (ft.dead) continue;
            if (Math.hypot(p.x - ft.x, p.y - (ft.y - 58)) < 42 + (ft.sizeMul - 1) * 26) { hitT = ft; break; }
          }
        }
        if (hitT) {
          dealHit(p.owner, hitT, p.dmg, p.knock, false, p.x, p.y, true, false, p.chain || 0);
          rings.push({ x: hitT.x, y: hitT.y - 58, t: 0, dur: .3, rgb: '251,191,36', radius: 66, spokes: 8, ringSpokes: true });
          particles.push({ x: p.x, y: p.y, vx: 0, vy: 0, life: .2, max: .2, color: '#fffbeb', size: 38, g: 0, glow: true });
          if (!hitT.dead && !hitT.skillState) hitT.hitstun = Math.max(hitT.hitstun, .3);
          godFlash = Math.max(godFlash, .1);
          projectiles.splice(i, 1);
          continue;
        }
        if (p.life <= 0 || p.y > GROUND + 16 || p.x < -40 || p.x > WORLD_W + 40) projectiles.splice(i, 1);
        continue;
      }
      // 诸神·长剑的巨型剑气：一道持续推进的光墙，罩住的人持续挨打并被推着走
      if (p.type === 'godSwordWave') {
        p.x += p.vx * dt; p.life -= dt;
        const dir = p.dir || Math.sign(p.vx) || 1;
        // 每帧把罩住的人按住同速：只靠结算那一帧给速度的话，
        // 中间帧的地面摩擦会让人立刻掉速，光墙就从身上穿过去了
        for (const t of foes(p.owner)) {
          if (t.dead) continue;
          const dx = (t.x - p.x) * dir;
          if (dx < -120 || dx > 260) continue;
          if (Math.abs(t.y - p.y) > 168 + (t.sizeMul - 1) * 40) continue;
          t.vx = dir * Math.max(700, Math.abs(p.vx)) * (t.knockMult || 1);
        }
        p.tick -= dt;
        if (p.tick <= 0) {
          p.tick = .115;
          for (const t of foes(p.owner)) {
            if (t.dead) continue;
            const dx = (t.x - p.x) * dir;
            if (dx < -120 || dx > 260) continue;
            if (Math.abs(t.y - p.y) > 168 + (t.sizeMul - 1) * 40) continue;
            const hp0 = t.hp;
            // 剑气只负责「推」，按轻击结算：不浮空、不把对手顶上天
            dealHit(p.owner, t, p.dmg, p.knock, false, t.x, t.y - 58, true, false, 0);
            if (!t.dead && t.hp < hp0) {
              t.hitstun = Math.max(t.hitstun, .11);
              if (!perfLow) slashes.push({ x: t.x, y: t.y - 58, dir, t: 0, dur: .16, r: 74 });
            }
          }
        }
        // 剑气自身的光屑：整道墙往后甩金色碎片
        if (!perfLow) {
          p.trail = (p.trail || 0) - dt;
          if (p.trail <= 0) {
            p.trail = .03;
            for (let i = 0; i < 2; i++) {
              particles.push({
                x: p.x - dir * rand(20, 120), y: p.y + rand(-92, 92),
                vx: -dir * rand(120, 460), vy: rand(-170, 60),
                life: rand(.2, .4), max: .4, color: Math.random() < .5 ? '#fbbf24' : '#fffbeb',
                size: rand(1.4, 3), g: 220, streak: true,
              });
            }
          }
        }
        if (p.life <= 0 || p.x < -40 || p.x > WORLD_W + 40) projectiles.splice(i, 1);
        continue;
      }
      // 榴弹：抛物线飞行，拖着尾烟；近炸 / 撞平台面 / 落地 / 到射程都会引爆
      if (p.type === 'grenade') {
        const px0 = p.x, py0 = p.y;
        p.x += p.vx * dt; p.y += p.vy * dt; p.vy += p.gravity * dt; p.life -= dt;
        p.spin = (p.spin || 0) + dt * 13;
        p.trail = (p.trail || 0) - dt;
        if (p.trail <= 0) {
          p.trail = .035;
          particles.push({
            x: p.x + rand(-4, 4), y: p.y + rand(-4, 4),
            vx: -p.vx * .06 + rand(-26, 26), vy: rand(-64, -12),
            life: .4, max: .4, color: Math.random() < .5 ? '#fdba74' : '#cbd5e1',
            size: rand(1.6, 3.2), g: -40,
          });
        }
        // 弹道保持固定初速：以前下落段会「追最近的敌人」，目标在身后或正上方时
        // 横向速度被拉成 0 甚至反向，榴弹就直接掉下来了，所以这里不做任何转向。
        // 命中靠的是下面的近炸引信 + 平台引爆，抛物线本身要可预测、飞得够远。
        // 近炸引信：弹体贴上任何对手的身体框就立刻引爆（不用等落地）
        let boom = false;
        for (const t of foes(p.owner)) {
          if (t.dead) continue;
          const hw = 40 * t.sizeMul;
          const nx = clamp(p.x, t.x - hw, t.x + hw);
          const ny = clamp(p.y, t.y - 118 * t.sizeMul, t.y + 12);
          if (Math.hypot(p.x - nx, p.y - ny) < 38) { boom = true; break; }
        }
        // 单向平台：只有台面上真的站着敌人才贴着台面炸（打高台用），
        // 空平台直接穿过去 —— 否则地图中央的平台会把每一发榴弹都拦在半路。
        if (!boom) {
          for (const pl of plats) {
            if (p.x > pl.x - 10 && p.x < pl.x + pl.w + 10 && py0 <= pl.y + 3 && p.y >= pl.y) {
              const occupied = foes(p.owner).some(t => !t.dead &&
                Math.abs(t.y - pl.y) < 20 &&
                t.x > pl.x - 34 && t.x < pl.x + pl.w + 34);
              if (occupied) { p.y = pl.y; boom = true; }
              break;
            }
          }
        }
        if (boom || p.y >= GROUND - 6 || p.life <= 0 || p.x < 18 || p.x > WORLD_W - 18 ||
            Math.abs(p.x - p.originX) > 820) {
          // 落地爆统一把爆点抬回地面，别在土里炸导致半个圆被埋掉
          if (!boom && p.y > GROUND - 6) p.y = GROUND - 6;
          explodeGrenade(p);
          projectiles.splice(i, 1);
        }
        continue;
      }
      if (p.disc) { p.life -= dt; updateDisc(p, dt); }
      else { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += p.gravity * dt; p.life -= dt; }
      // 穿甲弹：弹后拖一串金色余烬，飞行轨迹一眼可追
      if (p.type === 'apRound' && !perfLow) {
        p.trail = (p.trail || 0) - dt;
        if (p.trail <= 0) {
          p.trail = .026;
          particles.push({
            x: p.x - Math.sign(p.vx) * rand(8, 20), y: p.y + rand(-3, 3),
            vx: -p.vx * .05, vy: rand(-26, 26),
            life: rand(.16, .3), max: .3, color: Math.random() < .5 ? '#fbbf24' : '#fde68a',
            size: rand(1.4, 2.8), g: 0, streak: true,
          });
        }
      }
      // 诸神·投掷双光剑：金色剑光沿途洒下光屑
      if (p.type === 'saberThrow' && p.color === '#fbbf24' && !perfLow) {
        p.trail = (p.trail || 0) - dt;
        if (p.trail <= 0) {
          p.trail = .032;
          const tdir = p.disc ? p.disc.dir : Math.sign(p.vx) || 1;
          particles.push({
            x: p.x + rand(-10, 10), y: p.y + rand(-10, 10),
            vx: -tdir * rand(60, 170), vy: rand(-40, 40),
            life: rand(.18, .34), max: .34, color: Math.random() < .5 ? '#fbbf24' : '#fffbeb',
            size: rand(1.5, 3), g: 0, streak: true,
          });
        }
      }
      let gone = p.returned || p.life <= 0 || p.x < -40 || p.x > WORLD_W + 40 || p.y > GROUND + 20;
      // 传送箭撞到地形/出界也会把发射者传送到落点
      if (p.teleport && gone) teleportOwner(p);
      if (!gone) {
        // 逐个对手判定：飞盘/箭矢命中第一个就消失，飞盘按去程/回程各自只算一次
        for (const t of foes(p.owner)) {
          // 穿甲弹：贯穿整条弹道，同一个人只结算一次，随后继续往后飞
          if (p.pierce && p.hitSet && p.hitSet.indexOf(t) >= 0) continue;
          if (Math.abs(p.x - t.x) >= 44 * t.sizeMul ||
              p.y <= t.y - 110 * t.sizeMul || p.y >= t.y + (t.juggleT > 0 ? 38 : 8)) continue;
          let canHit = true;
          if (p.disc) {
            if (p.type === 'discSkill') {
              // 高速飞盘可多次命中，但用短暂冷却避免同一次穿过时反复刷伤害
              canHit = p.disc.hitCd <= 0;
              if (canHit) p.disc.hitCd = .32;
            } else if (p.disc.phase === 'out') {
              canHit = !p.disc.hitOut; p.disc.hitOut = true;
            } else {
              canHit = !p.disc.hitBack; p.disc.hitBack = true;
            }
          }
          if (!canHit) continue;
          // 滑铲只能减免投射物伤害，不再完全免疫（近战高位攻击仍可被滑铲躲开）
          const grazed = t.slideT > 0 && !p.heavy;
          dealHit(p.owner, t, p.dmg * (p.type === 'gun' ? .85 : 1) * (grazed ? .5 : 1),
            p.knock * (grazed ? .5 : 1), p.heavy, p.x, p.y, !!p.burst, !!p.guardBreak, p.chain || 0);
          // 穿甲弹命中：金色冲击环 + 短促神光，穿过去的每一人都会炸一圈
          if (p.type === 'apRound') {
            rings.push({ x: p.x, y: p.y, t: 0, dur: .32, rgb: '251,191,36', radius: 74, spokes: 8, ringSpokes: true });
            particles.push({ x: p.x, y: p.y, vx: 0, vy: 0, life: .2, max: .2, color: '#fffbeb', size: 40, g: 0, glow: true });
            godFlash = Math.max(godFlash, .1);
          }
          // 诸神·双光剑投掷：每次命中都麻痹 1 秒
          if (p.paralyzeOnHit && !t.dead) paralyze(t, p.paralyzeOnHit);
          if (p.teleport) swapTeleport(p, t);
          if (p.pierce) { p.hitSet.push(t); continue; }
          if (!p.disc) { gone = true; break; }
        }
      }
      if (gone) projectiles.splice(i, 1);
    }
  }
  function updateEffects(dt) {
    // 八人混战时一次范围爆破就能堆出上百颗粒子，这里设上限并丢弃最旧的：
    // 绘制量与 GC 压力都被压住，视觉上几乎看不出（最老的本来就快消失了）
    if (particles.length > 260) particles.splice(0, particles.length - 260);
    if (rings.length > 44) rings.splice(0, rings.length - 44);
    if (floaters.length > 26) floaters.splice(0, floaters.length - 26);
    if (bolts.length > 40) bolts.splice(0, bolts.length - 40);
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx * dt; p.y += p.vy * dt; p.vy += (p.g || 700) * dt; p.life -= dt;
      if (p.life <= 0) particles.splice(i, 1);
    }
    for (let i = rings.length - 1; i >= 0; i--) { rings[i].t += dt; if (rings[i].t >= rings[i].dur) rings.splice(i, 1); }
    for (let i = slashes.length - 1; i >= 0; i--) { slashes[i].t += dt; if (slashes[i].t >= slashes[i].dur) slashes.splice(i, 1); }
    for (let i = gouges.length - 1; i >= 0; i--) { gouges[i].t += dt; if (gouges[i].t >= gouges[i].dur) gouges.splice(i, 1); }
    for (let i = bolts.length - 1; i >= 0; i--) { bolts[i].t += dt; if (bolts[i].t >= bolts[i].dur) bolts.splice(i, 1); }
    for (let i = floaters.length - 1; i >= 0; i--) {
      const f = floaters[i]; f.t += dt; f.y -= dt * 46;
      if (f.t >= f.dur) floaters.splice(i, 1);
    }
    comboTimer = Math.max(0, comboTimer - dt);
    if (comboTimer <= 0) combo = 0;
    shake *= Math.exp(-dt * 11);
    if (shake < .2) shake = 0;
    godFlash = Math.max(0, godFlash - dt * 3.6);
  }
  function sparks(x, y, dir, n, color) {
    for (let i = 0; i < n; i++) {
      const a = rand(-1.1, 1.1), sp = rand(120, 430);
      particles.push({ x, y, vx: Math.cos(a) * sp * dir + rand(-60, 60), vy: Math.sin(a) * sp - rand(40, 170), life: rand(.18, .45), max: .45, color, size: rand(1.5, 3.5), g: 620 });
    }
  }
  function dust(x, y, n, color) {
    for (let i = 0; i < n; i++) {
      particles.push({ x: x + rand(-12, 12), y: y - rand(0, 8), vx: rand(-90, 90), vy: rand(-110, -20), life: rand(.25, .55), max: .55, color, size: rand(2, 5), g: 260 });
    }
  }

  // ---------- 绘制：火柴人 ----------
  function strokeLine(a, b, color, width, alpha = 1) {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.globalAlpha = alpha;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    ctx.globalAlpha = 1;
  }
  // 残影剪影：只画骨架（头 + 躯干 + 四肢），比整只角色便宜，也不带武器与阴影
  function drawSilhouette(x, y, pose, faceX, color, alpha, flip, mul = 1) {
    const p = pose;
    ctx.save();
    ctx.translate(x, y);
    if (flip) { ctx.translate(0, -40); ctx.scale(1, -1); }
    ctx.scale(faceX * mul, mul);
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color; ctx.fillStyle = color;
    ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const hip = { x: 0, y: -50 + p.crouch };
    const lean = rad(p.lean);
    const neck = { x: hip.x + Math.sin(lean) * 40, y: hip.y - Math.cos(lean) * 40 };
    const sh = { x: neck.x + Math.sin(lean) * 4, y: neck.y + 4 };
    const head = { x: neck.x + Math.sin(lean) * 7, y: neck.y - Math.cos(lean) * 17 };
    ctx.beginPath(); ctx.arc(head.x, head.y, 11, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.moveTo(hip.x, hip.y); ctx.lineTo(neck.x, neck.y); ctx.stroke();
    const fa = rad(p.fa + p.lean * .35), fb = rad(p.fb), ba = rad(p.ba + p.lean * .35), bb = rad(p.bb);
    const eF = limb(sh, fa, 22), hF = limb(eF, fa + fb, 20);
    const eB = limb({ x: sh.x - 3, y: sh.y }, ba, 22), hB = limb(eB, ba + bb, 20);
    ctx.beginPath(); ctx.moveTo(sh.x + 3, sh.y); ctx.lineTo(eF.x, eF.y); ctx.lineTo(hF.x, hF.y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(sh.x - 3, sh.y); ctx.lineTo(eB.x, eB.y); ctx.lineTo(hB.x, hB.y); ctx.stroke();
    const fl = rad(p.fl), fk = rad(p.fk), bl = rad(p.bl), bk = rad(p.bk);
    const kF = limb({ x: hip.x + 4, y: hip.y }, fl, 25), ftF = limb(kF, fl + fk, 25);
    const kB = limb({ x: hip.x - 4, y: hip.y }, bl, 25), ftB = limb(kB, bl + bk, 25);
    ctx.beginPath(); ctx.moveTo(hip.x + 4, hip.y); ctx.lineTo(kF.x, kF.y); ctx.lineTo(ftF.x, ftF.y); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(hip.x - 4, hip.y); ctx.lineTo(kB.x, kB.y); ctx.lineTo(ftB.x, ftB.y); ctx.stroke();
    ctx.restore();
  }

  // BOSS 披风：从肩后垂下的一大片暗色布面，随呼吸与横移摆动。
  // 画在身体之前，所有肢体都压在它上面，剪影才像「一个人披着斗篷」
  function drawBossCape(f, sh, hip) {
    const t = performance.now() / 1000;
    const sway = Math.sin(t * 2.1 + f.breathPhase) * 3.6 + clamp(-f.vx * .016, -7, 7);
    const bot = hip.y + 46;
    ctx.beginPath();
    ctx.moveTo(sh.x + 4, sh.y - 8);
    ctx.quadraticCurveTo(-14 + sway, hip.y - 8, -32 + sway * 1.6, bot);
    ctx.quadraticCurveTo(-6 + sway, bot + 9, 14, bot - 4);
    ctx.quadraticCurveTo(7, hip.y + 2, sh.x + 9, sh.y - 9);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, sh.y - 8, 0, bot + 6);
    g.addColorStop(0, f.enraged ? '#7f1d1d' : '#3d1a22');
    g.addColorStop(.55, f.enraged ? '#581313' : '#28101a');
    g.addColorStop(1, '#120a10');
    ctx.fillStyle = g; ctx.fill();
    ctx.strokeStyle = 'rgba(12,6,9,.85)'; ctx.lineWidth = 1.4; ctx.stroke();
    // 两道褶子，布面才有厚度
    ctx.strokeStyle = f.enraged ? 'rgba(252,165,165,.24)' : 'rgba(248,113,113,.16)';
    ctx.lineWidth = 1.1;
    ctx.beginPath(); ctx.moveTo(sh.x - 1, sh.y); ctx.quadraticCurveTo(-9 + sway * .6, hip.y, -18 + sway, bot - 7); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(sh.x - 7, sh.y - 1); ctx.quadraticCurveTo(-19 + sway * .8, hip.y, -27 + sway * 1.2, bot - 5); ctx.stroke();
  }

  // BOSS 的角与肩甲：让剪影一眼区别于普通火柴人（画在前腿之后、前臂之前）
  function drawBossMarks(f, head, sh) {
    // 双角
    ctx.fillStyle = '#1c1116';
    ctx.beginPath();
    ctx.moveTo(head.x - 8, head.y - 7); ctx.lineTo(head.x - 15, head.y - 25);
    ctx.lineTo(head.x - 2, head.y - 10); ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.moveTo(head.x + 5, head.y - 9); ctx.lineTo(head.x + 14, head.y - 22);
    ctx.lineTo(head.x + 9, head.y - 5); ctx.closePath(); ctx.fill();
    ctx.strokeStyle = f.enraged ? 'rgba(252,165,165,.75)' : 'rgba(248,113,113,.45)';
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(head.x - 11, head.y - 9); ctx.lineTo(head.x - 13.6, head.y - 22); ctx.stroke();
    // 肩甲
    for (const sx of [sh.x - 10, sh.x + 9]) {
      ctx.fillStyle = f.enraged ? '#7f1d1d' : '#331218';
      ctx.beginPath(); ctx.ellipse(sx, sh.y + 2.2, 7, 5.0, -.22, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(12,6,9,.8)'; ctx.lineWidth = 1.1; ctx.stroke();
      ctx.fillStyle = f.enraged ? 'rgba(252,165,165,.3)' : 'rgba(248,113,113,.2)';
      ctx.beginPath(); ctx.ellipse(sx - 1, sh.y + .2, 4.4, 2.4, -.22, 0, Math.PI * 2); ctx.fill();
    }
  }

  // 训练场靶子：胸口画一个靶盘，头顶标「靶子」
  function drawDummyBoard(f) {
    const cx = f.x, cy = f.y - 60;
    ctx.save();
    [[27, '#ffffff'], [20, '#ef4444'], [13, '#ffffff'], [6, '#ef4444']].forEach(([r, col]) => {
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
    });
    ctx.strokeStyle = 'rgba(15,23,42,.6)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, 27, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#0f172a'; ctx.font = '800 13px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('靶子', cx, f.y - 138);
    ctx.restore();
  }

  function drawFighter(f) {
    const p = f.pose, flashing = f.flash > .05;
    const ink = flashing ? '#ffffff' : f.color;
    const lw = 7;
    // 残影画在本体下方，越旧越淡
    if (f.ghosts.length) {
      for (const g of f.ghosts) {
        drawSilhouette(g.x, g.y, g.pose, g.faceX, g.tint || f.color, .22 * (g.life / g.max), g.slide, f.sizeMul);
      }
    }
    ctx.save();
    ctx.translate(f.x, f.y);
    // 落地压缩 / 起跳拉伸：以脚底为锚点；入场时从 0.55 倍放大到原尺寸
    const sq = clamp(f.squash, -.4, .5);
    const grow = 1 - clamp((f.spawnFlash || 0) / .5, 0, 1) * .45;
    // 体型倍率：以脚底为锚点整体放大，骨骼长度、线宽、武器一起变大
    const sm = f.sizeMul;
    ctx.scale((f.faceX || f.facing) * (1 + sq * .3) * grow * sm, (1 - sq * .38) * grow * sm);
    // 滑铲时整个人翻过来：头贴地朝后、双脚朝前离地
    if (f.state === 'slide') { ctx.translate(0, -40); ctx.scale(1, -1); }
    // 整体模糊的代价是「角色身上每一条肢体描边都要单独模糊一次」，八人混战每秒几十次命中
    // 足以吃掉一帧预算。四人以内保留原效果，人多时受伤只靠整体变白，格挡另画一道正面弧光
    const softGlow = fighters.length <= 4;
    if (flashing && softGlow) { ctx.shadowColor = f.color; ctx.shadowBlur = 16 * f.flash; }
    if (f.blockFlash > 0 && softGlow) { ctx.shadowColor = f.parryT > 0 ? '#fef08a' : '#e2e8f0'; ctx.shadowBlur = 20 * f.blockFlash; }

    const hip = { x: 0, y: -50 + p.crouch };
    const lean = rad(p.lean);
    const neck = { x: hip.x + Math.sin(lean) * 40, y: hip.y - Math.cos(lean) * 40 };
    const head = { x: neck.x + Math.sin(lean) * 7, y: neck.y - Math.cos(lean) * 17 };
    const sh = { x: neck.x + Math.sin(lean) * 4, y: neck.y + 4 };
    const sF = { x: sh.x + 3, y: sh.y }, sB = { x: sh.x - 3, y: sh.y };
    const hF = { x: hip.x + 4, y: hip.y }, hB = { x: hip.x - 4, y: hip.y };

    const fa = rad(p.fa + p.lean * .35), fb = rad(p.fb);
    const ba = rad(p.ba + p.lean * .35), bb = rad(p.bb);
    const eF = limb(sF, fa, 22), handF = limb(eF, fa + fb, 20);
    const eB = limb(sB, ba, 22), handB = limb(eB, ba + bb, 20);
    const fl = rad(p.fl), fk = rad(p.fk), bl = rad(p.bl), bk = rad(p.bk);
    const kF = limb(hF, fl, 25), footF = limb(kF, fl + fk, 25);
    const kB = limb(hB, bl, 25), footB = limb(kB, bl + bk, 25);

    // BOSS 披风：先画，后面所有肢体都压在它上面
    if (f.isBoss) drawBossCape(f, sh, hip);

    // 后腿 / 后臂
    strokeLine(hB, kB, flashing ? ink : f.color, lw, .75);
    strokeLine(kB, footB, flashing ? ink : f.color, lw, .75);
    strokeLine(sB, eB, flashing ? ink : f.color, lw - 1, .72);
    strokeLine(eB, handB, flashing ? ink : f.color, lw - 1, .72);
    // 躯干 / 头
    strokeLine(hip, neck, ink, lw + 1);
    ctx.fillStyle = ink;
    ctx.beginPath(); ctx.arc(head.x, head.y, 12, 0, Math.PI * 2); ctx.fill();
    // 面部朝向标记：脸/视线方向，滑铲时明确朝向身体后方
    let faceYaw = 0;
    if (f.state === 'slide') faceYaw = Math.PI;
    else if (f.state === 'dead') faceYaw = Math.PI / 2;
    else faceYaw = rad(clamp(p.head, -30, 30));
    const fx = Math.cos(faceYaw), fy = Math.sin(faceYaw);
    ctx.fillStyle = flashing ? '#16233a' : '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(head.x + fx * 12.5, head.y + fy * 7);
    ctx.lineTo(head.x + Math.cos(faceYaw + 2.3) * 9, head.y + Math.sin(faceYaw + 2.3) * 6);
    ctx.lineTo(head.x + Math.cos(faceYaw - 2.3) * 9, head.y + Math.sin(faceYaw - 2.3) * 6);
    ctx.closePath(); ctx.fill();
    ctx.beginPath();
    ctx.arc(head.x + fx * 4 - fy * 3, head.y + fy * 3 + fx * 2, 1.7, 0, Math.PI * 2);
    ctx.fill();
    // 前腿
    strokeLine(hF, kF, ink, lw);
    strokeLine(kF, footF, ink, lw);
    // BOSS 的角与肩甲：让剪影一眼区别于普通火柴人
    if (f.isBoss) drawBossMarks(f, head, sh);

    // 挥砍残影：远程武器只留两格手臂虚影；近战改成一片扇形刀光。
    // 近战出手窗口只有 0.1 秒左右（长剑整招 0.34 秒），实时画几乎看不见，
    // 所以出招那几帧把扇面存到 f.slashFan，再让它淡出 0.22 秒
    if (f.attack && f.state === 'attack' && !perfLow) {
      const at = f.attack.t / f.attack.dur;
      if (at > .22 && at < .78) {
        const w = f.attack.weapon;
        if (w.type === 'melee') {
          f.slashFan = {
            a1: fa + fb,
            span: rad(f.attack.type === 'heavy' ? 48 : 34),
            rIn: 32, rOut: Math.min(w.range, 100) + 10,
            heavy: f.attack.type === 'heavy',
            god: !!w.god,
            t: .22, max: .22,
          };
        } else {
          for (let i = 0; i < 2; i++) {
            const ga = fa + fb - rad(.24 + i * .14);
            const ge = limb(sF, ga, 22), gh = limb(ge, ga + fb * .5, 20);
            ctx.globalAlpha = .2 - i * .08;
            strokeLine(sF, ge, ink, lw - 1);
            strokeLine(ge, gh, ink, lw - 2);
          }
          ctx.globalAlpha = 1;
        }
      }
    }
    // 扇形刀光：越到后段越淡、扇面略微张开，像被甩出去的残光
    if (f.slashFan) {
      const fan = f.slashFan;
      const k = clamp(fan.t / fan.max, 0, 1);
      const a1 = fan.a1;
      const span = fan.span * (1.22 - .22 * k);
      const a0 = a1 - span;
      const mMid = (fan.rIn + fan.rOut) * .5;
      const q = ctx.createLinearGradient(
        sF.x + Math.cos(a0) * mMid, sF.y + Math.sin(a0) * mMid,
        sF.x + Math.cos(a1) * mMid, sF.y + Math.sin(a1) * mMid);
      if (fan.god) {
        // 神铸刀光：扇面从暖金渐变到白热，收尾那道锋线也整条染成金色
        q.addColorStop(0, 'rgba(245,158,11,0)');
        q.addColorStop(.45, `rgba(251,191,36,${.1 + .13 * k})`);
        q.addColorStop(.86, `rgba(253,230,138,${.16 + .28 * k})`);
        q.addColorStop(1, `rgba(255,251,235,${.22 + .34 * k})`);
      } else {
        q.addColorStop(0, 'rgba(206,228,252,0)');
        q.addColorStop(.45, `rgba(210,232,252,${.07 + .1 * k})`);
        q.addColorStop(.86, `rgba(230,244,255,${.12 + .24 * k})`);
        q.addColorStop(1, `rgba(250,253,255,${.18 + .3 * k})`);
      }
      ctx.beginPath();
      ctx.arc(sF.x, sF.y, fan.rOut, a0, a1);
      ctx.arc(sF.x, sF.y, fan.rIn, a1, a0, true);
      ctx.closePath();
      ctx.fillStyle = q; ctx.fill();
      // 锋线：刀尖扫过的那条边，最亮
      ctx.strokeStyle = fan.god ? `rgba(255,251,235,${.3 + .55 * k})` : `rgba(252,254,255,${.22 + .5 * k})`;
      ctx.lineWidth = fan.heavy ? 3.2 : 2.2;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(sF.x, sF.y, fan.rOut - 3.5, a1 - span * .3, a1); ctx.stroke();
    }

    // 前臂
    strokeLine(sF, eF, ink, lw - 1);
    strokeLine(eF, handF, ink, lw - 1);

    // 武器（沿前臂方向延伸）；双光剑双手形态左右手各一把
    drawWeapon(f, handF, fa + fb);
    if (f.weapon.id === 'saber' && saberFormOf(f) === 'dual') drawWeapon(f, handB, ba + bb, true);
    // BOSS 双持：副手始终握着另一把武器，出手时自然是前后手交替
    if (f.isBoss && f.weaponB) drawWeapon(f, handB, ba + bb, true, f.weaponB);

    ctx.restore();

    // 麻痹：身周跳动的电弧（每帧随机抖动，形成闪烁感）
    if (f.stunT > 0) drawStunArcs(f);

    // 人多时省掉了整体模糊，格挡改成身前一道短促的弧光，反馈更明确也更便宜
    if (f.blockFlash > 0 && !softGlow) {
      ctx.save();
      ctx.globalAlpha = .55 * f.blockFlash;
      ctx.strokeStyle = f.parryT > 0 ? '#fde047' : '#e2e8f0';
      ctx.lineWidth = 3.4;
      const dir = f.facing >= 0 ? 1 : -1, cy = f.y - 58;
      ctx.beginPath();
      ctx.arc(f.x + dir * 10, cy, 34, dir > 0 ? -1.15 : Math.PI - 1.15, dir > 0 ? 1.15 : Math.PI + 1.15);
      ctx.stroke();
      ctx.restore();
    }

    // 技能霸体：平时不画，只有挨打却顶住的那一下才亮一圈护罩（韧性见底转红）
    if (f.skillState && f.armorFlash > .02) {
      const s = f.skillState;
      const k = clamp(s.poise / (SKILL_POISE[s.id] || 22), 0, 1);
      ctx.save();
      ctx.lineWidth = 2.6;
      ctx.strokeStyle = k > .45 ? 'rgba(250,204,21,.9)' : 'rgba(239,68,68,.85)';
      ctx.globalAlpha = .4 + .55 * f.armorFlash;
      ctx.beginPath();
      ctx.ellipse(f.x, f.y - 62, 44, 70, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 地面阴影：跟随角色脚下的落脚面（平台或地面）
    const sy = floorAt(f.x, f.y);
    ctx.save();
    ctx.fillStyle = 'rgba(30,41,59,.13)';
    ctx.beginPath();
    ctx.ellipse(f.x, sy + 7, 30 * f.sizeMul - Math.min(12, (sy - f.y) * .04), 6 * f.sizeMul, 0, 0, Math.PI * 2);
    ctx.fill(); ctx.restore();

    // BOSS 脚下光环：平时暗红脉动，狂暴后变亮、跳动加快
    if (f.isBoss) {
      const t = performance.now() / 1000;
      const pulse = .5 + .5 * Math.sin(t * (f.enraged ? 6.4 : 2.6) + f.breathPhase);
      ctx.save();
      ctx.globalAlpha = .1 + .16 * pulse;
      ctx.fillStyle = f.enraged ? '#ef4444' : '#9f1239';
      ctx.beginPath(); ctx.ellipse(f.x, f.y + 4, 44, 10, 0, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = .3 + .4 * pulse;
      ctx.strokeStyle = f.enraged ? 'rgba(252,165,165,.95)' : 'rgba(190,24,60,.8)';
      ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.ellipse(f.x, f.y + 4, 52, 13, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    }
  }

  // 敌方头顶血条：满血时不画（避免多人同屏满屏血条），掉血后出现
  function drawOverheadHp(f) {
    if (f.dead || f.hp >= f.maxHp || f.isBoss) return;
    const w = 48 * f.sizeMul, h = 5, x = f.x - w / 2, y = f.y - 116 * f.sizeMul;
    ctx.save();
    roundRect(x, y, w, h, 2.5, 'rgba(255,255,255,.78)', 'rgba(148,163,184,.55)');
    const pct = clamp(f.hp / f.maxHp, 0, 1);
    if (pct > 0) roundRect(x + .5, y + .5, (w - 1) * pct, h - 1, 2, f.color);
    ctx.restore();
  }

  // 角色之间的软碰撞：多敌人时避免几个人叠在同一个点上
  function separateFighters() {
    const list = fighters;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.dead) continue;
      for (let j = i + 1; j < list.length; j++) {
        const b = list[j];
        if (b.dead) continue;
        // 被击飞/滑铲中不互相推，避免破坏击退表现
        if (Math.abs(a.vx) > 260 || Math.abs(b.vx) > 260) continue;
        const dx = b.x - a.x;
        // 站位间距跟着体型走：BOSS 身边不会被玩家「站进身体里」
        const minD = 30 + 22 * ((a.sizeMul - 1) + (b.sizeMul - 1));
        if (Math.abs(dx) > minD || Math.abs(a.y - b.y) > 54) continue;
        const s = dx === 0 ? (i % 2 ? 1 : -1) : Math.sign(dx);
        const push = (minD - Math.abs(dx)) * .25;
        a.x = clamp(a.x - s * push, 54, WORLD_W - 54);
        b.x = clamp(b.x + s * push, 54, WORLD_W - 54);
      }
    }
  }

  // 局末比分标签：跟随角色头顶，仅在 roundEnd 阶段绘制
  function drawRoundScoreTag(f, wins) {
    const text = `${f.isPlayer ? '玩家' : '敌人'} ${wins}`;
    const x = f.x, y = Math.max(f.y - 152, 48);
    ctx.save();
    ctx.font = '900 13px system-ui, sans-serif';
    const w = ctx.measureText(text).width + 26;
    ctx.shadowColor = 'rgba(16,32,56,.22)'; ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
    roundRect(x - w / 2, y - 24, w, 26, 13, f.isPlayer ? '#16a34a' : '#dc2626');
    ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0; ctx.shadowOffsetY = 0;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.fillText(text, x, y - 10);
    ctx.restore();
  }

  // 麻痹电弧：围绕身体随机折线，逐帧抖动形成闪烁
  function drawStunArcs(f) {
    ctx.save();
    ctx.strokeStyle = '#a5f3fc';
    ctx.shadowColor = '#22d3ee'; ctx.shadowBlur = 12;
    ctx.lineWidth = 2; ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      const ox = f.x + rand(-26, 26), oy = f.y - rand(18, 96);
      ctx.beginPath(); ctx.moveTo(ox, oy);
      for (let k = 1; k <= 4; k++) ctx.lineTo(ox + rand(-15, 15), oy + k * rand(5, 11));
      ctx.stroke();
    }
    ctx.restore();
  }

  // 武器上的渐变全部按局部坐标书写，与帧无关：建一次就复用。
  // 多人同屏时每帧重建十几个渐变对象（含颜色解析）是一笔纯浪费。
  const localGrads = new Map();
  function localGrad(key, build) {
    let g = localGrads.get(key);
    if (!g) { g = build(); localGrads.set(key, g); }
    return g;
  }

  // weaponOverride：BOSS 副手要画另一把武器；back 为真时不再播「拉弓 / 炮口火焰」这类出招特效
  function drawWeapon(f, hand, forearmAng, back = false, weaponOverride = null) {
    const w = weaponOverride || f.weapon;
    ctx.save();
    // 角色受击闪白 / 格挡光晕会把 shadowBlur 挂在上下文上，一直留到武器绘制。
    // 光刃是半透明叠层，被这层残留阴影一糊就会发灰、发绿甚至看不出刃形，必须清掉
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'rgba(0,0,0,0)';
    ctx.translate(hand.x, hand.y);
    // 光剑：待机时用固定的待战角度，出招时切换到“顺着手臂”的角度
    let rot = Math.PI / 2 - forearmAng;
    if (w.id === 'saber') {
      const rest = back ? -1.15 : -.8;
      const aim = clamp(f.saberAim, 0, 1);
      rot = lerp(rot, rest, aim);
    } else if (w.id === 'plasma') {
      // 待机把炮口抬平，出招才随手臂角度
      rot = lerp(rot, 0, clamp(f.plasmaAim, 0, 1));
    } else if (w.id === 'axe') {
      // 战斧又长又沉：待机 / 跑动时把斧头扛到肩上，斧刃不会插进地面
      if (!f.attack && !f.skillState) rot -= 1.62;
    }
    // 副手近战长兵器：再向外撇一点，避免枪杆横穿身体
    if (back && (w.id === 'spear' || w.id === 'sword' || w.id === 'axe')) rot += .34;
    ctx.rotate(rot);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (w.id === 'fist') {
      // 徒手：缠带拳套。主球按上亮下暗分两半，右侧压出四道指节棱，腕口两道缠带
      ctx.fillStyle = f.color;
      ctx.beginPath(); ctx.arc(5, 0, 7.2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,.18)';
      ctx.beginPath(); ctx.arc(5, -1.6, 6.0, Math.PI * 1.02, Math.PI * 1.98); ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,.24)';
      ctx.beginPath(); ctx.arc(5, 1.7, 5.8, .02, Math.PI * .98); ctx.fill();
      // 指节：四颗凸起的小鼓包，亮顶暗底
      for (let i = 0; i < 4; i++) {
        const a = -.92 + i * .6;
        const kx = 5 + Math.cos(a) * 6.3, ky = Math.sin(a) * 6.3;
        ctx.fillStyle = 'rgba(0,0,0,.22)';
        ctx.beginPath(); ctx.arc(kx + .3, ky + .5, 2.0, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = f.color;
        ctx.beginPath(); ctx.arc(kx, ky, 1.9, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,.2)';
        ctx.beginPath(); ctx.arc(kx - .4, ky - .6, 1.0, 0, Math.PI * 2); ctx.fill();
      }
      // 腕口缠带：裁在拳面里，不做成贴片
      ctx.save();
      ctx.beginPath(); ctx.arc(5, 0, 7.2, 0, Math.PI * 2); ctx.clip();
      for (let i = 0; i < 2; i++) {
        const x = -3.4 + i * 2.6;
        ctx.fillStyle = 'rgba(0,0,0,.34)';
        ctx.beginPath(); ctx.rect(x, -8, 2.0, 16); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,.16)';
        ctx.beginPath(); ctx.rect(x + .5, -8, .7, 16); ctx.fill();
      }
      ctx.restore();
    } else if (w.id === 'sword') {
      // 长剑：刀身沿中线分成受光面 / 背光面，加刀脊高光、刃口白线、立体护手与缠柄
      const bladeOutline = () => {
        ctx.beginPath();
        ctx.moveTo(6, -4.8); ctx.lineTo(53, -4.5); ctx.lineTo(72, 0);
        ctx.lineTo(53, 4.5); ctx.lineTo(6, 4.8); ctx.closePath();
      };
      // 受光面
      ctx.fillStyle = localGrad(w.god ? 'swTopGod' : 'swTop', () => {
        const q = ctx.createLinearGradient(0, -4.8, 0, 0);
        if (w.god) { q.addColorStop(0, '#fffdf2'); q.addColorStop(.48, '#fde68a'); q.addColorStop(1, '#d4a017'); }
        else { q.addColorStop(0, '#f6f9fe'); q.addColorStop(.48, '#e2e9f3'); q.addColorStop(1, '#adbacd'); }
        return q;
      });
      ctx.beginPath();
      ctx.moveTo(6, -4.8); ctx.lineTo(53, -4.5); ctx.lineTo(72, 0); ctx.lineTo(6, 0);
      ctx.closePath(); ctx.fill();
      // 背光面
      ctx.fillStyle = localGrad(w.god ? 'swBotGod' : 'swBot', () => {
        const q = ctx.createLinearGradient(0, 0, 0, 4.8);
        if (w.god) { q.addColorStop(0, '#d4a017'); q.addColorStop(.55, '#a4700f'); q.addColorStop(1, '#6b4408'); }
        else { q.addColorStop(0, '#8496ad'); q.addColorStop(.55, '#4b5a70'); q.addColorStop(1, '#2b3546'); }
        return q;
      });
      ctx.beginPath();
      ctx.moveTo(6, 0); ctx.lineTo(72, 0); ctx.lineTo(53, 4.5); ctx.lineTo(6, 4.8);
      ctx.closePath(); ctx.fill();
      // 轮廓 + 刀脊 + 刃口
      bladeOutline(); ctx.strokeStyle = 'rgba(15,23,42,.8)'; ctx.lineWidth = .9; ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.72)'; ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.moveTo(9, -1.5); ctx.lineTo(65, .1); ctx.stroke();
      ctx.strokeStyle = 'rgba(240,246,255,.5)'; ctx.lineWidth = .9;
      ctx.beginPath(); ctx.moveTo(8, 4.1); ctx.lineTo(56, 3.9); ctx.stroke();
      // 刀柄（吞口 + 护手 + 缠柄 + 柄头）
      ctx.fillStyle = localGrad('swHabaki', () => {
        const q = ctx.createLinearGradient(0, -5.4, 0, 5.4);
        q.addColorStop(0, '#6b7787'); q.addColorStop(.5, '#3b4657'); q.addColorStop(1, '#1b2431');
        return q;
      });
      ctx.beginPath(); ctx.roundRect(2.2, -5.2, 4.4, 10.4, 1.2); ctx.fill();
      ctx.strokeStyle = 'rgba(10,14,22,.85)'; ctx.lineWidth = .9; ctx.stroke();
      ctx.fillStyle = localGrad('swTsuba', () => {
        const q = ctx.createLinearGradient(0, -11, 0, 11);
        q.addColorStop(0, '#8b97a6'); q.addColorStop(.45, '#475569'); q.addColorStop(1, '#1e2733');
        return q;
      });
      ctx.beginPath(); ctx.roundRect(-1.6, -11, 5.2, 22, 2.4); ctx.fill();
      ctx.strokeStyle = 'rgba(10,14,22,.85)'; ctx.lineWidth = .9; ctx.stroke();
      ctx.strokeStyle = 'rgba(226,232,240,.5)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(-1.2, -9.4); ctx.lineTo(-1.2, 9.4); ctx.stroke();
      // 缠柄
      ctx.fillStyle = localGrad('swGrip', () => {
        const q = ctx.createLinearGradient(0, -3.6, 0, 3.6);
        q.addColorStop(0, '#3a4553'); q.addColorStop(.5, '#232c39'); q.addColorStop(1, '#111823');
        return q;
      });
      ctx.beginPath(); ctx.roundRect(-12.4, -3.8, 11.2, 7.6, 2.4); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.55)'; ctx.lineWidth = .9;
      for (let i = 0; i < 4; i++) {
        const x = -11.2 + i * 2.6;
        ctx.beginPath(); ctx.moveTo(x, -3.4); ctx.lineTo(x + 1.6, 3.4); ctx.stroke();
      }
      ctx.fillStyle = '#2b3542';
      ctx.beginPath(); ctx.roundRect(-14.4, -4.4, 3.0, 8.8, 1.4); ctx.fill();
      ctx.strokeStyle = 'rgba(10,14,22,.8)'; ctx.lineWidth = .8; ctx.stroke();
      // 诸神·长剑：刃口再压一条暖金辉光，挥动时会拖成一道金色光带
      if (w.god) {
        ctx.globalCompositeOperation = 'lighter';
        const bl = ctx.createLinearGradient(60, 0, 76, 0);
        bl.addColorStop(0, 'rgba(251,191,36,.16)');
        bl.addColorStop(.7, 'rgba(253,230,138,.5)');
        bl.addColorStop(1, 'rgba(255,251,235,.8)');
        ctx.strokeStyle = bl; ctx.lineWidth = 6;
        ctx.beginPath(); ctx.moveTo(48, 0); ctx.lineTo(76, 0); ctx.stroke();
        ctx.globalCompositeOperation = 'source-over';
      }
    } else if (w.id === 'axe') {
      // 战斧：细长木柄 + 宽大对称双刃斧头（轮廓按参考图的矢量剪影还原）。
      // 剪影要点：四个朝外的尖角、两条外凸长弧刃口、近端 / 远端各一处深凹肩线，
      // 远端凹口正中留一个小尖。蓄力（开山巨劈）时斧刃周围聚起琥珀色能量
      const chg = (f.skillState && f.skillState.id === 'axeSlam' && f.skillState.t < .54)
        ? clamp(f.skillState.t / .5, 0, 1) : 0;
      // 握点往斧头方向挪一点：待机时斧刃不会插进地面
      ctx.translate(-7, 0);
      // ---- 木柄 ----
      ctx.strokeStyle = localGrad('axHaft', () => {
        const q = ctx.createLinearGradient(0, -3.6, 0, 3.6);
        q.addColorStop(0, '#c49458'); q.addColorStop(.34, '#8e5626'); q.addColorStop(1, '#331c0c');
        return q;
      });
      ctx.lineWidth = 6.2; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-27, 0); ctx.lineTo(56, 0); ctx.stroke();
      // 柄身受光侧高光
      ctx.strokeStyle = 'rgba(255,226,180,.22)'; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(-26, -2.2); ctx.lineTo(55, -2.2); ctx.stroke();
      // 握把缠绳
      ctx.strokeStyle = 'rgba(26,14,5,.42)'; ctx.lineWidth = 1;
      for (let i = 0; i < 5; i++) {
        const x = -23 + i * 3.4;
        ctx.beginPath(); ctx.moveTo(x, -3.4); ctx.lineTo(x + 2.2, 3.4); ctx.stroke();
      }
      // 柄尾配重
      ctx.fillStyle = '#3d4959';
      ctx.beginPath(); ctx.roundRect(-30, -4.2, 5.4, 8.4, 2); ctx.fill();
      ctx.strokeStyle = 'rgba(6,10,18,.8)'; ctx.lineWidth = .9; ctx.stroke();
      // ---- 斧眼铁箍：夹在柄与斧头之间，只从近端凹口露出来 ----
      ctx.fillStyle = localGrad('axSocket', () => {
        const q = ctx.createLinearGradient(0, -6.4, 0, 6.4);
        q.addColorStop(0, '#9aa6b6'); q.addColorStop(.42, '#4a5568'); q.addColorStop(1, '#1b2431');
        return q;
      });
      ctx.beginPath(); ctx.roundRect(37, -6.2, 13.5, 12.4, 2.4); ctx.fill();
      ctx.strokeStyle = 'rgba(8,12,20,.85)'; ctx.lineWidth = 1; ctx.stroke();
      // ---- 斧头 ----
      // 一条闭合轮廓画完整个剪影：四个朝外的尖角、两条外凸的长弧刃口、
      // 近端 / 远端各一处深凹肩线，远端凹口正中收出一个小尖。
      // 只做一次填充 + 一次描边，内部不留任何接缝，轮廓线才能严丝合缝地贴住刃口
      const headPath = () => {
        ctx.beginPath();
        ctx.moveTo(70.22, -23.56);                                       // 远端上尖角
        ctx.bezierCurveTo(70.22, -23.56, 64.6, -32.9, 52.98, -34.46);    // 上刃口 · 远端半
        ctx.bezierCurveTo(44.78, -35.56, 31.95, -24.32, 31.95, -24.32);  // 上刃口 · 近端半
        ctx.bezierCurveTo(31.95, -24.32, 41.03, -20.64, 42.62, -16.83);  // 上肩线
        ctx.bezierCurveTo(44.7, -11, 45.4, -3.4, 45.4, 0);               // 近端凹口 · 上侧
        ctx.bezierCurveTo(45.4, 3.4, 44.7, 11, 42.62, 16.83);            // 近端凹口 · 下侧
        ctx.bezierCurveTo(41.03, 20.64, 31.95, 24.32, 31.95, 24.32);     // 下肩线
        ctx.bezierCurveTo(31.95, 24.32, 44.78, 35.56, 52.98, 34.46);     // 下刃口 · 近端半
        ctx.bezierCurveTo(64.6, 32.9, 70.22, 23.56, 70.22, 23.56);       // 下刃口 · 远端半
        ctx.bezierCurveTo(70.22, 23.56, 63.83, 16.82, 61.95, 12.77);     // 远端凹口 · 下侧
        ctx.bezierCurveTo(59.95, 8.48, 59.4, 4.6, 59.4, 3.4);            // 收入中央小尖根部
        ctx.bezierCurveTo(60.2, 2.6, 61.0, 1.4, 61.3, 0);                // 中央小尖 · 下半
        ctx.bezierCurveTo(61.0, -1.4, 60.2, -2.6, 59.4, -3.4);           // 中央小尖 · 上半
        ctx.bezierCurveTo(59.4, -4.6, 59.95, -8.48, 61.95, -12.77);      // 远端凹口 · 上侧
        ctx.bezierCurveTo(63.83, -16.82, 70.22, -23.56, 70.22, -23.56);  // 回到远端上尖角
        ctx.closePath();
      };
      ctx.fillStyle = localGrad('axBlade', () => {
        const q = ctx.createLinearGradient(30, -36, 30, 36);
        q.addColorStop(0, '#eef4fa'); q.addColorStop(.22, '#c3d0e0');
        q.addColorStop(.5, '#8b9db2'); q.addColorStop(.76, '#55677d'); q.addColorStop(1, '#26303d');
        return q;
      });
      headPath(); ctx.fill();
      // 刃口高光：拿剪影本身当裁剪区，白边再宽也只会留在刃口内侧，
      // 不会在斧刃外面糊出一圈浮光
      const edge = (s) => {
        ctx.beginPath();
        ctx.moveTo(70.22, 23.56 * s);
        ctx.bezierCurveTo(70.22, 23.56 * s, 64.6, 32.9 * s, 52.98, 34.46 * s);
        ctx.bezierCurveTo(44.78, 35.56 * s, 31.95, 24.32 * s, 31.95, 24.32 * s);
      };
      ctx.save();
      headPath(); ctx.clip();
      // 上瓣迎光，开刃面更宽；下瓣在背光侧，压一档
      ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 4.6;
      edge(-1); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,255,255,.42)'; ctx.lineWidth = 3.6;
      edge(1); ctx.stroke();
      ctx.restore();
      // 暗轮廓压在最外层，沿着刃口把剪影收干净
      ctx.strokeStyle = 'rgba(9,14,22,.92)'; ctx.lineWidth = 1.1;
      headPath(); ctx.stroke();
      // 斧眼铆钉：暗环 + 亮心
      ctx.fillStyle = 'rgba(20,28,40,.55)';
      ctx.beginPath(); ctx.arc(48.6, 0, 2.4, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#cfd9e4';
      ctx.beginPath(); ctx.arc(48.6, 0, 1.5, 0, Math.PI * 2); ctx.fill();
      // 蓄力光：斧刃外圈聚能
      if (chg > 0) {
        const rr = 20 + chg * 16;
        const g = ctx.createRadialGradient(52, 0, 3, 52, 0, rr);
        g.addColorStop(0, `rgba(255,247,214,${.6 * chg})`);
        g.addColorStop(.45, `rgba(251,191,36,${.32 * chg})`);
        g.addColorStop(1, 'rgba(251,191,36,0)');
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(52, 0, rr, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = `rgba(255,251,235,${.72 * chg})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.arc(52, 0, rr * .74, -1.1, 1.9); ctx.stroke();
      }
    } else if (w.id === 'spear') {
      // 长枪：杆身圆柱受光 + 缠绳节，枪头做 socket + 双面刃 + 脊线，喉部一撮红缨
      // 神铸形态：杆身换成金漆木、枪头整体鎏金并透出光，和普通长枪一眼区分
      const god = !!w.god;
      const shaft = () => {
        ctx.beginPath(); ctx.moveTo(-46, 0); ctx.lineTo(101, 0); ctx.stroke();
      };
      ctx.strokeStyle = localGrad(god ? 'spShaftGod' : 'spShaft', () => {
        const q = ctx.createLinearGradient(0, -3.4, 0, 3.4);
        if (god) { q.addColorStop(0, '#f7d98a'); q.addColorStop(.34, '#b8862f'); q.addColorStop(1, '#4a2f0c'); }
        else { q.addColorStop(0, '#c1904f'); q.addColorStop(.34, '#8b5e34'); q.addColorStop(1, '#3f2411'); }
        return q;
      });
      ctx.lineWidth = 6.4; ctx.lineCap = 'round'; shaft();
      ctx.strokeStyle = 'rgba(24,13,4,.5)'; ctx.lineWidth = .8;
      ctx.beginPath(); ctx.moveTo(-44, 3.3); ctx.lineTo(101, 3.3); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,224,178,.28)'; ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.moveTo(-44, -2.2); ctx.lineTo(100, -2.2); ctx.stroke();
      // 缠绳节
      for (const x of [-34, -18, 6, 26, 52, 74]) {
        ctx.strokeStyle = god ? 'rgba(74,47,12,.85)' : 'rgba(28,16,6,.8)'; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(x, -3.3); ctx.lineTo(x + 2.4, 3.3); ctx.stroke();
        ctx.strokeStyle = god ? 'rgba(255,238,180,.5)' : 'rgba(226,190,140,.3)'; ctx.lineWidth = .9;
        ctx.beginPath(); ctx.moveTo(x + .6, -3.1); ctx.lineTo(x + 1.6, 3.1); ctx.stroke();
      }
      // 红缨：从喉部向后甩出的一撮，越往后越散
      ctx.lineCap = 'round';
      for (let i = 0; i < 5; i++) {
        const sp = (i - 2) * 1.1;
        ctx.strokeStyle = i % 2 ? 'rgba(248,113,113,.5)' : 'rgba(176,26,20,.85)';
        ctx.lineWidth = 2.2 - Math.abs(i - 2) * .3;
        ctx.beginPath();
        ctx.moveTo(98, .8);
        ctx.quadraticCurveTo(93, 3.2 + sp, 88 - Math.abs(i - 2) * .6, 6.4 + sp * 1.4);
        ctx.stroke();
      }
      // socket
      ctx.fillStyle = localGrad(god ? 'spSocketGod' : 'spSocket', () => {
        const q = ctx.createLinearGradient(0, -4.6, 0, 4.6);
        if (god) { q.addColorStop(0, '#ffe9a8'); q.addColorStop(.45, '#b8862f'); q.addColorStop(1, '#5a3a0d'); }
        else { q.addColorStop(0, '#8a6a3a'); q.addColorStop(.45, '#4e3818'); q.addColorStop(1, '#241706'); }
        return q;
      });
      ctx.beginPath(); ctx.moveTo(98, -4.4); ctx.lineTo(106, -3.4); ctx.lineTo(106, 3.4); ctx.lineTo(98, 4.4); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(20,12,4,.8)'; ctx.lineWidth = .9; ctx.stroke();
      // 枪头：上下面分光，中线一道脊
      ctx.fillStyle = localGrad(god ? 'spTipTopGod' : 'spTipTop', () => {
        const q = ctx.createLinearGradient(0, -8, 0, 0);
        if (god) { q.addColorStop(0, '#fffdf2'); q.addColorStop(.5, '#fde68a'); q.addColorStop(1, '#d4a017'); }
        else { q.addColorStop(0, '#f6f9fe'); q.addColorStop(.55, '#dfe7f2'); q.addColorStop(1, '#b4c0d1'); }
        return q;
      });
      ctx.beginPath(); ctx.moveTo(104, -3.6); ctx.lineTo(113, -8); ctx.lineTo(129, 0); ctx.lineTo(104, 0); ctx.closePath(); ctx.fill();
      ctx.fillStyle = localGrad(god ? 'spTipBotGod' : 'spTipBot', () => {
        const q = ctx.createLinearGradient(0, 0, 0, 7);
        if (god) { q.addColorStop(0, '#d4a017'); q.addColorStop(1, '#6b4408'); }
        else { q.addColorStop(0, '#8d9cb2'); q.addColorStop(1, '#39465a'); }
        return q;
      });
      ctx.beginPath(); ctx.moveTo(104, 0); ctx.lineTo(129, 0); ctx.lineTo(113, 8); ctx.lineTo(104, 3.6); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(104, -3.6); ctx.lineTo(113, -8); ctx.lineTo(129, 0); ctx.lineTo(113, 8); ctx.lineTo(104, 3.6); ctx.closePath();
      ctx.strokeStyle = 'rgba(15,23,42,.8)'; ctx.lineWidth = .9; ctx.stroke();
      ctx.strokeStyle = god ? 'rgba(255,251,235,.85)' : 'rgba(255,255,255,.7)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(106, -1.4); ctx.lineTo(124, .1); ctx.stroke();
      // 鎏金枪刃的刃口辉光：一条贴着刃线的暖光，挥动时会亮成一道金线
      if (god) {
        ctx.globalCompositeOperation = 'lighter';
        const bl = ctx.createLinearGradient(104, 0, 132, 0);
        bl.addColorStop(0, 'rgba(251,191,36,.3)');
        bl.addColorStop(.6, 'rgba(253,230,138,.5)');
        bl.addColorStop(1, 'rgba(255,251,235,.8)');
        ctx.strokeStyle = bl; ctx.lineWidth = 5.5;
        ctx.beginPath(); ctx.moveTo(104, 0); ctx.lineTo(132, 0); ctx.stroke();
        ctx.globalCompositeOperation = 'source-over';
      }
    } else if (w.id === 'bow') {
      // 弓：弓臂做成木纹渐变，内侧一道高光，弓梢加金属帽，握把缠绳，弦可被拉开
      ctx.lineCap = 'round';
      ctx.strokeStyle = localGrad('bwLimb', () => {
        const q = ctx.createLinearGradient(0, -34, 0, 34);
        q.addColorStop(0, '#c2762a'); q.addColorStop(.4, '#8a3f14'); q.addColorStop(1, '#3d1c08');
        return q;
      });
      ctx.lineWidth = 6.6;
      ctx.beginPath(); ctx.moveTo(-3, -32); ctx.quadraticCurveTo(31, 0, -3, 32); ctx.stroke();
      ctx.strokeStyle = 'rgba(30,14,4,.55)'; ctx.lineWidth = .9;
      ctx.beginPath(); ctx.moveTo(-6.2, -31); ctx.quadraticCurveTo(27.4, 0, -6.2, 31); ctx.stroke();
      ctx.strokeStyle = 'rgba(255,214,170,.34)'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(-1.2, -30.4); ctx.quadraticCurveTo(27.6, -1, -1.2, 30.4); ctx.stroke();
      // 弓梢金属帽
      ctx.fillStyle = '#1f2937';
      ctx.beginPath(); ctx.roundRect(-6.4, -34.6, 6.6, 4.2, 1.6); ctx.fill();
      ctx.beginPath(); ctx.roundRect(-6.4, 30.4, 6.6, 4.2, 1.6); ctx.fill();
      // 握把
      ctx.fillStyle = localGrad('bwGrip', () => {
        const q = ctx.createLinearGradient(-4, 0, 4, 0);
        q.addColorStop(0, '#4b5563'); q.addColorStop(.5, '#1f2937'); q.addColorStop(1, '#0d131b');
        return q;
      });
      ctx.beginPath(); ctx.roundRect(-4.6, -9.4, 7.2, 18.8, 3); ctx.fill();
      ctx.strokeStyle = 'rgba(226,232,240,.28)'; ctx.lineWidth = .9;
      for (let i = 0; i < 4; i++) {
        const y = -7.2 + i * 4.6;
        ctx.beginPath(); ctx.moveTo(-4.0, y); ctx.lineTo(2.2, y + 1.2); ctx.stroke();
      }
      // 弦：拉弓时被拉成折线
      const pull = f.attack && !back ? clamp(f.attack.t / f.attack.dur, 0, 1) : 0;
      const nockX = -3 - 12 * Math.sin(Math.min(1, pull) * Math.PI);
      ctx.strokeStyle = 'rgba(226,232,240,.75)'; ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(-3, -32); ctx.quadraticCurveTo(nockX * .5, 0, -3, 32); ctx.stroke();
      if (f.attack && !back) {
        // 搭在弦上的箭：杆 + 箭头 + 尾羽
        ctx.strokeStyle = '#c8a06a'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(nockX, 0); ctx.lineTo(16, 0); ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.beginPath(); ctx.moveTo(15, -3.4); ctx.lineTo(25, 0); ctx.lineTo(15, 3.4); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(15,23,42,.6)'; ctx.lineWidth = .7; ctx.stroke();
        ctx.fillStyle = 'rgba(148,163,184,.9)';
        ctx.beginPath(); ctx.moveTo(nockX + 1, 0); ctx.lineTo(nockX + 7, -3.2); ctx.lineTo(nockX + 5.4, 0); ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.moveTo(nockX + 1, 0); ctx.lineTo(nockX + 7, 3.2); ctx.lineTo(nockX + 5.4, 0); ctx.closePath(); ctx.fill();
      }
    } else if (w.id === 'gun') {
      // 枪械：机匣 + 顶部导轨 + 弹匣 + 握把 + 消焰器，按上亮下暗分成三段明暗
      const bodyGrad = localGrad('gnBody', () => {
        const q = ctx.createLinearGradient(0, -6.4, 0, 6.4);
        q.addColorStop(0, '#5a6675'); q.addColorStop(.32, '#3a4453'); q.addColorStop(1, '#141b24');
        return q;
      });
      // 机匣
      ctx.fillStyle = bodyGrad;
      ctx.beginPath(); ctx.roundRect(-8, -5.6, 34, 11.2, 2.4); ctx.fill();
      ctx.strokeStyle = 'rgba(8,12,18,.9)'; ctx.lineWidth = .9; ctx.stroke();
      // 顶部导轨（带齿）
      ctx.fillStyle = '#2b3543';
      ctx.beginPath(); ctx.rect(-5.4, -8.6, 24, 3.2); ctx.fill();
      ctx.strokeStyle = 'rgba(8,12,18,.9)'; ctx.lineWidth = .8; ctx.stroke();
      ctx.strokeStyle = 'rgba(148,163,184,.45)'; ctx.lineWidth = .8;
      for (let i = 0; i < 6; i++) {
        const x = -5 + i * 4.4;
        ctx.beginPath(); ctx.moveTo(x, -8.9); ctx.lineTo(x, -6.1); ctx.stroke();
      }
      // 抛壳口 + 拉机柄
      ctx.fillStyle = 'rgba(6,10,16,.85)';
      ctx.beginPath(); ctx.roundRect(2.4, -3.4, 9.6, 3.6, 1.1); ctx.fill();
      ctx.fillStyle = '#48566a';
      ctx.beginPath(); ctx.roundRect(14.6, -4.4, 5.4, 2.6, 1); ctx.fill();
      // 枪管 + 消焰器
      ctx.fillStyle = localGrad('gnBarrel', () => {
        const q = ctx.createLinearGradient(0, -3, 0, 3);
        q.addColorStop(0, '#6b7788'); q.addColorStop(.45, '#38424f'); q.addColorStop(1, '#141a22');
        return q;
      });
      ctx.beginPath(); ctx.rect(26, -3.0, 22, 6.0); ctx.fill();
      ctx.strokeStyle = 'rgba(8,12,18,.9)'; ctx.lineWidth = .8; ctx.stroke();
      ctx.fillStyle = '#1b2430';
      for (let i = 0; i < 3; i++) ctx.fillRect(40 + i * 2.6, -3.0, 1.3, 6.0);
      ctx.fillStyle = '#242e3b';
      ctx.beginPath(); ctx.roundRect(47.4, -3.7, 4.4, 7.4, 1.2); ctx.fill();
      // 握把 + 弹匣
      ctx.fillStyle = localGrad('gnGrip', () => {
        const q = ctx.createLinearGradient(0, 6, 0, 24);
        q.addColorStop(0, '#3a4453'); q.addColorStop(1, '#0d131b');
        return q;
      });
      ctx.beginPath(); ctx.moveTo(1.8, 5.2); ctx.lineTo(10.4, 5.2); ctx.lineTo(7.4, 21); ctx.lineTo(-1.6, 21); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(8,12,18,.9)'; ctx.lineWidth = .8; ctx.stroke();
      ctx.strokeStyle = 'rgba(148,163,184,.22)'; ctx.lineWidth = .9;
      for (let i = 0; i < 3; i++) {
        const y = 9.2 + i * 4.0;
        ctx.beginPath(); ctx.moveTo(1.4, y); ctx.lineTo(9.4, y - 1.6); ctx.stroke();
      }
      // 机匣下方的弹匣井收口（不做成第二个握把）
      ctx.fillStyle = '#232c39';
      ctx.beginPath(); ctx.moveTo(11.6, 5.0); ctx.lineTo(20.4, 5.0); ctx.lineTo(19.6, 8.6); ctx.lineTo(12.4, 8.6); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(8,12,18,.85)'; ctx.lineWidth = .8; ctx.stroke();
      // 扳机护圈
      ctx.strokeStyle = 'rgba(8,12,18,.9)'; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(6.4, 6.4, 4.6, -.2, Math.PI * .9); ctx.stroke();
      if (f.attack && !back && f.attack.t / f.attack.dur < .48) {
        ctx.fillStyle = '#fbbf24';
        ctx.beginPath(); ctx.moveTo(52, -6); ctx.lineTo(68, 0); ctx.lineTo(52, 6); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#fef3c7';
        ctx.beginPath(); ctx.moveTo(52, -2.6); ctx.lineTo(61, 0); ctx.lineTo(52, 2.6); ctx.closePath(); ctx.fill();
      }
      // 神铸机匣：金色饰条 + 一颗呼吸的能量核，远看就知道不是普通枪
      if (w.god) {
        ctx.fillStyle = 'rgba(251,191,36,.85)';
        ctx.fillRect(-6.6, -5.4, 27, 1.3);
        ctx.fillRect(27.4, -1.1, 18, .9);
        const gp = .5 + .5 * Math.sin(performance.now() / 260);
        ctx.fillStyle = `rgba(253,230,138,${.4 + gp * .4})`;
        ctx.beginPath(); ctx.arc(20.4, 1.9, 2.3, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(251,191,36,.55)'; ctx.lineWidth = .8;
        ctx.beginPath(); ctx.arc(20.4, 1.9, 4, 0, Math.PI * 2); ctx.stroke();
      }
    } else if (w.id === 'plasma') {
      // 等离子炮：黑铁机架 + 红色能量的重炮，按参考图做成有体积感的立体造型。
      // 做法：每块金属都拆成「上表面 / 主面 / 下表面」三段明暗，再补顶棱高光、接缝暗线，
      // 炮身下方压一片落地投影。全部是渐变 + 纯路径，不用 shadowBlur，多人时不增加模糊开销
      const atk = f.attack && !back && f.attack.weapon.id === 'plasma' ? f.attack : null;
      const prog = atk ? clamp(atk.t / atk.dur, 0, 1) : 0;
      const charge = atk && !atk.spawned ? clamp((prog - .1) / .52, 0, 1) : 0;
      const pulse = .5 + .5 * Math.sin(f.plasmaPhase * 2.2);
      const heat = clamp(f.plasmaHeat, 0, 1);
      const lit = .34 + heat * .5 + pulse * .16;
      const INK = '#0a0a0d', SPEC = 'rgba(216,222,236,.42)', AO = 'rgba(0,0,0,.55)';
      // 上亮下暗的金属渐变：y0/y1 为该零件的上下边。按局部坐标缓存，与帧、朝向都无关
      const gr = (key, y0, y1, stops) => localGrad(key, () => {
        const q = ctx.createLinearGradient(0, y0, 0, y1);
        for (const st of stops) q.addColorStop(st[0], st[1]);
        return q;
      });
      ctx.translate(-f.plasmaRecoil * 9, 0);
      // 整体缩一档：这个造型的体量比旧炮大得多，原尺寸会压过角色本身
      ctx.scale(.9, .9);
      ctx.lineJoin = 'miter'; ctx.miterLimit = 4;

      // 落地投影：先铺在炮身下方，后面的零件压上去才有离地感
      ctx.save();
      ctx.translate(22, 13.0); ctx.scale(1, .2);
      ctx.fillStyle = localGrad('plasmaUnder', () => {
        const q = ctx.createRadialGradient(0, 0, 2, 0, 0, 38);
        q.addColorStop(0, 'rgba(0,0,0,.46)'); q.addColorStop(.58, 'rgba(0,0,0,.2)');
        q.addColorStop(1, 'rgba(0,0,0,0)');
        return q;
      });
      ctx.beginPath(); ctx.arc(0, 0, 38, 0, Math.PI * 2); ctx.fill();
      ctx.restore();

      // ---- 后部镂空托框：厚框 + 大开口，角上全是斜切 ----
      const framePath = () => {
        ctx.beginPath();
        ctx.moveTo(-10.4, -5.2); ctx.lineTo(-13.6, -12.4); ctx.lineTo(-27.6, -11.0);
        ctx.lineTo(-28.8, 4.6); ctx.lineTo(-16.2, 8.2); ctx.lineTo(-10.4, 3.8);
        ctx.closePath();
      };
      // 暗面：整圈往右下偏一点，形成框的厚度
      ctx.save(); ctx.translate(1.4, 2.4);
      ctx.strokeStyle = '#08080b'; ctx.lineWidth = 5.4; framePath(); ctx.stroke();
      ctx.restore();
      ctx.strokeStyle = gr('plasmaFrame', -12.4, 8.2, [[0, '#454550'], [.42, '#2a2a32'], [1, '#131318']]);
      ctx.lineWidth = 3.6; framePath(); ctx.stroke();
      // 顶棱高光 / 底棱暗线：光从左上来
      ctx.strokeStyle = SPEC; ctx.lineWidth = 1.1;
      ctx.beginPath(); ctx.moveTo(-14.1, -12.3); ctx.lineTo(-27.3, -10.9); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-10.9, -5.6); ctx.lineTo(-14.2, -12.0); ctx.stroke();
      ctx.strokeStyle = 'rgba(0,0,0,.6)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(-16.4, 7.9); ctx.lineTo(-28.4, 4.4); ctx.stroke();

      // ---- 握持块：主面 + 抬起的上表面 + 压暗的下表面 ----
      ctx.fillStyle = gr('plasmaGrip', -13.2, 13.2, [[0, '#34343e'], [.38, '#242429'], [1, '#0c0c10']]);
      ctx.beginPath();
      ctx.moveTo(-12.4, -5.6); ctx.lineTo(-9.2, -13.2); ctx.lineTo(0.9, -13.2);
      ctx.lineTo(0.9, 13.2); ctx.lineTo(-9.2, 13.2); ctx.lineTo(-12.4, 5.6);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.9)'; ctx.lineWidth = .9; ctx.stroke();
      ctx.fillStyle = gr('plasmaGripTop', -13.2, -10.2, [[0, '#61616e'], [1, '#2c2c34']]);
      ctx.beginPath();
      ctx.moveTo(-9.3, -13.2); ctx.lineTo(0.9, -13.2); ctx.lineTo(0.9, -10.4);
      ctx.lineTo(-10.0, -10.4); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = SPEC; ctx.lineWidth = .8;
      ctx.beginPath(); ctx.moveTo(-9.1, -12.9); ctx.lineTo(.5, -12.9); ctx.stroke();
      ctx.strokeStyle = AO; ctx.lineWidth = .9;
      ctx.beginPath(); ctx.moveTo(-9.9, -10.2); ctx.lineTo(.6, -10.2); ctx.stroke();
      ctx.fillStyle = 'rgba(0,0,0,.42)'; ctx.fillRect(-11.2, 9.4, 12.0, 3.6);
      ctx.strokeStyle = 'rgba(132,138,152,.22)'; ctx.lineWidth = .8;
      ctx.beginPath(); ctx.moveTo(-11.4, 12.9); ctx.lineTo(.7, 12.9); ctx.stroke();
      // 上下散热鳍：上鳍迎光、下鳍背光
      for (const s of [-1, 1]) {
        ctx.fillStyle = s < 0
          ? gr('plasmaFinUp', -16.2, -12.9, [[0, '#4c4c58'], [1, '#22222a']])
          : gr('plasmaFinDn', 12.9, 16.2, [[0, '#22222a'], [1, '#0a0a0d']]);
        ctx.beginPath();
        ctx.moveTo(-9.7, s * 12.9); ctx.lineTo(-8.3, s * 16.2); ctx.lineTo(-6.1, s * 12.9);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = .7; ctx.stroke();
      }

      // 红色折线坐在一块凹陷面板里，上缘补投影才像嵌进去的
      ctx.fillStyle = '#08080b';
      ctx.beginPath(); ctx.roundRect(-10.4, -9.2, 8.8, 18.4, 1.4); ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(-10.4, -9.2, 8.8, 1.6);
      ctx.strokeStyle = 'rgba(150,156,170,.16)'; ctx.lineWidth = .7;
      ctx.beginPath(); ctx.moveTo(-10.2, 9.0); ctx.lineTo(-1.8, 9.0); ctx.stroke();
      // 三道红色折线：中间留黑缝，越热越亮
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      for (const y of [-6.6, 0, 6.6]) {
        ctx.strokeStyle = `rgba(176,16,16,${.26 + heat * .2})`;
        ctx.lineWidth = 3.8;
        ctx.beginPath(); ctx.moveTo(-8.6, y - 3.0); ctx.lineTo(-3.6, y); ctx.lineTo(-8.6, y + 3.0); ctx.stroke();
        ctx.strokeStyle = `rgba(255,104,86,${lit})`;
        ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(-8.6, y - 3.0); ctx.lineTo(-3.6, y); ctx.lineTo(-8.6, y + 3.0); ctx.stroke();
      }
      ctx.lineJoin = 'miter'; ctx.lineCap = 'butt';

      // ---- 收颈：上下各开一个浅 V 形缺口，把块体与长轨断开 ----
      ctx.fillStyle = gr('plasmaNeck', -9.6, 9.6, [[0, '#3e3e48'], [.5, '#26262d'], [1, '#0c0c10']]);
      ctx.beginPath();
      ctx.moveTo(0.9, -9.6); ctx.lineTo(2.6, -9.6); ctx.lineTo(3.8, -6.0); ctx.lineTo(5.0, -9.6);
      ctx.lineTo(7.0, -9.6); ctx.lineTo(7.0, 9.6); ctx.lineTo(5.0, 9.6); ctx.lineTo(3.8, 6.0);
      ctx.lineTo(2.6, 9.6); ctx.lineTo(0.9, 9.6);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = .8; ctx.stroke();
      // 颈部上下各一道红色能量斜口
      ctx.strokeStyle = `rgba(240,64,48,${.5 + heat * .45})`; ctx.lineWidth = 1.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(2.0, -9.0); ctx.lineTo(2.9, -5.6); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(2.0, 9.0); ctx.lineTo(2.9, 5.6); ctx.stroke();
      ctx.lineCap = 'butt';

      // ---- 一根中央枪管 + 三条一模一样的导轨把枪管包在中间 ----
      // 侧视角里能看到上下两条导轨，第三条在枪管背后，只从管身上下露出一线轮廓；
      // 管身按圆柱受光做明暗（上亮下暗 + 一道高光带），导轨则是上下面分明的方棱
      // 顶面只铺在导轨外侧的两条带子上：导轨与枪管之间留成真正的通缝，
      // 背景从缝里透出来，才读得出“三条导轨架在管外”，而不是一整块铁
      ctx.fillStyle = gr('plasmaDeck', -14.0, 14.0, [[0, '#34343e'], [.3, '#26262e'], [.66, '#191920'], [1, '#101015']]);
      ctx.beginPath(); ctx.rect(5.4, -14.0, 56.2, 6.5); ctx.fill();
      ctx.beginPath(); ctx.rect(5.4, 7.5, 56.2, 6.5); ctx.fill();
      // 顶面中段一道纵向反光，平面才不会读成一块死灰
      ctx.fillStyle = gr('plasmaDeckGloss', -14.0, 14.0, [[0, 'rgba(255,255,255,0)'], [.46, 'rgba(232,238,250,.06)'], [1, 'rgba(0,0,0,0)']]);
      ctx.beginPath(); ctx.rect(7.6, -13.6, 51.6, 6.0); ctx.fill();
      ctx.beginPath(); ctx.rect(7.6, 7.8, 51.6, 5.6); ctx.fill();
      // 缝的内沿压一道暗边，切口才不会像贴纸边缘
      ctx.fillStyle = 'rgba(0,0,0,.85)';
      ctx.beginPath(); ctx.rect(5.4, -7.5, 56.2, .45); ctx.fill();
      ctx.beginPath(); ctx.rect(5.4, 7.05, 56.2, .45); ctx.fill();

      // 导轨模板：厚长条 + 中段一道脊 + 前端箭头。三条共用同一形状，只换中线与厚度
      const railPath = (cy, half, arrow, xEnd) => {
        ctx.beginPath();
        ctx.moveTo(5.8, cy - half);
        ctx.lineTo(33.8, cy - half);
        ctx.lineTo(37.0, cy - half - 2.2);
        ctx.lineTo(40.2, cy - half);
        ctx.lineTo(xEnd, cy - half);
        if (arrow) {
          ctx.lineTo(xEnd, cy - half - 2.4);
          ctx.lineTo(67.4, cy - .3);
          ctx.lineTo(67.4, cy + .3);
          ctx.lineTo(xEnd, cy + half + 2.4);
        }
        ctx.lineTo(xEnd, cy + half);
        ctx.lineTo(5.8, cy + half);
        ctx.closePath();
      };
      const drawRail = (cy, half, arrow, xEnd, key, stops) => {
        // 导轨压在顶面上的投影：往下一线，导轨才像架在机身上
        ctx.save(); ctx.translate(0, 1.0);
        ctx.fillStyle = 'rgba(0,0,0,.28)';
        railPath(cy, half, arrow, xEnd); ctx.fill();
        ctx.restore();
        ctx.fillStyle = gr(key, cy - half - 3.4, cy + half + 3.4, stops);
        railPath(cy, half, arrow, xEnd); ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,.95)'; ctx.lineWidth = .9;
        railPath(cy, half, arrow, xEnd); ctx.stroke();
        // 上棱高光 + 下棱反光：光从上来
        ctx.strokeStyle = cy > 3 ? 'rgba(186,192,206,.26)' : 'rgba(224,230,244,.42)';
        ctx.lineWidth = 1.15;
        ctx.beginPath(); ctx.moveTo(8.2, cy - half + .3); ctx.lineTo(33.0, cy - half + .3); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(41.2, cy - half + .3); ctx.lineTo(xEnd - 1, cy - half + .3); ctx.stroke();
        ctx.strokeStyle = 'rgba(140,146,162,.2)'; ctx.lineWidth = .85;
        ctx.beginPath(); ctx.moveTo(8.2, cy + half - .3); ctx.lineTo(xEnd - 1, cy + half - .3); ctx.stroke();
        if (arrow) {
          ctx.strokeStyle = 'rgba(202,208,224,.2)'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.moveTo(xEnd + 1, cy - half - 1.5); ctx.lineTo(66.6, cy - .3); ctx.stroke();
        }
      };

      // 第三条导轨：在枪管背后，管身上下各露出一线
      drawRail(0, 4.2, false, 57.0, 'plasmaRailBack', [[0, '#4a4d58'], [.45, '#26272e'], [1, '#0a0a0e']]);

      // ---- 中央枪管：圆柱受光 ----
      ctx.fillStyle = gr('plasmaBarrel', -3.8, 3.8, [[0, '#5e636f'], [.18, '#3b3d46'], [.45, '#272830'], [.78, '#141419'], [1, '#08080b']]);
      ctx.beginPath(); ctx.roundRect(5.8, -3.8, 55.6, 7.6, 1.5); ctx.fill();
      ctx.strokeStyle = 'rgba(6,6,8,.9)'; ctx.lineWidth = .8; ctx.stroke();
      // 管身高光带 + 底部暗收
      ctx.fillStyle = 'rgba(228,234,246,.2)';
      ctx.beginPath(); ctx.rect(8.6, -2.8, 49.4, .95); ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,.5)';
      ctx.beginPath(); ctx.rect(8.6, 2.4, 50.0, 1.3); ctx.fill();
      // 管口附近的环形接头（参考图里中段那两截更亮的箍）
      for (const bj of [[39.8, 6.0], [46.4, 5.8]]) {
        ctx.fillStyle = gr('plasmaJoint', -4.1, 4.1, [[0, '#565661'], [.38, '#35353e'], [1, '#131318']]);
        ctx.beginPath(); ctx.roundRect(bj[0], -4.1, bj[1], 8.2, 1.2); ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,.85)'; ctx.lineWidth = .8; ctx.stroke();
        ctx.strokeStyle = 'rgba(226,232,244,.3)'; ctx.lineWidth = .85;
        ctx.beginPath(); ctx.moveTo(bj[0] + .9, -3.7); ctx.lineTo(bj[0] + bj[1] - .9, -3.7); ctx.stroke();
      }

      // 上下两条导轨：夹着枪管，箭头朝前
      drawRail(-10.5, 3.0, true, 53.6, 'plasmaRailUp', [[0, '#7b8291'], [.3, '#4d505b'], [.6, '#2b2c34'], [1, '#0d0d11']]);
      drawRail(10.5, 3.0, true, 53.6, 'plasmaRailDn', [[0, '#3e414b'], [.35, '#272830'], [1, '#0a0a0d']]);

      // ---- 炮口：枪管端头一颗红色发射盘，盘面被一道卡榫压住，只露上下两片红月牙 ----
      const disc = localGrad('plasmaDiscFace', () => {
        const q = ctx.createRadialGradient(-1.9, -2.1, .5, 0, 0, 6.0);
        q.addColorStop(0, '#ffd6cb'); q.addColorStop(.28, '#fb6a52');
        q.addColorStop(.7, '#dd2323'); q.addColorStop(1, '#a11414');
        return q;
      });
      ctx.save(); ctx.translate(62.4, .2);
      ctx.fillStyle = disc;
      ctx.beginPath(); ctx.arc(0, 0, 5.8, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = 'rgba(8,8,10,.75)'; ctx.lineWidth = .8;
      ctx.beginPath(); ctx.arc(0, 0, 5.8, 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
      // 卡榫：横压在发射盘上的方铁，右端再探出一截当炮口
      ctx.fillStyle = gr('plasmaBreech', -3.2, 3.2, [[0, '#46464f'], [.4, '#26262c'], [1, '#0e0e12']]);
      ctx.beginPath(); ctx.rect(53.6, -3.2, 14.8, 6.4); ctx.fill();
      ctx.strokeStyle = 'rgba(6,6,8,.9)'; ctx.lineWidth = .8; ctx.stroke();
      ctx.strokeStyle = 'rgba(222,228,240,.32)'; ctx.lineWidth = .9;
      ctx.beginPath(); ctx.moveTo(54.6, -2.85); ctx.lineTo(67.6, -2.85); ctx.stroke();
      // 盘面左上一点反光，发热时更亮
      ctx.fillStyle = `rgba(255,226,214,${.3 + heat * .45})`;
      ctx.beginPath(); ctx.ellipse(60.6, -3.4, 1.5, .8, -.5, 0, Math.PI * 2); ctx.fill();

      // 炮口热晕
      ctx.fillStyle = `rgba(255,66,44,${.10 + heat * .16})`;
      ctx.beginPath(); ctx.arc(67.2, 0, 4.6 + heat * 5.2, 0, Math.PI * 2); ctx.fill();

      // 蓄力球：在炮口聚能，逐渐膨胀并带自转电弧
      if (charge > .02) {
        const r = 3 + charge * 9 + pulse * 1.2;
        const mx = 68.0;
        ctx.fillStyle = `rgba(239,68,68,${.14 + charge * .12})`;
        ctx.beginPath(); ctx.arc(mx, 0, r * 1.9, 0, Math.PI * 2); ctx.fill();
        // 球体光芯：单位半径径向渐变 + 缩放，避免每次蓄力都新建渐变对象
        const core = localGrad('plasmaCore', () => {
          const q = ctx.createRadialGradient(-.28, -.3, .04, 0, 0, 1);
          q.addColorStop(0, '#fff6f3'); q.addColorStop(.4, '#ff9d85');
          q.addColorStop(.78, '#db2222'); q.addColorStop(1, '#7a1111');
          return q;
        });
        ctx.save(); ctx.translate(mx, 0); ctx.scale(r, r);
        ctx.fillStyle = core;
        ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        if (charge > .45) {
          ctx.strokeStyle = 'rgba(254,202,202,.85)'; ctx.lineWidth = 1.5;
          for (let i = 0; i < 3; i++) {
            const a0 = f.st * (6 + i * 3) + i * 2.1;
            ctx.beginPath();
            ctx.moveTo(mx + Math.cos(a0) * (r + 3), Math.sin(a0) * (r + 3));
            ctx.lineTo(mx + Math.cos(a0 + .7) * (r + 9), Math.sin(a0 + .7) * (r + 9));
            ctx.stroke();
          }
        }
      }
      // 开火闪光
      if (atk && atk.spawned && prog < .8) {
        const fl = clamp(1 - (prog - .62) / .18, 0, 1);
        ctx.globalAlpha = fl * .35; ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.arc(68.6, 0, (3 + 11 * fl) * 2.2, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = fl; ctx.fillStyle = '#fecaca';
        ctx.beginPath(); ctx.arc(68.6, 0, 3 + 11 * fl, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1;
      }
    } else if (w.id === 'saber') {
      // 投掷期间两把剑都在空中，手里不显示
      if (!projectiles.some(p => p.owner === f && p.type === 'saberThrow')) {
        const single = saberFormOf(f) === 'single';
        // 神铸形态：刃光从青蓝换成圣金，光晕更厚、白芯更暖
        const godBlade = !!w.god;
        const glow = godBlade ? '#f59e0b' : (single ? '#22d3ee' : '#67e8f9');
        const core = godBlade ? '#fffbeb' : '#f0fdfa';
        const boost = f.saberGuardT > 0 ? 1.6 : 1;
        // 剑柄：神铸版把护手与配重换成鎏金
        ctx.fillStyle = '#1e293b';
        const hiltMetal = godBlade ? '#a16207' : '#475569';
        if (single) {
          ctx.beginPath(); ctx.roundRect(-9, -4, 18, 8, 3); ctx.fill();
          ctx.fillStyle = hiltMetal;
          ctx.fillRect(-12, -5, 4, 10); ctx.fillRect(8, -5, 4, 10);
        } else {
          ctx.beginPath(); ctx.roundRect(-7, -3.6, 16, 7.2, 3); ctx.fill();
          ctx.fillStyle = hiltMetal; ctx.fillRect(-9.5, -4.6, 3.5, 9.2);
        }
        // 光刃：外发光 + 本色 + 白色刃芯。
        // 光晕用三层递减的半透明描边堆出来：逐帧 shadowBlur 会让每把剑每帧都做一次
        // 高斯模糊，八人双光剑同屏就是上百次，正是多人卡顿的主因
        const blade = (x0, x1, wdt) => {
          ctx.shadowBlur = 0; ctx.shadowColor = 'rgba(0,0,0,0)';
          ctx.strokeStyle = glow;
          // 三层递减：越外层越淡越宽，叠成柔和的衰减，边缘不会有硬边
          const halo = godBlade ? [[.1, 32], [.19, 19], [.44, 9]] : [[.07, 26], [.14, 16], [.34, 8]];
          for (const [a, wd] of halo) {
            ctx.globalAlpha = a * boost; ctx.lineWidth = wdt + wd * boost;
            ctx.beginPath(); ctx.moveTo(x0, 0); ctx.lineTo(x1, 0); ctx.stroke();
          }
          ctx.globalAlpha = 1; ctx.lineWidth = wdt;
          ctx.beginPath(); ctx.moveTo(x0, 0); ctx.lineTo(x1, 0); ctx.stroke();
          ctx.strokeStyle = core; ctx.lineWidth = Math.max(1.5, wdt * .45);
          ctx.beginPath(); ctx.moveTo(x0, 0); ctx.lineTo(x1, 0); ctx.stroke();
        };
        if (single) { blade(10, 78, 5); blade(-10, -78, 5); }
        else blade(8, 57, 5.5);
      }
    } else if (w.id === 'disc') {
      // 飞盘在空中时不显示在手里，回到手中才出现
      const inFlight = projectiles.some(p => p.owner === f && (p.type === 'disc' || p.type === 'discSkill'));
      if (!inFlight) {
        // 回旋盘：钢制轮盘 + 青色能量纹。盘面与中心毂都用金属灰，
        // 只留几道青色刻线，才不会因为「亮心 + 暗圈」被读成一只眼睛
        ctx.fillStyle = localGrad('dcRim', () => {
          const q = ctx.createLinearGradient(0, -6.4, 0, 6.4);
          q.addColorStop(0, '#94a3b8'); q.addColorStop(.24, '#5a6878');
          q.addColorStop(.62, '#2c3a4a'); q.addColorStop(1, '#101a24');
          return q;
        });
        ctx.beginPath(); ctx.ellipse(14, 0, 16, 5.9, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(6,14,22,.9)'; ctx.lineWidth = 1.1; ctx.stroke();
        // 盘面：比轮缘再暗一档
        ctx.fillStyle = localGrad('dcPlate', () => {
          const q = ctx.createLinearGradient(0, -4.6, 0, 4.6);
          q.addColorStop(0, '#3a4a5c'); q.addColorStop(.5, '#1b2734'); q.addColorStop(1, '#0a131c');
          return q;
        });
        ctx.beginPath(); ctx.ellipse(14, 0, 12.5, 4.4, 0, 0, Math.PI * 2); ctx.fill();
        // 轮缘内沿的台阶：上暗下亮
        ctx.strokeStyle = 'rgba(4,10,16,.7)'; ctx.lineWidth = 1.1;
        ctx.beginPath(); ctx.ellipse(14, 0, 12.5, 4.4, 0, Math.PI * 1.04, Math.PI * 1.96); ctx.stroke();
        ctx.strokeStyle = 'rgba(203,213,225,.4)'; ctx.lineWidth = .9;
        ctx.beginPath(); ctx.ellipse(14, 0, 12.5, 4.4, 0, Math.PI * .04, Math.PI * .96); ctx.stroke();
        // 六根辐条：暗槽 + 一道青色刻线
        for (let i = 0; i < 6; i++) {
          const t = i * Math.PI / 3 + .26;
          ctx.strokeStyle = 'rgba(4,10,16,.75)'; ctx.lineWidth = 1.8;
          ctx.beginPath();
          ctx.moveTo(14 + Math.cos(t) * 3.6, Math.sin(t) * 1.6);
          ctx.lineTo(14 + Math.cos(t) * 11.9, Math.sin(t) * 4.2);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(56,189,248,.5)'; ctx.lineWidth = .8;
          ctx.beginPath();
          ctx.moveTo(14 + Math.cos(t) * 4.4, Math.sin(t) * 1.9);
          ctx.lineTo(14 + Math.cos(t) * 11.2, Math.sin(t) * 4.0);
          ctx.stroke();
        }
        // 刃口反光：只在上沿，轮盘才有厚度
        ctx.strokeStyle = 'rgba(226,240,252,.8)'; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.ellipse(14, 0, 15.1, 5.1, 0, Math.PI * 1.14, Math.PI * 1.86); ctx.stroke();
        // 外沿一圈青色能量线（下沿更亮，像被充能）
        ctx.strokeStyle = 'rgba(56,189,248,.55)'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.ellipse(14, 0, 15.6, 5.5, 0, Math.PI * .12, Math.PI * .88); ctx.stroke();
        // 中心毂：金属件 + 一圈能量环，不是白色眼球
        ctx.fillStyle = localGrad('dcHub', () => {
          const q = ctx.createLinearGradient(0, -3.4, 0, 3.4);
          q.addColorStop(0, '#8c9aab'); q.addColorStop(.45, '#465464'); q.addColorStop(1, '#131d28');
          return q;
        });
        ctx.beginPath(); ctx.arc(14, 0, 3.4, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(6,14,22,.85)'; ctx.lineWidth = .8; ctx.stroke();
        ctx.strokeStyle = 'rgba(56,189,248,.85)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(14, 0, 2.1, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(240,251,255,.9)';
        ctx.beginPath(); ctx.arc(13.1, -.8, .65, 0, Math.PI * 2); ctx.fill();
      }
    }
    // 神铸武器：在刃尖 / 枪口的位置挂一段金色余晖，远远就能认出这不是普通兵器。
    // 坐标是武器局部空间（握点为原点、+x 指向刃尖），所以每把武器只要给个长度
    if (w.god) {
      const tip = w.id === 'spear' ? 104 : w.id === 'sword' || w.id === 'axe' ? 62
        : w.id === 'bow' ? 44 : w.id === 'gun' || w.id === 'plasma' ? 40
        : w.id === 'saber' ? 62 : w.id === 'disc' ? 18 : 26;
      const gg = localGrad('godTip' + tip, () => {
        const q = ctx.createLinearGradient(tip - 34, 0, tip + 8, 0);
        q.addColorStop(0, 'rgba(251,191,36,0)');
        q.addColorStop(.55, 'rgba(251,191,36,.26)');
        q.addColorStop(1, 'rgba(255,251,235,.5)');
        return q;
      });
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = gg; ctx.lineWidth = 4.4; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(tip - 34, 0); ctx.lineTo(tip + 6, 0); ctx.stroke();
      // 外层雾光 + 尖端呼吸星芒：武器静止时也有细微的「神性脉动」
      ctx.strokeStyle = 'rgba(251,191,36,.12)'; ctx.lineWidth = 12;
      ctx.beginPath(); ctx.moveTo(tip - 30, 0); ctx.lineTo(tip + 4, 0); ctx.stroke();
      const gp = .5 + .5 * Math.sin(performance.now() / 230);
      const tr = 6 + gp * 4;
      const rg = ctx.createRadialGradient(tip + 2, 0, 0, tip + 2, 0, tr * 2.4);
      rg.addColorStop(0, `rgba(255,251,235,${.45 + gp * .3})`);
      rg.addColorStop(.4, `rgba(253,230,138,${.22 + gp * .18})`);
      rg.addColorStop(1, 'rgba(251,191,36,0)');
      ctx.fillStyle = rg;
      ctx.beginPath(); ctx.arc(tip + 2, 0, tr * 2.4, 0, Math.PI * 2); ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.restore();
  }

  // ---------- 绘制：场景 / 特效 / HUD ----------
  // 确定性伪随机：同一索引每帧结果固定，装饰不会闪烁
  const frac = n => { const v = Math.sin(n * 127.1) * 43758.5453; return v - Math.floor(v); };

  // 地图装饰：全部画在网格与地面之下，低透明度，不抢角色与 HUD 的视觉
  // 大地图（旷野 3200 宽）元素极多，先按视口粗筛，屏幕外的整段跳过
  function drawDeco(m) {
    ctx.save();
    const dv = viewRect();
    const vL = dv.left - 300, vR = dv.right + 300;
    const inView = (x, w = 0) => x + w > vL && x < vR;
    if (m.deco === 'dojo') {
      // 障子格窗：半透明纸面 + 木格
      const top = GROUND - 336, ph = 250, pw = 188, gap = 74;
      const cols = Math.ceil(WORLD_W / (pw + gap)) + 1;
      for (let i = 0; i < cols; i++) {
        const x = 92 + i * (pw + gap);
        if (!inView(x, pw)) continue;
        ctx.fillStyle = 'rgba(255,255,255,.32)';
        ctx.fillRect(x, top, pw, ph);
        ctx.strokeStyle = 'rgba(120,95,60,.22)'; ctx.lineWidth = 3;
        ctx.strokeRect(x, top, pw, ph);
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        for (let k = 1; k < 3; k++) { ctx.moveTo(x + pw / 3 * k, top); ctx.lineTo(x + pw / 3 * k, top + ph); }
        for (let k = 1; k < 4; k++) { ctx.moveTo(x, top + ph / 4 * k); ctx.lineTo(x + pw, top + ph / 4 * k); }
        ctx.stroke();
      }
    } else if (m.deco === 'rooftop') {
      // 落日 + 远景楼群（带灯窗）
      ctx.fillStyle = 'rgba(251,191,36,.30)';
      ctx.beginPath(); ctx.arc(W * .8, GROUND - 300, 56, 0, Math.PI * 2); ctx.fill();
      const rows = Math.ceil(WORLD_W / 84) + 2;
      for (let i = 0; i < rows; i++) {
        const bw = 48 + frac(i) * 52, bh = 70 + frac(i + 7) * 200, bx = i * 84 - 26;
        if (!inView(bx, bw)) continue;
        ctx.fillStyle = 'rgba(148,163,184,.30)';
        ctx.fillRect(bx, GROUND - bh, bw, bh);
        ctx.fillStyle = 'rgba(248,250,252,.55)';
        for (let wy = GROUND - bh + 16; wy < GROUND - 20; wy += 30) {
          for (let wx = bx + 10; wx < bx + bw - 12; wx += 22) ctx.fillRect(wx, wy, 8, 12);
        }
      }
    } else if (m.deco === 'snow') {
      // 两层雪山 + 静止雪点
      const ridge = (color, hMin, hMax, seed) => {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.moveTo(-60, GROUND);
        const step = 168;
        for (let i = 0; i * step <= WORLD_W + step; i++) {
          const x = -60 + i * step;
          const h = hMin + frac(i + seed) * (hMax - hMin);
          ctx.lineTo(x + step * .5, GROUND - h);
          ctx.lineTo(x + step, GROUND - h * .42);
        }
        ctx.lineTo(WORLD_W + 60, GROUND); ctx.closePath(); ctx.fill();
      };
      ridge('rgba(148,163,184,.20)', 96, 214, 3);
      ridge('rgba(100,116,139,.16)', 54, 138, 11);
      ctx.fillStyle = 'rgba(255,255,255,.92)';
      for (let i = 0; i < 44; i++) {
        const sx = frac(i) * WORLD_W;
        if (!inView(sx)) continue;
        ctx.beginPath();
        ctx.arc(sx, 40 + frac(i + 31) * (GROUND - 100), 1.2 + frac(i + 5) * 1.9, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (m.deco === 'forge') {
      // 厂区烟囱 + 烟团
      const stacks = Math.ceil(WORLD_W / 238) + 1;
      for (let i = 0; i < stacks; i++) {
        const bw = 58 + frac(i) * 38, bh = 130 + frac(i + 3) * 210, bx = 74 + i * 238;
        if (!inView(bx, bw)) continue;
        ctx.fillStyle = 'rgba(120,80,60,.30)';
        ctx.fillRect(bx, GROUND - bh, bw, bh);
        ctx.fillRect(bx - 7, GROUND - bh - 18, bw + 14, 18);
        ctx.fillStyle = 'rgba(80,52,38,.20)';
        for (let wy = GROUND - bh + 26; wy < GROUND - 40; wy += 46) ctx.fillRect(bx + 14, wy, bw - 28, 8);
      }
      ctx.fillStyle = 'rgba(148,163,184,.20)';
      const puffs = Math.ceil(WORLD_W / 132) + 1;
      for (let i = 0; i < puffs; i++) {
        const px = 120 + i * 132 + frac(i) * 40;
        if (!inView(px, 40)) continue;
        ctx.beginPath();
        ctx.arc(px, GROUND - 300 - frac(i + 9) * 110, 20 + frac(i + 2) * 16, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (m.deco === 'bamboo') {
      const stalks = Math.ceil(WORLD_W / 136) + 2;
      for (let i = 0; i < stalks; i++) {
        const x = 26 + i * 136 + frac(i) * 46, w = 11 + frac(i + 4) * 8, topY = 30 + frac(i + 8) * 96;
        if (!inView(x, 70)) continue;
        ctx.fillStyle = `rgba(70,110,60,${.10 + frac(i + 12) * .09})`;
        ctx.fillRect(x, topY, w, GROUND - topY);
        ctx.fillStyle = 'rgba(30,60,30,.10)';
        for (let y = topY + 44; y < GROUND; y += 58) ctx.fillRect(x - 2, y, w + 4, 3);
        // 竹叶：细长叶片，从竹节向斜上方散开
        ctx.fillStyle = 'rgba(60,100,55,.15)';
        for (let k = 0; k < 3; k++) {
          const ly = topY + 40 + k * 64;
          for (let j = 0; j < 2; j++) {
            const dx = 46 - j * 12, dy = -20 - j * 13;
            ctx.beginPath();
            ctx.moveTo(x + w, ly + j * 7);
            ctx.quadraticCurveTo(x + w + dx * .6, ly + dy * .6 - 7, x + w + dx, ly + dy);
            ctx.quadraticCurveTo(x + w + dx * .6, ly + dy * .6 + 5, x + w, ly + j * 7);
            ctx.fill();
          }
        }
      }
    } else if (m.deco === 'field') {
      // 开阔旷野：两层缓丘 + 淡云 + 草丛野花 + 远处孤树
      const hill = (color, hMin, hMax, seed, step) => {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.moveTo(-80, GROUND);
        for (let i = 0; i * step <= WORLD_W + step; i++) {
          const x = -80 + i * step;
          const h = hMin + frac(i + seed) * (hMax - hMin);
          ctx.quadraticCurveTo(x + step * .5, GROUND - h * 1.1, x + step, GROUND - h * .16);
        }
        ctx.lineTo(WORLD_W + 80, GROUND); ctx.closePath(); ctx.fill();
      };
      hill('rgba(126,163,102,.24)', 110, 250, 5, 420);
      hill('rgba(88,126,68,.20)', 52, 156, 13, 300);
      // 淡云
      for (let i = 0; i < 9; i++) {
        const cx = frac(i + 2) * WORLD_W, cy = 88 + frac(i + 7) * 148;
        if (!inView(cx - 60, 160)) continue;
        ctx.fillStyle = 'rgba(255,255,255,.5)';
        for (let k = 0; k < 3; k++) {
          ctx.beginPath();
          ctx.ellipse(cx + k * 46, cy + frac(i + k) * 9, 54 - k * 9, 15, 0, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      // 远处孤树
      for (let i = 0; i < 8; i++) {
        const tx = 260 + i * 420 + frac(i) * 120;
        if (tx > WORLD_W - 120) break;
        if (!inView(tx - 40, 80)) continue;
        const th = 66 + frac(i + 6) * 46;
        ctx.fillStyle = 'rgba(70,96,54,.26)';
        ctx.fillRect(tx - 3, GROUND - th * .58, 6, th * .58);
        ctx.beginPath(); ctx.arc(tx, GROUND - th * .64, th * .30, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(tx - th * .2, GROUND - th * .5, th * .22, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(tx + th * .22, GROUND - th * .52, th * .2, 0, Math.PI * 2); ctx.fill();
      }
      // 草丛与零星野花
      const tufts = Math.ceil(WORLD_W / 44) + 2;
      for (let i = 0; i < tufts; i++) {
        const x = i * 44 + frac(i) * 24, h = 7 + frac(i + 4) * 13;
        if (!inView(x - 10, 20)) continue;
        ctx.strokeStyle = 'rgba(74,110,52,.22)'; ctx.lineWidth = 1.6;
        for (let k = -1; k <= 1; k++) {
          ctx.beginPath(); ctx.moveTo(x, GROUND);
          ctx.quadraticCurveTo(x + k * 5, GROUND - h * .6, x + k * 8, GROUND - h);
          ctx.stroke();
        }
        if (frac(i + 9) > .84) {
          ctx.fillStyle = frac(i + 3) > .5 ? 'rgba(250,204,21,.6)' : 'rgba(244,114,182,.5)';
          ctx.beginPath(); ctx.arc(x + 2, GROUND - h - 3, 2.2, 0, Math.PI * 2); ctx.fill();
        }
      }
    } else if (m.deco === 'neon') {
      // 地平线光晕 + 透视网格 + 霓虹灯条
      const hy = GROUND - 244;
      const gg = ctx.createLinearGradient(0, hy, 0, GROUND);
      gg.addColorStop(0, 'rgba(124,58,237,.18)'); gg.addColorStop(1, 'rgba(124,58,237,0)');
      ctx.fillStyle = gg; ctx.fillRect(0, hy, WORLD_W, GROUND - hy);
      ctx.strokeStyle = 'rgba(124,58,237,.16)'; ctx.lineWidth = 1.4;
      for (let i = -9; i <= 9; i++) {
        ctx.beginPath(); ctx.moveTo(WORLD_W / 2 + i * 24, hy); ctx.lineTo(WORLD_W / 2 + i * 330, GROUND); ctx.stroke();
      }
      for (let k = 1; k <= 5; k++) {
        const t = k / 6, y = hy + (GROUND - hy) * t * t;
        ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(WORLD_W, y); ctx.stroke();
      }
      const bars = Math.ceil(WORLD_W / 58) + 2;
      for (let i = 0; i < bars; i++) {
        const bh = 10 + frac(i + 8) * 46, bx = frac(i) * WORLD_W;
        if (!inView(bx, 3)) continue;
        ctx.fillStyle = i % 2 ? 'rgba(236,72,153,.28)' : 'rgba(34,211,238,.28)';
        ctx.fillRect(bx, hy - bh, 2.5, bh);
      }
    }
    ctx.restore();
  }

  function drawBackground() {
    const m = activeMap, v = viewRect();
    // 天空铺满视口（屏幕空间），超出世界的部分也由同一渐变兜住
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, m.sky[0]); g.addColorStop(.72, m.sky[1]); g.addColorStop(1, m.sky[2]);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    // 以下为世界空间：装饰、网格、地面随镜头滚动
    ctx.save();
    applyCamera();
    drawDeco(m);
    ctx.strokeStyle = m.grid; ctx.lineWidth = 1;
    const gx0 = Math.max(0, Math.floor(v.left / 80) * 80), gx1 = Math.min(WORLD_W, v.right);
    for (let x = gx0; x <= gx1; x += 80) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, GROUND); ctx.stroke(); }
    for (let y = 80; y < GROUND; y += 80) { ctx.beginPath(); ctx.moveTo(v.left, y); ctx.lineTo(v.right, y); ctx.stroke(); }
    // 地面一直铺到视口底部（缩远时会看到世界底部之外，同样用地表色填充）
    ctx.fillStyle = m.ground; ctx.fillRect(v.left - 8, GROUND, v.width + 16, Math.max(0, v.bottom - GROUND) + 24);
    ctx.fillStyle = m.top; ctx.fillRect(v.left - 8, GROUND, v.width + 16, 3);
    ctx.fillStyle = m.detail;
    const dx0 = Math.max(0, Math.floor(v.left / 160) * 160);
    for (let x = dx0; x < Math.min(WORLD_W, v.right); x += 160) ctx.fillRect(x, GROUND + 18, 70, 2);
    drawTerrain(v);
    ctx.restore();
  }

  // ---------- 绘制：地形（机关 + 平台） ----------
  // 机关画在地面之上、角色之下：既是可见预警，也不遮住打击特效
  function drawTerrain(v) {
    const bottom = v.bottom + 40;
    // 1) 缺口：地面开洞，露出下方深色
    if (zoneType === 'pit') {
      for (const z of zones) {
        const g = ctx.createLinearGradient(0, GROUND, 0, GROUND + 90);
        g.addColorStop(0, 'rgba(15,23,42,.15)');
        g.addColorStop(.45, 'rgba(15,23,42,.72)');
        g.addColorStop(1, 'rgba(15,23,42,.96)');
        ctx.fillStyle = g;
        ctx.fillRect(z.x, GROUND, z.w, bottom - GROUND);
        // 两侧断裂的楼板边缘
        ctx.fillStyle = activeMap.top;
        ctx.fillRect(z.x - 4, GROUND, 4, 12);
        ctx.fillRect(z.x + z.w, GROUND, 4, 12);
        ctx.fillStyle = 'rgba(148,163,184,.35)';
        ctx.fillRect(z.x - 4, GROUND + 12, 4, 5);
        ctx.fillRect(z.x + z.w, GROUND + 12, 4, 5);
      }
    }
    // 2) 岩浆缝：贴地暗红缝 + 亮芯 + 上方热浪光晕
    if (zoneType === 'lava') {
      for (const z of zones) {
        const pulse = .5 + .5 * Math.sin(zoneT * 2.6 + z.x * .012);
        const glow = ctx.createLinearGradient(0, GROUND - 56, 0, GROUND);
        glow.addColorStop(0, 'rgba(249,115,22,0)');
        glow.addColorStop(1, `rgba(249,115,22,${.18 + .1 * pulse})`);
        ctx.fillStyle = glow; ctx.fillRect(z.x - 12, GROUND - 56, z.w + 24, 56);
        ctx.fillStyle = `rgba(154,52,18,${.75 + .15 * pulse})`;
        ctx.fillRect(z.x, GROUND - 3, z.w, 9);
        ctx.fillStyle = `rgba(251,146,60,${.8 + .2 * pulse})`;
        ctx.fillRect(z.x + 3, GROUND - 2, z.w - 6, 3);
        // 火星气泡：沿着缝缓慢跳动
        for (let i = 0; i < 5; i++) {
          const bx = z.x + 10 + frac(i + z.x) * (z.w - 20);
          const by = GROUND - 4 - Math.abs(Math.sin(zoneT * 1.8 + i * 1.7)) * 9;
          ctx.fillStyle = `rgba(253,186,116,${.35 + .4 * Math.abs(Math.sin(zoneT * 2 + i))})`;
          ctx.beginPath(); ctx.arc(bx, by, 1.6 + frac(i + 3) * 1.6, 0, Math.PI * 2); ctx.fill();
        }
      }
    }
    // 3) 冰面：跨过地面线的薄冰，带斜向反光
    if (zoneType === 'ice') {
      for (const z of zones) {
        ctx.fillStyle = 'rgba(186,230,253,.55)';
        ctx.fillRect(z.x, GROUND - 2, z.w, 15);
        ctx.fillStyle = 'rgba(255,255,255,.85)';
        ctx.fillRect(z.x, GROUND - 2, z.w, 2);
        ctx.strokeStyle = 'rgba(255,255,255,.9)'; ctx.lineWidth = 1.6;
        for (let i = 0; i < 5; i++) {
          const bx = z.x + 12 + i * (z.w - 24) / 4;
          ctx.beginPath(); ctx.moveTo(bx, GROUND - 1); ctx.lineTo(bx + 18, GROUND + 11); ctx.stroke();
        }
        ctx.strokeStyle = 'rgba(56,189,248,.45)'; ctx.lineWidth = 1;
        ctx.strokeRect(z.x + .5, GROUND - 1.5, z.w - 1, 14);
      }
    }
    // 4) 电地板：蓄能时边框渐亮，通电时整片发蓝并跳电弧
    if (zoneType === 'shock') {
      const live = shockLive(), ch = shockCharge();
      for (const z of zones) {
        ctx.fillStyle = live ? 'rgba(56,189,248,.55)' : 'rgba(148,163,184,.5)';
        ctx.fillRect(z.x, GROUND - 2, z.w, 13);
        ctx.fillStyle = live ? 'rgba(240,249,255,.95)' : `rgba(56,189,248,${.18 + .55 * ch})`;
        ctx.fillRect(z.x + 4, GROUND - 1, z.w - 8, 3);
        ctx.strokeStyle = live ? '#0ea5e9' : `rgba(56,189,248,${.3 + .55 * ch})`;
        ctx.lineWidth = 2;
        ctx.strokeRect(z.x + .5, GROUND - 1.5, z.w - 1, 12);
        if (live) {
          // 电弧跳到地面线之上，避免被底部武器栏挡住
          ctx.strokeStyle = 'rgba(224,242,254,.95)'; ctx.lineWidth = 1.6;
          for (let i = 0; i < 4; i++) {
            const bx = z.x + 12 + i * (z.w - 24) / 3;
            ctx.beginPath(); ctx.moveTo(bx, GROUND - 1);
            ctx.lineTo(bx + 5, GROUND - 9); ctx.lineTo(bx - 3, GROUND - 5); ctx.lineTo(bx + 4, GROUND - 13);
            ctx.stroke();
          }
        } else if (ch > .5) {
          ctx.fillStyle = `rgba(56,189,248,${.35 + .35 * Math.abs(Math.sin(zoneT * 12))})`;
          for (let i = 0; i < 4; i++) ctx.fillRect(z.x + 8 + i * (z.w - 16) / 3, GROUND - 10, 2, 8);
        }
      }
    }
    // 5) 弹跳木板
    if (zoneType === 'spring') {
      for (const z of zones) {
        ctx.fillStyle = '#8a6a3d';
        ctx.fillRect(z.x, GROUND - 9, z.w, 10);
        ctx.fillStyle = '#c99a55';
        ctx.fillRect(z.x, GROUND - 12, z.w, 5);
        ctx.strokeStyle = 'rgba(80,55,25,.55)'; ctx.lineWidth = 2;
        for (let i = 1; i < 3; i++) {
          const bx = z.x + i * z.w / 3;
          ctx.beginPath(); ctx.moveTo(bx, GROUND - 12); ctx.lineTo(bx, GROUND + 1); ctx.stroke();
        }
        // 指示箭头
        ctx.fillStyle = 'rgba(255,255,255,.85)';
        for (let i = 0; i < 2; i++) {
          const ax = z.x + z.w * (i ? .62 : .38), ay = GROUND - 26 - i * 8;
          ctx.beginPath(); ctx.moveTo(ax, ay - 7); ctx.lineTo(ax + 7, ay + 2); ctx.lineTo(ax - 7, ay + 2);
          ctx.closePath(); ctx.fill();
        }
      }
    }
    // 6) 强风：空中的细风线
    if (zoneType === 'wind') {
      ctx.strokeStyle = 'rgba(110,140,95,.22)'; ctx.lineWidth = 2;
      for (let i = 0; i < 10; i++) {
        const y = GROUND - 90 - frac(i + 2) * 300;
        let x = frac(i) * WORLD_W + windT * 190 * windDir;
        x = ((x % WORLD_W) + WORLD_W) % WORLD_W;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + 34 * windDir, y - 6, x + 74 * windDir, y - 1);
        ctx.stroke();
      }
    }
    // 7) 平台：支柱 + 台面（角色在其前方绘制，看起来就是「站在台子上」）
    if (plats.length) {
      const [face, edge] = activeMap.slab;
      for (const p of plats) {
        if (p.x + p.w < v.left - 40 || p.x > v.right + 40) continue;
        const legTop = p.y + 16, legH = Math.max(0, GROUND - legTop);
        // 支柱：两侧立柱 + 底部垫脚，颜色比台面深，避免看起来是悬空的板
        ctx.fillStyle = edge;
        ctx.globalAlpha = .45;
        ctx.fillRect(p.x + 14, legTop, 10, legH);
        ctx.fillRect(p.x + p.w - 24, legTop, 10, legH);
        ctx.globalAlpha = .8;
        ctx.fillRect(p.x + 10, legTop + legH - 6, 18, 6);
        ctx.fillRect(p.x + p.w - 28, legTop + legH - 6, 18, 6);
        ctx.globalAlpha = 1;
        // 台面投影
        ctx.fillStyle = 'rgba(30,41,59,.10)';
        ctx.fillRect(p.x + 4, p.y + 18, p.w - 8, 6);
        // 台面
        ctx.fillStyle = face; ctx.fillRect(p.x, p.y, p.w, 15);
        ctx.fillStyle = edge; ctx.fillRect(p.x, p.y + 15, p.w, 5);
        ctx.fillStyle = 'rgba(255,255,255,.6)'; ctx.fillRect(p.x, p.y, p.w, 3);
        ctx.strokeStyle = edge; ctx.lineWidth = 1.6;
        ctx.strokeRect(p.x + .8, p.y + .8, p.w - 1.6, 19);
        // 两端竖向包边，标出可踩范围
        ctx.fillStyle = edge;
        ctx.fillRect(p.x, p.y, 3, 20);
        ctx.fillRect(p.x + p.w - 3, p.y, 3, 20);
      }
    }
  }
  // ---------- 特效：通用工具 ----------
  // 把任意颜色转成带指定透明度的 rgba：辉光贴图要从同一个色相往外淡出，
  // 直接拿 '#fbbf24' 当渐变终点会在边缘留一圈黑边
  function withAlpha(color, a) {
    if (!color) return `rgba(255,255,255,${a})`;
    if (color[0] === '#') {
      let h = color.slice(1);
      if (h.length === 3) h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
      const n = parseInt(h, 16);
      if (Number.isFinite(n)) return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
    }
    if (color.indexOf('rgba(') === 0) return color.replace(/[\d.]+\)$/, a + ')');
    return color;
  }
  // 辉光精灵：径向渐变每帧重建太贵（一次爆破就有几十颗），按颜色烘一张 64×64 的图反复用
  const glowSprites = new Map();
  function glowSprite(color) {
    let c = glowSprites.get(color);
    if (!c) {
      c = document.createElement('canvas'); c.width = c.height = 64;
      const g = c.getContext('2d');
      const rg = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      rg.addColorStop(0, withAlpha(color, .95));
      rg.addColorStop(.32, withAlpha(color, .46));
      rg.addColorStop(.68, withAlpha(color, .14));
      rg.addColorStop(1, withAlpha(color, 0));
      g.fillStyle = rg; g.fillRect(0, 0, 64, 64);
      glowSprites.set(color, c);
    }
    return c;
  }

  function drawEffects() {
    for (const p of particles) {
      const a = clamp(p.life / p.max, 0, 1);
      if (p.glow) {
        // 一团柔光：命中瞬间的白核、撞边的爆点
        const r = p.size * (1.4 - .4 * a);
        ctx.globalAlpha = a * .92;
        ctx.drawImage(glowSprite(p.color), p.x - r, p.y - r, r * 2, r * 2);
        continue;
      }
      if (p.streak) {
        // 速度线：沿运动方向拉出一条渐隐的短线，比圆点更像「被速度扯开」
        const sp = Math.hypot(p.vx, p.vy) || 1;
        const len = clamp(sp * .03, 8, 52);
        ctx.globalAlpha = a * .95;
        ctx.strokeStyle = p.color; ctx.lineWidth = p.size * .95; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - (p.vx / sp) * len, p.y - (p.vy / sp) * len);
        ctx.stroke();
        continue;
      }
      ctx.globalAlpha = a; ctx.fillStyle = p.color;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (const r of rings) {
      const t = r.t / r.dur, a = 1 - t;
      const rgb = r.rgb || (r.heavy ? '225,29,72' : '251,146,60');
      const ringR = 8 + t * (r.radius || (r.heavy ? 62 : 42));
      ctx.strokeStyle = `rgba(${rgb},${a})`;
      ctx.lineWidth = (r.heavy ? 7 : 5) * a + 1;
      ctx.beginPath(); ctx.arc(r.x, r.y, ringR, 0, Math.PI * 2); ctx.stroke();
      const spokes = r.spokes || 6;
      for (let i = 0; i < spokes; i++) {
        const ang = i / spokes * Math.PI * 2 + .3;
        // ringSpokes：辐条从环的外沿往外扎，做出冲击波的感觉；
        // 默认的辐条聚在圆心附近，半径一大就会看起来像齿轮
        const r0 = r.ringSpokes ? ringR : 10 + t * 30;
        const r1 = r0 + (10 + 18 * a) * (r.ringSpokes ? 1.8 : 1);
        ctx.beginPath();
        ctx.moveTo(r.x + Math.cos(ang) * r0, r.y + Math.sin(ang) * r0);
        ctx.lineTo(r.x + Math.cos(ang) * r1, r.y + Math.sin(ang) * r1);
        ctx.stroke();
      }
    }
  }

  // 贯穿光刃：横向两头收尖的灼痕 + 白热芯 + 十字星芒。
  // 背景接近纯白，整块白色会被背景吃掉，所以主体必须是饱和琥珀，白只留一条细芯。
  // 尺寸随生命值放大，这里把画布缩放到「单位空间」再画，渐变就能缓存复用
  function drawSlashes() {
    const grad = () => localGrad('godSlash', () => {
      const q = ctx.createLinearGradient(-1.7, 0, 1.2, 0);
      q.addColorStop(0, 'rgba(180,83,9,0)');
      q.addColorStop(.3, 'rgba(217,119,6,.72)');
      q.addColorStop(.62, 'rgba(251,191,36,.94)');
      q.addColorStop(.88, 'rgba(245,158,11,.5)');
      q.addColorStop(1, 'rgba(253,230,138,0)');
      return q;
    });
    for (const s of slashes) {
      const k = s.t / s.dur, a = 1 - k;
      const r = s.r * (.6 + k * .9);
      const hh = .3 * (1 - k * .45);
      ctx.save();
      ctx.translate(s.x, s.y);
      ctx.scale(s.dir * r, r);
      ctx.globalAlpha = a;
      // 外层灼痕：被枪尖犁开的空气
      ctx.beginPath();
      ctx.moveTo(-1.7, 0);
      ctx.quadraticCurveTo(-.3, -hh, 1.15, 0);
      ctx.quadraticCurveTo(-.3, hh, -1.7, 0);
      ctx.fillStyle = grad();
      ctx.fill();
      // 白热芯：细到只有一条线，靠琥珀衬托才显得亮
      ctx.strokeStyle = 'rgba(255,255,255,.95)';
      ctx.lineWidth = .07; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-1.3, 0); ctx.lineTo(.98, 0); ctx.stroke();
      // 竖直星芒：给「贯穿」一个十字交叉
      ctx.beginPath();
      ctx.moveTo(0, -.95);
      ctx.quadraticCurveTo(-.17, 0, 0, .95);
      ctx.quadraticCurveTo(.17, 0, 0, -.95);
      ctx.fillStyle = 'rgba(245,158,11,.5)';
      ctx.fill();
      ctx.restore();
    }
  }

  // 神罚闪电：一条金黄色的折线主干 + 分叉。外辉光 → 主芯 → 白芯三层描边，
  // 不用 shadowBlur（离屏缓存才画得动），靠层层叠色做出「发光」
  function drawBolts() {
    if (!bolts.length) return;
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (const b of bolts) {
      const k = b.t / b.dur, a = 1 - k * k;
      ctx.beginPath();
      ctx.moveTo(b.pts[0][0], b.pts[0][1]);
      for (let i = 1; i < b.pts.length; i++) ctx.lineTo(b.pts[i][0], b.pts[i][1]);
      // 最外层再补一圈很淡的琥珀雾光：闪电周围的空间也被照亮，才不像一条贴纸
      ctx.strokeStyle = `rgba(245,158,11,${.1 * a})`; ctx.lineWidth = b.w * 6.4; ctx.stroke();
      ctx.strokeStyle = `rgba(245,158,11,${.2 * a})`; ctx.lineWidth = b.w * 3.6; ctx.stroke();
      ctx.strokeStyle = `rgba(251,191,36,${.62 * a})`; ctx.lineWidth = b.w * 1.7; ctx.stroke();
      ctx.strokeStyle = `rgba(253,224,71,${.96 * a})`; ctx.lineWidth = b.w; ctx.stroke();
      ctx.strokeStyle = `rgba(255,255,255,${.92 * a})`; ctx.lineWidth = Math.max(1, b.w * .36); ctx.stroke();
    }
  }

  // 地面焦痕：一条被枪尖犁开的金色裂缝，附带两侧的余烬
  function drawGouges() {
    ctx.lineCap = 'round';
    for (const g of gouges) {
      const k = g.t / g.dur, a = 1 - k;
      const w = (g.w || 3.6) * (1 - k * .45);
      ctx.strokeStyle = `rgba(146,64,14,${.34 * a})`;
      ctx.lineWidth = w * 3.2;
      ctx.beginPath(); ctx.moveTo(g.x1, g.y); ctx.lineTo(g.x2, g.y); ctx.stroke();
      ctx.strokeStyle = `rgba(251,191,36,${.72 * a})`;
      ctx.lineWidth = w;
      ctx.beginPath(); ctx.moveTo(g.x1, g.y); ctx.lineTo(g.x2, g.y); ctx.stroke();
      ctx.strokeStyle = `rgba(255,251,235,${.6 * a})`;
      ctx.lineWidth = Math.max(.8, w * .34);
      ctx.beginPath(); ctx.moveTo(g.x1, g.y - .5); ctx.lineTo(g.x2, g.y - .5); ctx.stroke();
    }
  }

  // 诸神冲刺的角色光环：脚下旋转的符文环 + 竖直光柱，画在角色之下
  function drawGodAuras() {
    for (const f of fighters) {
      const s = f.skillState;
      if (!s || s.id !== 'godRush') continue;
      const t = s.t, fade = s.phase === 'end' ? clamp(s.endT / .36, 0, 1) : 1;
      ctx.save();
      ctx.translate(f.x, f.y - 4);
      ctx.scale(1, .3);
      ctx.strokeStyle = `rgba(251,191,36,${.8 * fade})`;
      ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(0, 0, 44 + Math.sin(t * 18) * 4, 0, Math.PI * 2); ctx.stroke();
      ctx.strokeStyle = `rgba(255,251,235,${.55 * fade})`;
      ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(0, 0, 60, t * 5, t * 5 + 3.9); ctx.stroke();
      ctx.beginPath(); ctx.arc(0, 0, 60, t * 5 + Math.PI, t * 5 + Math.PI + 1.6); ctx.stroke();
      ctx.restore();
      // 冲刺光带：从身后 260px 一路收束到枪尖，前端最亮、尾端散开。
      // 三段折返时整条路都留着一道金色刀风，比纯粒子更「有速度」
      if (s.phase !== 'end') {
        const dir = s.dir;
        const headX = f.x + dir * 132, midY = f.y - 62;
        const backX = f.x - dir * 260;
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        const lg = ctx.createLinearGradient(backX, 0, headX, 0);
        lg.addColorStop(0, 'rgba(251,191,36,0)');
        lg.addColorStop(.55, `rgba(245,158,11,${.1 * fade})`);
        lg.addColorStop(.86, `rgba(251,191,36,${.26 * fade})`);
        lg.addColorStop(1, `rgba(255,251,235,${.55 * fade})`);
        ctx.fillStyle = lg;
        ctx.beginPath();
        ctx.moveTo(backX, midY);
        ctx.lineTo(f.x - dir * 34, f.y - 106);
        ctx.lineTo(headX, midY);
        ctx.lineTo(f.x - dir * 34, f.y - 24);
        ctx.closePath(); ctx.fill();
        // 枪尖星芒：一个跟着人跑的亮点，冲刺方向一眼可读
        const rg = ctx.createRadialGradient(headX, midY, 0, headX, midY, 54);
        rg.addColorStop(0, `rgba(255,251,235,${.8 * fade})`);
        rg.addColorStop(.28, `rgba(253,230,138,${.42 * fade})`);
        rg.addColorStop(1, 'rgba(251,191,36,0)');
        ctx.fillStyle = rg;
        ctx.beginPath(); ctx.arc(headX, midY, 54, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
      }
      // 竖直光柱：从脚底往上收窄，越靠上越淡
      const g = ctx.createLinearGradient(f.x, f.y, f.x, f.y - 150);
      g.addColorStop(0, `rgba(251,191,36,${.26 * fade})`);
      g.addColorStop(.6, `rgba(251,191,36,${.09 * fade})`);
      g.addColorStop(1, 'rgba(251,191,36,0)');
      ctx.fillStyle = g;
      ctx.fillRect(f.x - 26, f.y - 150, 52, 150);
    }
  }

  // 屏幕层的冲刺感：金色速度线 + 边缘暗角（只在有人放三段突刺时出现）
  function drawGodOverlay() {
    // 神光闪：整屏一层金白色泛光，中心最亮、四角收暗，像雷光打亮整个场地
    if (godFlash > 0) {
      const a = Math.min(.6, godFlash);
      const fg = ctx.createRadialGradient(W / 2, H * .46, H * .06, W / 2, H * .5, H * .95);
      fg.addColorStop(0, `rgba(255,251,235,${a * .55})`);
      fg.addColorStop(.42, `rgba(253,230,138,${a * .3})`);
      fg.addColorStop(1, `rgba(180,83,9,${a * .14})`);
      ctx.fillStyle = fg; ctx.fillRect(0, 0, W, H);
    }
    let k = 0;
    for (const f of fighters) {
      const s = f.skillState;
      if (!s || s.id !== 'godRush') continue;
      k = Math.max(k, s.phase === 'end' ? clamp(s.endT / .36, 0, 1) : 1);
    }
    if (k <= 0) return;
    const t = performance.now() / 1000;
    ctx.save();
    ctx.lineCap = 'round';
    // 速度线只贴着画面上下边缘走：中间区域留给角色，不乱画横线
    for (let i = 0; i < 26; i++) {
      const r1 = frac(i * 3.71), r2 = frac(i * 7.13);
      const top = i % 2 === 0;
      const y = top ? 6 + r1 * H * .17 : H - 8 - r1 * H * .17;
      const len = 46 + r2 * 104;
      const x = ((t * (1200 + r2 * 900) + r1 * 2400) % (W + 380)) - 190;
      const a = k * (.07 + r2 * .11);
      ctx.strokeStyle = `rgba(251,191,36,${a})`;
      ctx.lineWidth = 1 + r2 * 1.6;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x - len, y); ctx.stroke();
      // 尾端补一小段更淡的，做出速度拖尾的锥度
      ctx.strokeStyle = `rgba(253,230,138,${a * .45})`;
      ctx.lineWidth = .8 + r2;
      ctx.beginPath(); ctx.moveTo(x - len, y); ctx.lineTo(x - len - len * .45, y); ctx.stroke();
    }
    const g = ctx.createRadialGradient(W / 2, H / 2, H * .34, W / 2, H / 2, H * .92);
    g.addColorStop(0, 'rgba(180,83,9,0)');
    g.addColorStop(1, `rgba(120,53,15,${.26 * k})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  function drawProjectiles() {
    for (const p of projectiles) {
      ctx.save();
      if (p.type === 'bow') {
        ctx.translate(p.x, p.y); ctx.rotate(Math.atan2(p.vy, p.vx));
        ctx.strokeStyle = '#78350f'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(-14, 0); ctx.lineTo(12, 0); ctx.stroke();
        ctx.fillStyle = '#e2e8f0';
        ctx.beginPath(); ctx.moveTo(12, -4); ctx.lineTo(20, 0); ctx.lineTo(12, 4); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#94a3b8'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(-14, -4); ctx.lineTo(-10, 0); ctx.lineTo(-14, 4); ctx.stroke();
      } else if (p.type === 'teleArrow') {
        ctx.translate(p.x, p.y); ctx.rotate(Math.atan2(p.vy, p.vx));
        ctx.strokeStyle = 'rgba(192,132,252,.28)'; ctx.lineWidth = 9;
        ctx.beginPath(); ctx.moveTo(-20, 0); ctx.lineTo(14, 0); ctx.stroke();
        ctx.strokeStyle = '#7e22ce'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(-20, 0); ctx.lineTo(14, 0); ctx.stroke();
        ctx.strokeStyle = '#e9d5ff'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(-20, -7); ctx.lineTo(-13, 0); ctx.lineTo(-20, 7); ctx.stroke();
        ctx.fillStyle = '#faf5ff';
        ctx.beginPath(); ctx.moveTo(14, -6); ctx.lineTo(27, 0); ctx.lineTo(14, 6); ctx.closePath(); ctx.fill();
      } else if (p.type === 'wave') {
        // 剑气尖端在局部 -x，需按 -vx 翻转才能让尖端朝飞行方向
        ctx.translate(p.x, p.y); ctx.scale(-Math.sign(p.vx), 1);
        const g = localGrad('wave', () => {
          const q = ctx.createLinearGradient(0, 0, -74, 0);
          q.addColorStop(0, 'rgba(226,232,240,0)');
          q.addColorStop(.55, 'rgba(248,250,252,.96)');
          q.addColorStop(1, 'rgba(148,163,184,.2)');
          return q;
        });
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(-26, 0); ctx.quadraticCurveTo(14, -36, 74, -13);
        ctx.quadraticCurveTo(28, 0, 74, 13); ctx.quadraticCurveTo(14, 36, -26, 0);
        ctx.fill();
        ctx.strokeStyle = 'rgba(71,85,105,.55)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(-20, 0); ctx.quadraticCurveTo(18, -30, 70, -12); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-20, 0); ctx.quadraticCurveTo(18, 30, 70, 12); ctx.stroke();
      } else if (p.type === 'axeWave') {
        // 开山巨劈的地裂波：贴地推进的半月形冲击波 + 地面裂缝
        const dir = Math.sign(p.vx) || 1;
        const k = clamp(p.life / 1.05, 0, 1);
        ctx.translate(p.x, p.y);
        ctx.scale(dir, 1);
        // 身后的地面裂缝
        ctx.strokeStyle = `rgba(92,68,45,${.55 * k})`;
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-62, 0); ctx.lineTo(-44, -3); ctx.lineTo(-30, 1); ctx.lineTo(-14, -2); ctx.lineTo(0, 1);
        ctx.stroke();
        // 半月形冲击波：前沿薄、后沿厚
        const wg = ctx.createLinearGradient(-6, -66, 46, 6);
        wg.addColorStop(0, `rgba(253,230,138,${.08 * k})`);
        wg.addColorStop(.42, `rgba(251,191,36,${.55 * k})`);
        wg.addColorStop(1, `rgba(255,250,226,${.88 * k})`);
        ctx.fillStyle = wg;
        ctx.beginPath();
        ctx.moveTo(-16, 4);
        ctx.quadraticCurveTo(2, -72, 52, -60);
        ctx.quadraticCurveTo(30, -26, 34, 4);
        ctx.closePath();
        ctx.fill();
        // 波前亮边
        ctx.strokeStyle = `rgba(255,252,240,${.92 * k})`;
        ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(-14, 2); ctx.quadraticCurveTo(4, -68, 52, -60); ctx.stroke();
        // 内层气浪
        ctx.strokeStyle = `rgba(251,191,36,${.5 * k})`;
        ctx.lineWidth = 7;
        ctx.beginPath(); ctx.moveTo(-4, 2); ctx.quadraticCurveTo(14, -46, 40, -40); ctx.stroke();
      } else if (p.type === 'apRound') {
        // 穿甲弹：拉长的金红曳光 + 白热弹芯，尾迹带一点横向搅动
        const dir = Math.sign(p.vx) || 1;
        ctx.translate(p.x, p.y); ctx.scale(dir, 1);
        // 外层雾光：先铺一层柔和的暖光，弹体在浅色背景上也不会“断线”
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = 'rgba(251,191,36,.16)';
        ctx.beginPath(); ctx.ellipse(-18, 0, 56, 8, 0, 0, Math.PI * 2); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        const g = localGrad('apRound', () => {
          const q = ctx.createLinearGradient(-70, 0, 14, 0);
          q.addColorStop(0, 'rgba(245,158,11,0)');
          q.addColorStop(.42, 'rgba(245,158,11,.5)');
          q.addColorStop(.78, 'rgba(251,191,36,.95)');
          q.addColorStop(1, 'rgba(254,240,138,1)');
          return q;
        });
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(-70, 0); ctx.lineTo(-8, -4.6); ctx.lineTo(7, -2.6); ctx.lineTo(15, 0);
        ctx.lineTo(7, 2.6); ctx.lineTo(-8, 4.6); ctx.closePath(); ctx.fill();
        // 螺旋光丝：两条相位相反的细线沿弹体缠绕，穿甲弹才有的「钻头」感
        ctx.globalCompositeOperation = 'lighter';
        const ph = performance.now() / 62;
        ctx.strokeStyle = 'rgba(255,251,235,.5)'; ctx.lineWidth = 1.2;
        for (let s = 0; s < 2; s++) {
          ctx.beginPath();
          for (let i = 0; i <= 10; i++) {
            const k = i / 10, xx = -46 + k * 58;
            const yy = Math.sin(ph + s * Math.PI + k * 9) * (2.6 + k * 1.8);
            i ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy);
          }
          ctx.stroke();
        }
        ctx.globalCompositeOperation = 'source-over';
        ctx.strokeStyle = 'rgba(255,251,235,.95)'; ctx.lineWidth = 2; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(-9, 0); ctx.lineTo(12, 0); ctx.stroke();
        ctx.fillStyle = 'rgba(251,191,36,.26)';
        ctx.beginPath(); ctx.arc(4, 0, 9, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(253,230,138,.34)';
        ctx.beginPath(); ctx.arc(4, 0, 16, 0, Math.PI * 2); ctx.fill();
      } else if (p.type === 'godSwordWave') {
        // 巨型剑气：一整面金色月牙墙，前沿白热、后方拖雾，中间一根竖着的亮芯
        const dir = p.dir || Math.sign(p.vx) || 1;
        const k = clamp(p.life / 1.15, 0, 1);
        ctx.translate(p.x, p.y); ctx.scale(dir, 1);
        const wg = ctx.createLinearGradient(-96, 0, 74, 0);
        wg.addColorStop(0, 'rgba(251,191,36,0)');
        wg.addColorStop(.42, `rgba(245,158,11,${.1 + .22 * k})`);
        wg.addColorStop(.78, `rgba(251,191,36,${.18 + .46 * k})`);
        wg.addColorStop(1, `rgba(255,251,235,${.24 + .62 * k})`);
        ctx.fillStyle = wg;
        ctx.beginPath();
        ctx.moveTo(-52, 0);
        ctx.quadraticCurveTo(8, -196, 98, -170);
        ctx.quadraticCurveTo(48, -84, 62, 0);
        ctx.quadraticCurveTo(48, 84, 98, 170);
        ctx.quadraticCurveTo(8, 196, -52, 0);
        ctx.fill();
        // 上下两道锋面：剑气真正的「刀刃」就是这两条弧
        ctx.strokeStyle = `rgba(255,251,235,${.45 + .5 * k})`;
        ctx.lineWidth = 3.2;
        ctx.beginPath(); ctx.moveTo(-44, 0); ctx.quadraticCurveTo(6, -192, 96, -166); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-44, 0); ctx.quadraticCurveTo(6, 192, 96, 166); ctx.stroke();
        // 竖芯：剑气正中最亮的一条，被推着走的人就贴着这条线
        ctx.strokeStyle = `rgba(251,191,36,${.35 + .4 * k})`;
        ctx.lineWidth = 16;
        ctx.beginPath();
        ctx.moveTo(26, -142); ctx.quadraticCurveTo(56, -40, 48, 0);
        ctx.quadraticCurveTo(56, 40, 26, 142); ctx.stroke();
        ctx.strokeStyle = `rgba(255,251,235,${.5 + .45 * k})`;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(30, -128); ctx.quadraticCurveTo(52, -36, 46, 0);
        ctx.quadraticCurveTo(52, 36, 30, 128); ctx.stroke();
      } else if (p.type === 'godSword') {
        // 飞剑：剑尖朝飞行方向，剑身金渐变 + 白刃口，尾部拖一条光，外面套一圈金雾
        ctx.translate(p.x, p.y);
        ctx.rotate(Math.atan2(p.vy, p.vx));
        ctx.globalCompositeOperation = 'lighter';
        ctx.fillStyle = 'rgba(251,191,36,.15)';
        ctx.beginPath(); ctx.ellipse(-16, 0, 60, 13, 0, 0, Math.PI * 2); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
        const bg = ctx.createLinearGradient(-18, -5, 42, 5);
        bg.addColorStop(0, 'rgba(253,230,138,.9)');
        bg.addColorStop(.45, 'rgba(251,191,36,.98)');
        bg.addColorStop(1, 'rgba(255,251,235,1)');
        ctx.fillStyle = bg;
        ctx.beginPath();
        ctx.moveTo(-18, -3.4); ctx.lineTo(28, -4.8); ctx.lineTo(46, 0);
        ctx.lineTo(28, 4.8); ctx.lineTo(-18, 3.4); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(120,53,15,.55)'; ctx.lineWidth = .9; ctx.stroke();
        ctx.strokeStyle = 'rgba(255,251,235,.92)'; ctx.lineWidth = 1.2;
        ctx.beginPath(); ctx.moveTo(-16, 0); ctx.lineTo(42, 0); ctx.stroke();
        // 护手 + 短柄
        ctx.fillStyle = '#b45309';
        ctx.beginPath(); ctx.roundRect(-24, -9.5, 5, 19, 2); ctx.fill();
        ctx.fillStyle = '#78350f';
        ctx.beginPath(); ctx.roundRect(-36, -3, 13, 6, 2); ctx.fill();
        // 剑尖亮点
        ctx.globalCompositeOperation = 'lighter';
        const sg = ctx.createRadialGradient(46, 0, 0, 46, 0, 26);
        sg.addColorStop(0, 'rgba(255,251,235,.9)');
        sg.addColorStop(.42, 'rgba(251,191,36,.42)');
        sg.addColorStop(1, 'rgba(251,191,36,0)');
        ctx.fillStyle = sg;
        ctx.beginPath(); ctx.arc(46, 0, 26, 0, Math.PI * 2); ctx.fill();
        ctx.globalCompositeOperation = 'source-over';
      } else if (p.type === 'grenade') {
        // 榴弹：深色弹体 + 橙色装药环 + 闪烁引信
        ctx.translate(p.x, p.y); ctx.rotate(p.spin || 0);
        ctx.fillStyle = 'rgba(249,115,22,.2)';
        ctx.beginPath(); ctx.arc(0, 0, 16, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#334155';
        ctx.beginPath(); ctx.roundRect(-9, -5, 18, 10, 4); ctx.fill();
        ctx.fillStyle = '#f97316';
        ctx.beginPath(); ctx.roundRect(-4, -3, 8, 6, 2); ctx.fill();
        const blink = .5 + .5 * Math.sin((p.life || 0) * 28);
        ctx.fillStyle = `rgba(254,240,138,${.4 + blink * .6})`;
        ctx.beginPath(); ctx.arc(9.5, 0, 2.6, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(148,163,184,.5)'; ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.arc(0, 0, 13, 0, Math.PI * 2); ctx.stroke();
      } else if (p.type === 'saberThrow') {
        // 双刃光剑整体旋转飞行
        ctx.translate(p.x, p.y);
        ctx.rotate(p.spin);
        // 诸神版是金色刃光，普通版仍是青色
        const godThrow = p.color === '#fbbf24';
        ctx.fillStyle = '#1e293b';
        ctx.beginPath(); ctx.roundRect(-10, -4, 20, 8, 3); ctx.fill();
        if (godThrow) {
          // 神铸投掷：整把剑裹一层暖金雾光，飞过去像一颗拖着尾的流星
          const tg = ctx.createRadialGradient(0, 0, 4, 0, 0, 78);
          tg.addColorStop(0, 'rgba(253,230,138,.34)');
          tg.addColorStop(.5, 'rgba(251,191,36,.16)');
          tg.addColorStop(1, 'rgba(251,191,36,0)');
          ctx.fillStyle = tg;
          ctx.beginPath(); ctx.arc(0, 0, 78, 0, Math.PI * 2); ctx.fill();
        }
        ctx.strokeStyle = godThrow ? 'rgba(251,191,36,.34)' : 'rgba(103,232,249,.22)'; ctx.lineWidth = godThrow ? 22 : 16;
        ctx.beginPath(); ctx.moveTo(10, 0); ctx.lineTo(66, 0); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-10, 0); ctx.lineTo(-66, 0); ctx.stroke();
        ctx.strokeStyle = godThrow ? '#fbbf24' : '#67e8f9'; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(10, 0); ctx.lineTo(66, 0); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-10, 0); ctx.lineTo(-66, 0); ctx.stroke();
        ctx.strokeStyle = godThrow ? '#fffbeb' : '#f0fdfa'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(11, 0); ctx.lineTo(62, 0); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-11, 0); ctx.lineTo(-62, 0); ctx.stroke();
      } else if (p.type === 'plasma') {
        // 等离子弹：脉动的红色能量球 + 外层光晕与环流
        ctx.translate(p.x, p.y);
        const pulse = .5 + .5 * Math.sin((1 - p.life) * 26);
        const R = (p.skill ? 13 : 12) + pulse * 1.6;
        ctx.fillStyle = `rgba(239,68,68,${.16 + pulse * .1})`;
        ctx.beginPath(); ctx.arc(0, 0, R * 2.1, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(127,29,29,.92)';
        ctx.beginPath(); ctx.arc(0, 0, R, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ef4444';
        ctx.beginPath(); ctx.arc(0, 0, R * .72, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fecaca';
        ctx.beginPath(); ctx.arc(-R * .08, -R * .1, R * .34, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = `rgba(248,113,113,${.25 + pulse * .35})`;
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(0, 0, R + 4 + pulse * 2, 0, Math.PI * 2); ctx.stroke();
        // 环流向后的能量丝
        ctx.strokeStyle = `rgba(254,202,202,${.35 + pulse * .3})`;
        ctx.lineWidth = 1.6;
        const d = Math.sign(p.vx) || 1;
        for (let i = 0; i < 3; i++) {
          const off = (i - 1) * 4;
          ctx.beginPath();
          ctx.moveTo(-d * (R + 2), off);
          ctx.quadraticCurveTo(-d * (R + 12), off * 1.8, -d * (R + 22), off * .4);
          ctx.stroke();
        }
      } else if (p.type === 'disc' || p.type === 'discSkill') {
        ctx.translate(p.x, p.y);
        const r = p.type === 'discSkill' ? 19 : 15;
        if (p.type === 'discSkill') {
          ctx.fillStyle = p.color; ctx.globalAlpha = .22;
          ctx.beginPath(); ctx.ellipse(0, 0, r * 1.5, r * .55, 0, 0, Math.PI * 2); ctx.fill();
          ctx.globalAlpha = 1;
        }
        // 飞盘保持水平，不上下翻滚；盘面标记绕竖直轴平旋表现旋转
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.ellipse(0, 0, r, r * .34, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = p.type === 'discSkill' ? '#fef3c7' : '#e0f2fe';
        ctx.lineWidth = 2;
        ctx.beginPath(); ctx.ellipse(0, 0, r * .62, r * .2, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.save();
        ctx.scale(Math.cos(p.spin) || .001, 1);
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.ellipse(r * .52, 0, 2.8, r * .22, 0, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.arc(0, 0, 2, 0, Math.PI * 2); ctx.fill();
      } else {
        const dir = Math.sign(p.vx);
        ctx.fillStyle = 'rgba(251,191,36,.28)';
        ctx.fillRect(p.x - 14 * dir, p.y - 3.5, 26, 7);
        ctx.fillStyle = '#fbbf24';
        ctx.fillRect(p.x - 12 * dir, p.y - 1.5, 22, 3);
        ctx.fillStyle = '#fef3c7'; ctx.fillRect(p.x + 6 * dir, p.y - 1, 8, 2);
      }
      ctx.restore();
    }
  }
  function drawFloaters() {
    for (const f of floaters) {
      const a = clamp(1 - f.t / f.dur, 0, 1);
      ctx.globalAlpha = a;
      ctx.font = `900 ${f.big ? 34 : 22}px "Segoe UI", system-ui, sans-serif`;
      ctx.textAlign = 'center'; ctx.lineWidth = 4; ctx.strokeStyle = '#fff';
      ctx.strokeText(f.text, f.x, f.y);
      ctx.fillStyle = f.color; ctx.fillText(f.text, f.x, f.y);
      ctx.globalAlpha = 1;
    }
  }
  function roundRect(x, y, w, h, r, fill, stroke) {
    ctx.beginPath(); ctx.roundRect(x, y, w, h, r);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke(); }
  }
  function drawHpBar(x, y, w, h, f, rightAlign) {
    roundRect(x - 3, y - 3, w + 6, h + 6, 8, 'rgba(255,255,255,.82)', '#cbd5e1');
    const pct = clamp(f.hp / f.maxHp, 0, 1);
    const bw = w * pct;
    const bx = rightAlign ? x + w - bw : x;
    const g = ctx.createLinearGradient(x, y, x + w, y);
    if (f.isPlayer) { g.addColorStop(0, '#22c55e'); g.addColorStop(1, '#4ade80'); }
    else { g.addColorStop(0, '#ef4444'); g.addColorStop(1, '#fb7185'); }
    roundRect(bx, y, Math.max(2, bw), h, 5, g);
    ctx.font = '700 13px system-ui, sans-serif'; ctx.textAlign = rightAlign ? 'right' : 'left';
    ctx.fillStyle = '#334155';
    ctx.fillText(f.name + '  ' + Math.ceil(f.hp) + ' / ' + f.maxHp, rightAlign ? x + w : x, y - 9);
  }
  // 队伍血条：每名角色一行（色条 + 名字 + 血条 + 剩余血量），倒下后置灰
  function drawUnitRow(f, x, y, w) {
    const labelW = 52, bh = 12;
    const alive = !f.dead;
    ctx.globalAlpha = alive ? 1 : .35;
    roundRect(x, y + 1, 4, bh + 2, 2, f.color);
    ctx.textAlign = 'left';
    ctx.font = '800 10px system-ui, sans-serif';
    ctx.fillStyle = '#475569';
    ctx.fillText(f.name, x + 12, y + bh - 1);
    const bx = x + labelW, bw = w - labelW;
    roundRect(bx - 3, y - 3, bw + 6, bh + 6, 6, 'rgba(255,255,255,.82)', '#cbd5e1');
    const pct = clamp(f.hp / f.maxHp, 0, 1);
    if (pct > 0) roundRect(bx, y, Math.max(2, bw * pct), bh, 4, f.color);
    ctx.textAlign = 'right';
    ctx.font = '800 10px system-ui, sans-serif';
    ctx.fillStyle = '#64748b';
    ctx.fillText(alive ? String(Math.ceil(f.hp)) : '已倒', x + w, y + bh - 1);
    ctx.textAlign = 'left';
    ctx.globalAlpha = 1;
  }
  // 左侧我方（玩家用大血条，队友用小行），右侧敌方
  function drawTeamHUD() {
    let y = 44;
    if (player) { drawHpBar(56, y, 430, 20, player, false); y += 30; }
    else y = 34;
    for (const a of allies) { drawUnitRow(a, 56, y, 430); y += 21; }
    let ry = 34;
    for (const e of enemies) {
      if (e.isBoss) { ry += 21; continue; }   // BOSS 血量改用顶部大血条
      drawUnitRow(e, W - 56 - 430, ry, 430); ry += 21;
    }
  }
  // BOSS 血条：屏幕上方一条长条 —— 名字、双持武器、血量数字，
  // 35% 处画一道狂暴刻度，进狂暴后整条转成橙红并标注
  function drawBossBar(b) {
    const w = Math.min(560, W - 320), x = (W - w) / 2, y = 112, h = 15;
    const pct = clamp(b.hp / b.maxHp, 0, 1);
    ctx.save();
    // 名称行
    ctx.textAlign = 'left';
    ctx.font = '900 12px system-ui, sans-serif';
    ctx.fillStyle = '#b91c1c';
    ctx.fillText('BOSS', x, y - 9);
    ctx.font = '900 14px system-ui, sans-serif';
    ctx.fillStyle = '#1e293b';
    ctx.fillText(b.name, x + 38, y - 9);
    ctx.textAlign = 'right';
    ctx.font = '700 11px system-ui, sans-serif';
    ctx.fillStyle = '#64748b';
    const pair = b.weaponB ? `${b.weapon.name} + ${b.weaponB.name}` : b.weapon.name;
    ctx.fillText(`${pair} · ${Math.ceil(Math.max(0, b.hp))} / ${b.maxHp}`, x + w, y - 9);
    // 底槽 + 血量
    roundRect(x, y, w, h, 7, 'rgba(15,23,42,.12)', 'rgba(100,116,139,.5)');
    if (pct > 0) {
      const g = ctx.createLinearGradient(x, 0, x + w, 0);
      if (b.enraged) { g.addColorStop(0, '#b91c1c'); g.addColorStop(.55, '#f97316'); g.addColorStop(1, '#fbbf24'); }
      else { g.addColorStop(0, '#7f1d1d'); g.addColorStop(.6, '#dc2626'); g.addColorStop(1, '#f87171'); }
      roundRect(x + 1.5, y + 1.5, Math.max(3, (w - 3) * pct), h - 3, 6, g);
    }
    // 刻度 + 狂暴线
    ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 1;
    for (const q of [.25, .5, .75]) {
      ctx.beginPath(); ctx.moveTo(x + w * q, y + 2); ctx.lineTo(x + w * q, y + h - 2); ctx.stroke();
    }
    ctx.strokeStyle = b.enraged ? 'rgba(250,204,21,.95)' : 'rgba(248,250,252,.85)';
    ctx.lineWidth = b.enraged ? 2.6 : 1.6;
    ctx.beginPath(); ctx.moveTo(x + w * .35, y); ctx.lineTo(x + w * .35, y + h); ctx.stroke();
    if (b.enraged) {
      ctx.textAlign = 'left';
      ctx.font = '900 11px system-ui, sans-serif';
      ctx.fillStyle = '#f97316';
      ctx.fillText('狂暴', x + w + 8, y + h - 2);
    }
    ctx.restore();
  }

  function drawHUD() {
    drawTeamHUD();
    const boss = fighters.find(f => f.isBoss);
    if (boss) drawBossBar(boss);

    ctx.textAlign = 'center';
    ctx.fillStyle = '#1e293b'; ctx.font = '900 13px system-ui, sans-serif';
    ctx.fillText('SCORE', W / 2, 30);
    ctx.font = '900 32px "Segoe UI", system-ui, sans-serif';
    ctx.fillStyle = '#e0453c';
    ctx.fillText(String(score).padStart(5, '0'), W / 2, 62);
    ctx.font = '700 12px system-ui, sans-serif'; ctx.fillStyle = '#64748b';
    ctx.fillText(training
      ? `训练场 · ${activeMap.name} · 靶子不会还手`
      : MODES[gameMode].boss
      ? `${MODES[gameMode].title} · ${activeMap.name} · ${activeMap.tag}`
      : `${MODES[gameMode].title} · 第 ${wave} 局 · ${activeMap.name} · ${activeMap.tag}`, W / 2, 84);

    // 观战模式没有玩家：底部改显示观战提示，不画武器栏
    if (!player) {
      ctx.textAlign = 'center';
      ctx.font = '800 14px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(15,23,42,.55)';
      ctx.fillText('观战中 · 全部由 AI 出战（P 暂停 · Esc 返回）', W / 2, H - 34);
    } else {
    // 武器栏（每格底部显示该武器技能的充能进度）
    // 普通对战只显示玩家配置并锁定的那一把，混合对战显示全部武器
    const fixed = !training && MODES[gameMode].fixedWeapon;
    // 普通对战只显示本局实际装备的那一把（随机配置时显示本局抽到的手牌）
    const shownWeapons = fixed ? [player.weapon] : WEAPONS;
    const bw = shownWeapons.length >= 9 ? 94 : shownWeapons.length >= 8 ? 104 : 112, gap = 8, total = shownWeapons.length * bw + (shownWeapons.length - 1) * gap;
    const sx = (W - total) / 2, sy = H - 72;
    shownWeapons.forEach((w, i) => {
      const gx = sx + i * (bw + gap), active = player.weapon === w;
      const charge = skillCharge(player, w), ready = charge >= 1;
      const ws = weaponStats(player, w);
      roundRect(gx, sy, bw, 54, 10, active ? '#1e293b' : 'rgba(255,255,255,.82)', active ? '#1e293b' : '#cbd5e1');
      ctx.textAlign = 'center';
      ctx.font = '800 13px system-ui, sans-serif';
      ctx.fillStyle = active ? '#fff' : (w.god ? '#92400e' : '#475569');
      ctx.fillText(`${fixed ? '' : `${i + 1}  `}${w.god ? '✦ ' : ''}${w.name}`, gx + bw / 2, sy + 19);
      ctx.font = '500 10px system-ui, sans-serif';
      ctx.fillStyle = '#94a3b8';
      ctx.fillText(fixed ? `${isRandomPick(playerWeaponIdx) ? '随机抽取' : '已锁定'} · ${Math.round(ws.damage)}伤` : `${ws.tag} · ${Math.round(ws.damage)}伤`, gx + bw / 2, sy + 35);
      roundRect(gx + 10, sy + 43, bw - 20, 5, 3, 'rgba(148,163,184,.28)');
      if (charge > 0) roundRect(gx + 10, sy + 43, (bw - 20) * charge, 5, 3, ready ? '#22c55e' : '#38bdf8');
    });

    // 当前武器技能提示
    const cw = skillCharge(player), sk = player.weapon.skill, ready = cw >= 1;
    // 双技能武器显示已抽中的具体技能，其余武器显示固定技能
    let skillName = sk.name, skillDesc = sk.desc;
    if (player.weapon.skills) {
      const picked = player.weapon.skills.find(x => x.id === player.skillPick[player.weapon.id]) || player.weapon.skills[0];
      skillName = picked.name; skillDesc = picked.desc;
    }
    ctx.textAlign = 'center';
    ctx.font = '800 13px system-ui, sans-serif';
    ctx.fillStyle = ready ? '#0f172a' : '#64748b';
    const formNote = player.weapon.id === 'saber' ? ` ［${SABER_FORMS[saberFormOf(player)].name}形态］` : '';
    ctx.fillText(`${ready ? 'L 就绪' : 'L 充能中'}  ${skillName} · ${skillDesc}${formNote}`, W / 2, sy - 26);
    roundRect(W / 2 - 130, sy - 20, 260, 6, 3, 'rgba(255,255,255,.85)', '#cbd5e1');
    if (cw > 0) roundRect(W / 2 - 130, sy - 20, 260 * cw, 6, 3, ready ? '#22c55e' : '#38bdf8');
    }

    // 连招计数
    if (combo >= 2) {
      const s = 1 + .12 * (1 - comboTimer / 2);
      ctx.save();
      // 连击字在屏幕空间绘制，需把角色的世界坐标换算成屏幕坐标
      const cx = player ? player.x : cam.x;
      ctx.translate(clamp(W / 2 + (cx - cam.x) * cam.zoom + 60, 90, W - 120), 175);
      ctx.scale(s, s);
      ctx.textAlign = 'left';
      ctx.font = '900 38px "Segoe UI", system-ui, sans-serif';
      ctx.lineWidth = 6; ctx.strokeStyle = '#fff';
      ctx.strokeText(`${combo} COMBO`, 0, 0);
      ctx.fillStyle = '#e0453c'; ctx.fillText(`${combo} COMBO`, 0, 0);
      ctx.restore();
    }
    if (paused) {
      ctx.fillStyle = 'rgba(248,250,252,.72)'; ctx.fillRect(0, 0, W, H);
      ctx.textAlign = 'center'; ctx.fillStyle = '#1e293b';
      ctx.font = '900 46px system-ui, sans-serif'; ctx.fillText('已暂停', W / 2, H / 2);
      ctx.font = '600 14px system-ui, sans-serif'; ctx.fillStyle = '#64748b';
      ctx.fillText('按 P 继续', W / 2, H / 2 + 30);
    }
  }

  // ---------- 主循环 ----------
  let last = performance.now();
  // 帧时自适应：连续掉帧时临时关掉残影这类纯装饰，缓解后自动恢复。
  // 八人同屏在集显上最容易掉帧，先牺牲看得最不明显的效果换流畅
  let slowT = 0, perfLow = false;
  function loop(now) {
    if (touchSync) touchSync();
    // 夹住 dt：个别环境首帧的时间戳可能小于 performance.now()，负数 dt 会让物理反向
    const rawDt = (now - last) / 1000;
    let dt = Math.min(Math.max(rawDt, 0), 1 / 30);
    last = now;
    if (rawDt > .022) slowT = Math.min(2, slowT + dt);
    else slowT = Math.max(0, slowT - dt * .8);
    perfLow = slowT > .45;

    // 地形计时：机关周期（电地板充放电、岩浆脉动）与风向；暂停时冻结
    if (!paused && gameState !== 'menu') {
      zoneT += dt; windT += dt;
      // 环境音：每张地图一种底色，间隔随机，音量很低
      ambT -= dt;
      if (ambT <= 0) {
        ambT = rand(3.4, 6.8);
        if (gameState === 'playing') {
          const k = MAP_AMBIENT[activeMap.deco];
          if (k) SFX.ambient(k);
        }
      }
      if (windT > 6) {
        windT = 0; windDir = -windDir;
        if (zoneType === 'wind' && gameState === 'playing') {
          floaters.push({ x: cam.x, y: 226, t: 0, dur: 1.5, text: windDir > 0 ? '风 →' : '← 风', color: '#3f6212' });
        }
      }
    }
    if (consume('m')) { muted = !muted; }
    if (consume('p') && gameState === 'playing') paused = !paused;
    if (consume('escape') && (gameState === 'playing' || gameState === 'roundEnd' || gameState === 'start' || gameState === 'over' || gameState === 'settings')) showMenu();
    const rKey = consume('r'), enterKey = consume('enter');
    if ((rKey || enterKey) && gameState === 'over') startNextRound();
    else if (enterKey && (gameState === 'start' || gameState === 'menu')) startGame();

    // playing：正常战斗；roundEnd：冻结输入，只播放击倒表现，结束后弹出结算
    if ((gameState === 'playing' || gameState === 'roundEnd') && !paused) {
      if (hitstopCd > 0) hitstopCd = Math.max(0, hitstopCd - dt);
      if (gameState === 'playing' && hitstop > 0) {
        hitstop -= dt;
      } else {
        for (const f of fighters) updateFighter(f, dt);
        separateFighters();
        updateProjectiles(dt);
        if (gameState === 'roundEnd') {
          roundEndT -= dt;
          if (roundEndT <= 0) finishRound();
        }
      }
      updateEffects(dt);
    }

    // 渲染
    updateCamera(dt);
    ctx.clearRect(0, 0, W, H);
    drawBackground();
    ctx.save();
    if (shake > .2) ctx.translate(rand(-shake, shake) * .55, rand(-shake, shake) * .35);
    applyCamera();
    // 贴地焦痕与诸神光环压在角色之下：人跑过去是踩在裂缝上，而不是被光盖住
    drawGouges();
    drawGodAuras();
    drawProjectiles();
    // 按脚底 y 排序：站在平台上的画在后面，地面上的画在前面，遮挡关系才自然
    const drawList = fighters.slice().sort((a, b) => a.y - b.y);
    for (const f of drawList) drawFighter(f);
    for (const f of fighters) if (f.isDummy) drawDummyBoard(f);
    for (const f of fighters) if (!f.isPlayer) drawOverheadHp(f);
    // 贯穿月牙压在角色之上：命中瞬间的白色月牙要能盖住被打的人，才看得出「戳穿了」
    drawSlashes();
    // 神罚闪电同样在角色之上：雷柱要横穿被劈中的人
    drawBolts();
    drawEffects();
    drawFloaters();
    // 局末才在角色上方显示累计得分（战斗中不显示）
    if (gameState === 'roundEnd') {
      if (player) drawRoundScoreTag(player, playerWins);
      else if (allies[0]) drawRoundScoreTag(allies[0], playerWins);
      if (enemies[0]) drawRoundScoreTag(enemies[0], enemyWins);
    }
    ctx.restore();
    drawGodOverlay();
    drawHUD();

    clearPressed();
    requestAnimationFrame(loop);
  }

  function startGame() {
    training = false;
    resetGame();
    gameState = 'playing';
    SFX.ui('start');
    document.getElementById('menuScreen').classList.add('hidden');
    document.getElementById('startScreen').classList.add('hidden');
    document.getElementById('configScreen').classList.add('hidden');
    document.getElementById('overScreen').classList.add('hidden');
    initAudio();
  }

  // 训练场（按键测试）：真实战斗场景，没有 AI 敌人，只有一个不会还手的靶子
  function startTraining() {
    training = true;
    gameMode = 'normal';
    // 训练场用普通武器池：诸神模式留下的 9-11 号选择在这里不存在，先归一化
    normalizeWeaponPicks();
    resetGame();
    gameState = 'playing';
    SFX.ui('start');
    ['menuScreen', 'startScreen', 'configScreen', 'overScreen', 'settingsScreen'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.add('hidden');
    });
    initAudio();
    if (player) {
      floaters.push({
        x: cam.x, y: 196, t: 0, dur: 2.8,
        text: '训练场 · 靶子不会还手 · 按菜单键返回', color: '#1e293b', big: true,
      });
    }
  }

  // 诸神模式里神器与它的普通形态同时在池子里：
  // 神铸形态显示「诸神·长枪」，同一把的原版显示「普通长枪」，其余武器保持原名。
  function godLabelOf(w, on) {
    if (!w) return '';
    if (on && w.god) return GODS_WEAPON_NAMES[w.id] || w.name;
    if (on && GODS_WEAPON_IDS.indexOf(w.id) >= 0) return `普通${w.name}`;
    return w.name;
  }
  // 神器在 UI 里用专属的鎏金图标（#w-spear-god 等），普通形态继续用原图标
  function godIconOf(w, on) {
    if (!w) return '#w-random';
    return on && w.god ? `#w-${w.id}-god` : `#w-${w.id}`;
  }
  // 玩家武器列表的展示顺序：诸神模式先排三件神器、再排它们的原版，最后是其余武器；
  // data-idx 始终是武器池里的真实下标。
  function playerPickList() {
    const pool = weaponPool();
    const list = pool.map((w, i) => ({ w, i }));
    if (!godMode()) return list;
    const godOf = {}, plainOf = {};
    for (const e of list) {
      if (e.w.god) godOf[e.w.id] = e;
      else if (GODS_WEAPON_IDS.indexOf(e.w.id) >= 0) plainOf[e.w.id] = e;
    }
    const head = [];
    // 三件神器占第一行、它们的原版占第二行（三列布局刚好一行三张），后面才是其余武器
    for (const id of GODS_WEAPON_IDS) if (godOf[id]) head.push(godOf[id]);
    for (const id of GODS_WEAPON_IDS) if (plainOf[id]) head.push(plainOf[id]);
    const used = new Set(head.map(e => e.i));
    return head.concat(list.filter(e => !used.has(e.i)));
  }
  // 按当前模式的武器池重绘玩家列表：普通模式 9 项、诸神模式 12 项
  function renderPlayerPicks() {
    const pp = document.getElementById('playerPicks');
    if (!pp) return;
    const on = godMode();
    const cards = playerPickList().map(({ w, i }, n) => {
      const god = !!(on && w.god);
      return `<button class="pick${i === playerWeaponIdx ? ' sel' : ''}${god ? ' god' : ''}" data-who="player" data-idx="${i}"><b>${n + 1}</b><svg class="wico"><use href="${godIconOf(w, on)}"/></svg>${godLabelOf(w, on)}</button>`;
    }).join('');
    pp.innerHTML = cards +
      `<button class="pick random${playerWeaponIdx === RANDOM_PICK ? ' sel' : ''}" data-who="player" data-idx="-1"><b>?</b><svg class="wico"><use href="#w-random"/></svg>随机武器</button>`;
  }

  // 选择模式：混合直接进准备页，普通进武器配置页
  function chooseMode(mode) {
    if (!MODES[mode]) return;
    training = false;
    gameMode = mode;
    normalizeWeaponPicks();
    renderMapPicks();
    renderPlayerPicks();
    renderRosterConfig();
    const m = MODES[mode];
    // BOSS 战是一对一：配置页收起 4 人阵容，换成首领说明卡
    const cfg = document.getElementById('configScreen');
    cfg.classList.toggle('boss-mode', !!m.boss);
    cfg.classList.toggle('gods-mode', !!m.gods);
    document.getElementById('configTag').textContent = m.boss
      ? 'BOSS 战 · 选一把武器，单挑双持首领'
      : m.gods
      ? '诸神模式 · 十三种形态可选：四件神器 + 同一把的原版 · 双方血量 300'
      : '普通对战 · 每名角色单独选武器';
    document.getElementById('allyHead').textContent = m.boss ? '我方 · 玩家' : '我方 · 玩家与队友';
    document.getElementById('enemyHead').textContent = m.boss ? '敌方 · 首领' : '敌方';
    document.getElementById('configHint').textContent = m.boss
      ? '一场定胜负：击破首领或自己倒下即结束，再来一次从零开始 · 首领每局随机一组双持武器'
      : m.gods
      ? '诸神模式：金色卡面的是神器（长剑 / 长枪 / 枪械 / 双光剑），同一把白色卡面的是原版（招式与普通模式一致）· 其余五种武器同样只有原版形态'
      : '每侧 4 个位置：我方第 1 位可放玩家，其余放 AI 或留空 · 把玩家换成 AI 即为观战，纯 AI 对打 · 每位 AI 可单独选武器';
    document.getElementById('modeTitle').innerHTML = m.title.slice(0, 2) + '<em>' + m.title.slice(2) + '</em>';
    document.getElementById('modeDesc').textContent = m.desc;
    document.getElementById('menuScreen').classList.add('hidden');
    document.getElementById('overScreen').classList.add('hidden');
    document.getElementById('configScreen').classList.add('hidden');
    if (MODES[mode].fixedWeapon) {
      // 普通对战：显示配置页
      updateConfigSelection();
      document.getElementById('configScreen').classList.remove('hidden');
      gameState = 'config';
    } else {
      document.getElementById('startScreen').classList.remove('hidden');
      gameState = 'start';
    }
    resetGame();
    initAudio();
  }

  function showMenu() {
    training = false;
    gameState = 'menu';
    paused = false;
    document.getElementById('menuScreen').classList.remove('hidden');
    document.getElementById('startScreen').classList.add('hidden');
    document.getElementById('configScreen').classList.add('hidden');
    document.getElementById('overScreen').classList.add('hidden');
    const settingsScreen = document.getElementById('settingsScreen');
    if (settingsScreen) settingsScreen.classList.add('hidden');
    const codexScreen = document.getElementById('codexScreen');
    if (codexScreen) codexScreen.classList.add('hidden');
    clearPressed();
  }

  // 配置页：高亮当前选择，并让可折叠的列回到折叠状态（敌人列常驻展开）
  function updateConfigSelection() {
    // 两列都保持展开：敌人列最多四行，收起玩家列会让左右高度差得很突兀
    document.querySelectorAll('#configScreen .config-col').forEach(col => col.classList.add('open'));
    document.querySelectorAll('#configScreen .picks .pick').forEach(el => {
      if (el.dataset.who !== 'player') return;
      el.classList.toggle('sel', Number(el.dataset.idx) === playerWeaponIdx);
    });
    document.querySelectorAll('#configScreen .foe-picks .pick').forEach(el => {
      const i = Number(el.dataset.enemy);
      const arr = el.dataset.who === 'ally' ? allyWeaponIdx : enemyWeaponIdx;
      el.classList.toggle('sel', Number(el.dataset.idx) === arr[i]);
    });
  }

  // 阵容配置：每侧 4 个位置，逐位选择 玩家 / AI / 空位，并给 AI 单独配武器
  // 配置页与准备页共用同一份状态，两处容器都按 data-roster 填内容
  function renderRosterConfig() {
    // 至少留一人上场，否则这一局没法开打
    if (!allySlots.some(k => k !== 'none')) allySlots[0] = 'ai';
    if (!enemySlots.some(k => k === 'ai')) enemySlots[0] = 'ai';

    const chips = (who, i, chosen) => {
      const on = godMode();
      return playerPickList().map(({ w, i: k }) => {
        const god = !!(on && w.god);
        return `<button class="pick mini${chosen === k ? ' sel' : ''}${god ? ' god' : ''}" data-who="${who}" data-enemy="${i}" data-idx="${k}" title="${godLabelOf(w, on)}"><svg class="wico"><use href="${godIconOf(w, on)}"/></svg></button>`;
      }).join('') +
      `<button class="pick mini random${chosen === RANDOM_PICK ? ' sel' : ''}" data-who="${who}" data-enemy="${i}" data-idx="-1" title="随机武器（每局重抽）"><svg class="wico"><use href="#w-random"/></svg></button>`;
    };

    // 位置开关：第 1 位可选「玩家 / AI」，其余位置只有「无 / AI」
    const slotBtns = (side, i, kind, opts) => opts.map(([k, label]) =>
      `<button class="pick slot${kind === k ? ' sel' : ''}" data-side="${side}" data-slot="${i}" data-kind="${k}">${label}</button>`
    ).join('');

    const row = (side, i, kind, color, opts, chosen) =>
      `<div class="foe-row${kind === 'none' ? ' empty' : ''}">` +
        `<i class="slot-dot" style="--ec:${color}"></i>` +
        `<div class="slot-picks">${slotBtns(side, i, kind, opts)}</div>` +
        // 玩家用上方的大图标列表选武器，这里只给 AI 配武器
        `<div class="foe-picks${kind === 'ai' ? '' : ' hidden'}">${chips(side, i, chosen)}</div>` +
      `</div>`;

    const allyHTML = allySlots.map((kind, i) =>
      row('ally', i, kind, ALLY_COLORS[i], i === 0 ? [['player', '玩家'], ['ai', 'AI']] : [['none', '无'], ['ai', 'AI']], allyWeaponIdx[i])
    ).join('');
    const enemyHTML = enemySlots.map((kind, i) =>
      row('enemy', i, kind, ENEMY_COLORS[i], [['none', '无'], ['ai', 'AI']], enemyWeaponIdx[i])
    ).join('');
    document.querySelectorAll('[data-roster="ally"]').forEach(el => { el.innerHTML = allyHTML; });
    document.querySelectorAll('[data-roster="enemy"]').forEach(el => { el.innerHTML = enemyHTML; });

    // 玩家没上场时把玩家武器列表置灰
    const pp = document.querySelector('#playerPicks');
    if (pp) pp.classList.toggle('dim', !hasPlayer());
    // 阵容提示：说清楚现在是手动操作还是纯 AI
    document.querySelectorAll('[data-join-note]').forEach(el => {
      const on = hasPlayer();
      el.textContent = on
        ? '第 1 位放玩家时用键盘操作，其余位置是 AI 队友'
        : '没有玩家上场 · 观战模式，两侧全部由 AI 出战';
      el.classList.toggle('warn', !on);
    });
  }

  // 展开某一列时收起另一列，避免两列同时展开
  function openConfigCol(col) {
    document.querySelectorAll('#configScreen .config-col').forEach(c => c.classList.remove('open'));
    col.classList.add('open');
  }

  // ---------- 地图选择（配置页与准备页共用同一份选择状态） ----------
  function mapNoteText() {
    if (mapIdx < 0) return `${MAPS.length} 张地图 · 每局随机`;
    return `${MAPS[mapIdx].name} · ${MAPS[mapIdx].tag}`;
  }
  function mapDescHTML() {
    if (mapIdx < 0) return '随机地图每局开场重抽一张，机关与地形也随地图变化。';
    const m = MAPS[mapIdx], z = m.zone;
    const pl = (m.plat || []).length;
    const platNote = pl ? ` · <em>${pl}</em> 块平台可踩` : '';
    return (z && z.tip ? z.tip : '标准台面，没有机关') + platNote;
  }
  function renderMapPicks() {
    const chips = MAPS.map((m, i) =>
      `<button class="pick map-pick${i === mapIdx ? ' sel' : ''}" data-idx="${i}"><b>${i + 1}</b><i class="mapdot" style="--mc:${m.accent}"></i>${m.name}</button>`
    ).join('') +
      `<button class="pick map-pick random${mapIdx < 0 ? ' sel' : ''}" data-idx="-1"><b>?</b><i class="mapdot" style="--mc:#c08a2e"></i>随机地图<span class="ptag">每局抽</span></button>`;
    document.querySelectorAll('.map-picks').forEach(el => { el.innerHTML = chips; });
    document.querySelectorAll('.map-note').forEach(el => { el.textContent = mapNoteText(); });
    document.querySelectorAll('.map-desc').forEach(el => { el.innerHTML = mapDescHTML(); });
  }
  // 地图芯片：事件委托挂在容器上，重渲染不影响
  document.querySelectorAll('.map-picks').forEach(el => {
    el.addEventListener('click', ev => {
      const btn = ev.target.closest('.map-pick');
      if (!btn) return;
      mapIdx = Number(btn.dataset.idx);
      renderMapPicks();
      initAudio();
      SFX.ui('pick');
    });
  });
  // 阵容位置 + 逐人武器：配置页与准备页的容器会被整块重渲染，统一用文档级事件委托
  document.addEventListener('click', ev => {
    const slotBtn = ev.target.closest && ev.target.closest('.slot-picks .pick');
    if (slotBtn) {
      const slots = slotBtn.dataset.side === 'ally' ? allySlots : enemySlots;
      const i = Number(slotBtn.dataset.slot), kind = slotBtn.dataset.kind;
      if (!(i >= 0 && i <= 3) || !['player', 'ai', 'none'].includes(kind)) return;
      // 玩家只能有一个
      if (kind === 'player') for (let k = 0; k < 4; k++) if (slots[k] === 'player') slots[k] = 'none';
      slots[i] = kind;
      renderRosterConfig();
      updateConfigSelection();
      initAudio();
      SFX.ui('pick');
      return;
    }
    // 玩家武器卡：列表会随模式整块重绘，用事件委托，重绘后依然可点
    const pBtn = ev.target.closest && ev.target.closest('#playerPicks .pick');
    if (pBtn) {
      const col = pBtn.closest('.config-col');
      if (col && !col.classList.contains('open')) {
        // 折叠状态：点击当前武器即展开列表，不改变选择
        openConfigCol(col);
        return;
      }
      playerWeaponIdx = Number(pBtn.dataset.idx);
      updateConfigSelection();
      initAudio();
      SFX.ui('pick');
      return;
    }
    const wBtn = ev.target.closest && ev.target.closest('.foe-picks .pick');
    if (wBtn) {
      const i = Number(wBtn.dataset.enemy), idx = Number(wBtn.dataset.idx);
      if (!(i >= 0 && i <= 3)) return;
      (wBtn.dataset.who === 'ally' ? allyWeaponIdx : enemyWeaponIdx)[i] = idx;
      updateConfigSelection();
      initAudio();
      SFX.ui('pick');
    }
  });

  document.querySelectorAll('.mode').forEach(el => {
    el.addEventListener('click', () => chooseMode(el.dataset.mode));
  });
  // 训练场入口：主菜单与按键设置页各一个
  ['padTestBtn', 'setTestBtn'].forEach(id => {
    const b = document.getElementById(id);
    if (b) b.addEventListener('click', e => { e.preventDefault(); startTraining(); });
  });
  document.querySelectorAll('#configScreen .config-head').forEach(head => {
    head.addEventListener('click', () => {
      if (head.classList.contains('static')) return;
      const col = head.parentElement;
      if (col.classList.contains('open')) col.classList.remove('open');
      else openConfigCol(col);
    });
  });
  document.getElementById('startBtn').addEventListener('click', startGame);
  document.getElementById('nextRoundBtn').addEventListener('click', startNextRound);
  document.getElementById('configStartBtn').addEventListener('click', startGame);
  document.getElementById('backBtn').addEventListener('click', showMenu);
  document.getElementById('configBackBtn').addEventListener('click', showMenu);
  document.getElementById('overBackBtn').addEventListener('click', showMenu);

  renderMapPicks();
  renderPlayerPicks();
  renderRosterConfig();
  resetGame();
  requestAnimationFrame(loop);
})();
