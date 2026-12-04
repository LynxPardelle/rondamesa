# Aceptación de RondaMesa en AWS testing

El 4 de diciembre de 2026 a las 00:52 UTC (3 de diciembre, hora de Ciudad de México), la prueba de API terminó correctamente en AWS. Dos anfitriones entraron con Cognito. La invitación y el ticket admitieron una sola solicitud cada uno. Los dos avances concurrentes devolvieron HTTP 409 y 200. El invitado recibió la versión 1 en una conexión WebSocket real y la recuperó al reconectar. La mesa cerró en versión 2 y rechazó nuevos ingresos. El script eliminó sus dos usuarios y una lectura consistente posterior encontró cero registros de la sesión ficticia. El navegador de prueba resolvió el nombre mediante DNS público mientras el resolvedor de Windows aún conservaba una respuesta negativa.

Los dos recorridos usan el stack `rondamesa-testing` de `us-east-1`. Se pueden ejecutar en paralelo desde la raíz después del despliegue. Se necesita Node 24, AWS CLI, las dependencias de `services/` y `web/`, y una identidad AWS del ambiente. Para el recorrido de ingreso también se necesitan Python con boto3 y Chromium. `CHROMIUM_PATH` puede indicar el ejecutable del navegador.

| Comando | Verificación |
| --- | --- |
| `node tools/aws-acceptance-api.mjs` | Dos usuarios ficticios entran por Cognito. Sólo el propietario consulta su mesa. Dos avances desde la misma versión producen un ganador y un conflicto. Repetir la clave devuelve el recibo original. |
| `node tools/aws-acceptance-pitr.mjs` | Crea una mesa ficticia, avanza al segundo participante y luego cierra la sesión. Restaura la tabla a un instante intermedio y compara la versión, el orden y el recibo. |

El primer recorrido comprueba también el canje concurrente de invitaciones, el uso único y la expiración del ticket, la publicación del turno en WebSocket y la reconexión. Antes de terminar comprueba los 90 días de retención declarados al cerrar la mesa y el rechazo de nuevos ingresos. El script usa identidades temporales con entrega de correo suprimida y elimina los usuarios y datos de la prueba al terminar.

El segundo espera hasta que DynamoDB confirme que el instante elegido está dentro de su ventana de recuperación. Lee únicamente el fixture en la copia, verifica la versión 1 abierta frente a la versión 2 cerrada en origen y elimina la tabla temporal `rondamesa-testing-restore-<uuid>` y los registros del fixture. Antes de borrar la copia, valida su nombre exacto y el ARN de su tabla de origen. El servicio factura la restauración y el almacenamiento temporal. [Restauración de DynamoDB](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/pointintimerecovery_restores.html)
