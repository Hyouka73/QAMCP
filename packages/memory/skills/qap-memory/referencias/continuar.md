# Continuar
Comprueba system y environment. Revisa prohibiciones y bloqueos antes de operar.
Usa resume con system, run_id y op_id solo si te corresponde continuar y ha caducado
el arrendamiento o su titular lo ha cedido. Respeta una sesión activa.
Conserva el token nuevo en privado. Lee summary, next e items del último checkpoint.
Un checkpoint nulo indica que aún no consta ningún paso confirmado.
Lee operaciones inciertas con qap_get. Verifica su efecto antes de repetir una acción.
Si no lo puedes determinar, deja la operación abierta y comunica el bloqueo.
Para cerrarla usa checkpoint con work_items que incluya id, rev actual, state hecha
o cancelada y reconciliation con la comprobación. Vuelve a leer si cambió rev.
Tras finish inicia otra corrida para el trabajo pendiente. Para ceder usa checkpoint
con release true. No reclames respaldos ajenos.
