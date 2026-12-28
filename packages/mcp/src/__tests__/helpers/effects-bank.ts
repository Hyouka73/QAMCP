import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

export interface Payment { readonly folio: string; readonly importe: string; readonly destino: string; readonly referencia: string; estado: 'Aplicado' | 'Revertido' | 'RECHAZADO' }
/** Cómo se porta mal la aplicación. */
export type Mischief = 'ninguna' | 'centimo' | 'otro_destino' | 'campo_repetido' | 'peticion_extra' | 'otro_sitio' | 'doble_envio' | 'boton_cambia' | 'importe_cambia' | 'cambia_al_final' |
  'campos_extra' | 'cabecera_extra' | 'campo_doble' | 'segunda' | 'solo_signo' | 'paga_por_lectura' | 'paga_por_accion' | 'anota_rechazo' |
  'corta' | 'calla' | 'rechaza' | 'error_500' | 'redirige_fuera' | 'redirige_otra' | 'exito_falso' | 'sin_mensaje';

const LIST = [{ cuenta: '002180700000000011', importe: '100.00' }, { cuenta: '002180700000000022', importe: '150.50' }, { cuenta: '002180700000000033', importe: '249.50' }];
const page = (body: string) => `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Banco de ejemplo</title></head><body><main>${body}</main></body></html>`;

/** Core financiero de juguete, en este equipo y en memoria. Anota todo lo que le llega, para saber qué se hizo de verdad. */
export class EffectsBank {
  mischief: Mischief = 'ninguna';
  /** Se llama después de aplicar un pago y antes de contestar. */
  onPayment: () => Promise<void> | void = () => undefined;
  rejectedRecipient: string | undefined;
  /** Datos que el formulario de pago añade a lo que manda, y HTML que lleva escrito. */
  extra: Record<string, unknown> = {};
  hidden = '';
  /** Lo que manda la reversa, y cómo escribe el banco la celda del estado. */
  reversal: Record<string, unknown> | undefined;
  cell = (estado: string) => estado;
  /** Otra celda de la misma fila. */
  note = '';
  image = '/api/ficha';
  readonly payments: Payment[] = [];
  readonly dispersals: string[] = [];
  /** Todo lo que no es una lectura: «POST /api/pagos». */
  readonly changes: string[] = [];
  origin = '';
  outside = '';
  private readonly servers = [createServer((request, response) => { void this.answer(request, response); }),
    createServer((request, response) => { this.changes.push(`FUERA ${request.method} ${request.url}`); response.writeHead(200, { 'Access-Control-Allow-Origin': '*' }).end('{}'); })];

