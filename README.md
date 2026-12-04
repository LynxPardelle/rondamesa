# RondaMesa

RondaMesa permite a un anfitrión preparar el orden de la partida, invitar a sus jugadores y confirmar el siguiente turno desde el teléfono. Cada móvil recupera el estado de su mesa al reconectar.

La beta está preparada para [rondamesa.lynxpardelle.com](https://rondamesa.lynxpardelle.com/). Para jugar, entra como anfitrión, indica el nombre de la mesa y escribe un participante por línea. Crea una invitación por jugador y conserva la clave de la mesa para retomarla desde otro teléfono. CloudFront sirve las páginas desde una Lambda Angular SSR y el JavaScript y los estilos desde S3 privado. Las operaciones de sesión, turnos, admisión y tiempo real se ejecutan en Lambdas separadas bajo API Gateway. Cada ambiente tiene su stack y su tabla de DynamoDB.

- [Producto y aceptación](docs/PRODUCTO.md)
- [Arquitectura de los microservicios](docs/architecture/ARCHITECTURE.md)
- [Plan y pruebas de aceptación pendientes](plan/architecture-foundation-1.md)
- [Desarrollo local](docs/BASE-LOCAL.md)
- [Promoción y dominios](docs/promocion.md)
- [Verificación](docs/VERIFICACION.md)
