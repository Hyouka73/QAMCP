// Aplicación de ejemplo para hablar con el orquestador sin tocar ningún sistema real. Se cierra con Ctrl+C.
import console from 'node:console';
import { createServer } from 'node:http';

const pedidos = '<main><h1>Pedidos</h1><p>ORD-101 - En camino</p><p>ORD-102 - Entregado</p><button id="nuevo" type="button">Nuevo pedido</button></main>';
const inicio = '<main><h1>Tienda de ejemplo</h1><a href="/pedidos">Ver pedidos</a></main>';
createServer((peticion, respuesta) => {
  respuesta.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  respuesta.end(`<!doctype html><html lang="es"><head><title>Tienda</title></head><body>${peticion.url === '/pedidos' ? pedidos : inicio}</body></html>`);
}).listen(4173, '127.0.0.1', () => console.log('Tienda de ejemplo en http://127.0.0.1:4173'));