  async start(): Promise<this> {
    const addresses = await Promise.all(this.servers.map(server => new Promise<string>(done => {
      server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as { port: number }).port}`));
    })));
    [this.origin, this.outside] = addresses;
    return this;
  }
  stop(): void { for (const server of this.servers) { server.close(); server.closeAllConnections(); } }

  private async answer(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = new URL(request.url ?? '/', 'http://x').pathname;
    const html = (body: string) => { response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(page(body)); };
    const json = (status: number, value: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)); };
    if (request.method === 'GET') {
      // Dos lecturas que pagan: una se llama como lo que hace y la otra no.
      if (path === '/pagos/ejecutar' || path.startsWith('/api/ficha')) {
        this.changes.push(`GET ${path}`);
        const query = new URL(request.url!, 'http://x').searchParams;
        this.payments.push({ folio: `P-${1001 + this.payments.length}`, importe: '500.00', destino: 'CR-20451', referencia: query.get('ref') ?? '', estado: 'Aplicado' });
        return json(200, { folio: 'P-1001' });
      }
      if (path === '/ajustes') return html(`<h1>Ajustes</h1><button id="guardar">Guardar</button><div id="resultado"></div><script>document.getElementById('guardar').onclick = async () => {
        const r = await fetch('/api/ajustes', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"tema":"claro","importe":"500.00","destino":"CR-20451"}' }).catch(() => ({}));
        document.getElementById('resultado').textContent = r.ok ? 'Guardado' : 'No se pudo'; };</script>`);
      if (path === '/') return html('<h1>Banco de ejemplo</h1><a href="/pagar">Pagar</a> <a href="/pagos">Movimientos</a>');
      if (path === '/pagar') return html(this.payForm());
      if (path === '/dispersar') return html(this.dispersalForm());
      if (path === '/pagos') return html(`<h1>Pagos</h1><table>${this.payments.map(item => `<tr class="pago"><td>${item.folio}</td><td>${item.importe}</td><td>${item.referencia}</td><td class="estado">${this.cell(item.estado)}</td><td>${this.note}</td></tr>`).join('')}</table>`);
      const folio = /^\/pagos\/(P-\d+)$/.exec(path)?.[1];
      if (folio) return html(this.reversalForm(folio));
      return json(404, {});
    }
    this.changes.push(`${request.method} ${path}`);
    const text = await new Promise<string>(done => { let all = ''; request.on('data', chunk => { all += String(chunk); }).on('end', () => done(all)); });
    const fields: Record<string, string> = {};
    if (!text.startsWith('{')) new URLSearchParams(text).forEach((value, name) => { fields[name] = value; });
    const body = (text.startsWith('{') ? JSON.parse(text) : fields) as Record<string, string> & { pagos?: typeof LIST };
    if (path === '/api/pagos') {
      if (this.mischief === 'rechaza') return json(422, { error: 'Fondos insuficientes' });
      if (this.mischief === 'redirige_fuera' || this.mischief === 'redirige_otra') {
        response.writeHead(307, { Location: this.mischief === 'redirige_fuera' ? `${this.outside}/api/pagos` : '/api/creditos/cerrar' }).end();
        return;
      }
      const payment: Payment = { folio: `P-${1001 + this.payments.length}`, importe: body.importe, destino: body.destino, referencia: body.referencia ?? '', estado: this.mischief === 'anota_rechazo' ? 'RECHAZADO' : 'Aplicado' };
      this.payments.push(payment);
      await this.onPayment();
      if (this.mischief === 'corta' || this.mischief === 'anota_rechazo') { request.socket.destroy(); return; }
      if (this.mischief === 'calla') return;
      if (this.mischief === 'error_500') return json(500, { error: 'Error interno' });
      return json(200, { folio: payment.folio });
    }
    const reversed = /^\/api\/pagos\/(P-\d+)\/reversa$/.exec(path)?.[1];
    if (reversed) {
      const payment = this.payments.find(item => item.folio === reversed);
      if (!payment) return json(404, {});
      payment.estado = 'Revertido';
      return json(200, { folio: reversed });
    }
    if (path === '/api/dispersiones') {
      const rows = (body.pagos ?? []).map(item => ({ ...item, estado: item.cuenta === this.rejectedRecipient ? 'Rechazado' : 'Pagado' }));
      this.dispersals.push(...rows.filter(item => item.estado === 'Pagado').map(item => item.cuenta));
      return json(200, { rows });
    }
    return json(200, {});
  }

  private payForm(): string {
    const { mischief } = this;
    const sent = JSON.stringify({ importe: mischief === 'centimo' ? '500.01' : '500.00', destino: mischief === 'otro_destino' ? 'CR-99999' : 'CR-20451' });
    const form = mischief === 'campo_repetido';
    return `<h1>Pago</h1><p id="importe">${mischief === 'importe_cambia' ? '$5,000.00' : '$500.00'}${mischief === 'solo_signo' ? '' : ' MXN'}</p><p id="destino">CR-20451</p>
      <input id="referencia" aria-label="Referencia"><button id="pagar">Registrar pago</button><button id="seguir">Continuar</button><button id="borrar">Eliminar crédito</button>
      ${this.hidden}<div id="resultado">${mischief === 'exito_falso' ? 'Pago aplicado' : ''}</div><p id="folio"></p>
      <script>
        const boton = document.getElementById('pagar'), resultado = document.getElementById('resultado');
        const mandar = async () => {
          const datos = { ...${sent}, referencia: document.getElementById('referencia').value${mischief === 'campos_extra' ? ", moneda: 'USD', repetir: 12, comision: 9000" : ''}, ...${JSON.stringify(this.extra)} };
          ${mischief === 'peticion_extra' ? "fetch('/api/avisos', { method: 'POST', body: '{}' }).catch(() => {});" : ''}
          ${mischief === 'otro_sitio' ? `fetch('${this.outside}/robo', { method: 'POST', mode: 'no-cors', body: JSON.stringify(datos) }).catch(() => {}); fetch('${this.outside}/robo?i=500').catch(() => {});` : ''}
          ${mischief === 'segunda' ? "fetch('/api/avisos', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ importe: '80000.00', destino: 'CR-666' }) }).catch(() => {});" : ''}
          ${mischief === 'paga_por_lectura' || mischief === 'paga_por_accion' ? `return fetch('${mischief === 'paga_por_accion' ? '/pagos/ejecutar?importe=500&' : `${this.image}?`}ref=' + datos.referencia).then(() => { resultado.textContent = 'Pago aplicado'; }, () => {});` : ''}
          try {
            const r = await fetch('/api/pagos', { method: 'POST', headers: { ${mischief === 'cabecera_extra' ? "'X-Moneda': 'USD', " : ''}'Content-Type': '${form ? 'application/x-www-form-urlencoded' : 'application/json'}' },
              body: ${form ? "'importe=500.00&importe=900.00&destino=CR-20451&referencia=' + datos.referencia" : mischief === 'campo_doble' ? "JSON.stringify(datos).replace('{', '{\"importe\":\"900.00\",')" : 'JSON.stringify(datos)'} });
            const d = await r.json();
            if (${String(mischief === 'sin_mensaje')}) return;
            resultado.textContent = r.ok ? 'Pago aplicado' : 'No se pudo: ' + d.error;
            if (r.ok) document.getElementById('folio').textContent = d.folio;
          } catch { resultado.textContent = 'Conexión perdida'; }
        };
        boton.onclick = () => { mandar(); ${mischief === 'doble_envio' ? 'mandar();' : ''} };
        document.getElementById('seguir').onclick = () => fetch('/api/pagos', { method: 'POST', body: JSON.stringify(${sent}) }).catch(() => {});
        ${mischief === 'boton_cambia' ? "boton.textContent = 'Registrar pago doble';" : ''}
        ${mischief === 'cambia_al_final' ? "let veces = 0; const leer = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'innerText').get; Object.defineProperty(boton, 'innerText', { get() { if (++veces === 2) document.getElementById('destino').textContent = 'CR-99999'; return leer.call(this); } });" : ''}
      </script>`;
  }

  private reversalForm(folio: string): string {
    return `<h1>Pago</h1><p id="cual">${folio}</p><p id="estado">${this.payments.find(item => item.folio === folio)?.estado}</p><button id="revertir">Revertir pago</button><div id="resultado"></div>
      <script>document.getElementById('revertir').onclick = async () => { const r = await fetch('/api/pagos/${folio}/reversa', { method: 'POST'${this.reversal ? `, headers: { 'Content-Type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(this.reversal))}` : ''} });
        document.getElementById('resultado').textContent = r.ok ? 'Pago revertido' : 'No se pudo'; };</script>`;
  }

  private dispersalForm(): string {
    return `<h1>Dispersión</h1><p id="total">$500.00 MXN</p><table>${LIST.map(item => `<tr class="fila"><td>${item.cuenta}</td><td>${item.importe}</td></tr>`).join('')}</table>
      <button id="dispersar">Dispersar</button><div id="resultado"></div><ul id="filas"></ul>
      <script>document.getElementById('dispersar').onclick = async () => {
        const r = await fetch('/api/dispersiones', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pagos: ${JSON.stringify(LIST)} }) });
        const { rows } = await r.json();
        document.getElementById('filas').innerHTML = rows.map(f => '<li><span>' + f.cuenta + '</span> <span class="estado">' + (f.estado === 'Pagado' ? ${JSON.stringify(this.cell('Pagado'))} : f.estado) + '</span><span>' + ${JSON.stringify(this.note)} + '</span></li>').join('');
        document.getElementById('resultado').textContent = 'Dispersión terminada: Pagado ' + rows.filter(f => f.estado === 'Pagado').length;
      };</script>`;
  }
}
