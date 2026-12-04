# Aceptación de RondaMesa en AWS testing

Los dos recorridos usan el stack `rondamesa-testing` de `us-east-1`. Se pueden ejecutar en paralelo desde la raíz después del despliegue. Se necesita Node 24, AWS CLI, las dependencias de `services/` y `web/`, y una identidad AWS del ambiente. Para el recorrido de ingreso también se necesitan Python con boto3 y Chromium. `CHROMIUM_PATH` puede indicar el ejecutable del navegador.

| Comando | Verificación |
| --- | --- |
| `node tools/aws-acceptance-api.mjs` | Dos usuarios ficticios entran por Cognito. Sólo el propietario consulta su mesa. Dos avances desde la misma versión producen un ganador y un conflicto. Repetir la clave devuelve el recibo original. |
| `node tools/aws-acceptance-pitr.mjs` | Crea una mesa ficticia, avanza al segundo participante y luego cierra la sesión. Restaura la tabla a un instante intermedio y compara la versión, el orden y el recibo. |

El primer recorrido comprueba también el canje concurrente de invitaciones, el uso único y la expiración del ticket, la publicación del turno en WebSocket y la reconexión. Antes de terminar comprueba los 90 días de retención declarados al cerrar la mesa y el rechazo de nuevos ingresos. El script usa identidades temporales con entrega de correo suprimida y elimina los usuarios y datos de la prueba al terminar.

El segundo espera hasta que DynamoDB confirme que el instante elegido está dentro de su ventana de recuperación. Lee únicamente el fixture en la copia, verifica la versión 1 abierta frente a la versión 2 cerrada en origen y elimina la tabla temporal `rondamesa-testing-restore-<uuid>` y los registros del fixture. Antes de borrar la copia, valida su nombre exacto y el ARN de su tabla de origen. El servicio factura la restauración y el almacenamiento temporal. [Restauración de DynamoDB](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/pointintimerecovery_restores.html)
