// Servidor falso con el orden y empaquetado de Opsroom chatweb: token y done en el MISMO write.
const { WebSocketServer } = require(process.argv[2] + '/node_modules/ws');
const wss = new WebSocketServer({ port: 8799 });
wss.on('connection', (ws) => {
  ws.on('message', (d) => {
    const m = JSON.parse(String(d));
    if (m.type !== 'message') return;
    ws.send(JSON.stringify({ type: 'session', sessionId: m.sessionId, token: 'x'.repeat(32) }));
    ws.send(JSON.stringify({ type: 'done' }));
    setTimeout(() => ws.send(JSON.stringify({ type: 'status', status: 'typing' })), 300);
    setTimeout(() => {
      // un solo frame de red con los dos mensajes, como llegan desde Opsroom por el túnel
      ws._socket.cork();
      ws.send(JSON.stringify({ type: 'token', text: 'RESPUESTA-DEL-AGENTE' }));
      ws.send(JSON.stringify({ type: 'done', messageId: 'cw_1' }));
      process.nextTick(() => ws._socket.uncork());
    }, 900);
  });
});
console.log('listo');
