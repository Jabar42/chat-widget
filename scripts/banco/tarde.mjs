import { firefox, chromium } from 'playwright';
import { spawn } from 'node:child_process';
const V = process.argv[2];
for (const [n, motor] of [['firefox', firefox], ['chromium', chromium]]) {
  const b = await motor.launch(); const p = await b.newPage({ viewport: { width: 393, height: 851 } });
  await p.goto('http://127.0.0.1:8798/index2.html');
  await p.getByRole('button', { name: 'Abrir chat' }).click();
  const caja = p.getByLabel('Mensaje', { exact: true });
  await caja.fill('mensaje sin conexión'); await caja.press('Enter');          // el servidor aún no existe
  await p.waitForTimeout(500);
  const antes = await p.evaluate(() => document.querySelector('.chat-window').innerText.includes('mensaje sin conexión'));
  const srv = spawn('node', ['servidor2.cjs', V], { stdio: 'ignore' });     // llega 4 s tarde
  await p.waitForTimeout(3500);
  await p.waitForFunction(() => document.querySelectorAll('[data-chat-msg]').length > 0, null, { timeout: 20000 }).catch(() => {});
  const r = await p.evaluate(() => ({ respuesta: document.querySelectorAll('[data-chat-msg]').length }));
  console.log(n.padEnd(8), 'burbuja visible al enviar sin conexión:', antes, '| respuesta recibida:', r.respuesta > 0);
  srv.kill(); await b.close(); await new Promise((r) => setTimeout(r, 500));
}
