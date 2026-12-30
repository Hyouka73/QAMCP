/**
 * Words that a business screen uses to talk about itself. None of them may be the name or the surname of a person, so
 * "mora", "moral" (morales), "campos", "mercado", "abril" or "plaza" are left out on purpose. Written without accents and in singular.
 */
const SCREEN = new Set((
  // Links between words.
  'a al con de del e el en entre la las lo los no o para por segun sin sobre su sus u un una y ya and by for from in new of on or the to with ' +
  // Actions.
  'abrir aceptar activar actualizar administrar agregar anterior aplicar aprobar asignar ayuda borrar buscar cambiar cancelar capturar cargar cerrar ' +
  'configurar confirmar consultar continuar copiar crear descargar desactivar deshacer detener editar eliminar entrar enviar exportar filtrar generar ' +
  'guardar imprimir importar iniciar ingresar limpiar listar modificar mostrar notificar ocultar ordenar pagar procesar quitar reactivar rechazar ' +
  'recargar regresar registrar reiniciar reintentar restablecer revisar salir seleccionar siguiente solicitar subir validar ver verificar volver ' +
  'add apply back cancel close continue copy create delete download edit export filter import list login logout next open previous print refresh ' +
  'remove reset save search select send show sign submit update upload view ' +
  // Parts of a screen.
  'acceso accion administracion agenda ajuste alerta analisis archivo area articulo avance aviso bandeja bienvenido busqueda calendario captura ' +
  'carga cargando catalogo categoria centro clave codigo columna comentario concepto configuracion consulta contenido contrasena control correo ' +
  'dato descripcion detalle dia direccion documento elemento error estadistica estado estatus evento expediente fecha ficha filtro fin firma folio ' +
  'formato formulario fila grafica grupo historial historico hoja hora idioma imagen indicador indice informacion informe inicio lista listado mapa ' +
  'marca mensaje menu mes modulo motivo nombre nota notificacion novedad numero observacion opcion operacion orden pagina panel pantalla parametro ' +
  'pendiente perfil periodo permiso plantilla prioridad proceso programa proyecto prueba pregunta referencia registro reporte requisito respuesta ' +
  'resultado resumen rol seccion seguridad semana sesion sistema soporte subtotal tabla tablero tarea telefono tiempo tipo titulo total usuario ' +
  'valor ventana version vista ano hoy ayer desde hasta ' +
  'account action address amount calendar category chart code comment company content customer dashboard data date description detail document email ' +
  'end file help history home image information invoice item language loan log menu message module month name note notification option order page ' +
  'password payment phone product profile record report result role section session setting start status summary support system table task time ' +
  'title total type user username value week year ' +
  // Business.
  'abono acreditado acreedor activo actividad adeudo agencia agente almacen amortizacion anticipo apellido aprobacion aprobado aplicacion asesor ' +
  'alta baja buro asignacion atraso autorizacion autorizado aval balance banco beneficiario bloqueo caja cancelacion cancelado capital cargo cartera cedula cesion ' +
  'ciudad civil clasificacion cliente cobranza cobro cobrar colonia comision compra comprobante conciliacion condicion contabilidad contable contacto ' +
  'contrato convenio corte costo cotizacion credito cuenta cumplimiento cuota curp clabe deposito desembolso descuento devolucion diario disponible ' +
  'dispersion distribuidor division domicilio egreso empleado empresa entidad entrega envio estandar estimado etapa expedicion factura ' +
  'facturacion fase financiamiento financiero fiscal flujo forma frecuencia garantia gasto general genero gestion global grupal historia ' +
  'identificacion importe impuesto inactivo individual ingreso inmueble interes interno inventario inversion iva laboral liquidacion limite linea ' +
  'manual maximo medio mensual metodo minimo moneda monto moratorio movimiento municipio negocio nivel nomina nuevo obligado oficina operador ' +
  'origen otro pago pais parcial pagare persona personal plan plazo poliza porcentaje posicion postal precio prestamo principal procedencia producto ' +
  'propuesta proveedor proximo punto quincenal reactivacion recibo recuperacion refinanciamiento regla relacion renovacion requerido responsable ' +
  'reestructura retiro reversa rfc riesgo ruta saldo salario secundario segmentacion segmento seguimiento seguro semanal servicio sexo ' +
  'simulador socio solicitante solicitud sucursal supervisor tasa ticket titular transaccion transferencia traspaso ubicacion ultimo unidad vencido ' +
  'vencimiento vendedor venta vigente vigencia zona condonacion castigo ' +
  'nueva ultima proxima otra interna externa maxima minima financiera secundaria moratoria'
).split(' '));

/** They are part of a name as well: "de la rosa". */
const LINKS = new Set('a al con de del e el en entre la las lo los no o para por segun sin sobre su sus u un una y ya and by for from in new of on or the to with'.split(' '));

/** Plurals of the list that are also a surname. */
const SURNAMES = new Set(['cortes', 'dias']);

const MAX_TEXTS = 100_000;
export const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const flat = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();

export function isScreenWord(word: string): boolean {
  const text = plain(word);
  if (SURNAMES.has(text)) return false;
  // "clientes", "solicitudes", "activas". Any other feminine is listed: "ana" would come from "año", and "plaza" from "plazo".
  return [text, text.replace(/s$/, ''), text.replace(/es$/, ''), text.replace(/(?<=ad|id|iv)as?$/, 'o')].some(form => SCREEN.has(form));
}

/** A figure, an account or an amount is never part of the screen. */
const couldBeScreen = (text: string) => text.length >= 2 && text.length <= 90 && /\p{L}{2}/u.test(text) && !/[\p{N}\p{Sc}@█]|\{\{/u.test(text);

/** Every word is of the fixed list, so it cannot name a person whatever the page does with it. */
export const isPlainScreenText = (text: string): boolean => couldBeScreen(text) && (text.match(/[\p{L}\p{M}]+/gu) ?? []).every(isScreenWord);

/** Every word is of the fixed list or an acronym: "buro-de-credito", "altaClientes", "pld". One that is not may be a person: "cliente-rosalba". */
export function namesScreenPart(part: string): boolean {
  const words = (part.replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').match(/[\p{L}\p{M}]{2,}/gu) ?? []).filter(word => !LINKS.has(plain(word)));
  return words.length > 0 && words.every(word => isScreenWord(word) || !/[aeiou]/.test(plain(word)));
}

/**
 * Whole texts that the system wrote in its script files. The loose words do not count: a library brings names of cities
 * and authors, and two of them together may be a customer.
 */
export class ScreenTexts {
  private readonly texts = new Set<string>();
  learn(source: string): void {
    for (const pattern of [/"((?:[^"\\\n]|\\.){2,120})"/g, /'((?:[^'\\\n]|\\.){2,120})'/g, /`((?:[^`\\\n]|\\.){2,120})`/g, />([^<>{}\n]{2,120})</g]) {
      for (const [, found] of source.matchAll(pattern)) {
        if (this.texts.size >= MAX_TEXTS) return;
        const text = (found ?? '').replace(/\\u([\da-f]{4})|\\x([\da-f]{2})/gi, (_all, long?: string, short?: string) => String.fromCharCode(parseInt(long ?? short ?? '', 16)));
        if (couldBeScreen(text) && !/[={};<>\\]/.test(text)) this.texts.add(flat(text));
      }
    }
  }

  has(text: string): boolean { return couldBeScreen(text) && this.texts.has(flat(text)); }
}
