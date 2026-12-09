import { firefox, chromium } from 'playwright';
for (const [nombre, motor] of [['firefox', firefox], ['chromium', chromium]]) {
  const b = await motor.launch(); const p = await b.newPage();
  await p.goto('http://127.0.0.1:8798/index.html');
  await p.getByRole('button', { name: 'Abrir chat' }).click();
  const caja = p.getByLabel('Mensaje', { exact: true });
  for (let i = 1; i <= 3; i++) { await caja.fill('pregunta ' + i); await caja.press('Enter'); await p.waitForTimeout(2500); }
  const n = await p.evaluate(() => (document.querySelector('.chat-window')?.innerText.match(/RESPUESTA-DEL-AGENTE/g) || []).length);
  console.log(nombre.padEnd(9), 'respuestas visibles:', n, 'de 3');
  await b.close();
}
