// ==UserScript==
// @name         Chivato DAS (wallboard 936)
// @namespace    wesser-das
// @version      3.4
// @description  Alarmas del DAS sobre el wallboard 936 de Diabolocom: % abandono, llamadas en espera, REs activos y tablero no abierto
// @match        https://fr6.engage.diabolocom.com/app/*
// @grant        GM_notification
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @run-at       document-start
// @noframes
// @updateURL    https://raw.githubusercontent.com/vjrm1/Chivato-DAS/main/chivato_DAS.user.js
// @downloadURL  https://raw.githubusercontent.com/vjrm1/Chivato-DAS/main/chivato_DAS.user.js
// ==/UserScript==

// IMPORTANTE: para que los equipos se actualicen, sube @version (arriba) y VERSION (abajo) en cada cambio.

(function () {
  'use strict';

  // ===================== CONFIGURACIÓN =====================
  const VERSION = '3.4';
  const CFG = {
    WALLBOARD_URL: 'https://fr6.engage.diabolocom.com/app/wallboards/view/936',
    UMBRAL_ABANDONO_PCT: 5,          // alarma si % abandono >= este valor
    UMBRAL_ESPERA_SEG: 5,            // alarma si alguna ONG tiene espera > este valor
    REPETIR_ESPERA_SEG: 60,          // si la espera sigue por encima, repetir cada X s (0 = no repetir)
    REPETIR_SIN_RE_MIN: 10,          // aviso "ningún RE activo" cada X min mientras dure
    SEG_CONFIRMAR_SIN_RE: 60,        // la situación "ningún RE activo" debe durar X s antes del primer aviso
    SEG_ARRANQUE: 20,                // tras abrir o recargar el tablero, X s sin avisar mientras termina de cargar
    ESTADO_ACTIVO: 'Activo',         // único estado que cuenta como RE activo (el widget 'Agentes parados' debe mostrar solo REs)
    HORARIO: [                       // 0=domingo … 6=sábado
      { dias: [1, 2, 3, 4], desde: '10:00', hasta: '21:00' },
      { dias: [5],          desde: '10:00', hasta: '20:00' },
    ],
    FESTIVOS_FIJOS_MMDD: ['12-24', '12-31'],   // festivos de empresa, todos los años
    FESTIVOS: [                                 // nacionales + C. Madrid + Madrid capital (solo los de lunes a viernes)
      '2026-12-25',
      '2027-01-01', '2027-01-06', '2027-03-19', '2027-03-25', '2027-03-26',
      '2027-08-16', '2027-10-12', '2027-11-01', '2027-11-09', '2027-12-06', '2027-12-08',
    ],
    INTERVALO_LECTURA_MS: 2000,
    SEG_SIN_DATOS_ALERTA: 120,       // tablero abierto pero sin datos X s → aviso
    SEG_SIN_TABLERO_ALERTA: 60,      // otras pestañas de Diabolocom: si no hay tablero abierto X s → aviso
    REPETIR_SIN_TABLERO_MIN: 10,
    VOLUMEN: 0.23,                   // 0 = sin sonido · 0.23 por defecto · 0.5 alto
    REPETICIONES_SONIDO: 2,          // veces que se repite el patrón en cada aviso
    CADUCIDAD_AVISO_MIN: 5,          // los avisos (Windows y recuadro rojo) desaparecen solos pasados X min
  };
  // =========================================================

  const ES_TABLERO = location.href.startsWith(CFG.WALLBOARD_URL);

  // En la pestaña del tablero, Diabolocom no debe enterarse de que la pestaña está oculta,
  // para que siga actualizando los datos aunque el RE esté trabajando en otra pestaña.
  if (ES_TABLERO) {
    try {
      const W = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
      const P = W.Document.prototype;
      Object.defineProperty(P, 'hidden', { get: () => false, configurable: true });
      Object.defineProperty(P, 'visibilityState', { get: () => 'visible', configurable: true });
      Object.defineProperty(P, 'webkitHidden', { get: () => false, configurable: true });
      ['visibilitychange', 'webkitvisibilitychange'].forEach(ev =>
        W.document.addEventListener(ev, e => e.stopImmediatePropagation(), true));
    } catch (e) { console.log('[CHIVATO] no se pudo mantener el tablero activo en segundo plano', e); }
  }
  const ES_LOGIN = location.pathname.startsWith('/app/login');
  const norm = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const canal = 'BroadcastChannel' in window ? new BroadcastChannel('chivato-das') : null;
  const MI_ID = Date.now() + '-' + Math.random().toString(36).slice(2, 7);

  // ---------- Temporizador resistente a pestañas en segundo plano ----------
  function cadaMs(ms, fn) {
    try {
      const src = `setInterval(() => postMessage(0), ${ms});`;
      const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      w.onmessage = fn;
    } catch (e) {
      setInterval(fn, ms);
    }
  }

  // ---------- Horario y festivos ----------
  const hoyISO = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const silenciadoHoy = () => { try { return GM_getValue('silenciado') === hoyISO(); } catch (e) { return false; } };
  function enHorario() {
    const hoy = hoyISO();
    if (CFG.FESTIVOS.includes(hoy) || CFG.FESTIVOS_FIJOS_MMDD.includes(hoy.slice(5)) || silenciadoHoy()) return false;
    const d = new Date(), min = d.getHours() * 60 + d.getMinutes();
    const aMin = x => { const [hh, mm] = x.split(':').map(Number); return hh * 60 + mm; };
    return CFG.HORARIO.some(h => h.dias.includes(d.getDay()) && min >= aMin(h.desde) && min < aMin(h.hasta));
  }

  // ---------- Avisos ----------
  // Sonido de alarma sintetizado. Chrome exige un clic en la pestaña antes de poder sonar.
  let audioCtx = null;
  try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) {}
  let pintarSonido = () => {};
  const activarAudio = () => { if (audioCtx && audioCtx.state !== 'running') audioCtx.resume().then(() => pintarSonido()).catch(() => {}); };
  ['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, activarAudio, true));

  // Sonidos tipo campanilla: onda senoidal con un armónico suave y caída natural (no estridente).
  // Notas: [frecuencia Hz, inicio s]
  const PATRONES = {
    abandono: [[1046.5, 0], [880, 0.22], [698.5, 0.44]],          // Do6-La5-Fa5 descendente: "algo va mal"
    espera:   [[1318.5, 0], [1318.5, 0.16]],                       // Mi6 doble rápido: "atiende ya"
    re:       [[659.3, 0], [523.3, 0.38]],                         // Mi5-Do5 "din-don": aviso tranquilo
    general:  [[880, 0], [1108.7, 0.2]],                           // La5-Do#6 ascendente
  };
  const DURACION_NOTA = 0.9;
  function campanilla(f, t) {
    [[1, 1], [2, 0.18], [3, 0.06]].forEach(([mult, peso]) => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = f * mult;
      const v = CFG.VOLUMEN * peso;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(v, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + DURACION_NOTA / mult);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(t); o.stop(t + DURACION_NOTA);
    });
  }
  function alarmaSonora(tipo) {
    if (!audioCtx || audioCtx.state !== 'running' || CFG.VOLUMEN <= 0) return;
    const pat = PATRONES[tipo] || PATRONES.general;
    const durPatron = Math.max(...pat.map(([, ini]) => ini)) + 0.6;
    let t0 = audioCtx.currentTime + 0.03;
    for (let rep = 0; rep < CFG.REPETICIONES_SONIDO; rep++) {
      pat.forEach(([f, ini]) => campanilla(f, t0 + ini));
      t0 += durPatron + 0.25;
    }
  }
  function banner(titulo, texto, enlace) {
    if (!document.body) return;
    let box = document.getElementById('chivato-box');
    if (!box) {
      box = document.createElement('div');
      box.id = 'chivato-box';
      box.style.cssText = 'position:fixed;top:10px;right:10px;z-index:2147483647;width:380px;font-family:sans-serif;';
      document.body.appendChild(box);
    }
    const el = document.createElement('div');
    el.style.cssText = 'background:#CC2E34;color:#fff;padding:12px 14px;margin-bottom:8px;border-radius:8px;box-shadow:0 4px 12px rgba(0,0,0,.3);cursor:pointer;font-size:14px;line-height:1.4;';
    const b = document.createElement('b'); b.textContent = titulo;
    const p = document.createElement('div'); p.textContent = texto;
    const s = document.createElement('small'); s.textContent = `${new Date().toLocaleTimeString('es-ES')} · ${enlace ? 'clic para abrir el tablero' : 'clic para cerrar'}`;
    el.append(b, p, s);
    el.dataset.creado = Date.now();
    el.onclick = () => { if (enlace) window.open(enlace, '_blank'); el.remove(); };
    box.prepend(el);
    while (box.children.length > 6) box.lastChild.remove();
  }
  function avisar(titulo, texto, enlace, tipo) {
    console.log('[CHIVATO]', titulo, '-', texto);
    try {
      GM_notification({ title: titulo, text: texto, silent: !!(audioCtx && audioCtx.state === 'running' && CFG.VOLUMEN > 0), timeout: CFG.CADUCIDAD_AVISO_MIN * 60000,
        onclick: () => { if (enlace) window.open(enlace, '_blank'); else window.focus(); } });
    } catch (e) {}
    banner(titulo, texto, enlace);
    alarmaSonora(tipo);
  }

  // ---------- Botones (solo en el tablero) ----------
  function botones() {
    if (!document.body) return;
    if (document.getElementById('chivato-botones')) return;
    const c = document.createElement('div');
    c.id = 'chivato-botones';
    c.style.cssText = 'position:fixed;bottom:10px;right:10px;z-index:2147483647;display:flex;gap:6px;';
    const mk = (txt, fn) => { const b = document.createElement('button'); b.textContent = txt; b.style.cssText = 'padding:6px 10px;border-radius:6px;border:0;background:#CC2E34;color:#fff;cursor:pointer;opacity:.8;font-size:12px;'; b.onclick = fn; c.appendChild(b); return b; };
    let n = 0;
    mk(`🔔 Probar sonido · v${VERSION}`, () => {
      const t = ['abandono', 'espera', 're'][n++ % 3];
      avisar('Prueba', `Sonido de: ${{ abandono: 'abandono', espera: 'llamada en espera', re: 'ningún RE activo' }[t]}.`, null, t);
    });
    const bsnd = mk('', activarAudio);
    pintarSonido = () => { const ok = audioCtx && audioCtx.state === 'running'; bsnd.textContent = ok ? '🔊 Sonido activo' : '🔇 Clic para activar sonido'; bsnd.style.background = ok ? '#2e7d32' : '#CC2E34'; };
    pintarSonido();
    const bs = mk('', () => { GM_setValue('silenciado', silenciadoHoy() ? '' : hoyISO()); pintar(); });
    const pintar = () => { bs.textContent = silenciadoHoy() ? '🔕 Silenciado hoy (reactivar)' : '🔕 Silenciar hoy'; };
    pintar();
    document.body.appendChild(c);
  }

  // Caducidad de los recuadros rojos
  cadaMs(15000, () => {
    const limite = Date.now() - CFG.CADUCIDAD_AVISO_MIN * 60000;
    document.querySelectorAll('#chivato-box > div').forEach(el => { if (Number(el.dataset.creado) < limite) el.remove(); });
  });

  // =====================================================================
  //  PESTAÑAS QUE NO SON EL TABLERO: avisar si no hay tablero abierto
  // =====================================================================
  if (!ES_TABLERO) {
    let ultLatido = 0, ultAviso = 0;
    const arranque = Date.now();
    if (canal) canal.onmessage = e => { if (e.data && e.data.tipo === 'latido') ultLatido = Date.now(); };
    cadaMs(5000, () => {
      if (!enHorario()) return;
      const ahora = Date.now();
      const sinTablero = (ahora - Math.max(ultLatido, arranque)) / 1000 > CFG.SEG_SIN_TABLERO_ALERTA;
      if (sinTablero && ahora - ultAviso >= CFG.REPETIR_SIN_TABLERO_MIN * 60000) {
        if (ES_LOGIN) avisar('Diabolocom sin sesión', 'Inicia sesión y abre el tablero de alertas.');
        else avisar('Tablero de alertas cerrado', 'No tienes abierto el wallboard 936. Haz clic para abrirlo.', CFG.WALLBOARD_URL);
        ultAviso = ahora;
      }
    });
    return;
  }

  // =====================================================================
  //  PESTAÑA DEL TABLERO
  // =====================================================================

  // Si hay varias pestañas del tablero en el mismo Chrome, solo avisa la más antigua
  const otrosTableros = {};
  const soyLider = () => Object.entries(otrosTableros).every(([id, t]) => Date.now() - t > 15000 || id > MI_ID);
  if (canal) canal.onmessage = e => { if (e.data && e.data.tipo === 'latido' && e.data.id !== MI_ID) otrosTableros[e.data.id] = Date.now(); };
  cadaMs(5000, () => canal && canal.postMessage({ tipo: 'latido', id: MI_ID }));

  // ---------- Lectura por texto ----------
  function widget(titulo) {
    const h = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')].find(e => norm(e.textContent) === norm(titulo));
    if (!h) return null;
    // Sube desde el título hasta el contenedor más grande que no incluya el título de otro widget
    const SEL = 'h1,h2,h3,h4,h5,h6,[role="heading"]';
    let c = h;
    while (c.parentElement && c.parentElement !== document.body && c.parentElement.querySelectorAll(SEL).length === 1) c = c.parentElement;
    return c;
  }
  const lineas = el => el.innerText.split('\n').map(s => s.trim()).filter(Boolean);
  const esHora = x => /^\d{1,2}:\d{2}(:\d{2})?$/.test(x);
  const aSeg = t => t.split(':').map(Number).reduce((a, n) => a * 60 + n, 0);

  function leerAbandono() {
    const w = widget('Aband, NDS y N llam entr'); if (!w) return null;
    const ls = lineas(w).slice(1);
    const pcts = ls.filter(l => /^\d+([.,]\d+)?\s*%$/.test(l)).map(l => parseFloat(l.replace(',', '.')));
    const nums = ls.filter(l => /^\d+$/.test(l)).map(Number);
    return pcts.length && nums.length ? { pct: pcts[0], llamadas: nums[0] } : null;
  }
  function leerEsperas() {
    const w = widget('Llamadas en espera'); if (!w) return null;
    const ls = lineas(w).slice(1), out = {};
    for (let i = 0; i < ls.length - 1; i++) if (esHora(ls[i + 1])) { out[ls[i]] = aSeg(ls[i + 1]); i++; }
    return out;
  }
  // Devuelve [{ nombre, estado }] de todos los que aparecen en "Agentes parados" (el widget está filtrado a los REs)
  function leerEstadosRE() {
    const w = widget('Agentes parados'); if (!w) return null;
    const ls = lineas(w).slice(1), out = [];
    ls.forEach((l, j) => {
      if (!esHora(l) || j < 2) return;
      const estado = ls[j - 1];
      let k = j - 2;
      if (ls[k] === '–' || ls[k] === '-') k--;
      if (k >= 0 && !esHora(estado)) out.push({ nombre: ls[k], estado: norm(estado) });
    });
    return out;
  }

  // ---------- Control de datos congelados ----------
  // Los contadores de tiempo de "Agentes parados" avanzan cada segundo. Si no cambian en 90 s,
  // el tablero no se está actualizando: no se avisa con datos viejos y se avisa de que está congelado.
  let firmaTiempos = '', ultCambioTiempos = Date.now();
  function tableroCongelado() {
    const w = widget('Agentes parados');
    const tiempos = w ? lineas(w).filter(esHora).join('|') : '';
    if (!tiempos) { ultCambioTiempos = Date.now(); return false; }   // sin REs en la lista no se puede comprobar
    if (tiempos !== firmaTiempos) { firmaTiempos = tiempos; ultCambioTiempos = Date.now(); return false; }
    return Date.now() - ultCambioTiempos > 90000;
  }

  // ---------- Lógica de alarmas ----------
  const S = { llamadasPrev: null, abandonoSobre: false, esperaAviso: {}, sinReDesde: null, sinReAviso: 0, ultOk: Date.now(), avisoSinDatos: false };

  let ultCiclo = Date.now();
  const INICIO = Date.now();
  function ciclo() {
    botones();
    const hueco = Date.now() - ultCiclo; ultCiclo = Date.now();
    if (hueco > 60000) {
      // Volvemos de una pausa (equipo bloqueado o escritorio remoto desconectado): solo se toma la foto actual, sin avisar de lo atrasado
      const ab0 = leerAbandono();
      if (ab0) { S.llamadasPrev = ab0.llamadas; S.abandonoSobre = ab0.pct >= CFG.UMBRAL_ABANDONO_PCT; }
      return;
    }
    const ab = leerAbandono(), esperas = leerEsperas(), estados = leerEstadosRE(), ahora = Date.now();

    if (!ab && !esperas && !estados) {
      if (!S.avisoSinDatos && enHorario() && (ahora - S.ultOk) / 1000 > CFG.SEG_SIN_DATOS_ALERTA) {
        avisar('Tablero sin datos', 'El wallboard 936 no muestra datos. Recarga la pestaña o revisa la sesión.');
        S.avisoSinDatos = true;
      }
      return;
    }
    S.ultOk = ahora; S.avisoSinDatos = false;

    if (tableroCongelado()) {
      if (enHorario() && ahora - (S.congeladoAviso || 0) >= 10 * 60000) {
        avisar('Tablero congelado', 'El wallboard 936 lleva más de 90 s sin actualizarse. Haz clic en su pestaña o recárgala (F5). Mientras tanto no se avisa.');
        S.congeladoAviso = ahora;
      }
      S.estabaCongelado = true;
      return;
    }
    S.congeladoAviso = 0;
    if (S.estabaCongelado) {
      // Acaba de descongelarse: se toma la foto actual sin avisar de lo acumulado
      S.estabaCongelado = false;
      if (ab) { S.llamadasPrev = ab.llamadas; S.abandonoSobre = ab.pct >= CFG.UMBRAL_ABANDONO_PCT; }
      return;
    }

    if (ahora - INICIO < CFG.SEG_ARRANQUE * 1000) {
      // El tablero aún está cargando: solo se toma la foto inicial
      if (ab) { S.llamadasPrev = ab.llamadas; S.abandonoSobre = ab.pct >= CFG.UMBRAL_ABANDONO_PCT; }
      return;
    }

    if (!enHorario() || !soyLider()) {
      S.abandonoSobre = ab ? ab.pct >= CFG.UMBRAL_ABANDONO_PCT : false;
      S.llamadasPrev = ab ? ab.llamadas : S.llamadasPrev;
      S.esperaAviso = {}; S.sinReDesde = null; S.sinReAviso = 0;
      return;
    }

    // % abandono: al cruzar el umbral y con cada llamada entrante nueva mientras siga >= umbral
    if (ab) {
      const sobre = ab.pct >= CFG.UMBRAL_ABANDONO_PCT;
      const nuevas = S.llamadasPrev !== null && ab.llamadas > S.llamadasPrev ? ab.llamadas - S.llamadasPrev : 0;
      if (sobre && (!S.abandonoSobre || nuevas > 0)) {
        const txt = !S.abandonoSobre
          ? `Se ha alcanzado el ${ab.pct}% de abandono (umbral ${CFG.UMBRAL_ABANDONO_PCT}%). Llamadas entrantes: ${ab.llamadas}.`
          : `Sigue en ${ab.pct}% tras ${nuevas === 1 ? 'una llamada nueva' : nuevas + ' llamadas nuevas'}. Llamadas entrantes: ${ab.llamadas}.`;
        avisar(`Abandono ${ab.pct}%`, txt, null, 'abandono');
      }
      S.abandonoSobre = sobre;
      S.llamadasPrev = ab.llamadas;
    }

    // Llamadas en espera
    if (esperas) for (const [ong, seg] of Object.entries(esperas)) {
      if (seg > CFG.UMBRAL_ESPERA_SEG) {
        const ult = S.esperaAviso[ong] || 0;
        if (!ult || (CFG.REPETIR_ESPERA_SEG > 0 && (ahora - ult) / 1000 >= CFG.REPETIR_ESPERA_SEG)) {
          avisar(`Llamada en espera · ${ong}`, `Hay una llamada esperando ${seg} s en ${ong}.`, null, 'espera');
          S.esperaAviso[ong] = ahora;
        }
      } else S.esperaAviso[ong] = 0;
    }

    // Ningún RE activo
    if (estados) {
      const hayActivo = estados.some(e => e.estado === norm(CFG.ESTADO_ACTIVO));
      if (!hayActivo) {
        if (!S.sinReDesde) S.sinReDesde = ahora;
        if (ahora - S.sinReDesde >= CFG.SEG_CONFIRMAR_SIN_RE * 1000 && ahora - S.sinReAviso >= CFG.REPETIR_SIN_RE_MIN * 60000) {
          const mins = Math.round((ahora - S.sinReDesde) / 60000);
          const detalle = estados.length ? estados.map(e => `${e.nombre.split(' ')[0]}: ${e.estado}`).join(' · ') : 'Ningún RE conectado.';
          avisar('Ningún RE activo', `${mins ? `Desde hace ${mins} min. ` : ''}${detalle}`, null, 're');
          S.sinReAviso = ahora;
        }
      } else { S.sinReDesde = null; S.sinReAviso = 0; }
    }
  }

  cadaMs(CFG.INTERVALO_LECTURA_MS, ciclo);
  // Diagnóstico en consola (F12): lo que el chivato está leyendo, cada minuto
  cadaMs(60000, () => console.log('[CHIVATO] lectura', JSON.stringify({ abandono: leerAbandono(), esperas: leerEsperas(), REs: leerEstadosRE(), horario: enHorario() })));
  console.log(`[CHIVATO] v${VERSION} activo en el wallboard 936`);
})();
