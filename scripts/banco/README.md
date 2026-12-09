# Banco: token y done en el mismo paquete

Reproduce la entrega de Opsroom chatweb, que manda `token` y `done` juntos. Hasta 0.5.2, en Firefox
la respuesta llegaba pero no se mostraba (0 de 3); Chrome sí (3 de 3). Desde 0.5.3, 3 de 3 en ambos.

```bash
npm run build
npx esbuild scripts/banco/app.jsx --bundle --outfile=scripts/banco/app.js \
  --alias:WIDGET=./dist/ChatWidget.mjs --define:process.env.NODE_ENV='"production"'
node scripts/banco/servidor.cjs <carpeta con node_modules/ws> &   # ws en 127.0.0.1:8799
(cd scripts/banco && python3 -m http.server 8798 --bind 127.0.0.1) &
node scripts/banco/probar.mjs    # requiere playwright con firefox y chromium
```
