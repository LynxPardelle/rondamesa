---
goal: Entregar RondaMesa con microservicios AWS y Angular SSR en Lambda
version: '2.0'
date_created: 2026-11-19
last_updated: 2026-12-03
owner: ZooBeriah Systems
status: 'In progress'
tags: [architecture, serverless, product]
---

# Introduction

![Estado en curso](https://img.shields.io/badge/status-in_progress-yellow)

La beta pública se encuentra en [rondamesa.lynxpardelle.com](https://rondamesa.lynxpardelle.com/). Una Lambda propia renderiza Angular. CloudFront enruta el HTML al frontend, los archivos estáticos a S3 privado y /api/* al HTTP API. Sesiones, Turnos, Admisión y Tiempo real se implementan con Lambdas separadas y DynamoDB por ambiente. El recorrido comercial está descrito en [docs/PRODUCTO.md](../docs/PRODUCTO.md).

## 1. Requirements & Constraints

- **REQ-001** Exponer salud mediante `GET /api/health` e identificar producto y ambiente.
- **REQ-002** Probar turno, ronda, versión e idempotencia de un avance.
- **SEC-001** Verificar identidad, pertenencia y permiso por recurso antes de habilitar rutas de negocio.
- **CON-001** Promover `development → testing → main` a los ambientes `development`, `testing` y `production`.
- **CON-002** Mantener cuenta, ARN y secretos fuera de los archivos de ambientes.
- **PAT-001** Persistir mutaciones con control de versión y recibo idempotente.
- **REQ-003** Identificar retención, restauración y costes de los recursos conservados.

## 2. Implementation Steps

### Implementation Phase 1

- **GOAL-001** Completar el arranque local, la regla pura y la plantilla validada.

| Task | Description | Completed | Date |
| --- | --- | --- | --- |
| TASK-001 | Implementar `services/domain/turn.mjs` y pruebas con fixtures ficticios. Comprobar los límites de fecha o versión correspondientes. | Sí | 2026-11-19 |
| TASK-002 | Definir SAM en `infra/template.yaml`, ambientes en `infra/environments.json` y configuración separada en `infra/samconfig.toml`. Validar con cfn-lint en us-east-1. | Sí | 2026-11-19 |
| TASK-003 | Documentar producto, arquitectura, retención, diagrama y ADR en `docs/`. | Sí | 2026-11-19 |
| TASK-004 | Integrar salud, comandos locales, consola Angular y comprobaciones de configuración. Ejecutar `npm test`, `npm run check:config`, `npm run test:web` y `npm run build:web`. | Sí | 2026-11-19 |

### Implementation Phase 2

- **GOAL-002** Incorporar identidad y la primera porción de negocio. Depende de la fase 1.

| Task | Description | Completed | Date |
| --- | --- | --- | --- |
| TASK-005 | Añadir identidad de anfitrión con Cognito y crear una sesión mediante una ruta protegida en `services/sessions/`. Comprobar que otra identidad carece de acceso a esa mesa. | Comprobado con Cognito y dos anfitriones en AWS testing | 2026-12-03 |
| TASK-006 | Implementar transacción de avance y recibo en `services/turns/`. Ejecutar dos comandos simultáneos sobre la misma versión en testing y verificar un ganador. | Comprobado en AWS testing: un avance y un conflicto | 2026-12-03 |
| TASK-007 | Crear y canjear invitaciones limitadas y tickets de un uso en `services/join/`. Verificar caducidad lógica y dos canjes simultáneos con un único ganador. | Comprobado en AWS testing: un solo canje y un solo consumo del ticket | 2026-12-03 |

### Implementation Phase 3

- **GOAL-003** Completar el flujo piloto y demostrar recuperación. Depende de la fase 2.

| Task | Description | Completed | Date |
| --- | --- | --- | --- |
| TASK-008 | Añadir WebSocket y handlers de conexión, comando y desconexión en `infra/template.yaml` y `services/socket/`. Autorizar conexión y volver a validar la membresía por comando. | Comprobado con conexiones WebSocket en AWS testing | 2026-12-03 |
| TASK-009 | Implementar difusión posterior al commit y recuperación por versión en `services/socket/` y la consola. Probar duplicados, salto de eventos y desconexión después del commit. | Difusión y recuperación comprobadas con navegadores en AWS testing | 2026-12-03 |
| TASK-010 | Completar AC-01 a AC-07 con un anfitrión y varios móviles. Verificar cierre, retención y restauración de la sesión en testing, junto con límites de uso y el recorrido comercial del anfitrión. | Recorrido técnico, concurrencia y restauración PITR probados en AWS testing. Pendiente el piloto con usuarios y validación comercial. | 2026-12-03 |

### Entrega del frontend y aceptación

| Tarea | Resultado esperado | Estado al 2026-12-03 |
| --- | --- | --- |
| TASK-011 | Renderizar Angular por petición en Lambda, hidratar la página y servir assets privados mediante CloudFront OAC. | Renderizado, hidratación y archivos verificados en testing y producción. |
| TASK-012 | Entregar por CI los artefactos del mismo commit, definir alias HTTPS por ambiente y verificar SSR, assets, salud y rechazo anónimo. | Los tres dominios superaron la prueba HTTPS. La primera publicación usó el artefacto de CI y un operador creó los stacks. Las actualizaciones por OIDC quedan registradas en el historial de Actions de cada rama. |
| TASK-013 | Realizar el piloto con anfitrión y varios jugadores, medir el uso y validar la disposición a pagar. | Pendiente de piloto. |

La [aceptación en AWS testing](../docs/aceptacion-testing.md) incluye dos anfitriones, un jugador, colisiones de comandos y tickets, cierre y restauración. Se comprobó el turno restaurado y el recibo original. TASK-013 recoge la validación con una mesa real de clientes.

## 3. Alternatives

- **ALT-001** Usar un servidor de proceso permanente y una base relacional. Ofrece consultas flexibles y requiere operar y escalar ese proceso.
- **ALT-002** Construir todas las funciones antes de probar un piloto. Vincula la validación comercial a un alcance de mayor tamaño.
- **ALT-003** Orquestar cada comando con Step Functions. Su aportación se evaluará cuando exista una espera, compensación o proceso prolongado.

## 4. Dependencies

- **DEP-001** Node.js 24 para servicios y herramientas y Angular 22.3 con NgRx SignalStore 22.0.1 para la consola.
- **DEP-002** AWS SAM y una identidad AWS seleccionada para comprobar un cambio remoto por ambiente.
- **DEP-003** Cognito y roles de aplicación al incorporar rutas de negocio. Los fixtures del piloto siguen siendo ficticios hasta verificar el aislamiento.

## 5. Files

- **FILE-001** `infra/template.yaml` define la salud y los datos reservados por stack.
- **FILE-002** `services/domain/turn.mjs` calcula el comportamiento de dominio.
- **FILE-003** `docs/architecture/ARCHITECTURE.md` fija fronteras, transacciones, costes y recuperación.
- **FILE-004** `web/` y `services/health/` implementan la superficie de arranque.

## 6. Testing

- **TEST-001** Ejecutar `node --test services/domain/*.test.mjs` con los casos límite reales de la regla.
- **TEST-002** Ejecutar pruebas de salud y de la consola y validar el esquema de ambientes y SAM.
- **TEST-003** Añadir pruebas de permisos entre organizaciones o sesiones, conflictos de versión y repetición de solicitudes antes de publicar la ruta correspondiente.
- **TEST-004** Probar restauración de un fixture en testing y verificar el reporte de recuperación antes del piloto.

## 7. Risks & Assumptions

- **RISK-001** Un ticket o recibo que sigue físicamente en DynamoDB después de vencer debe rechazarse o tratarse como expirado mediante la fecha del servidor.
- **RISK-002** Los recursos con retención, el PITR y los logs generan costes mientras existen.
- **ASSUMPTION-001** La primera versión comercial opera con un comprador y un grupo piloto de alcance definido. El modelo de precio se validará con ese comprador.

## 8. Related Specifications / Further Reading

- [Producto y aceptación](../docs/PRODUCTO.md)
- [Arquitectura](../docs/architecture/ARCHITECTURE.md)
- [ADR 0001](../docs/architecture/adr/0001-fundacion-serverless.md)
- [AWS SAM](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/what-is-sam.html)
