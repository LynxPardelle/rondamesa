# Verificación de RondaMesa

## Beta pública del 3 de diciembre de 2026

Los tres dominios HTTPS sirvieron HTML renderizado por Angular en Lambda, JavaScript y salud del ambiente. Las rutas protegidas rechazaron el acceso anónimo. La primera publicación en producción usó los archivos del [build de testing](https://github.com/LynxPardelle/rondamesa/actions/runs/47235280633). El [PR de producción](https://github.com/LynxPardelle/rondamesa/pull/6) conservó el mismo árbol de archivos.

En producción, dos contextos móviles independientes de Chromium completaron el recorrido con Cognito y WebSocket reales. El anfitrión entró, creó una mesa e invitó al jugador. Ambos vieron el turno y la segunda ronda. El jugador recuperó el estado al reconectar y perdió acceso al cerrar la mesa. Se verificó el formulario de alta y se usó una cuenta temporal para el acceso. La prueba eliminó la cuenta y la mesa ficticias. La concurrencia y la recuperación a un instante anterior se probaron por separado en [AWS testing](aceptacion-testing.md).

## Verificación local previa a la publicación

En Windows con Node.js 24, pasaron las 19 pruebas del backend y las herramientas con DynamoDB Local 3.3.0 en loopback. Ninguna se omitió. Se comprobó un ganador entre dos avances concurrentes, el recibo original en una repetición autorizada, un solo consumo por invitación y ticket, la recuperación de un invitado y el cierre de la mesa. Un cambio transaccional produjo un evento de DynamoDB Streams Local. El destino que representa la conexión del jugador fue sustituido por una captura local.

El frontend produjo los paquetes de navegador y Lambda. La invocación local del handler devolvió HTML de Angular renderizado. Dos contextos móviles de Chromium comprobaron creación, invitación, reintento y reconexión con identidades y respuestas de prueba. Se validó la plantilla integrada con cfn-lint en us-east-1.

## Preparación original con el nombre Mesa de Rol

Fecha: 2026-11-19.

- 11 pruebas Node de dominio, health, mapeo de ambientes y recorrido HTTP local aprobadas.
- 3 pruebas Angular de carga, fallo/reintento y respuesta inválida aprobadas.
- Build Angular production aprobado. Development y testing definidos por separado.
- Plantilla SAM validada con cfn-lint 1.60.1 sin hallazgos.
- Mapeo development/development, testing/testing y production/main comprobado; stacks separados.
- Dependencias web de producción: auditoría sin hallazgos; los cinco lockfiles resuelven el mismo conjunto de dependencias.
- Código nuevo; sin copiar datos, contenido ni marcas de los repositorios de origen.

GitHub tiene tres rulesets activos sin bypass; testing y main requieren PR, zoo/ci y su check de origen de GitHub Actions (app 15368). Los tres GitHub Environments están restringidos a sus ramas exactas. El despliegue AWS está desactivado. Identidad, persistencia de negocio, alojamiento web y el primer piloto siguen en el plan. Las pruebas puras no acreditan autorización ni transacciones distribuidas.

## Configuración remota confirmada

- integrity: https://github.com/LynxPardelle/mesa-de-rol/rules/27667668
- testing: https://github.com/LynxPardelle/mesa-de-rol/rules/27667670
- production: https://github.com/LynxPardelle/mesa-de-rol/rules/27667673

ENABLE_AWS_DEPLOY=false comprobado como variable del repositorio. Las promociones se registran en el historial de pull requests y sus checks; los merge commits conservan el origen development → testing → main.

## CI ejecutado en GitHub

La ejecución manual https://github.com/LynxPardelle/mesa-de-rol/actions/runs/44595293730 terminó success sobre 63f6e4011896e54ac21f5ad5dd9e8773d01be790. Incluye pruebas Node y Angular, lint SAM y build de producción. No desplegó AWS. Los cambios posteriores son documentación y referencia de configuración.

## Comprobación inicial de bloqueo

Se intentó actualizar development directamente a testing y main mediante la API Git refs. GitHub rechazó ambos intentos con HTTP 422 y Repository rule violations; no cambiaron los carriles protegidos.

El PR de diagnóstico https://github.com/LynxPardelle/mesa-de-rol/pull/1 fue creado para observar el rechazo development → main. En la preparación inicial no apareció la ejecución; la comprobación posterior sí obtuvo el failure nativo registrado abajo. Se cerró sin fusionar. El estado inicial de disparos pendientes se reemplaza con la recuperación registrada más abajo. Las reglas permanecen activas.

Se configuraron dos políticas explícitas de Actions: promocion.yml sólo permite pull_request_target; ci.yml sólo push, pull_request y workflow_dispatch. Esas políticas y los IDs de rulesets están en .github/settings-reference.json. No se redujeron los checks ni se habilitó bypass.

Ver [diagnóstico de eventos](ACTIONS-EVENTOS.md) para reproducir y presentar evidencia a soporte. La cuenta API está autenticada. La verificación posterior utiliza eventos automáticos genuinos de GitHub, con evidencia por ejecución.

## Recuperación automática verificada

CI por push: https://github.com/LynxPardelle/mesa-de-rol/actions/runs/44615666729 — success. Gate negativo de procedencia: https://github.com/LynxPardelle/mesa-de-rol/actions/runs/44615866075 — failure esperado, PR BLOCKED y cerrado sin merge. Se eliminó la sonda temporal; permanecen los workflows de producto, las reglas, la app15368 y cero bypass. Ver [prueba estructurada](actions-proof.json) y [procedimiento de promoción](promocion.md). Las promociones válidas y sus merge SHA se conservan en el historial de PR de GitHub.
