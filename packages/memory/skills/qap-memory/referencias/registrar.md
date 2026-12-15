# Registrar
Usa system, run_id, lease_token y un UUID v4 privado como op_id en cada escritura.
Para start y resume basta op_id con los datos de la operación. No publiques esos UUID.
Reutiliza op_id solo para repetir exactamente la carga tras un fallo.
Para preview solo envía system, target y op preview. Si aportas la corrida y su token,
distingue el impacto total del alcance propio. Para aplicar comprueba la vigencia.
En work_items usa type y text al crear. entity opcional acota el pendiente a una rama.
En items usa kind. Registra primero parent y luego las entidades hijas.
Claves estables y tipos
- module:… (módulo), component:… (componente), route:/… (ruta)
- screen:… (pantalla), api:METHOD /… (api), role:… (rol)
Todas admiten existe y nota. Usa nota para datos multivalor sin detección de conflicto.
- módulo admite ruta y requiere_rol. rol admite navega_a.
- componente admite estado_tras y validación.
- ruta admite ruta, requiere_rol, navega_a y llama_a.
- api admite ruta, requiere_rol, campos, validación, estado_tras y mensaje_error.
- pantalla admite las propiedades de ruta y api.
Usa valor breve, body de hasta 400 caracteres y locator que permita repetir la observación.
scope admite rol, tenant y configuración. * significa cualquiera. Usa desconocido si no consta.
depends_on enumera identificadores de afirmaciones activas indispensables de ese entorno.
Incluye efecto en estrategia y comunica el resultado mediante strategy_outcome.
Tres ejemplos de items para qap_remember
```json
[{"kind":"entity","key":"screen:lista","type":"pantalla","name":"Lista"},{"kind":"claim","entity":"screen:lista","origin":"observación","property":"existe","value":true,"locator":"barra superior"}]
```
```json
[{"kind":"claim","entity":"screen:lista","origin":"texto_del_sistema","property":"nota","value":"Solo lectura","scope":{"rol":"visor"},"locator":"pie"}]
```
```json
[{"kind":"confirm","claim_ids":["c_ID_OBSERVADO"],"locator":"barra superior"}]
```
