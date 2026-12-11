#!/usr/bin/env python3
"""Autorización de ejecución C3-S vinculada al manifiesto congelado +
aislamiento de material sellado (stdlib, reutilizable).

Diseño (corrección de instrumento pre-ejecución, no de hipótesis):

1. Autorización vinculada al manifiesto. La ejecución
   ``evaluar-financiera`` exige un archivo JSON de autorización con:
     - ``manifest_sha256``: SHA-256 exacto (64 hex minúsculas) del archivo
       de manifiesto congelado (p. ej. ``MANIFEST.sha256``);
     - ``alcance``: exactamente ``"evaluar-financiera"``;
     - ``identidad``: cadena no vacía de quien autoriza;
     - ``expiracion``: instante ISO-8601 con zona horaria, en el futuro.
   Sin coincidencia exacta la ejecución queda BLOQUEADA antes de tocar la
   entrada o cualquier material sellado: ``autorizar_ejecucion`` valida la
   autorización contra el hash del manifiesto *antes* de resolver siquiera
   la ruta de entrada, y nunca lee el contenido de la entrada ni de lo
   sellado. Verificar el manifiesto = hashear el archivo manifiesto (y, si
   se pide, las entradas no selladas); las entradas selladas se reportan
   solo por nombre/hash declarado, sin abrirlas.

2. Aislamiento efectivo. Por defecto toda ruta con un componente
   ``sealed``/``sellado``/``sellada`` se rechaza, tanto en la ruta léxica
   como tras resolver symlinks (un symlink con nombre inocuo que apunta a
   ``sealed/`` también se rechaza). Con ``base`` declarada, la ruta
   resuelta debe quedar dentro de la base: ``..`` y symlinks que escapan
   se rechazan.

3. Paquete de instrumentos sin sellado en claro. El ZIP de instrumentos
   NO debe contener contenido sellado: el manifiesto conserva nombre+hash
   de lo sellado, pero el contenido vive fuera del ZIP (externo o
   cifrado). ``particionar_manifiesto`` separa entradas de instrumento de
   entradas selladas (solo nombre/hash) y ``auditar_zip_instrumentos``
   rechaza cualquier ZIP cuya lista de nombres incluya rutas selladas o
   traversal, leyendo solo el directorio central, sin extraer contenido.

Este módulo no ejecuta C3-S, no desella y no lee material financiero.
"""
from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import re
import sys
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath

ALCANCE_EVALUAR_FINANCIERA = "evaluar-financiera"
COMPONENTES_SELLADOS = frozenset({"sealed", "sellado", "sellada", ".sealed"})
_RE_SHA256 = re.compile(r"^[0-9a-f]{64}$")


class AutorizacionError(Exception):
    """Autorización ausente, mal formada, expirada o no vinculada."""


class AislamientoError(Exception):
    """Ruta sellada, traversal o symlink que escapa de la base."""


# ---------------------------------------------------------------- rutas

def _componentes(ruta) -> tuple[str, ...]:
    return tuple(p.lower() for p in Path(ruta).parts if p not in ("/", "\\"))


def es_ruta_sellada(ruta) -> bool:
    """True si algún componente de la ruta (léxica) es sellado."""
    return any(c in COMPONENTES_SELLADOS for c in _componentes(ruta))


def resolver_ruta_segura(ruta, *, base=None, permitir_sellado=False) -> Path:
    """Resuelve ``ruta`` rechazando sellado, traversal y escape por symlink.

    - Componente sellado en la ruta léxica o en la resuelta => rechazo
      (salvo ``permitir_sellado=True``, que ningún llamador de ejecución
      debe usar; existe solo para herramientas de sellado del carril
      independiente).
    - Con ``base``: la ruta resuelta debe estar dentro de la base
      resuelta; ``..`` y symlinks que apuntan fuera se rechazan.
    No lee el contenido del archivo; solo resuelve la ruta.
    """
    p = Path(ruta)
    if not permitir_sellado and es_ruta_sellada(p):
        raise AislamientoError(f"ruta sellada rechazada: {ruta}")
    resuelta = p.resolve(strict=False)
    if not permitir_sellado and es_ruta_sellada(resuelta):
        raise AislamientoError(
            f"ruta resuelta dentro de sellado (symlink?): {ruta} -> {resuelta}")
    if base is not None:
        base_resuelta = Path(base).resolve(strict=False)
        if es_ruta_sellada(base_resuelta) and not permitir_sellado:
            raise AislamientoError(f"base dentro de sellado: {base}")
        try:
            resuelta.relative_to(base_resuelta)
        except ValueError:
            raise AislamientoError(
                f"ruta escapa de la base (traversal/symlink): "
                f"{ruta} -> {resuelta} fuera de {base_resuelta}") from None
    return resuelta


def validar_ruta_entrada(ruta, *, base=None) -> Path:
    """Valida la ruta de entrada (existe, es archivo, no sellada, sin
    escape) SIN leer su contenido."""
    resuelta = resolver_ruta_segura(ruta, base=base)
    if not resuelta.is_file():
        raise AislamientoError(f"entrada inexistente o no es archivo: {ruta}")
    return resuelta


