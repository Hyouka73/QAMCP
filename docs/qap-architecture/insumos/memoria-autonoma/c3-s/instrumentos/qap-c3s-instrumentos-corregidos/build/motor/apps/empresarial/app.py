#!/usr/bin/env python3
"""App empresarial desechable: validador en runtime que aplica ambas fuentes.

- OpenAPI: interpreta directamente los keywords de openapi.json.
- DDL: inserta en sqlite con schema.sql (CHECK/UNIQUE/FK/NOT NULL reales,
  REGEXP via funcion registrada). Los constructos dependientes de contexto
  (check_condicional, tenant_discriminador, transicion_estado) tambien los
  aplica sqlite via columnas centinela, y ademas se evaluan aqui parseando
  las constraints nombradas para atribuir TODAS las violaciones (sqlite solo
  nombra la primera que falla).

contexto: {rol, tenant, estado_anterior, valores_ddl:{columna:valor}}
valores_ddl alimenta columnas DDL sin propiedad API (p.ej. cantidad_limite).
No lee obligaciones ni importa el transpilador: aplica las fuentes.
"""
import datetime
import json
import os
import re
import sqlite3
import sys
from decimal import Decimal, InvalidOperation

AQUI = os.path.dirname(os.path.abspath(__file__))
CONSTRUCTOS_DDL = ["check_condicional", "check_entre_columnas", "check_enum",
                   "check_longitud", "check_patron", "check_rango",
                   "check_vigencia", "dominio_tipo", "fk", "not_null",
                   "tenant_discriminador", "transicion_estado",
                   "unique_compuesto", "unique_simple"]


def _regexp(patron, valor):
    if valor is None:
        return None
    return 1 if re.search(patron, str(valor)) else 0


