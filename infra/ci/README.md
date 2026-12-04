# Roles de entrega de RondaMesa

El operador prepara un stack de IAM por ambiente con la identidad de AWS y la sesión de GitHub autorizadas para el repositorio. Se reutilizan el proveedor OIDC de GitHub y el bucket del stack regional `aws-sam-cli-managed-default`. Cada ambiente escribe artefactos bajo su propio prefijo. El bootstrap comprueba la política de rama del GitHub Environment y consulta el subject inmutable del repositorio en GitHub.

```sh
python -B -m unittest discover -s infra/ci
python tools/bootstrap-delivery.py testing          # mostrar plantilla IAM
python tools/bootstrap-delivery.py testing --apply  # instalar o reconciliar
```

1. Ejecutar el bootstrap para crear el límite de permisos y los roles del ambiente. Se configuran las variables de GitHub `AWS_REGION`, `AWS_CFN_ROLE_ARN`, `AWS_DEPLOY_ROLE_ARN` y `SAM_ARTIFACT_BUCKET`.
2. Para el primer despliegue, el operador crea el stack de aplicación correspondiente a la rama promovida. La política de CI incorpora los identificadores físicos que AWS asigna a los recursos.
3. Repetir el bootstrap al terminar el primer despliegue y después de que un operador incorpore o reemplace recursos. El script verifica el inventario del stack, instala la política de límite por ambiente en los roles de Lambda y actualiza el alcance de CloudFormation. Si un rol ya tiene otro límite, se detiene.
4. Las actualizaciones por GitHub Actions usan el rol OIDC con credenciales breves y delegan la actualización del stack en su rol CloudFormation. El operador conserva la gestión de la confianza, de los límites IAM y de las ampliaciones de infraestructura. El hosting, DNS y la variable de habilitación de entregas se administran en el procedimiento de promoción del producto.

La política de CloudFormation permite actualizar las funciones y las políticas inline de los roles de Lambda existentes. Los permisos de una Lambda son la intersección de su propia política y el límite de su ambiente. El proveedor de GitHub, el bucket compartido y los roles de otros productos quedan fuera de las modificaciones del bootstrap.

Si se incorpora un stack creado antes de declarar los límites IAM en SAM, adoptar primero los ocho límites en una actualización aislada. Usar la plantilla `Original` ya empaquetada y conservar los parámetros del stack. Revisar que las únicas modificaciones directas sean `PermissionsBoundary` en los ocho roles existentes y que las referencias a sus ARN conserven los recursos. Si los paquetes Lambda anteriores están en otro prefijo, el rol de CloudFormation necesita lectura temporal sobre esos objetos exactos para poder revertir. Retirar ese acceso cuando la plantilla activa utilice los paquetes del prefijo del ambiente.

Al actualizar el stage HTTP, API Gateway vuelve a configurar la entrega de logs. El rol de CloudFormation tiene los permisos regionales para crear, consultar, listar y actualizar esa entrega. Se verificaron al recuperar el stack de desarrollo.
