# Desarrollo de RondaMesa

Usar Node.js 24.15 o posterior dentro de la rama 24. Desde la raíz, instalar con `npm --prefix services ci` y `npm --prefix web ci`. Ejecutar `npm test`, `npm run check:config`, `npm run test:web` y `npm run build:web`. Validar con `cfn-lint -r us-east-1 -t infra/template.yaml`.

Para probar transacciones concurrentes, iniciar DynamoDB Local en loopback y definir `DYNAMODB_ENDPOINT=http://127.0.0.1:8000` antes de `npm test`. CI proporciona ese servicio. Las pruebas crean tablas temporales con datos ficticios.

Para editar Angular, abrir dos terminales y ejecutar `npm run dev:api` y `npm run dev:web`. El proxy en el puerto 4200 dirige la salud a 127.0.0.1:4201. El servidor local de salud sólo implementa ese endpoint. Para usar autenticación y sesiones desde un navegador se necesita la configuración de Cognito, HTTP y WebSocket del mismo ambiente. Ver [promoción](promocion.md).