class AppEmpresarial:
    def __init__(self, ruta_openapi=None, ruta_schema=None):
        with open(ruta_openapi or os.path.join(AQUI, "openapi.json"),
                  encoding="utf-8") as f:
            self.openapi = json.load(f)
        with open(ruta_schema or os.path.join(AQUI, "schema.sql"),
                  encoding="utf-8") as f:
            self.schema_sql = f.read()
        self.schemas = self.openapi["components"]["schemas"]
        self.endpoints = {}
        for ruta, ops in self.openapi["paths"].items():
            ref = ops["post"]["requestBody"]["content"]["application/json"]["schema"]["$ref"]
            self.endpoints[ref.rsplit("/", 1)[-1][:-len("Input")]] = ruta
        self.constraints = self._parsear_constraints()

    # ---------- parseo minimo de constraints nombradas (atribucion) ----------
    def _parsear_constraints(self):
        cons = []
        for m in re.finditer(r"CREATE TABLE (\w+) \((.*?)\n\);",
                             self.schema_sql, re.S):
            tabla, cuerpo = m.group(1), m.group(2)
            for cm in re.finditer(r"CONSTRAINT (\S+) (.+?)(?=,\n  CONSTRAINT|\n?\Z)",
                                  cuerpo, re.S):
                nombre, resto = cm.group(1), cm.group(2).strip().rstrip(",")
                constructo = next((c for c in CONSTRUCTOS_DDL
                                   if nombre.endswith("_" + c)), None)
                campo = None
                if constructo:
                    campo = nombre[len("ck_%s_" % tabla):-len(constructo) - 1]
                cons.append({"tabla": tabla, "nombre": nombre,
                             "constructo": constructo, "campo": campo,
                             "expresion": resto})
        return cons

    def crear_db(self):
        conn = sqlite3.connect(":memory:")
        conn.create_function("regexp", 2, _regexp)
        conn.executescript(self.schema_sql)
        # semilla FK: fila id=101 en cada tabla destino (y usuario)
        destinos = {re.search(r"REFERENCES (\w+)\(id\)", c["expresion"]).group(1)
                    for c in self.constraints if c["constructo"] == "fk"}
        conn.execute("PRAGMA foreign_keys = OFF")
        conn.execute("PRAGMA ignore_check_constraints = ON")
        for tabla in sorted(destinos):
            cols = conn.execute("PRAGMA table_info(%s)" % tabla).fetchall()
            valores = {}
            for _, nombre, tipo, notnull, _, _ in cols:
                if nombre == "id":
                    valores[nombre] = 101
                elif nombre == "tenant_id":
                    valores[nombre] = "tenant-1"
                elif notnull:
                    valores[nombre] = ("seed-unico-101" if tipo == "TEXT"
                                       else 101)
            nombres = list(valores)
            conn.execute("INSERT INTO %s (%s) VALUES (%s)" % (
                tabla, ", ".join(nombres), ", ".join("?" * len(nombres))),
                [valores[n] for n in nombres])
        conn.commit()  # PRAGMA foreign_keys es no-op dentro de transaccion
        conn.execute("PRAGMA ignore_check_constraints = OFF")
        conn.execute("PRAGMA foreign_keys = ON")
        return conn

    # ---------- validacion OpenAPI ----------
    def _viol(self, familia, entidad, campo, constructo, detalle):
        if familia == "openapi_json_schema":
            nodo = "openapi:%s#/%s:%s" % (self.endpoints.get(entidad, "?"),
                                          campo, constructo)
        else:
            nodo = "ddl:%s.%s#ck_%s" % (entidad, campo, constructo)
        return {"familia_fuente": familia, "entidad": entidad, "campo": campo,
                "constructo": constructo, "nodo_fuente": nodo,
                "detalle": detalle}

    def _validar_openapi(self, entidad, payload, contexto):
        schema = self.schemas[entidad + "Input"]
        props = schema.get("properties", {})
        viols = []
        def v(campo, constructo, detalle):
            viols.append(self._viol("openapi_json_schema", entidad, campo,
                                    constructo, detalle))
        if schema.get("additionalProperties") is False:
            extras = sorted(set(payload) - set(props))
            if extras:
                viols.append({"familia_fuente": "openapi_json_schema",
                              "entidad": entidad, "campo": None,
                              "constructo": "additional_properties",
                              "nodo_fuente": "openapi:%s#/additional_properties"
                                             % self.endpoints.get(entidad, "?"),
                              "detalle": "propiedades no declaradas: %s" % extras})
        for campo in schema.get("required", []):
            if payload.get(campo) is None or payload.get(campo) == "":
                v(campo, "required", "obligatorio ausente/nulo/vacio")
        for campo, prop in props.items():
            if campo not in payload or payload[campo] is None:
                continue
            val = payload[campo]
            if "type" in prop:
                t = prop["type"]
                ok = {"string": isinstance(val, str),
                      "integer": isinstance(val, int) and not isinstance(val, bool),
                      "number": isinstance(val, (int, float))
                                and not isinstance(val, bool),
                      "boolean": isinstance(val, bool),
                      "array": isinstance(val, list),
                      "object": isinstance(val, dict)}.get(t, True)
                if ok and prop.get("format") == "date":
                    ok = _es_fecha(val)
                if not ok:
                    v(campo, "tipo_formato", "tipo/formato esperado %s%s"
                      % (t, "/" + prop["format"] if prop.get("format") else ""))
            if "pattern" in prop and isinstance(val, str) \
                    and not re.search(prop["pattern"], val):
                v(campo, "patron_regex", "no cumple patron %s" % prop["pattern"])
            if "enum" in prop and val not in prop["enum"]:
                v(campo, "enum", "fuera del catalogo %s" % prop["enum"])
            if "oneOf" in prop:
                ramas = [r.get("const") for r in prop["oneOf"]]
                if sum(1 for r in ramas if r == val) != 1:
                    v(campo, "one_of", "no coincide con exactamente una rama")
            if "minLength" in prop and isinstance(val, str) \
                    and not (prop["minLength"] <= len(val) <= prop["maxLength"]):
                v(campo, "longitud_cadena", "longitud fuera de [%s,%s]"
                  % (prop["minLength"], prop["maxLength"]))
            if "minimum" in prop and isinstance(val, (int, float)) \
                    and not isinstance(val, bool) \
                    and not (prop["minimum"] <= val <= prop["maximum"]):
                v(campo, "rango_numerico", "fuera de [%s,%s]"
                  % (prop["minimum"], prop["maximum"]))
            if "multipleOf" in prop and isinstance(val, (int, float)) \
                    and not isinstance(val, bool):
                try:
                    resto = Decimal(str(val)) % Decimal(str(prop["multipleOf"]))
                except InvalidOperation:
                    resto = Decimal(1)
                if resto != 0:
                    v(campo, "multiple_of",
                      "no es multiplo de %s" % prop["multipleOf"])
            if "minItems" in prop and isinstance(val, list) \
                    and len(val) < prop["minItems"]:
                v(campo, "min_items", "menos de %s items" % prop["minItems"])
            if "maxItems" in prop and isinstance(val, list) \
                    and len(val) > prop["maxItems"]:
                v(campo, "max_items", "mas de %s items" % prop["maxItems"])
            if prop.get("uniqueItems") and isinstance(val, list) \
                    and len({json.dumps(x, sort_keys=True) for x in val}) != len(val):
                v(campo, "unique_items", "items repetidos")
            if "x-roles-autorizados" in prop \
                    and contexto.get("rol") not in prop["x-roles-autorizados"]:
                v(campo, "aplicabilidad_rol", "rol %r no autorizado"
                  % contexto.get("rol"))
            if "x-vigencia" in prop:
                vig = prop["x-vigencia"]
                if not (_es_fecha(val) and vig["desde"] <= val <= vig["hasta"]):
                    v(campo, "vigencia_fecha", "fuera de vigencia [%s,%s]"
                      % (vig["desde"], vig["hasta"]))
        for regla in schema.get("allOf", []):
            rol = regla["if"]["properties"]["rol"]["const"]
            if contexto.get("rol") != rol:
                continue
            then = regla["then"]
            if "required" in then:
                campo = then["required"][0]
                if payload.get(campo) is None or payload.get(campo) == "":
                    v(campo, "condicional_if_then",
                      "obligatorio si rol=%s" % rol)
            else:
                campo, limite = next(iter(then["properties"].items()))
                val = payload.get(campo)
                if isinstance(val, (int, float)) and val > limite["maximum"]:
                    v(campo, "condicional_if_then",
                      "supera %s si rol=%s" % (limite["maximum"], rol))
        return viols

    # ---------- contexto DDL (atribucion completa) ----------
    def _validar_contexto_ddl(self, entidad, payload, contexto):
        viols = []
        for c in self.constraints:
            if c["tabla"] != entidad:
                continue
            campo, expr = c["campo"], c["expresion"]
            if c["constructo"] == "tenant_discriminador":
                if payload.get("tenant_id") != contexto.get("tenant"):
                    viols.append(self._viol(
                        "ddl", entidad, campo, c["constructo"],
                        "tenant_id != tenant del contexto"))
            elif c["constructo"] == "transicion_estado":
                pares = re.findall(
                    r"_estado_anterior = '([^']*)' AND \w+ = '([^']*)'", expr)
                if (contexto.get("estado_anterior"), payload.get(campo)) \
                        not in pares:
                    viols.append(self._viol(
                        "ddl", entidad, campo, c["constructo"],
                        "transicion %r -> %r no permitida"
                        % (contexto.get("estado_anterior"), payload.get(campo))))
            elif c["constructo"] == "check_condicional":
                m = re.search(r"_rol <> '([^']*)' OR \(?\w+ (IS NOT NULL|<=)",
                              expr)
                if not m or contexto.get("rol") != m.group(1):
                    continue
                if m.group(2) == "IS NOT NULL":
                    if payload.get(campo) is None or payload.get(campo) == "":
                        viols.append(self._viol(
                            "ddl", entidad, campo, c["constructo"],
                            "obligatorio si rol=%s" % m.group(1)))
                else:
                    limite = float(re.search(r"<= ([\d.]+)\)$", expr).group(1))
                    val = payload.get(campo)
                    if isinstance(val, (int, float)) and val > limite:
                        viols.append(self._viol(
                            "ddl", entidad, campo, c["constructo"],
                            "supera %s si rol=%s" % (limite, m.group(1))))
        return viols

    # ---------- insert sqlite ----------
    def _insertar(self, conn, entidad, payload, contexto):
        cols = [r[1] for r in conn.execute(
            "PRAGMA table_info(%s)" % entidad).fetchall()]
        fila = {c: payload[c] for c in cols if c in payload and c != "id"}
        fila.update({c: v for c, v in contexto.get("valores_ddl", {}).items()
                     if c in cols})
        fila["_rol"] = contexto.get("rol")
        fila["_tenant_contexto"] = contexto.get("tenant")
        fila["_estado_anterior"] = contexto.get("estado_anterior")
        for c, val in list(fila.items()):
            if isinstance(val, bool):
                fila[c] = int(val)
            elif isinstance(val, (list, dict)):
                fila[c] = json.dumps(val, ensure_ascii=False)
        nombres = list(fila)
        conn.execute("INSERT INTO %s (%s) VALUES (%s)" % (
            entidad, ", ".join(nombres), ", ".join("?" * len(nombres))),
            [fila[n] for n in nombres])

    def _atribuir_error_sqlite(self, entidad, payload, error, conn):
        msg = str(error)
        m = re.search(r"CHECK constraint failed: (\S+)", msg)
        if m:
            c = next((x for x in self.constraints if x["nombre"] == m.group(1)),
                     None)
            if c:
                return [self._viol("ddl", entidad, c["campo"],
                                   c["constructo"], msg)]
        m = re.search(r"UNIQUE constraint failed: (.+)", msg)
        if m:
            columnas = {p.strip().split(".")[-1] for p in m.group(1).split(",")}
            return [self._viol("ddl", entidad, c["campo"], c["constructo"], msg)
                    for c in self.constraints
                    if c["tabla"] == entidad
                    and c["constructo"] in ("unique_simple", "unique_compuesto")
                    and c["campo"] in columnas]
        m = re.search(r"NOT NULL constraint failed: \w+\.(\w+)", msg)
        if m:
            return [self._viol("ddl", entidad, m.group(1), "not_null", msg)]
        if "FOREIGN KEY constraint failed" in msg:
            viols = []
            for c in self.constraints:
                if c["tabla"] != entidad or c["constructo"] != "fk":
                    continue
                destino = re.search(r"REFERENCES (\w+)\(id\)",
                                    c["expresion"]).group(1)
                val = payload.get(c["campo"])
                if val is not None and not conn.execute(
                        "SELECT 1 FROM %s WHERE id = ?" % destino,
                        (val,)).fetchone():
                    viols.append(self._viol("ddl", entidad, c["campo"], "fk",
                                            "%s=%r no existe en %s"
                                            % (c["campo"], val, destino)))
            return viols
        return [{"familia_fuente": "ddl", "entidad": entidad, "campo": None,
                 "constructo": "error_sqlite_no_atribuido",
                 "nodo_fuente": None, "detalle": msg}]

    def _validar_unique_ddl(self, conn, entidad, payload):
        """sqlite solo nombra la primera UNIQUE que falla; se consultan todas
        las constraints unique de la tabla para atribuir cada violacion."""
        viols = []
        for c in self.constraints:
            if c["tabla"] != entidad or c["constructo"] not in (
                    "unique_simple", "unique_compuesto"):
                continue
            campo = c["campo"]
            if payload.get(campo) is None:
                continue
            val = payload[campo]
            if isinstance(val, bool):
                val = int(val)
            elif isinstance(val, (list, dict)):
                val = json.dumps(val, ensure_ascii=False)
            if conn.execute(
                    "SELECT 1 FROM %s WHERE tenant_id IS ? AND %s IS ?"
                    % (entidad, campo),
                    (payload.get("tenant_id"), val)).fetchone():
                viols.append(self._viol("ddl", entidad, campo,
                                        c["constructo"],
                                        "duplicado (tenant_id, %s)" % campo))
        return viols

    def validar(self, entidad, payload, contexto=None, conn=None):
        contexto = contexto or {}
        propia = conn is None
        conn = conn or self.crear_db()
        viols = self._validar_openapi(entidad, payload, contexto)
        viols += self._validar_contexto_ddl(entidad, payload, contexto)
        viols += self._validar_unique_ddl(conn, entidad, payload)
        try:
            self._insertar(conn, entidad, payload, contexto)
            if viols:
                conn.rollback()
            else:
                conn.commit()
        except sqlite3.IntegrityError as e:
            conn.rollback()
            for v in self._atribuir_error_sqlite(entidad, payload, e, conn):
                clave = (v["familia_fuente"], v["entidad"], v["campo"],
                         v["constructo"])
                if clave not in {(x["familia_fuente"], x["entidad"],
                                  x["campo"], x["constructo"]) for x in viols}:
                    viols.append(v)
        if propia:
            conn.close()
        return {"entidad": entidad, "aceptado": not viols,
                "violaciones": viols}


