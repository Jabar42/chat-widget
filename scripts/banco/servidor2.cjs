const { WebSocketServer } = require(process.argv[2] + '/node_modules/ws');
const LARGA = '¡Hola! Estos son nuestros pasadías:\n\n- Básico (5 h): $35.000 COP. Recorrido y almuerzo. https://varsana.com/pasadias/pasadia-basico\n- Inbound (8 h): $120.000 COP. https://varsana.com/pasadias/pasadia-inbound\n- Viaje del Alma (8 h): $200.000 COP. https://varsana.com/pasadias/pasadia-viaje-del-alma\n- Relax (8 h): $270.000 COP. https://varsana.com/pasadias/pasadia-relax\n- Constelacional (8 h): $330.000 COP. https://varsana.com/pasadias/pasadia-constelacional\n- Detox (8 h): $350.000 COP. https://varsana.com/pasadias/pasadia-detox\n\nPuedes reservar en línea en la página de cada pasadía. ¿Cuál te interesa?';
new WebSocketServer({ port: 8799 }).on('connection', (ws) => ws.on('message', (d) => {
  const m = JSON.parse(String(d)); if (m.type !== 'message') return;
  ws.send(JSON.stringify({ type: 'session', sessionId: m.sessionId, token: 'x'.repeat(32) }));
  ws.send(JSON.stringify({ type: 'done' }));
  setTimeout(() => ws.send(JSON.stringify({ type: 'status', status: 'typing' })), 2500);
  setTimeout(() => { ws._socket.cork(); ws.send(JSON.stringify({ type: 'token', text: LARGA })); ws.send(JSON.stringify({ type: 'done', messageId: 'cw_' + Date.now() })); process.nextTick(() => ws._socket.uncork()); }, 4000);
}));
console.log('listo');