# ------------------------------------------------------------ manifiesto

def sha256_archivo(ruta) -> str:
    """SHA-256 de un archivo no sellado, en streaming."""
    resuelta = resolver_ruta_segura(ruta)
    h = hashlib.sha256()
    with open(resuelta, "rb") as f:
        for bloque in iter(lambda: f.read(1 << 20), b""):
            h.update(bloque)
    return h.hexdigest()


def hash_manifiesto(manifiesto) -> str:
    """Hash del archivo manifiesto en sí. No abre ninguna entrada listada,
    sellada o no."""
    return sha256_archivo(manifiesto)


def _parsear_manifiesto(texto: str) -> list[tuple[str, str]]:
    entradas = []
    for linea in texto.splitlines():
        if not linea.strip():
            continue
        partes = linea.split("  ", 1)
        if len(partes) != 2 or not _RE_SHA256.match(partes[0].strip()):
            raise AislamientoError(f"línea de manifiesto mal formada: {linea!r}")
        entradas.append((partes[0].strip(), partes[1].strip()))
    return entradas


def particionar_manifiesto(manifiesto) -> dict:
    """Separa entradas del manifiesto en instrumentos vs selladas.

    Devuelve solo nombres y hashes declarados; no abre ningún archivo
    listado. Las selladas quedan fuera del paquete de instrumentos: su
    contenido debe vivir externo o cifrado, nunca en claro en el ZIP.
    Rechaza traversal (``..``, rutas absolutas) en cualquier entrada.
    """
    texto = Path(resolver_ruta_segura(manifiesto)).read_text(encoding="utf-8")
    instrumentos, selladas = [], []
    for h, nombre in _parsear_manifiesto(texto):
        posix = PurePosixPath(nombre)
        if posix.is_absolute() or ".." in posix.parts:
            raise AislamientoError(f"entrada con traversal en manifiesto: {nombre}")
        destino = selladas if es_ruta_sellada(nombre) else instrumentos
        destino.append({"sha256": h, "nombre": nombre})
    return {"instrumentos": instrumentos, "selladas_solo_nombre_hash": selladas}


def verificar_entradas_manifiesto(manifiesto, raiz) -> dict:
    """Verifica hashes de las entradas NO selladas bajo ``raiz``.

    Las entradas selladas se listan como omitidas (nombre/hash declarado)
    y NO se abren, existan o no en disco. Así el manifiesto congelado se
    verifica sin leer material sellado.
    """
    raiz_resuelta = resolver_ruta_segura(raiz)
    partes = particionar_manifiesto(manifiesto)
    verificadas, discrepancias = [], []
    for e in partes["instrumentos"]:
        ruta = resolver_ruta_segura(raiz_resuelta / e["nombre"], base=raiz_resuelta)
        if not ruta.is_file() or sha256_archivo(ruta) != e["sha256"]:
            discrepancias.append(e["nombre"])
        else:
            verificadas.append(e["nombre"])
    return {
        "verificadas": verificadas,
        "discrepancias": discrepancias,
        "selladas_omitidas_sin_leer": partes["selladas_solo_nombre_hash"],
        "ok": not discrepancias,
    }


def auditar_nombres_paquete(nombres) -> None:
    """Rechaza una lista de nombres (ZIP/manifiesto de instrumentos) con
    rutas selladas, absolutas o con traversal."""
    for nombre in nombres:
        posix = PurePosixPath(nombre)
        if posix.is_absolute() or ".." in posix.parts:
            raise AislamientoError(f"nombre con traversal en paquete: {nombre}")
        if es_ruta_sellada(nombre):
            raise AislamientoError(
                f"contenido sellado en claro en paquete de instrumentos: {nombre}")


def auditar_zip_instrumentos(zip_path) -> list[str]:
    """Audita el ZIP de instrumentos leyendo solo su directorio central
    (lista de nombres), sin extraer ni leer contenido."""
    ruta = resolver_ruta_segura(zip_path)
    with zipfile.ZipFile(ruta) as z:
        nombres = z.namelist()
    auditar_nombres_paquete(nombres)
    return nombres


# ----------------------------------------------------------- autorización

@dataclass(frozen=True)
class Autorizacion:
    manifest_sha256: str
    alcance: str
    identidad: str
    expiracion: datetime


def plantilla_autorizacion(manifiesto, *, identidad: str, expiracion: str,
                           alcance: str = ALCANCE_EVALUAR_FINANCIERA) -> dict:
    """Plantilla JSON para que el autorizante la emita: liga el hash del
    manifiesto congelado sin leer entradas selladas."""
    return {
        "manifest_sha256": hash_manifiesto(manifiesto),
        "alcance": alcance,
        "identidad": identidad,
        "expiracion": expiracion,
    }


def _parsear_expiracion(valor) -> datetime:
    if not isinstance(valor, str) or not valor.strip():
        raise AutorizacionError("autorización sin 'expiracion' válida")
    try:
        dt = datetime.fromisoformat(valor.replace("Z", "+00:00"))
    except ValueError:
        raise AutorizacionError(f"'expiracion' no es ISO-8601: {valor!r}") from None
    if dt.tzinfo is None:
        raise AutorizacionError("'expiracion' debe llevar zona horaria")
    return dt