def _es_fecha(val):
    if not isinstance(val, str):
        return False
    try:
        datetime.date.fromisoformat(val)
        return len(val) == 10
    except ValueError:
        return False


def smoke():
    app = AppEmpresarial()
    base = {"razon_social": "Valor valido razon_social", "rfc": "ABC-1234",
            "email_contacto": "persona@ejemplo.mx",
            "telefono": "+52 55 1234 5678", "segmento": "minorista",
            "limite_credito": 1000, "dias_credito": 10, "estado": "activo",
            "tenant_id": "tenant-1"}
    ctx = {"rol": "contador", "tenant": "tenant-1"}
    ok = app.validar("cliente", base, ctx)
    malo = dict(base, limite_credito=99999999, extra_no_declarada=1)
    ko = app.validar("cliente", malo, ctx)
    return {"smoke_app": True, "conformante_aceptado": ok["aceptado"],
            "violante_aceptado": ko["aceptado"],
            "violaciones_violante": [v["nodo_fuente"]
                                     for v in ko["violaciones"]]}


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "validar":
        app = AppEmpresarial()
        print(json.dumps(app.validar(sys.argv[2], json.loads(sys.argv[3]),
                                     json.loads(sys.argv[4])
                                     if len(sys.argv) > 4 else {}),
                         ensure_ascii=False, indent=2))
    else:
        print(json.dumps(smoke(), ensure_ascii=False, indent=2))
