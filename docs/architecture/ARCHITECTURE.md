# Arquitectura de RondaMesa

CloudFront entrega las páginas desde una Lambda Angular SSR protegida por IAM y Origin Access Control. El navegador descarga los archivos estáticos de S3 privado vía CloudFront. Las peticiones a `/api/*` llegan al HTTP API bajo el mismo origen. API Gateway WebSocket lleva las versiones confirmadas a los teléfonos.

| Servicio | Responsabilidad | Contrato |
| --- | --- | --- |
| Web | Renderizar Angular y reconciliar las versiones en el navegador | HTTPS y OAuth con código y PKCE |
| Salud | Identificar producto y ambiente | GET /api/health |
| Sesiones | Crear, consultar y cerrar la mesa | JWT de acceso del anfitrión verificado por API Gateway |
| Turnos | Calcular y confirmar el avance | Versión esperada y clave de idempotencia |
| Admisión | Emitir y revocar invitaciones, admitir y reconectar invitados | Un canje por invitación y un uso por ticket |
| Conexiones | Vincular identidad a la conexión y recuperar el snapshot | Ticket al conectar y membresía vigente por comando |
| Difusión | Enviar estados a las conexiones de esa sesión | Evento confirmado en DynamoDB Streams |

Una tabla DynamoDB por ambiente conserva una única versión de cada mesa. La partición `SESSION#id` contiene estado, membresías, recibos y eventos. Los secretos de admisión se consultan por hash. Compartir la tabla permite comprobar el acceso y confirmar la versión, el recibo y el evento en una sola transacción. Las funciones tienen permisos y escalado separados y se distribuyen juntas en un stack SAM versionado.

Si dos avances parten de la misma versión, uno gana y el otro recibe un conflicto. Repetir el comando confirmado con su clave recupera el recibo original después de comprobar de nuevo el acceso. La difusión puede duplicarse o llegar tarde. El cliente descarta versiones antiguas y pide un snapshot cuando detecta un salto.

El ticket dura 60 segundos. El servidor comprueba la caducidad lógica antes de usar tickets y credenciales de reconexión. TTL limpia los ítems después. Cerrar la sesión impide nuevos ingresos. El estado cerrado se retiene 90 días y los recibos 24 horas. La tabla usa cifrado, capacidad bajo demanda y PITR. Borrar o reemplazar el stack conserva la tabla y producción añade protección de borrado.

[Diagrama](diagram.mmd) · [Plantilla SAM](../../infra/template.yaml) · [Plan y pruebas del piloto](../../plan/architecture-foundation-1.md)