def validar_autorizacion(autorizacion_path, manifiesto, *,
                         alcance_requerido: str = ALCANCE_EVALUAR_FINANCIERA,
                         identidad_esperada: str | None = None,
                         ahora: datetime | None = None) -> Autorizacion:
    """Valida la autorización contra el manifiesto congelado.

    Orden: (1) hash del archivo manifiesto; (2) parseo y campos de la
    autorización; (3) coincidencia exacta de hash/alcance/identidad y
    expiración futura. No recibe ni toca entrada ni material sellado: si
    algo no coincide, la ejecución queda bloqueada antes de leerlos.
    """
    esperado = hash_manifiesto(manifiesto)
    ruta_auth = resolver_ruta_segura(autorizacion_path)
    if not ruta_auth.is_file():
        raise AutorizacionError(f"archivo de autorización inexistente: {autorizacion_path}")
    try:
        datos = json.loads(ruta_auth.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise AutorizacionError(f"autorización no es JSON válido: {exc}") from None
    if not isinstance(datos, dict):
        raise AutorizacionError("autorización debe ser un objeto JSON")

    declarado = datos.get("manifest_sha256")
    if not isinstance(declarado, str) or not _RE_SHA256.match(declarado):
        raise AutorizacionError(
            "'manifest_sha256' ausente o no es SHA-256 hex de 64 minúsculas")
    if not hmac.compare_digest(declarado, esperado):
        raise AutorizacionError(
            "BLOQUEADO: manifest_sha256 de la autorización no coincide con "
            "el manifiesto congelado; no se ha leído entrada ni sellado")
    alcance = datos.get("alcance")
    if alcance != alcance_requerido:
        raise AutorizacionError(
            f"BLOQUEADO: alcance {alcance!r} != requerido {alcance_requerido!r}")
    identidad = datos.get("identidad")
    if not isinstance(identidad, str) or not identidad.strip():
        raise AutorizacionError("autorización sin 'identidad' no vacía")
    if identidad_esperada is not None and identidad != identidad_esperada:
        raise AutorizacionError(
            f"BLOQUEADO: identidad {identidad!r} != esperada {identidad_esperada!r}")
    expiracion = _parsear_expiracion(datos.get("expiracion"))
    ahora = ahora or datetime.now(timezone.utc)
    if ahora.tzinfo is None:
        raise AutorizacionError("'ahora' debe llevar zona horaria")
    if expiracion <= ahora:
        raise AutorizacionError(f"BLOQUEADO: autorización expirada ({expiracion.isoformat()})")
    return Autorizacion(esperado, alcance, identidad, expiracion)


def autorizar_ejecucion(autorizacion_path, manifiesto, entrada=None, *,
                        base=None,
                        alcance_requerido: str = ALCANCE_EVALUAR_FINANCIERA,
                        identidad_esperada: str | None = None,
                        ahora: datetime | None = None) -> dict:
    """Puerta completa previa a evaluar: autorización primero, entrada
    después (solo su ruta; el contenido lo lee el ejecutor ya autorizado).

    Si la autorización no coincide con el manifiesto, se bloquea sin
    resolver ni tocar la entrada. La entrada dentro de ``sealed/``, vía
    symlink que escapa o con traversal se rechaza siempre.
    """
    auth = validar_autorizacion(
        autorizacion_path, manifiesto, alcance_requerido=alcance_requerido,
        identidad_esperada=identidad_esperada, ahora=ahora)
    entrada_resuelta = (str(validar_ruta_entrada(entrada, base=base))
                        if entrada is not None else None)
    return {
        "autorizado": True,
        "manifest_sha256": auth.manifest_sha256,
        "alcance": auth.alcance,
        "identidad": auth.identidad,
        "expiracion": auth.expiracion.isoformat(),
        "entrada": entrada_resuelta,
    }


def main(argv=None) -> int:
    p = argparse.ArgumentParser(
        description="Valida autorización C3-S contra el manifiesto congelado "
                    "(no lee entrada ni material sellado)")
    p.add_argument("--autorizacion", required=True)
    p.add_argument("--manifiesto", required=True)
    p.add_argument("--alcance", default=ALCANCE_EVALUAR_FINANCIERA)
    p.add_argument("--identidad-esperada", default=None)
    args = p.parse_args(argv)
    try:
        auth = validar_autorizacion(
            args.autorizacion, args.manifiesto,
            alcance_requerido=args.alcance,
            identidad_esperada=args.identidad_esperada)
    except (AutorizacionError, AislamientoError) as exc:
        print(f"BLOQUEADO: {exc}", file=sys.stderr)
        return 2
    print(json.dumps({
        "autorizado": True, "manifest_sha256": auth.manifest_sha256,
        "alcance": auth.alcance, "identidad": auth.identidad,
        "expiracion": auth.expiracion.isoformat()}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
