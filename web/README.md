# RondaMesa

La consola permite crear y retomar una mesa, compartir una invitación y avanzar o cerrar la sesión. Los jugadores pueden entrar y recuperar su conexión con su identidad de invitado. El anfitrión ingresa con Cognito mediante Authorization Code y PKCE. La consola renueva el acceso antes de los comandos y la reconexión, durante la vigencia del refresh token de la pestaña.

Desde la raíz, `npm run dev:web` sirve la consola y `npm run dev:api` ofrece la comprobación de salud local. El acceso del anfitrión y las conexiones en vivo requieren los servicios de un ambiente. La Lambda expone únicamente el dominio público de Cognito, el identificador del cliente y la URL WebSocket en `/runtime-config.json`.

`npm --prefix web run build` genera los estáticos en `web/dist/browser/` y el paquete de la Lambda SSR en `web/dist/lambda/`. El HTML se renderiza por petición. CloudFront enruta HTML y configuración a Lambda, estáticos a un bucket privado y `/api/*` a API Gateway.

Después de compilar, `npm --prefix web run smoke:ssr` comprueba el handler empaquetado. Para el recorrido móvil con respuestas ficticias, ejecutar `node web/lambda/browser-smoke.mjs` con Chromium de Playwright instalado o con `CHROMIUM_PATH` apuntando al ejecutable. El recorrido comprueba ingreso de invitado, permisos visibles, reintento y recuperación del estado tras desconexión.
