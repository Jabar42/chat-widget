import { firefox, chromium } from 'playwright';
const S = process.argv[2];
const fakeVV = () => {
  const t = new EventTarget(); let h = innerHeight, top = 0;
  Object.defineProperties(t, { height: { get: () => h }, width: { get: () => innerWidth }, offsetTop: { get: () => top }, offsetLeft: { get: () => 0 }, scale: { get: () => 1 } });
  t.__teclado = (alto) => { h = innerHeight - alto; t.dispatchEvent(new Event('resize')); };
  Object.defineProperty(window, 'visualViewport', { get: () => t, configurable: true });
};
for (const [n, motor] of [['firefox', firefox], ['chromium', chromium]]) {
  const b = await motor.launch(); const p = await b.newPage({ viewport: { width: 393, height: 851 }, hasTouch: true });
  await p.addInitScript(fakeVV);
  await p.goto('http://127.0.0.1:8798/index2.html');
  await p.getByRole('button', { name: 'Abrir chat' }).click(); await p.waitForTimeout(700);
  const caja = p.getByLabel('Mensaje', { exact: true });
  await caja.focus();
  await p.evaluate(() => window.visualViewport.__teclado(371)); await p.waitForTimeout(300);
  const k = await p.evaluate(() => { const w = document.querySelector('.chat-window').getBoundingClientRect(); const i = document.querySelector('[aria-label="Mensaje"]').getBoundingClientRect(); return { panelBottom: Math.round(w.bottom), inputBottom: Math.round(i.bottom), visible: window.visualViewport.height, font: getComputedStyle(document.querySelector('[aria-label="Mensaje"]')).fontSize, expand: !!document.querySelector('.chat-expand-btn') && getComputedStyle(document.querySelector('.chat-expand-btn')).display }; });
  await p.screenshot({ path: `${S}/ux-${n}-1-teclado.png` });
  await caja.fill('¿Qué pasadías tienen?'); await caja.press('Enter');
  await p.waitForTimeout(800);
  const w1 = await p.evaluate(() => ({ dots: !!document.querySelector('.typing-indicator'), inputEnabled: !document.querySelector('[aria-label="Mensaje"]').disabled, foco: document.activeElement?.getAttribute('aria-label') }));
  await p.screenshot({ path: `${S}/ux-${n}-2-esperando.png` });
  await p.waitForTimeout(4500);
  const r = await p.evaluate(() => { const l = document.querySelector('[data-chat-messages]'); const m = [...document.querySelectorAll('[data-chat-msg]')].pop(); const a = m?.querySelector('a'); return { inicioVisible: m ? m.offsetTop >= l.scrollTop - 2 && m.offsetTop < l.scrollTop + l.clientHeight : null, enlace: a && [a.textContent, a.href], bienvenida: /Bienvenida/.test(l.innerText) }; });
  await p.screenshot({ path: `${S}/ux-${n}-3-respuesta.png` });
  await p.evaluate(() => window.visualViewport.__teclado(0)); await p.waitForTimeout(300);
  const sin = await p.evaluate(() => Math.round(document.querySelector('.chat-window').getBoundingClientRect().height));
  console.log(n.padEnd(8), JSON.stringify({ teclado: k, esperando: w1, respuesta: r, alturaSinTeclado: sin }));
  await b.close();
}
