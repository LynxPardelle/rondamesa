# RondaMesa

RondaMesa acompaña partidas presenciales en teléfonos. El anfitrión abre una sesión, comparte una invitación y coordina un orden de turnos visible para las personas de la mesa. La beta permite probar el recorrido completo sin registrar una tarjeta. El modelo comercial previsto cobra al anfitrión por funciones de sesión y continuidad. Los jugadores invitados entran gratis. La unidad de precio propuesta es el anfitrión con sesiones activas y capacidad acotada de invitados.

## Recorrido

1. El anfitrión inicia sesión y crea una mesa con un nombre y un orden de participantes.
2. Comparte una invitación limitada a esa sesión. Cada participante obtiene una identidad de invitado y un ticket breve de conexión.
3. El anfitrión confirma el siguiente turno. El servidor registra la versión y comunica el estado a los participantes.
4. Si un teléfono pierde conexión, la persona recupera el estado actual y continúa con su identidad y permisos vigentes.
5. El anfitrión cierra o conserva la mesa según el plazo de retención informado.

La primera oferta organiza sesiones y turnos. El contenido descriptivo de los participantes es propio del usuario. Las pruebas usan identidades inventadas. Las reglas, personajes, manuales e ilustraciones de terceros requieren su licencia y no forman parte del paquete inicial.

## Aceptación del primer flujo de negocio

| ID | Resultado comprobable |
| --- | --- |
| AC-01 | Un anfitrión autorizado controla su sesión y los invitados consultan únicamente la sesión a la que fueron admitidos. |
| AC-02 | Un ticket caducado o usado se rechaza al conectar. Dos conexiones simultáneas con el mismo ticket producen una sola admisión. |
| AC-03 | Avanzar al final del orden vuelve a su primer participante e incrementa la ronda. |
| AC-04 | Dos comandos sobre la misma versión producen un único avance persistido. El perdedor recibe el conflicto y solicita el estado actual. |
| AC-05 | Repetir un comando confirmado devuelve el recibo original. Reutilizar su clave con otro cuerpo produce un conflicto. |
| AC-06 | Tras una desconexión o un mensaje duplicado, el cliente representa la versión autoritativa y conserva el orden de la mesa. |
| AC-07 | El anfitrión puede cerrar una sesión y revocar nuevas conexiones. Los plazos de conservación aparecen en la interfaz antes de guardar una mesa. |

## Implementación

El anfitrión entra con Cognito. La sesión tiene nombre, orden, turno, ronda y versión. El avance y el cierre comprueban el acceso y confirman los cambios en DynamoDB. Cada invitación se canjea una vez y entrega un ticket breve para conectar un teléfono. El cliente usa una credencial de reconexión para obtener un nuevo ticket. La consola muestra los cambios de turno confirmados y permite recuperar el estado. El precio por anfitrión sigue siendo una hipótesis comercial. El piloto, la restauración y los cobros se evalúan por separado.

La invitación dura 15 minutos y admite un canje. La mesa acepta hasta 24 invitados activos. La identidad de invitado y su credencial de reconexión duran 24 horas. Cada conexión usa un ticket de 60 segundos. Al reconectar, el jugador obtiene un ticket nuevo y recupera la versión confirmada del turno.

## Uso de material previo

La propuesta toma la idea de anfitrión, jugador y sesión de los repositorios Game Master. Esta base usa código nuevo y reglas de coordinación independientes de cualquier sistema de juego.
