# Ambientes y promoción

| Ambiente GitHub | Rama exacta | Stack |
| --- | --- | --- |
| development | development | rondamesa-development |
| testing | testing | rondamesa-testing |
| production | main | rondamesa-production |

El cambio entra en development. Se promueve por PR development → testing → main usando merge commits. Testing y main requieren zoo/ci y zoo/promotion/testing o zoo/promotion/production. Los tres carriles bloquean borrado y force push; no hay bypass configurado.

El control de origen usa pull_request_target de metadatos exclusivamente, sin checkout ni ejecución del código del PR. Comprueba la rama de origen y el ID del mismo repositorio. CI usa pull_request con permisos de lectura y no obtiene credenciales AWS.

Se conserva el modelo de cero aprobaciones obligatorias de la primera ronda para que un propietario individual pueda promover. Estas reglas exigen PR, origen y pruebas; no acreditan revisión humana independiente. El administrador puede modificar las reglas. development admite integración directa y PR desde feature.

## Entrega a AWS

El interruptor del repositorio `ENABLE_AWS_DEPLOY=true` habilita entregas después de CI. El rol de GitHub usa OIDC con audiencia STS y el sujeto inmutable del repositorio y ambiente. Sólo puede delegar en el rol de CloudFormation de ese ambiente. El primer stack se crea como operador y después se incorporan sus identificadores físicos a la política de actualizaciones. Cada rol Lambda tiene un límite de permisos del ambiente. Ver [preparación y reconciliación de IAM](../infra/ci/README.md).

Además de las variables de región, certificado y zona, cada Environment define `AWS_DEPLOY_ROLE_ARN`, `AWS_CFN_ROLE_ARN` y `SAM_ARTIFACT_BUCKET`. Los paquetes de cada ambiente se guardan en el prefijo `rondamesa/<ambiente>/`.

La entrega recupera el artefacto Angular del mismo commit y actualiza funciones, CloudFront y assets privados. Cada GitHub Environment configura AWS_REGION=us-east-1, AWS_DEPLOY_ROLE_ARN, WEB_HOSTED_ZONE_ID y WEB_CERTIFICATE_ARN. El certificado debe cubrir el host indicado en infra/environments.json. Los hosts son development-rondamesa.lynxpardelle.com, testing-rondamesa.lynxpardelle.com y rondamesa.lynxpardelle.com. SAM administra sus registros A y AAAA. La comprobación final exige HTML de Angular renderizado en servidor, JavaScript, salud del ambiente y rechazo de creación de sesión sin identidad.

## Verificación y reversión

Revisar Settings → Rules → Rulesets y Settings → Environments antes de promover. La evidencia de esta preparación se guarda en docs/VERIFICACION.md. Para revertir: commit de revert en development y promoción por testing y main, sin borrar ni reescribir los carriles. Tablas y buckets tienen retención; revertir código no revierte datos.

[Rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) · [OIDC en AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)

## Estado de la preparación

Las reglas remotas y los ambientes están activos. CI automático por push pasó y el gate negativo de procedencia se verificó con un evento pull_request_target. Ver [verificación](VERIFICACION.md) y [eventos de Actions](ACTIONS-EVENTOS.md). La cadena válida se comprueba mediante PR y checks obligatorios, conservando los resultados en el historial de GitHub.

## Checks que habilitan un PR

Las promociones requieren resultados de eventos genuinos push/pull_request/pull_request_target del commit correspondiente. Una ejecución workflow_dispatch permite revisar CI, pero no sustituye un check obligatorio de PR. Ante un evento pendiente, conservar las reglas y verificar la asociación del check con la revisión actual antes de fusionar.

[Evaluación de checks obligatorios](https://docs.github.com/en/pull-requests/how-tos/merge-and-close-pull-requests/troubleshooting-required-status-checks#checks-from-some-workflow-jobs-are-not-evaluated).
